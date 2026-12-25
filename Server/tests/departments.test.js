import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { startTestEnv, stopTestEnv } from './helpers/testEnv.js';
import Group from '../src/models/Group.js';
import GroupMember from '../src/models/GroupMember.js';
import User from '../src/models/User.js';

const SLUG = 'depts';
const auth = (token) => ({ Authorization: `Bearer ${token}` });

let app;
const people = {};
const departments = {};

async function provision(loginId) {
	const res = await request(app).post('/api/v1/org/users').set(auth(people.owner.token)).send({ name: loginId, loginId });
	assert.equal(res.status, 201, JSON.stringify(res.body));
	const login = await request(app).post('/api/v1/auth/login').send({ orgSlug: SLUG, loginId, password: res.body.data.temporaryPassword });
	const changed = await request(app)
		.post('/api/v1/auth/change-password')
		.set(auth(login.body.data.token))
		.send({ currentPassword: res.body.data.temporaryPassword, newPassword: `${loginId}-final-pass` });
	return { id: res.body.data.user.id, token: changed.body.data.token };
}

const orgId = () => people.owner.orgId;
const isGroupMember = (groupId, userId) => GroupMember.exists({ orgId: orgId(), group: groupId, user: userId });
const roleOf = async (userId) => (await User.findOne({ _id: userId, orgId: orgId() })).orgRole;

before(async () => {
	app = await startTestEnv();
	const signup = await request(app).post('/api/v1/auth/signup-company').send({
		companyName: 'Depts Inc', slug: SLUG, ownerName: 'Owner', loginId: 'owner', password: 'owner-password-1',
	});
	people.owner = { id: signup.body.data.user.id, token: signup.body.data.token, orgId: signup.body.data.organization.id };
	for (const name of ['bob', 'carol', 'dave']) people[name] = await provision(name);
});

after(stopTestEnv);

test('sign-up creates "General" with a company-wide #General group; new employees join it', async () => {
	const res = await request(app).get('/api/v1/org/departments').set(auth(people.bob.token));
	assert.equal(res.status, 200);
	const [general] = res.body.data.departments;
	assert.equal(general.name, 'General');
	assert.equal(general.memberCount, 4);
	const group = await Group.findOne({ _id: general.defaultGroupId, orgId: orgId() });
	assert.equal(group.name, '#General');
	assert.equal(group.visibility, 'org');
	assert.ok(await isGroupMember(general.defaultGroupId, people.bob.id));
	departments.general = general;
});

describe('department lifecycle', () => {
	test('creating a department creates its default group', async () => {
		for (const name of ['Engineering', 'Sales']) {
			const res = await request(app).post('/api/v1/org/departments').set(auth(people.owner.token)).send({ name });
			assert.equal(res.status, 201, JSON.stringify(res.body));
			departments[name] = res.body.data.department;
			const group = await Group.findOne({ _id: res.body.data.department.defaultGroupId, orgId: orgId() });
			assert.equal(group.name, `#${name}`);
			assert.equal(group.visibility, 'department');
			assert.equal(group.departmentId.toString(), res.body.data.department.id);
		}
		const duplicate = await request(app).post('/api/v1/org/departments').set(auth(people.owner.token)).send({ name: 'engineering' });
		assert.equal(duplicate.status, 409);
		assert.equal((await request(app).post('/api/v1/org/departments').set(auth(people.bob.token)).send({ name: 'Nope' })).status, 403);
	});

	test('adding members auto-joins the default group; removing them leaves it', async () => {
		const eng = departments.Engineering;
		const add = await request(app).post(`/api/v1/org/departments/${eng.id}/members`).set(auth(people.owner.token)).send({ userIds: [people.bob.id, people.carol.id, people.dave.id] });
		assert.equal(add.status, 200, JSON.stringify(add.body));
		assert.ok(await isGroupMember(eng.defaultGroupId, people.bob.id));
		assert.ok(await isGroupMember(eng.defaultGroupId, people.dave.id));

		const remove = await request(app).delete(`/api/v1/org/departments/${eng.id}/members`).set(auth(people.owner.token)).send({ userIds: [people.dave.id] });
		assert.equal(remove.status, 200);
		assert.equal(await isGroupMember(eng.defaultGroupId, people.dave.id), null);
		assert.equal((await User.findOne({ _id: people.dave.id, orgId: orgId() })).departmentIds.some((id) => id.toString() === eng.id), false);

		await request(app).post(`/api/v1/org/departments/${departments.Sales.id}/members`).set(auth(people.owner.token)).send({ userIds: [people.dave.id] });
	});

	test('managers must be members, become dept_manager, and revert when they stop managing', async () => {
		const eng = departments.Engineering;
		const outsider = await request(app).put(`/api/v1/org/departments/${eng.id}/managers`).set(auth(people.owner.token)).send({ userIds: [people.dave.id] });
		assert.equal(outsider.status, 400);

		const set = await request(app).put(`/api/v1/org/departments/${eng.id}/managers`).set(auth(people.owner.token)).send({ userIds: [people.carol.id] });
		assert.equal(set.status, 200);
		assert.equal(await roleOf(people.carol.id), 'dept_manager');
		assert.equal((await request(app).get('/api/v1/auth/me').set(auth(people.carol.token))).body.data.user.orgRole, 'dept_manager');

		const managers = await request(app).put(`/api/v1/org/departments/${eng.id}/managers`).set(auth(people.carol.token)).send({ userIds: [] });
		assert.equal(managers.status, 403, 'only company admins set managers');
	});

	test('department member listing and member changes are limited to members, managers and admins', async () => {
		const sales = departments.Sales;
		assert.equal((await request(app).get(`/api/v1/org/departments/${sales.id}/members`).set(auth(people.bob.token))).status, 403);
		assert.equal((await request(app).get(`/api/v1/org/departments/${sales.id}/members`).set(auth(people.dave.token))).status, 200);
		// Carol manages Engineering, not Sales.
		assert.equal((await request(app).post(`/api/v1/org/departments/${sales.id}/members`).set(auth(people.carol.token)).send({ userIds: [people.bob.id] })).status, 403);
		const own = await request(app).delete(`/api/v1/org/departments/${departments.Engineering.id}/members`).set(auth(people.carol.token)).send({ userIds: [] });
		assert.equal(own.status, 200);
	});
});

describe('department groups', () => {
	const create = (token, body) => request(app).post('/api/v1/groups').set(auth(token)).send(body);

	test('a dept_manager cannot create a group for a department they do not manage', async () => {
		assert.equal((await create(people.carol.token, { name: 'Sales stuff', visibility: 'department', departmentId: departments.Sales.id })).status, 403);
		const sprint = await create(people.carol.token, { name: 'Sprint planning', visibility: 'department', departmentId: departments.Engineering.id });
		assert.equal(sprint.status, 201, JSON.stringify(sprint.body));
		departments.sprintGroupId = sprint.body.data.group.id;
		// Employees may create department groups only for departments they belong to.
		assert.equal((await create(people.bob.token, { name: 'Bob in Sales', visibility: 'department', departmentId: departments.Sales.id })).status, 403);
	});

	test('employees discover and join their department groups, not other departments’ or private ones', async () => {
		const bobBrowse = await request(app).get('/api/v1/groups/browse').set(auth(people.bob.token));
		assert.ok(bobBrowse.body.data.groups.some((g) => g.id === departments.sprintGroupId));
		const daveBrowse = await request(app).get('/api/v1/groups/browse').set(auth(people.dave.token));
		assert.equal(daveBrowse.body.data.groups.some((g) => g.id === departments.sprintGroupId), false);

		assert.equal((await request(app).post(`/api/v1/groups/${departments.sprintGroupId}/join`).set(auth(people.dave.token))).status, 403);
		assert.equal((await request(app).post(`/api/v1/groups/${departments.sprintGroupId}/join`).set(auth(people.bob.token))).status, 201);

		const priv = await create(people.carol.token, { name: 'Carol private', visibility: 'private' });
		for (const name of ['bob', 'dave', 'owner']) {
			assert.equal((await request(app).post(`/api/v1/groups/${priv.body.data.group.id}/join`).set(auth(people[name].token))).status, 403, name);
		}
	});
});

describe('editing and archiving', () => {
	test('editing an employee’s departments keeps default-group membership in step', async () => {
		const res = await request(app)
			.patch(`/api/v1/org/users/${people.dave.id}`)
			.set(auth(people.owner.token))
			.send({ departmentIds: [departments.general.id, departments.Engineering.id] });
		assert.equal(res.status, 200, JSON.stringify(res.body));
		assert.ok(await isGroupMember(departments.Engineering.defaultGroupId, people.dave.id));
		assert.equal(await isGroupMember(departments.Sales.defaultGroupId, people.dave.id), null);

		const bad = await request(app).patch(`/api/v1/org/users/${people.dave.id}`).set(auth(people.owner.token)).send({ departmentIds: [people.bob.id] });
		assert.equal(bad.status, 400);
	});

	test('rename renames the default group; archive archives it and reverts managers', async () => {
		const eng = departments.Engineering;
		const renamed = await request(app).patch(`/api/v1/org/departments/${eng.id}`).set(auth(people.owner.token)).send({ name: 'Platform' });
		assert.equal(renamed.status, 200);
		assert.equal((await Group.findOne({ _id: eng.defaultGroupId, orgId: orgId() })).name, '#Platform');

		assert.equal((await request(app).delete(`/api/v1/org/departments/${eng.id}`).set(auth(people.owner.token))).status, 200);
		assert.equal((await Group.findOne({ _id: eng.defaultGroupId, orgId: orgId() })).archived, true);
		assert.equal(await roleOf(people.carol.id), 'employee');
		const list = await request(app).get('/api/v1/org/departments').set(auth(people.bob.token));
		assert.equal(list.body.data.departments.some((d) => d.id === eng.id), false);
	});
});
