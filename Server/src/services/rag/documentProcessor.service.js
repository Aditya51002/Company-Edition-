import Document from '../../models/Document.js';
import queueProvider from './providers/queue.provider.js';
import storageProvider, { signedUrlFor } from '../../providers/storage/storage.provider.js';

const INGEST_URL_TTL_SECONDS = 600;
import { DOCUMENT_PROCESSING_STATUS } from '../../constants/documentStatus.js';
import defaultLogger, { assertLogger } from '../../utils/logger.js';
import { toPublicError } from '../../utils/publicError.js';
import eventBus from '../eventBus.service.js';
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

export function createDocumentProcessor({ queue = queueProvider, provider = storageProvider, logger = defaultLogger } = {}) {
	assertLogger(logger);

	async function processDocument(documentId, orgId) {
		if (!documentId || !orgId) return null;

		const document = await Document.findOne({ _id: documentId, orgId });
		if (!document) {
			logger.warn('Document not found for processing', { documentId });
			return null;
		}

		if (document.processingStatus === DOCUMENT_PROCESSING_STATUS.READY && document.metadata?.vectorized) {
			return document;
		}

		document.processingStatus = DOCUMENT_PROCESSING_STATUS.PROCESSING;
		await document.save();
		broadcastDocumentStatus({
			documentId: document._id,
			groupId: document.group,
			status: DOCUMENT_PROCESSING_STATUS.PROCESSING,
		});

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
				}),
			});

			if (!resp.ok) {
				const detail = await resp.text();
				throw new Error(`AI ingest failed (${resp.status}): ${detail}`);
			}

			const result = await resp.json();

			document.processingStatus = DOCUMENT_PROCESSING_STATUS.READY;
			document.vectorIds = result.vectorIds || [];
			document.metadata = {
				...(document.metadata || {}),
				chunkCount: result.chunkCount || 0,
				vectorized: true,
				vectorizedAt: new Date(),
				indexedAt: new Date(),
				embeddingVersion: result.embeddingVersion || 'v1',
				processingError: null,
			};

			await document.save();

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
			// The raw error can hold signed file links: it is logged without them and never shown.
			const { message } = toPublicError(error, { what: 'This file could not be processed', context: { documentId: document._id.toString() }, log: logger });

			document.processingStatus = DOCUMENT_PROCESSING_STATUS.FAILED;
			document.metadata = {
				...(document.metadata || {}),
				processingError: message,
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
			});

			throw error;
		}
	}

	function enqueueDocument(documentId, orgId) {
		if (!documentId || !orgId) return null;

		return queue.enqueue({
			name: `process-document-${documentId}`,
			run: async () => {
				const updatedDoc = await Document.findOneAndUpdate(
					{ _id: documentId, orgId },
					{ processingStatus: DOCUMENT_PROCESSING_STATUS.QUEUED },
					{ new: true }
				);
				if (updatedDoc) {
					broadcastDocumentStatus({
						documentId: updatedDoc._id,
						groupId: updatedDoc.group,
						status: DOCUMENT_PROCESSING_STATUS.QUEUED,
					});
				}
				return processDocument(documentId, orgId);
			},
		});
	}

	return { enqueueDocument, processDocument };
}

const documentProcessor = createDocumentProcessor();
export default documentProcessor;
