import { Router } from 'express';
import authenticate from '../middleware/auth.middleware.js';
import { validate } from '../middleware/validate.middleware.js';
import { confirm, dismiss, list, replace, withdraw } from '../controllers/decision.controller.js';
import { validateDecisionBody, validateDecisionParams, validateDecisionQuery, validateWithdrawBody } from '../validators/decision.validator.js';
import { validateGroupMessageParams, validateMessageReadParams } from '../validators/message.validator.js';

const router = Router();

/** GET /api/v1/groups/:groupId/decisions?status=active|past&page&limit — newest first. Every active member. */
router.get('/groups/:groupId/decisions', authenticate, validate({ params: validateGroupMessageParams, query: validateDecisionQuery }), list);

// The rest is for the group's owner and admins.
/** POST /api/v1/groups/:groupId/decisions { messageId, statement } — 201, or 200 with the decision this message already is. */
router.post('/groups/:groupId/decisions', authenticate, validate({ params: validateGroupMessageParams, body: validateDecisionBody }), confirm);

/** DELETE /api/v1/groups/:groupId/messages/:messageId/decision-offer — hides "Save this as a decision?" for every owner and admin. */
router.delete('/groups/:groupId/messages/:messageId/decision-offer', authenticate, validate({ params: validateMessageReadParams }), dismiss);

/** POST /api/v1/groups/:groupId/decisions/:decisionId/replace { messageId, statement } */
router.post('/groups/:groupId/decisions/:decisionId/replace', authenticate, validate({ params: validateDecisionParams, body: validateDecisionBody }), replace);

/** POST /api/v1/groups/:groupId/decisions/:decisionId/withdraw { reason? } */
router.post('/groups/:groupId/decisions/:decisionId/withdraw', authenticate, validate({ params: validateDecisionParams, body: validateWithdrawBody }), withdraw);

export default router;
