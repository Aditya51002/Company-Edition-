import crypto from 'node:crypto';
import PromptTemplate from '../../models/PromptTemplate.js';
import defaultLogger from '../../utils/logger.js';
import { startAiWork } from '../aiSwitch.service.js';

const AI_SERVICE_URL = (process.env.AI_SERVICE_URL || 'http://localhost:8000').replace(/\/+$/, '');

export function computeFingerprint(aiConfig = {}) {
	const normalized = {
		workspaceDomain: (aiConfig.workspaceDomain || 'general').trim().toLowerCase(),
		persona: (aiConfig.persona || 'mentor').trim().toLowerCase(),
		responseStyle: (aiConfig.responseStyle || 'balanced').trim().toLowerCase(),
		defaultMode: (aiConfig.defaultMode || 'hybrid').trim().toLowerCase(),
		creativity: (aiConfig.creativity || 'medium').trim().toLowerCase(),
		additionalInstructions: (aiConfig.additionalInstructions || '').trim(),
		capabilities: aiConfig.capabilities || {},
		metadata: aiConfig.metadata || {},
	};

	const sortKeys = (value) => {
		if (Array.isArray(value)) return value.map(sortKeys);
		if (value && typeof value === 'object') {
			return Object.fromEntries(
				Object.keys(value).sort().map((key) => [key, sortKeys(value[key])])
			);
		}
		return value;
	};
	const jsonString = JSON.stringify(sortKeys(normalized));
	return crypto.createHash('sha256').update(jsonString).digest('hex');
}

// shortcut: in-process prompt cache, single instance only; move to Redis before scaling out
const promptMemoryCache = new Map();
const MAX_CACHED_PROMPTS = 500;

function cachePrompt(key, template) {
	if (promptMemoryCache.size >= MAX_CACHED_PROMPTS) promptMemoryCache.delete(promptMemoryCache.keys().next().value);
	promptMemoryCache.set(key, template);
}

// Null when the company's AI is off and no prompt exists yet: it is written at the first question after that.
// Templates are per company: identical configurations in two companies never share a template.
export async function getOrCreateWorkspacePrompt(orgId, aiConfig = {}, logger = defaultLogger) {
	if (!orgId) throw new Error('orgId is required for workspace prompts');
	const fingerprint = computeFingerprint(aiConfig);
	const cacheKey = `${orgId}:${fingerprint}`;

	if (promptMemoryCache.has(cacheKey)) {
		return promptMemoryCache.get(cacheKey);
	}

	const existingTemplate = await PromptTemplate.findOne({ orgId, fingerprint });
	if (existingTemplate) {
		existingTemplate.usageCount += 1;
		void existingTemplate.save().catch(() => {});
		cachePrompt(cacheKey, existingTemplate);
		return existingTemplate;
	}

	const work = await startAiWork(orgId);
	if (!work) return null;

	let behavior = {
		identity: `Workspace Assistant specializing in ${aiConfig.workspaceDomain || 'General Collaboration'} as a ${aiConfig.persona || 'Mentor'}.`,
		expertise: [aiConfig.workspaceDomain || 'General', aiConfig.persona || 'Assistant'],
		tone: 'Professional & Collaborative',
		responseStyle: aiConfig.responseStyle || 'Balanced',
		rules: ['Focus on domain best practices', 'Provide actionable insights'],
		customInstructions: aiConfig.additionalInstructions || '',
	};
	let compiledPrompt = `${behavior.identity}\nTone: ${behavior.tone}`;
	let generator = { provider: 'groq', model: 'openai/gpt-oss-20b', version: '2026-12' };

	try {
		const resp = await fetch(`${AI_SERVICE_URL}/workspace-prompt`, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				'X-AI-Service-Token': process.env.AI_SERVICE_TOKEN || '',
			},
			body: JSON.stringify({ aiConfiguration: aiConfig }),
			signal: AbortSignal.timeout(30_000), // a question may be waiting for this
		});
		if (resp.ok) {
			const data = await resp.json();
			behavior = data.behavior || behavior;
			compiledPrompt = data.compiledPrompt || compiledPrompt;
			generator = data.generator || generator;
		}
	} catch (err) {
		logger.warn('Failed to fetch workspace prompt from AI service, using fallback', { error: err.message });
	}

	if (!(await work.isCurrent())) return null;
	let newTemplate;
	try {
		newTemplate = await PromptTemplate.create({
			orgId,
			fingerprint,
			preferences: aiConfig,
			behavior,
			compiledPrompt,
			generator,
			promptVersion: 1,
			usageCount: 1,
		});
	} catch (error) {
		// Concurrent creation of the same template in the same company.
		if (error?.code !== 11000) throw error;
		newTemplate = await PromptTemplate.findOne({ orgId, fingerprint });
	}

	cachePrompt(cacheKey, newTemplate);
	return newTemplate;
}

export default {
	computeFingerprint,
	getOrCreateWorkspacePrompt,
};
