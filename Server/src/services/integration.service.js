import Group from '../models/Group.js';
import { appSettings } from '../config/apps.js';
import audit from './audit.service.js';
import * as gateway from './gateway.service.js';
import groupService, { isDiscoverableBy } from './group.service.js';

const sameRepos = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

// Which groups use which repo. A private group the admin cannot already see is only counted.
async function groupsByRepo(orgId, actor) {
	const [groups, mine] = await Promise.all([
		Group.find({ orgId, archived: false, githubRepo: { $ne: null } }).select('name githubRepo visibility departmentId').sort({ name: 1 }).lean(),
		groupService.listMyGroupIds(orgId, actor._id),
	]);
	const joined = new Set(mine);
	const byRepo = new Map();
	for (const group of groups) {
		const repo = group.githubRepo.toLowerCase();
		const use = byRepo.get(repo) || { repo, groups: [], hiddenGroups: 0 };
		byRepo.set(repo, use);
		const id = group._id.toString();
		if (joined.has(id) || isDiscoverableBy(group, actor)) use.groups.push({ id, name: group.name });
		else use.hiddenGroups += 1;
	}
	return [...byRepo.values()];
}

async function getGithub({ orgId, actor }) {
	if (!appSettings()) return { available: false };
	const [connection, usage] = await Promise.all([gateway.connectionStatus(orgId), groupsByRepo(orgId, actor)]);
	return { available: true, connection, usage };
}

// Runs a change and records it. If no clear answer came, the change may have been made, so that is recorded too.
async function recorded({ orgId, actor, ip, action, repos }, run) {
	const write = (meta) => audit.record({ orgId, actorId: actor._id, action: `integration.github_${action}`, targetType: 'integration', targetId: 'github', meta, ip });
	try {
		const result = await run();
		const { connection, previous, removed } = result;
		if (action === 'connected') write({ repos: connection.repos, previous });
		else if (action === 'disconnected') { if (removed) write({ repos: previous }); }
		else if (!sameRepos(connection.repos, previous)) write({ repos: connection.repos, previous });
		return connection;
	} catch (error) {
		if (error.unclear) write({ ...(repos && { repos }), confirmed: false });
		throw error;
	}
}

const connectGithub = ({ token, repos, version, ...who }) => recorded({ ...who, action: 'connected', repos }, () => gateway.connect(who.orgId, { token, repos, version }));
const changeGithubRepos = ({ repos, version, ...who }) => recorded({ ...who, action: 'repos_changed', repos }, () => gateway.changeRepos(who.orgId, { repos, version }));
const disconnectGithub = (who) => recorded({ ...who, action: 'disconnected' }, () => gateway.disconnect(who.orgId));
const testGithub = ({ orgId }) => gateway.testConnection(orgId);

export default { changeGithubRepos, connectGithub, disconnectGithub, getGithub, testGithub };
