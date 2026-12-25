// Shared harness for API tests: in-memory replica set (transactions work) + stubbed ai-service.
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET ||= 'test-jwt-secret';
process.env.AI_SERVICE_TOKEN ||= 'test-ai-token';
process.env.AI_SERVICE_URL ||= 'http://ai-service.test';

let replSet;
const realFetch = globalThis.fetch;
export const aiCalls = [];

export async function startTestEnv() {
	replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
	await mongoose.connect(replSet.getUri());
	// The ai-service and ImageKit are never reached for real in tests.
	globalThis.fetch = async (url, init = {}) => {
		const target = String(url);
		if (!target.startsWith(process.env.AI_SERVICE_URL)) return realFetch(url, init);
		const body = init.body ? JSON.parse(init.body) : {};
		aiCalls.push({ path: target.slice(process.env.AI_SERVICE_URL.length), body });
		const payload = target.endsWith('/ask') ? { answer: 'stubbed answer', sources: [] } : { chunkCount: 0, vectorIds: [] };
		return new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } });
	};
	const { default: app } = await import('../../src/app.js');
	await mongoose.connection.syncIndexes();
	return app;
}

export async function stopTestEnv() {
	globalThis.fetch = realFetch;
	await mongoose.disconnect();
	await replSet?.stop();
}
