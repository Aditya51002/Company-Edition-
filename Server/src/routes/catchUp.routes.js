import { Router } from 'express';
import authenticate from '../middleware/auth.middleware.js';
import { validate } from '../middleware/validate.middleware.js';
import { create, readState } from '../controllers/catchUp.controller.js';
import { validateCatchUpBody } from '../validators/catchUp.validator.js';
import { validateGroupMessageParams } from '../validators/message.validator.js';

const router = Router();

/** GET /api/v1/groups/:groupId/read-state — { lastReadMessageId, unreadCount }. Ask before loading the messages: showing them moves it. */
router.get('/groups/:groupId/read-state', authenticate, validate({ params: validateGroupMessageParams }), readState);

/** POST /api/v1/groups/:groupId/catch-up { after: messageId } or { period: '24h' | '7d' | 'all' }, timeZone? — only for the person who asks. */
router.post('/groups/:groupId/catch-up', authenticate, validate({ params: validateGroupMessageParams, body: validateCatchUpBody }), create);

export default router;
