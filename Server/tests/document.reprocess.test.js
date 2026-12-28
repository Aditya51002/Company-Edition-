import test from 'node:test';
import assert from 'node:assert/strict';
import Document from '../src/models/Document.js';
import Group from '../src/models/Group.js';
import GroupMember from '../src/models/GroupMember.js';
import Organization from '../src/models/Organization.js';
import { createDocumentService } from '../src/services/document.service.js';
import { createDocumentProcessor } from '../src/services/rag/documentProcessor.service.js';
import { DOCUMENT_PROCESSING_STATUS } from '../src/constants/documentStatus.js';
import mongoose from 'mongoose';

const orgId = new mongoose.Types.ObjectId().toString();
const docId = new mongoose.Types.ObjectId().toString();
const groupId = new mongoose.Types.ObjectId().toString();
const userId = new mongoose.Types.ObjectId().toString();

test('reprocessDocument re-enqueues a failed document without duplicating it', async () => {
	let savedCount = 0;
	let enqueuedId = null;
	const doc = {
		_id: docId,
		orgId,
		group: groupId,
		uploadedBy: userId,
		name: 'components.md',
		originalName: 'components.md',
		mimeType: 'text/markdown',
		size: 120,
		storage: { url: 'https://ik.imagekit.io/test/components.md' },
		processingStatus: DOCUMENT_PROCESSING_STATUS.FAILED,
		metadata: { processingError: 'Qdrant 400' },
		async save() {
			savedCount += 1;
			return this;
		},
		async populate() {
			return this;
		},
	};

	const origFindDoc = Document.findOne;
	const origFindGroup = Group.findOne;
	const origFindMember = GroupMember.findOne;
	const origFetch = globalThis.fetch;
	const origFindOrganization = Organization.findById;

	Organization.findById = () => ({ select: () => ({ lean: async () => ({ settings: { aiEnabled: true } }) }) });
	Document.findOne = async (filter) => (filter._id === docId && filter.orgId === orgId ? doc : null);
	Group.findOne = async (filter) => (filter.orgId === orgId ? { _id: groupId, orgId, archived: false } : null);
	GroupMember.findOne = () => ({ lean: async () => ({ group: groupId, user: userId, role: 'owner' }) });
	globalThis.fetch = async () => ({ ok: true, json: async () => ({ chunkCount: 2, vectorIds: ['v1', 'v2'] }) });

	try {
		const processor = createDocumentProcessor({
			queue: { enqueue: (job) => { enqueuedId = job.name; return job; } },
		});
		// Verify service re-enqueues existing failed doc
		const svc = createDocumentService({ provider: { deleteFile: async () => {} } });
		const origEnqueue = (await import('../src/services/rag/documentProcessor.service.js')).default.enqueueDocument;
		const mod = await import('../src/services/rag/documentProcessor.service.js');
		mod.default.enqueueDocument = (id) => { enqueuedId = id; };
		try {
			const dto = await svc.reprocessDocument({ orgId, userId, documentId: docId });
			assert.equal(savedCount, 1);
			assert.equal(doc.processingStatus, DOCUMENT_PROCESSING_STATUS.QUEUED);
			assert.equal(doc.metadata.processingError, null);
			assert.equal(enqueuedId, docId);
			assert.equal(dto.status, DOCUMENT_PROCESSING_STATUS.QUEUED);
		} finally {
			mod.default.enqueueDocument = origEnqueue;
		}

		// Verify processor transitions PROCESSING -> READY only after /ingest succeeds
		await processor.processDocument(docId, orgId);
		assert.equal(doc.processingStatus, DOCUMENT_PROCESSING_STATUS.READY);
		assert.equal(doc.metadata.vectorized, true);
		assert.deepEqual(doc.vectorIds, ['v1', 'v2']);
	} finally {
		Document.findOne = origFindDoc;
		Group.findOne = origFindGroup;
		GroupMember.findOne = origFindMember;
		globalThis.fetch = origFetch;
		Organization.findById = origFindOrganization;
	}
});
