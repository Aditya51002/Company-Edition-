import { Router } from 'express';
import authenticate from '../middleware/auth.middleware.js';
import { validate } from '../middleware/validate.middleware.js';
import { askAi } from '../controllers/ai.controller.js';
import { validateAiAskBody } from '../validators/ai.validator.js';

const router = Router();

/**
 * POST /api/v1/ai/ask
 * Execute AI RAG query for a group with authenticated user context
 */
router.post(
	'/ai/ask',
	authenticate,
	validate({ body: validateAiAskBody }),
	askAi
);

export default router;