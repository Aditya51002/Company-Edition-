import { Router } from 'express';
import authenticate from '../middleware/auth.middleware.js';
import { requireOrgPermission } from '../middleware/orgRole.middleware.js';
import { validate } from '../middleware/validate.middleware.js';
import {
	bulkCreateUsers,
	createUser,
	deactivateUser,
	deleteSearchData,
	getOrganization,
	getUser,
	listAuditLog,
	listUsers,
	reactivateUser,
	resetPassword,
	transferOwnership,
	updateOrganization,
	updateUser,
} from '../controllers/org.controller.js';
import {
	validateBulkUsers,
	validateCreateUser,
	validateIdParam,
	validateOrgUpdate,
	validatePageQuery,
	validateTransferOwnership,
	validateUpdateUser,
	validateUserListQuery,
} from '../validators/org.validator.js';

const router = Router();
const manageUsers = [authenticate, requireOrgPermission('MANAGE_USERS')];
const userParam = validate({ params: validateIdParam });

/** GET /api/v1/org — the caller's company (any member). */
router.get('/org', authenticate, getOrganization);

/** PATCH /api/v1/org — rename the company or change its settings. */
router.patch('/org', authenticate, requireOrgPermission('MANAGE_ORG_SETTINGS'), validate({ body: validateOrgUpdate }), updateOrganization);

/** DELETE /api/v1/org/search-data — everything the search index holds for the company. Only while AI is off. */
router.delete('/org/search-data', authenticate, requireOrgPermission('MANAGE_ORG_SETTINGS'), deleteSearchData);

/** GET /api/v1/org/users — paginated employee directory with filters. */
router.get('/org/users', ...manageUsers, validate({ query: validateUserListQuery }), listUsers);

/** POST /api/v1/org/users — create an employee; returns the temporary password once. */
router.post('/org/users', ...manageUsers, validate({ body: validateCreateUser }), createUser);

/** POST /api/v1/org/users/bulk — up to 500 rows; per-row results with one-time temporary passwords. */
router.post('/org/users/bulk', ...manageUsers, validate({ body: validateBulkUsers }), bulkCreateUsers);

/** GET /api/v1/org/users/:id */
router.get('/org/users/:id', ...manageUsers, userParam, getUser);

/** PATCH /api/v1/org/users/:id — rank rule applies; role changes end the user's sessions. */
router.patch('/org/users/:id', ...manageUsers, validate({ params: validateIdParam, body: validateUpdateUser }), updateUser);

/** POST /api/v1/org/users/:id/reset-password — new temporary password, returned once. */
router.post('/org/users/:id/reset-password', ...manageUsers, userParam, resetPassword);

/** POST /api/v1/org/users/:id/deactivate — ends sessions and hands owned groups on. */
router.post('/org/users/:id/deactivate', ...manageUsers, userParam, deactivateUser);

/** POST /api/v1/org/users/:id/reactivate */
router.post('/org/users/:id/reactivate', ...manageUsers, userParam, reactivateUser);

/** POST /api/v1/org/transfer-ownership — owner only. */
router.post('/org/transfer-ownership', authenticate, requireOrgPermission('TRANSFER_OWNERSHIP'), validate({ body: validateTransferOwnership }), transferOwnership);

/** GET /api/v1/org/audit-log — newest first. */
router.get('/org/audit-log', authenticate, requireOrgPermission('VIEW_AUDIT_LOG'), validate({ query: validatePageQuery }), listAuditLog);

export default router;
