import { Router } from 'express';
import authenticate from '../middleware/auth.middleware.js';
import { requireOrgPermission } from '../middleware/orgRole.middleware.js';
import { validate } from '../middleware/validate.middleware.js';
import { addMembers, archive, create, list, listMembers, removeMembers, rename, setManagers } from '../controllers/department.controller.js';
import { validateDepartmentName, validateUserIds } from '../validators/department.validator.js';
import { validateIdParam } from '../validators/org.validator.js';

const router = Router();
const manageDepartments = [authenticate, requireOrgPermission('MANAGE_DEPARTMENTS')];
const idParam = { params: validateIdParam };

/** GET /api/v1/org/departments — any member; includes memberCount and managers. */
router.get('/org/departments', authenticate, list);

/** POST /api/v1/org/departments — also creates the department's default "#name" group. */
router.post('/org/departments', ...manageDepartments, validate({ body: validateDepartmentName }), create);

/** PATCH /api/v1/org/departments/:id — rename (renames the default group too). */
router.patch('/org/departments/:id', ...manageDepartments, validate({ ...idParam, body: validateDepartmentName }), rename);

/** DELETE /api/v1/org/departments/:id — archive (archives the default group too). */
router.delete('/org/departments/:id', ...manageDepartments, validate(idParam), archive);

/** GET /api/v1/org/departments/:id/members — department members, its managers, company admins. */
router.get('/org/departments/:id/members', authenticate, validate(idParam), listMembers);

/** POST / DELETE /api/v1/org/departments/:id/members — company admins or this department's managers. */
router.post('/org/departments/:id/members', authenticate, validate({ ...idParam, body: validateUserIds }), addMembers);
router.delete('/org/departments/:id/members', authenticate, validate({ ...idParam, body: validateUserIds }), removeMembers);

/** PUT /api/v1/org/departments/:id/managers — company admins; managers must be members. */
router.put('/org/departments/:id/managers', ...manageDepartments, validate({ ...idParam, body: validateUserIds }), setManagers);

export default router;
