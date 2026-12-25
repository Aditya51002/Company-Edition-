import { Router } from 'express';
import authenticate from '../middleware/auth.middleware.js';
import { uploadDocuments } from '../middleware/multer.middleware.js';
import { uploadLimiter } from '../middleware/rateLimit.middleware.js';
import { validate } from '../middleware/validate.middleware.js';
import asyncHandler from '../utils/asyncHandler.js';
import GroupMember from '../models/GroupMember.js';
import { requireOrgGroup } from '../services/orgScope.service.js';
import { NotFoundError } from '../utils/AppError.js';
import { create, download, getById, list, remove, reprocess } from '../controllers/document.controller.js';
import { validateDocumentParams, validateDocumentPayload } from '../validators/document.validator.js';

const router = Router();

// Runs before multer so non-members are rejected before the server buffers up to 50 MB.
const requireUploadMembership = asyncHandler(async (req, res, next) => {
	await requireOrgGroup(req.auth.orgId, req.params.groupId);
	const member = await GroupMember.exists({ orgId: req.auth.orgId, group: req.params.groupId, user: req.user._id, banned: false });
	if (!member) throw new NotFoundError('Group');
	next();
});

/**
 * POST /api/v1/groups/:groupId/documents
 * Upload one or more documents to a group.
 */
router.post('/groups/:groupId/documents', authenticate, requireUploadMembership, uploadLimiter, uploadDocuments, validate({ params: validateDocumentParams }), create);

/**
 * GET /api/v1/groups/:groupId/documents
 * List documents belonging to a group.
 */
router.get('/groups/:groupId/documents', authenticate, validate({ params: validateDocumentParams, query: validateDocumentPayload }), list);

/**
 * GET /api/v1/groups/:groupId/documents/:documentId/download
 * Short-lived (300 s) signed URL for a group member.
 */
router.get('/groups/:groupId/documents/:documentId/download', authenticate, validate({ params: validateDocumentParams }), download);

/**
 * GET /api/v1/documents/:documentId
 * Fetch a single document by id.
 */
router.get('/documents/:documentId', authenticate, validate({ params: validateDocumentParams }), getById);

/**
 * POST /api/v1/documents/:documentId/reprocess
 * Re-enqueue a failed or unindexed document for AI ingestion.
 */
router.post('/documents/:documentId/reprocess', authenticate, uploadLimiter, validate({ params: validateDocumentParams }), reprocess);

/**
 * DELETE /api/v1/documents/:documentId
 * Delete a document from storage and metadata.
 */
router.delete('/documents/:documentId', authenticate, validate({ params: validateDocumentParams }), remove);

export default router;