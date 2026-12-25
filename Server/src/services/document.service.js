import documentProcessor from './rag/documentProcessor.service.js';
import Document from '../models/Document.js';
import GroupMember from '../models/GroupMember.js';
import mongoose from 'mongoose';
import { AuthorizationError, ConflictError, DependencyError, NotFoundError, ValidationError } from '../utils/AppError.js';
import { DOCUMENT_PROCESSING_STATUS, DOCUMENT_PROCESSING_STATUS_VALUES } from '../constants/documentStatus.js';
import { DOC_REFUSED, UPLOAD_CONSTANTS } from '../constants/upload.js';
import { assertRealFile } from '../validators/document.validator.js';
import storageProvider, { signedUrlFor } from '../providers/storage/storage.provider.js';
import { toDocumentDto } from '../mappers/document.mapper.js';
import { GROUP_ROLES, isOrgAdmin } from '../constants/roles.js';
import { requireOrgGroup } from './orgScope.service.js';
import defaultLogger, { assertLogger } from '../utils/logger.js';
import eventBus from './eventBus.service.js';
import { getIO } from '../socket/index.js';
import { SOCKET_EVENTS } from '../utils/socket.utils.js';
import { fromParent } from '../models/plugins/requireOrgFilter.js';
import audit from './audit.service.js';

function getId(value) {
	return value?.toString?.() || value?._id?.toString?.() || value;
}

export const DOWNLOAD_URL_TTL_SECONDS = 300;

function buildDocumentMetadata(file) {
	return {
		originalName: file.originalname,
		name: file.originalname,
		size: file.size,
		mimeType: file.mimetype,
	};
}

async function ensureGroupAccess({ orgId, userId, groupId }) {
	if (!userId || !groupId) {
		throw new ValidationError('User and group context are required');
	}

	const group = await requireOrgGroup(orgId, groupId);
	const membership = await GroupMember.findOne({ orgId, group: groupId, user: userId, banned: false }).lean();
	if (!membership) {
		throw new AuthorizationError('You do not have access to this group');
	}

	return { group, membership };
}

// Everything that can be wrong with a file is found before any file of the upload is stored.
function assertAcceptableFile(file) {
	const extension = file.originalname.slice(file.originalname.lastIndexOf('.')).toLowerCase();
	const mimeType = file.mimetype?.toLowerCase();

	if (extension === '.doc') {
		throw new ValidationError(DOC_REFUSED);
	}

	if (!UPLOAD_CONSTANTS.ALLOWED_EXTENSIONS.includes(extension)) {
		throw new ValidationError(`Unsupported file extension: ${extension}`);
	}

	if (!UPLOAD_CONSTANTS.ALLOWED_MIME_TYPES.includes(mimeType)) {
		throw new ValidationError(`Unsupported MIME type: ${mimeType}`);
	}

	if (file.size > UPLOAD_CONSTANTS.MAX_FILE_SIZE_BYTES) {
		throw new ValidationError(`File size exceeds the maximum of ${UPLOAD_CONSTANTS.MAX_FILE_SIZE_BYTES} bytes`);
	}

	assertRealFile(extension, file.buffer);
}

export function createDocumentService({ provider = storageProvider, logger = defaultLogger } = {}) {
	assertLogger(logger);

	async function findOrgDocument(orgId, documentId) {
		if (!mongoose.isValidObjectId(documentId)) throw new NotFoundError('Document');
		const document = await Document.findOne({ _id: documentId, orgId });
		if (!document) throw new NotFoundError('Document');
		return document;
	}

	async function uploadDocument({ orgId, userId, groupId, files }) {
		if (!Array.isArray(files) || files.length === 0) {
			throw new ValidationError('At least one document is required');
		}

		if (files.length > UPLOAD_CONSTANTS.MAX_FILES) {
			throw new ValidationError(`You can upload up to ${UPLOAD_CONSTANTS.MAX_FILES} files at once`);
		}

		const { membership } = await ensureGroupAccess({ orgId, userId, groupId });
		if (!membership || ![GROUP_ROLES.OWNER, GROUP_ROLES.ADMIN, GROUP_ROLES.MODERATOR, GROUP_ROLES.MEMBER].includes(membership.role)) {
			throw new AuthorizationError('You do not have permission to upload documents to this group');
		}

		for (const file of files) {
			try {
				assertAcceptableFile(file);
			} catch (error) {
				throw new ValidationError(`"${file.originalname}": ${error.message}`);
			}
		}

		const createdDocs = [];
		for (const file of files) {
			const mimeType = file.mimetype?.toLowerCase();

			logger.info('Document upload started', {
				groupId: groupId.toString(),
				userId: userId.toString(),
				filename: file.originalname,
				size: file.size,
			});

			try {
				const storageResult = await provider.uploadFile(file, { folder: `/collix/${orgId}/${groupId}/` });
				const document = await Document.create({
					orgId,
					group: groupId,
					uploadedBy: userId,
					name: file.originalname,
					originalName: file.originalname,
					mimeType,
					size: file.size,
					storage: {
						provider: storageResult.provider,
						key: storageResult.key,
						url: storageResult.url,
						bucket: storageResult.bucket,
						fileId: storageResult.fileId,
						filePath: storageResult.filePath,
					},
					processingStatus: DOCUMENT_PROCESSING_STATUS.UPLOADED,
					metadata: {
						...buildDocumentMetadata(file),
						processingError: null,
						vectorized: false,
						indexedAt: null,
						vectorizedAt: null,
						embeddingVersion: null,
						chunkCount: 0,
					},
					version: 1,
				});

				await document.populate(fromParent('uploadedBy', 'name username avatar'));

				logger.info('Document upload completed', {
					groupId: groupId.toString(),
					userId: userId.toString(),
					filename: file.originalname,
					documentId: document._id.toString(),
				});

				eventBus.publish('DOCUMENT_UPLOADED', {
					orgId: orgId.toString(),
					documentId: document._id.toString(),
					groupId: groupId.toString(),
					uploadedBy: userId.toString(),
					uploaderName: document.uploadedBy?.name || 'A group member',
					filename: file.originalname,
				});

				createdDocs.push(document);

				try {
					documentProcessor.enqueueDocument(document._id, orgId);
				} catch (queueErr) {
					logger.error('Failed to enqueue document for knowledge processing', {
						documentId: document._id.toString(),
						error: queueErr?.message || queueErr,
					});
				}
			} catch (uploadErr) {
				logger.error('Document upload failed', {
					groupId: groupId.toString(),
					userId: userId.toString(),
					filename: file.originalname,
					error: uploadErr?.message || uploadErr,
				});
				throw uploadErr;
			}
		}

		const dtos = createdDocs.map((document) => toDocumentDto(document));
		const io = getIO();
		if (io) {
			dtos.forEach((doc) => {
				io.to(`group:${groupId}`).emit(SOCKET_EVENTS.DOCUMENT_CREATED, { document: doc });
			});
		}
		return dtos;
	}

	async function listDocuments({ orgId, userId, groupId }) {
		await ensureGroupAccess({ orgId, userId, groupId });
		const documents = await Document.find({ orgId, group: groupId })
			.populate(fromParent('uploadedBy', 'name username avatar'))
			.sort({ uploadedAt: -1 })
			.lean();
		return documents.map((document) => toDocumentDto(document));
	}

	async function getDocument({ orgId, userId, documentId }) {
		const document = await findOrgDocument(orgId, documentId);
		await ensureGroupAccess({ orgId, userId, groupId: document.group });
		await document.populate(fromParent('uploadedBy', 'name username avatar'));
		return toDocumentDto(document);
	}

	// Members only; anyone else (other company or same company non-member) gets 404.
	async function getDownloadUrl({ orgId, userId, groupId, documentId }) {
		await requireOrgGroup(orgId, groupId);
		const isMember = await GroupMember.exists({ orgId, group: groupId, user: userId, banned: false });
		const document = isMember && mongoose.isValidObjectId(documentId)
			? await Document.findOne({ _id: documentId, orgId, group: groupId }).lean()
			: null;
		if (!document) throw new NotFoundError('Document');
		return { url: signedUrlFor(provider, document.storage, DOWNLOAD_URL_TTL_SECONDS) };
	}

	async function deleteDocument({ orgId, userId, orgRole, documentId, ip }) {
		const document = await findOrgDocument(orgId, documentId);

		// Company admins may delete any document in their company without being a group member.
		let canDelete = isOrgAdmin(orgRole);
		if (canDelete) {
			await requireOrgGroup(orgId, document.group);
		} else {
			const { membership } = await ensureGroupAccess({ orgId, userId, groupId: document.group });
			const isUploader = getId(document.uploadedBy) === getId(userId);
			canDelete = isUploader || [GROUP_ROLES.OWNER, GROUP_ROLES.ADMIN].includes(membership.role);
		}

		if (!canDelete) {
			throw new AuthorizationError('You do not have permission to delete this document');
		}

		const aiServiceUrl = (process.env.AI_SERVICE_URL || 'http://localhost:8000').replace(/\/+$/, '');
		const aiServiceToken = process.env.AI_SERVICE_TOKEN;
		if (!aiServiceToken) {
			throw new DependencyError('AI_SERVICE_TOKEN is not configured');
		}

		const vectorDeleteResponse = await fetch(`${aiServiceUrl}/delete-document`, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				'X-AI-Service-Token': aiServiceToken,
			},
			body: JSON.stringify({
				orgId: document.orgId.toString(),
				groupId: document.group.toString(),
				documentId: document._id.toString(),
			}),
			signal: AbortSignal.timeout(30000),
		});
		if (!vectorDeleteResponse.ok) {
			const details = await vectorDeleteResponse.text();
			throw new DependencyError(`Could not remove document vectors (${vectorDeleteResponse.status}): ${details}`);
		}

		if (document.storage?.key) {
			try {
				await provider.deleteFile(document.storage);
			} catch (error) {
				logger.error('Failed to delete document from storage provider', { error, documentId, key: document.storage.key });
			}
		}

		await Document.deleteOne({ _id: documentId, orgId });
		audit.record({ orgId, actorId: userId, action: 'document.deleted', targetType: 'document', targetId: documentId, meta: { name: document.name, groupId: document.group.toString() }, ip });
		const io = getIO();
		if (io && document.group) {
			io.to(`group:${document.group}`).emit(SOCKET_EVENTS.DOCUMENT_DELETED, {
				documentId: documentId.toString(),
				groupId: document.group.toString(),
			});
		}
		return { success: true };
	}

	async function reprocessDocument({ orgId, userId, documentId }) {
		const document = await findOrgDocument(orgId, documentId);

		const { membership } = await ensureGroupAccess({ orgId, userId, groupId: document.group });
		const isUploader = getId(document.uploadedBy) === getId(userId);
		const canReprocess = isUploader || [GROUP_ROLES.OWNER, GROUP_ROLES.ADMIN].includes(membership.role);
		if (!canReprocess) {
			throw new AuthorizationError('You do not have permission to reprocess this document');
		}

		if (document.processingStatus === DOCUMENT_PROCESSING_STATUS.READY && document.metadata?.vectorized) {
			return toDocumentDto(document);
		}

		document.processingStatus = DOCUMENT_PROCESSING_STATUS.QUEUED;
		document.metadata = {
			...(document.metadata || {}),
			processingError: null,
		};
		await document.save();

		documentProcessor.enqueueDocument(document._id, orgId);
		await document.populate(fromParent('uploadedBy', 'name username avatar'));
		return toDocumentDto(document);
	}

	return { deleteDocument, getDocument, getDownloadUrl, listDocuments, reprocessDocument, uploadDocument };
}

const documentService = createDocumentService();
export const { deleteDocument, getDocument, getDownloadUrl, listDocuments, reprocessDocument, uploadDocument } = documentService;
export default documentService;
