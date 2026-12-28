import { confirmDecision, dismissOffer, listDecisions, replaceDecision, withdrawDecision } from '../services/decision.service.js';
import asyncHandler from '../utils/asyncHandler.js';
import { created, noContent, paginated, success } from '../utils/response.js';

const context = (req) => ({ ...req.body, ...req.params, orgId: req.auth.orgId, actor: req.user, ip: req.ip });

export const list = asyncHandler(async (req, res) => {
	const result = await listDecisions({ ...req.query, orgId: req.auth.orgId, groupId: req.params.groupId, userId: req.user._id });
	return paginated(res, { message: 'Decisions fetched successfully', ...result, key: 'decisions' });
});

export const confirm = asyncHandler(async (req, res) => {
	const { decision, isNew } = await confirmDecision(context(req));
	return isNew
		? created(res, { message: 'Decision saved', data: { decision } })
		: success(res, { message: 'This message is already a decision', data: { decision } });
});

export const dismiss = asyncHandler(async (req, res) => {
	await dismissOffer(context(req));
	return noContent(res);
});

export const replace = asyncHandler(async (req, res) => created(res, { message: 'Decision replaced', data: await replaceDecision(context(req)) }));

export const withdraw = asyncHandler(async (req, res) => success(res, { message: 'Decision withdrawn', data: { decision: await withdrawDecision(context(req)) } }));
