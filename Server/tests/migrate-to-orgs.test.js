import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { startTestEnv, stopTestEnv } from './helpers/testEnv.js';
import { migrate } from '../scripts/migrate-to-orgs.js';

let db;
const quiet = () => {};

before(async () => {
	await startTestEnv();
	db = mongoose.connection.db;
	await db.dropDatabase(); // a legacy database has none of the new indexes
	const oldest = new mongoose.Types.ObjectId();
	await db.collection('users').insertMany([
		{ _id: oldest, username: 'Alice', email: 'alice@x.test', status: 'online', createdAt: new Date(1) },
		{ username: 'bob smith', email: 'bob@x.test', createdAt: new Date(2) },
	]);
	const groupId = new mongoose.Types.ObjectId();
	await db.collection('groups').insertOne({ _id: groupId, name: 'g', visibility: 'public', owner: oldest, createdBy: oldest, archived: false });
	await db.collection('documents').insertOne({ group: groupId, name: 'd' });
	await db.collection('messages').insertOne({ group: groupId, message: 'm' });
});

after(stopTestEnv);

test('dry run writes nothing', async () => {
	const summary = await migrate({ dryRun: true, env: {}, log: quiet });
	assert.equal(summary.users, 2);
	assert.equal(await db.collection('organizations').countDocuments(), 0);
	assert.equal(await db.collection('users').countDocuments({ orgId: { $exists: true } }), 0);
});

test('migrates into one default company and is idempotent', async () => {
	const first = await migrate({ env: {}, log: quiet });
	const org = await db.collection('organizations').findOne({ slug: 'default' });
	assert.ok(org);
	const alice = await db.collection('users').findOne({ username: 'Alice' });
	assert.equal(alice.loginId, 'alice');
	assert.equal(alice.orgRole, 'org_owner');
	assert.equal(alice.presence, 'online');
	assert.equal(alice.status, undefined);
	assert.equal((await db.collection('users').findOne({ username: 'bob smith' })).loginId, 'bob-smith');
	assert.equal((await db.collection('groups').findOne({ name: 'g' })).visibility, 'org');
	for (const name of ['documents', 'messages']) {
		assert.equal(await db.collection(name).countDocuments({ orgId: org._id }), 1, name);
	}
	assert.equal(await db.collection('groups').countDocuments({ orgId: org._id }), 2); // legacy group + #General
	assert.deepEqual(Object.values(first.mapping), [org._id.toString()]);

	const general = await db.collection('departments').findOne({ orgId: org._id, slug: 'general' });
	assert.ok(general);
	const generalGroup = await db.collection('groups').findOne({ _id: general.defaultGroupId });
	assert.equal(generalGroup.visibility, 'org');
	assert.equal(generalGroup.name, '#General');
	assert.equal(await db.collection('users').countDocuments({ departmentIds: general._id }), 2);
	assert.equal(await db.collection('groupmembers').countDocuments({ group: general.defaultGroupId }), 2);

	const second = await migrate({ env: {}, log: quiet });
	assert.equal(second.created, false);
	assert.equal(second.users, 0);
	assert.equal(await db.collection('organizations').countDocuments(), 1);
	assert.equal(await db.collection('departments').countDocuments(), 1);
	assert.equal(await db.collection('groupmembers').countDocuments(), 2);
});
