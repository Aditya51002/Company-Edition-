import { Router } from 'express';
import authenticate from '../middleware/auth.middleware.js';
import { requireOrgPermission } from '../middleware/orgRole.middleware.js';
import { integrationLimiter } from '../middleware/rateLimit.middleware.js';
import { validate } from '../middleware/validate.middleware.js';
import { changeGithubRepos, connectGithub, disconnectGithub, getGithub, testGithub } from '../controllers/integration.controller.js';
import { validateGithubConnection, validateGithubRepos } from '../validators/integration.validator.js';

const router = Router();
// Company owners and admins only.
const admin = [authenticate, requireOrgPermission('MANAGE_ORG_SETTINGS'), integrationLimiter];

/** GET /api/v1/org/integrations/github — the connection, its repos and which groups use them. Never the token. */
router.get('/org/integrations/github', ...admin, getGithub);

/** PUT /api/v1/org/integrations/github — connect, or replace the token and the repos. The token goes straight to the gateway. */
router.put('/org/integrations/github', ...admin, validate({ body: validateGithubConnection }), connectGithub);

/** PATCH /api/v1/org/integrations/github — change only the repos; the saved token stays. */
router.patch('/org/integrations/github', ...admin, validate({ body: validateGithubRepos }), changeGithubRepos);

/** POST /api/v1/org/integrations/github/test — one small read for each repo. */
router.post('/org/integrations/github/test', ...admin, testGithub);

/** DELETE /api/v1/org/integrations/github — disconnect; groups keep their setting, but lookups stop at once. */
router.delete('/org/integrations/github', ...admin, disconnectGithub);

export default router;
