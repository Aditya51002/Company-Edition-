import { catchUp, getReadState } from '../services/catchUp.service.js';
import asyncHandler from '../utils/asyncHandler.js';
import { success } from '../utils/response.js';

const context = (req) => ({ orgId: req.auth.orgId, groupId: req.params.groupId, userId: req.user._id });

export const readState = asyncHandler(async (req, res) => {
	res.set('Cache-Control', 'no-store');
	return success(res, { message: 'Read state fetched successfully', data: await getReadState(context(req)) });
});

// Private: the response is the only place this goes to. Nothing is stored, announced or logged.
export const create = asyncHandler(async (req, res) => {
	res.set('Cache-Control', 'no-store');
	return success(res, { message: 'Catch-up ready', data: await catchUp({ ...req.body, ...context(req) }) });
});
