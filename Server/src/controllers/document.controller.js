import asyncHandler from '../utils/asyncHandler.js';
import { created, success } from '../utils/response.js';
import { uploadDocument, listDocuments, getDocument, getDownloadUrl, reprocessDocument, deleteDocument } from '../services/document.service.js';
import { validateUploadRequest } from '../validators/document.validator.js';

const create = asyncHandler(async (req, res) => {
	const files = validateUploadRequest(req);
	const documents = await uploadDocument({ orgId: req.auth.orgId, userId: req.user._id, groupId: req.params.groupId, files });
	return created(res, { message: 'Documents uploaded successfully', data: { documents } });
});

const list = asyncHandler(async (req, res) => {
	const documents = await listDocuments({ orgId: req.auth.orgId, userId: req.user._id, groupId: req.params.groupId });
	return success(res, { message: 'Documents fetched successfully', data: { documents } });
});

const getById = asyncHandler(async (req, res) => {
	const document = await getDocument({ orgId: req.auth.orgId, userId: req.user._id, documentId: req.params.documentId });
	return success(res, { message: 'Document fetched successfully', data: { document } });
});

const reprocess = asyncHandler(async (req, res) => {
	const document = await reprocessDocument({ orgId: req.auth.orgId, userId: req.user._id, documentId: req.params.documentId });
	return success(res, { message: 'Document queued for reprocessing', data: { document } });
});

const remove = asyncHandler(async (req, res) => {
	await deleteDocument({ orgId: req.auth.orgId, userId: req.user._id, orgRole: req.auth.orgRole, documentId: req.params.documentId, ip: req.ip });
	return success(res, { message: 'Document deleted successfully', data: {} });
});

const download = asyncHandler(async (req, res) => {
	const result = await getDownloadUrl({ orgId: req.auth.orgId, userId: req.user._id, groupId: req.params.groupId, documentId: req.params.documentId });
	return success(res, { message: 'Download URL created', data: result });
});

export { create, download, getById, list, remove, reprocess };
