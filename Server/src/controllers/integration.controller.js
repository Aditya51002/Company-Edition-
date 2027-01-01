import integrationService from '../services/integration.service.js';
import asyncHandler from '../utils/asyncHandler.js';
import { success } from '../utils/response.js';

// The company comes from the login, never from the request.
const context = (req) => ({ orgId: req.auth.orgId, actor: req.user, ip: req.ip });

const getGithub = asyncHandler(async (req, res) => success(res, { message: 'GitHub connection fetched', data: await integrationService.getGithub(context(req)) }));

const connectGithub = asyncHandler(async (req, res) => {
	const connection = await integrationService.connectGithub({ ...req.body, ...context(req) });
	return success(res, { message: 'GitHub is connected', data: { connection } });
});

const changeGithubRepos = asyncHandler(async (req, res) => {
	const connection = await integrationService.changeGithubRepos({ ...req.body, ...context(req) });
	return success(res, { message: 'Repos changed', data: { connection } });
});

const testGithub = asyncHandler(async (req, res) => success(res, { message: 'Connection tested', data: { results: await integrationService.testGithub(context(req)) } }));

const disconnectGithub = asyncHandler(async (req, res) => {
	const connection = await integrationService.disconnectGithub(context(req));
	return success(res, { message: 'GitHub is disconnected', data: { connection } });
});

export { changeGithubRepos, connectGithub, disconnectGithub, getGithub, testGithub };
