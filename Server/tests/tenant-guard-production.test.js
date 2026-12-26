// The company guard, checked in a real production-mode process against a real database. A guard that
// stops firing (a library upgrade, a changed hook signature) shows up here as a query that ran.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import constants from 'mongoose/lib/constants.js';
import { GUARDED_OPS } from '../src/models/plugins/requireOrgFilter.js';
import { startTestEnv, stopTestEnv } from './helpers/testEnv.js';

const SERVER = fileURLToPath(new URL('..', import.meta.url));

before(startTestEnv);
after(stopTestEnv);

// Runs inside the child. Each entry is [name, query]; the result is what happened to it.
const CHILD = `
const { default: mongoose } = await import('mongoose');
const { default: User } = await import('./src/models/User.js');
await mongoose.connect(process.env.GUARD_DB, { autoIndex: false });
const orgId = new mongoose.Types.ObjectId();
await mongoose.connection.db.collection('users').insertOne({ orgId, loginId: 'kept', name: 'Kept', tokenVersion: 0 });
const run = async (entries) => {
	const out = {};
	for (const [name, query] of entries) out[name] = await query().then(() => 'ran', (error) => error.message);
	return out;
};
const set = { $set: { name: 'Changed' } };
const unscoped = await run([
	['find', () => User.find({})],
	['findOne', () => User.findOne({ loginId: 'kept' })],
	['findById', () => User.findById(orgId)],
	['exists', () => User.exists({ loginId: 'kept' })],
	['countDocuments', () => User.countDocuments({})],
	['estimatedDocumentCount', () => User.estimatedDocumentCount()],
	['distinct', () => User.distinct('loginId')],
	['updateOne', () => User.updateOne({ loginId: 'kept' }, set)],
	['updateMany', () => User.updateMany({}, set)],
	['replaceOne', () => User.replaceOne({ loginId: 'kept' }, { loginId: 'kept', name: 'Changed' })],
	['findOneAndUpdate', () => User.findOneAndUpdate({ loginId: 'kept' }, set)],
	['findOneAndReplace', () => User.findOneAndReplace({ loginId: 'kept' }, { loginId: 'kept', name: 'Changed' })],
	['findOneAndDelete', () => User.findOneAndDelete({ loginId: 'kept' })],
	['deleteOne', () => User.deleteOne({ loginId: 'kept' })],
	['deleteMany', () => User.deleteMany({})],
	['aggregate', () => User.aggregate([{ $count: 'n' }])],
	['bulkWrite updateMany', () => User.bulkWrite([{ updateMany: { filter: {}, update: set } }])],
	['bulkWrite deleteMany', () => User.bulkWrite([{ deleteMany: { filter: {} } }])],
	['bulkWrite insertOne', () => User.bulkWrite([{ insertOne: { document: { loginId: 'planted' } } }])],
	['bulkWrite second op', () => User.bulkWrite([{ deleteOne: { filter: { orgId, loginId: 'nobody' } } }, { deleteMany: { filter: {} } }])],
]);
const rows = await mongoose.connection.db.collection('users').find({}, { projection: { _id: 0, name: 1 } }).toArray();
const scoped = await run([
	['find', () => User.find({ orgId })],
	['distinct', () => User.distinct('loginId', { orgId })],
	['aggregate', () => User.aggregate([{ $match: { orgId } }, { $count: 'n' }])],
	['updateOne', () => User.updateOne({ orgId, loginId: 'kept' }, set)],
	['bulkWrite', () => User.bulkWrite([{ updateOne: { filter: { orgId, loginId: 'kept' }, update: set } }])],
	['deleteOne', () => User.deleteOne({ orgId, loginId: 'kept' })],
]);
console.log(JSON.stringify({ unscoped, rows, scoped }));
await mongoose.disconnect();
`;

test('in production, every query without a company is refused and changes nothing', () => {
	const run = spawnSync(process.execPath, ['--input-type=module', '-e', CHILD], {
		cwd: SERVER, encoding: 'utf8', timeout: 30_000,
		env: { ...process.env, NODE_ENV: 'production', GUARD_DB: mongoose.connection.client.s.url },
	});
	assert.equal(run.status, 0, run.stderr);
	const { unscoped, rows, scoped } = JSON.parse(run.stdout.trim().split('\n').at(-1));
	for (const [name, result] of Object.entries(unscoped)) assert.match(result, /without orgId/, name);
	assert.equal(Object.keys(unscoped).length, 20);
	assert.deepEqual(rows, [{ name: 'Kept' }]);
	for (const [name, result] of Object.entries(scoped)) assert.equal(result, 'ran', name);
});

test('the guard covers every query operation Mongoose can hook', () => {
	const hookable = constants.queryMiddlewareFunctions.filter((name) => name !== 'validate');
	assert.deepEqual(hookable.filter((name) => !GUARDED_OPS.includes(name)), []);
});
