import Document from '../../models/Document.js';
import queueProvider from './providers/queue.provider.js';
import storageProvider, { signedUrlFor } from '../../providers/storage/storage.provider.js';

const INGEST_URL_TTL_SECONDS = 600;
// The ai-service gives up on a file after 240 s. This is longer, and under the 300 s limit built into fetch.
export const INGEST_TIMEOUT_MS = 280_000;
const UNFINISHED = ['uploaded', 'queued', 'processing'];
import { DOCUMENT_PROCESSING_STATUS } from '../../constants/documentStatus.js';
import defaultLogger, { assertLogger } from '../../utils/logger.js';
import { toPublicError } from '../../utils/publicError.js';
import eventBus from '../eventBus.service.js';
import { companiesWithAiOff, startAiWork } from '../aiSwitch.service.js';
import { getIO } from '../../socket/index.js';
import { SOCKET_EVENTS } from '../../utils/socket.utils.js';

const AI_SERVICE_URL = (process.env.AI_SERVICE_URL || 'http://localhost:8000').replace(/\/+$/, '');

function broadcastDocumentStatus({ documentId, groupId, status, metadata = {}, error = null }) {
	const io = getIO();
	if (io && groupId) {
		io.to(`group:${groupId}`).emit(SOCKET_EVENTS.DOCUMENT_UPDATED, {
			id: documentId.toString(),
			documentId: documentId.toString(),
			groupId: groupId.toString(),
			status,
			processingStatus: status,
			metadata,
			error,
		});
	}
}

// A file waiting to be deleted is gone as far as indexing is concerned.
const NOT_DELETING = { deletionPending: { $ne: true } };

// What an ai-service refusal means: wait, give up at once, or try again.
function ingestError(status, text) {
	let detail;
	try {
		detail = JSON.parse(text).detail;
	} catch {
		detail = null;
	}
	const error = new Error(`AI ingest failed (${status}): ${text}`);
	error.busy = status === 503 && detail?.code === 'BUSY';
	error.permanent = status >= 400 && status < 500 && ![408, 409, 429].includes(status);
	if (detail?.code === 'FILE_REJECTED') error.reason = detail.message;
	return error;
}

export function createDocumentProcessor({ queue = queueProvider, provider = storageProvider, logger = defaultLogger } = {}) {
	assertLogger(logger);

	// Best effort: a file that failed or was deleted must not stay searchable.
	async function removeSearchData(document) {
		try {
			const resp = await fetch(`${AI_SERVICE_URL}/delete-document`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', 'X-AI-Service-Token': process.env.AI_SERVICE_TOKEN || '' },
				body: JSON.stringify({
					orgId: document.orgId.toString(), groupId: document.group.toString(), documentId: document._id.toString(),
				}),
				signal: AbortSignal.timeout(30_000),
			});
			if (!resp.ok) throw new Error(`status ${resp.status}`);
		} catch (error) {
			logger.warn('Could not remove search data', { documentId: document._id.toString(), error });
		}
	}

	async function setStatus(document, status) {
		document.processingStatus = status;
		await document.save();
		broadcastDocumentStatus({ documentId: document._id, groupId: document.group, status });
	}

	// The company's AI was turned off while this file was being processed. It is picked up when AI is on again.
	async function backToWaiting(document) {
		document.vectorIds = [];
		document.metadata = { ...(document.metadata?.toObject?.() ?? document.metadata), vectorized: false };
		await setStatus(document, DOCUMENT_PROCESSING_STATUS.UPLOADED);
		return null;
	}

	// Called directly, one call is the last try. The queue says otherwise while it has tries left.
	async function processDocument(documentId, orgId, { lastTry = true, canWait = false } = {}) {
		if (!documentId || !orgId) return null;

		const document = await Document.findOne({ _id: documentId, orgId, ...NOT_DELETING });
		if (!document) {
			logger.warn('Document not found for processing', { documentId });
			return null;
		}

		if (document.processingStatus === DOCUMENT_PROCESSING_STATUS.READY && document.metadata?.vectorized) {
			return document;
		}

		const work = await startAiWork(orgId);
		if (!work) return null;

		await setStatus(document, DOCUMENT_PROCESSING_STATUS.PROCESSING);

		try {
			const rawContent = document.content || document.buffer;
			const contentBase64 = rawContent ? Buffer.from(rawContent).toString('base64') : null;

			const resp = await fetch(`${AI_SERVICE_URL}/ingest`, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					'X-AI-Service-Token': process.env.AI_SERVICE_TOKEN || '',
				},
				body: JSON.stringify({
					orgId: document.orgId.toString(),
					documentId: document._id.toString(),
					groupId: document.group.toString(),
					filename: document.originalName || document.name,
					mimeType: document.mimeType || '',
					storageUrl: signedUrlFor(provider, document.storage, INGEST_URL_TTL_SECONDS),
					contentBase64,
					aiRun: work.run,
				}),
				signal: AbortSignal.timeout(INGEST_TIMEOUT_MS),
			});

			if (!resp.ok) {
				throw ingestError(resp.status, await resp.text());
			}

			const result = await resp.json();

			// Deleted while it was being processed: what was just indexed must go.
			if (!(await Document.findOne({ _id: documentId, orgId, ...NOT_DELETING }))) {
				await removeSearchData(document);
				return null;
			}

			if (!(await work.isCurrent())) return await backToWaiting(document);

			document.processingStatus = DOCUMENT_PROCESSING_STATUS.READY;
			document.vectorIds = result.vectorIds || [];
			document.metadata = {
				...(document.metadata?.toObject?.() ?? document.metadata),
				chunkCount: result.chunkCount || 0,
				vectorized: true,
				vectorizedAt: new Date(),
				indexedAt: new Date(),
				embeddingVersion: result.embeddingVersion || 'v1',
				processingError: null,
			};

			await document.save();
			// Search data deleted while this was being saved: "ready" would hide that it is gone from the index.
			if (!(await work.isCurrent())) return await backToWaiting(document);

			broadcastDocumentStatus({
				documentId: document._id,
				groupId: document.group,
				status: DOCUMENT_PROCESSING_STATUS.READY,
				metadata: document.metadata,
			});

			eventBus.publish('DOCUMENT_READY', {
				orgId: document.orgId.toString(),
				documentId: document._id.toString(),
				groupId: document.group?.toString(),
				uploadedBy: document.uploadedBy?.toString(),
				filename: document.originalName || document.name,
			});

			return document;
		} catch (error) {
			// Deleted while it was failing: nothing to retry or report, only search data to remove.
			if (!(await Document.findOne({ _id: documentId, orgId, ...NOT_DELETING }))) {
				await removeSearchData(document);
				return null;
			}
			if (!(await work.isCurrent())) return backToWaiting(document);
			if ((error.busy && canWait) || (!lastTry && !error.permanent)) {
				await setStatus(document, DOCUMENT_PROCESSING_STATUS.QUEUED);
				throw error;
			}

			await removeSearchData(document);
			// A limit or a wrong file is explained. Anything else can hold signed file links: it is logged without them and never shown.
			const message = error.reason
				|| toPublicError(error, { what: 'This file could not be processed', context: { documentId: document._id.toString() }, log: logger }).message;

			document.processingStatus = DOCUMENT_PROCESSING_STATUS.FAILED;
			document.metadata = {
				...(document.metadata?.toObject?.() ?? document.metadata),
				processingError: message,
				errorShown: true, // older versions stored raw text here, which is never shown
			};
			await document.save();

			broadcastDocumentStatus({
				documentId: document._id,
				groupId: document.group,
				status: DOCUMENT_PROCESSING_STATUS.FAILED,
				metadata: document.metadata,
				error: message,
			});

			eventBus.publish('DOCUMENT_FAILED', {
				orgId: document.orgId.toString(),
				documentId: document._id.toString(),
				groupId: document.group?.toString(),
				uploadedBy: document.uploadedBy?.toString(),
				filename: document.originalName || document.name,
				error: message,
				errorShown: true,
			});

			throw error;
		}
	}

	function enqueueDocument(documentId, orgId) {
		if (!documentId || !orgId) return null;

		return queue.enqueue({
			name: `process-document-${documentId}`,
			key: orgId.toString(),
			run: async (attempt) => {
				if (!(await startAiWork(orgId))) return null; // the file keeps waiting
				const updatedDoc = await Document.findOneAndUpdate(
					{ _id: documentId, orgId, ...NOT_DELETING },
					{ processingStatus: DOCUMENT_PROCESSING_STATUS.QUEUED },
					{ returnDocument: 'after' }
				);
				if (updatedDoc) {
					broadcastDocumentStatus({
						documentId: updatedDoc._id,
						groupId: updatedDoc.group,
						status: DOCUMENT_PROCESSING_STATUS.QUEUED,
					});
				}
				return processDocument(documentId, orgId, attempt);
			},
		});
	}

	// The queue lives in memory: after a restart, pick up every file that was not finished. Or only one company's.
	async function resumePending(onlyOrgId) {
		const orgId = onlyOrgId ?? { $nin: await companiesWithAiOff() };
		const documents = await Document.find({ orgId, processingStatus: { $in: UNFINISHED }, ...NOT_DELETING })
			.setOptions({ skipOrgFilter: true }) // every company's files
			.sort({ uploadedAt: 1 })
			.select('_id orgId')
			.lean();
		documents.forEach((document) => enqueueDocument(document._id, document.orgId));
		if (documents.length) logger.info('Resumed unfinished documents', { count: documents.length });
	}

	return { enqueueDocument, processDocument, resumePending };
}

const documentProcessor = createDocumentProcessor();
export default documentProcessor;
