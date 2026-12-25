import aiOrchestrator from '../services/rag/aiOrchestrator.service.js';
import asyncHandler from '../utils/asyncHandler.js';
import { validateAiAskBody } from '../validators/ai.validator.js';
import { success } from '../utils/response.js';

export const askAi = asyncHandler(async (req, res) => {
	const { groupId, question, stream, requestId } = validateAiAskBody(req.body);
	const result = await aiOrchestrator.ask({
		orgId: req.auth.orgId,
		groupId,
		question: question.trim(),
		userId: req.user?._id,
		stream: Boolean(stream),
		requestId,
	});

	return success(res, {
		message: 'AI query processed successfully',
		data: {
			message: result.message,
			answer: result.answer,
			confidence: result.confidence,
			sources: result.sources,
			aiMetadata: result.aiMetadata,
		},
	});
});
