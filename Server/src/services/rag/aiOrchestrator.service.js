import messageService from '../message.services.js';
import Group from '../../models/Group.js';
import { toMessageDto, toMessageSource } from '../../mappers/message.mapper.js';
import { AiOffError, ConflictError, DependencyError, ValidationError, WorkspacePolicyViolation } from '../../utils/AppError.js';
import defaultLogger, { assertLogger } from '../../utils/logger.js';
import { isPublicError, toPublicError } from '../../utils/publicError.js';
import { AI_CONFIG } from '../../config/ai.config.js';
import { getIO } from '../../socket/io.js';
import eventBus from '../eventBus.service.js';
import { validateClientMessageId } from '../../validators/message.validator.js';
import { startAiQuestion } from '../rateLimit.service.js';
import { appAccess } from '../appPass.service.js';
import { repoStatus } from '../gateway.service.js';
import { checkedGithubSources, isGithubSource } from '../githubSources.service.js';
import { startAiWork } from '../aiSwitch.service.js';
import * as decisionService from '../decision.service.js';
import { computeFingerprint, getOrCreateWorkspacePrompt } from './workspacePrompt.service.js';
import capabilityDetector from '../ai/capabilityDetector.service.js';
import workspacePolicyEngine from '../ai/workspacePolicyEngine.service.js';
import responsePolicy from '../ai/responsePolicy.service.js';
import { isCapabilityEnabledInConfig } from '../ai/workspacePolicyEngine.service.js';
import { fromParent } from '../../models/plugins/requireOrgFilter.js';

const AI_SERVICE_URL = (process.env.AI_SERVICE_URL || 'http://localhost:8000').replace(/\/+$/, '');

async function parseSseStream(response, onEvent) {
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let buffer = '';
	let finalData = null;

	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		buffer += decoder.decode(value, { stream: true });

		const frames = buffer.split('\n\n');
		buffer = frames.pop() || '';

		for (const frame of frames) {
			let eventName = 'message';
			let dataStr = '';
			for (const line of frame.split('\n')) {
				if (line.startsWith('event:')) eventName = line.slice(6).trim();
				else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
			}
			if (!dataStr) continue;
			const payload = JSON.parse(dataStr);

			if (eventName === 'thinking') onEvent('ai:thinking', payload);
			else if (eventName === 'delta') onEvent('ai:delta', payload);
			else if (eventName === 'complete') finalData = payload;
			else if (eventName === 'error') throw new DependencyError(payload.message || 'AI streaming failed');
		}
	}

	if (!finalData) throw new DependencyError('AI stream ended without completion payload');
	return finalData;
}

// What may be told about a running question. Anything else the AI service sends is not passed on.
const PHASES = ['retrieving_context', 'checking_github', 'generating_response'];

const isCitable = (message) => message.type === 'text' && !message.askedAi && !message.deleted;

// "[Source 3]", "Sources 1 and 3": read the same way as _CITED in the ai-service (graph.py).
const CITED = /sources?\s*#?\s*(\d{1,3}(?:\s*(?:,|and|&)\s*\d{1,3})*)/gi;
function citesOneOf(text, sources) {
	const numbers = [...text.matchAll(CITED)].flatMap(([, list]) => list.match(/\d+/g).map(Number));
	return sources.some((source) => numbers.includes(source.n));
}

const MAX_ORIGINAL = 300;
// toWellFormed: the cut can go through the middle of an emoji, and half of one cannot be sent.
const start = (text) => (text.length > MAX_ORIGINAL ? `${text.slice(0, MAX_ORIGINAL).toWellFormed()}...` : text);

// What the AI service gets of a decision. The id only comes back to say which one was cited.
// originals: the messages by id. A deleted one is not among them, so its text does not go along.
const toAskDecision = (originals) => (decision) => ({
	id: decision.id,
	status: decision.status,
	statement: decision.statement,
	confirmedBy: decision.confirmedBy?.name || '',
	confirmedAt: decision.confirmedAt,
	writtenBy: decision.decidedBy?.name || '',
	writtenAt: decision.decidedAt,
	original: start(originals.get(decision.messageId)?.message || ''),
	replaces: decision.replaces?.statement || '',
	replacedBy: decision.replacedBy?.statement || '',
	withdrawnBy: decision.withdrawnBy?.name || '',
	withdrawReason: decision.withdrawReason || '',
	changedAt: decision.changedAt,
});

export function createAiOrchestrator({
	messages = messageService,
	decisions = decisionService,
	detector = capabilityDetector,
	policyEngine = workspacePolicyEngine,
	responsePolicyScanner = responsePolicy,
	logger = defaultLogger,
} = {}) {
	assertLogger(logger);

	// shortcut: in memory, so one server only; use a shared lock before scaling out.
	const beingAnswered = new Set();

	function emit(onEvent, event, data) {
		if (typeof onEvent !== 'function') return;
		try {
			onEvent({ event, data });
		} catch (err) {
			logger.error('Error in AI orchestrator event listener', { error: err });
		}
	}

	// Who said or confirmed what, and when, comes from the database, never from the search index or the model.
	async function verifiedSources(orgId, groupId, sources) {
		const messageIds = sources.filter((source) => source.sourceType === 'message').map((source) => String(source.messageId));
		const decisionIds = sources.filter((source) => source.sourceType === 'decision').map((source) => String(source.decisionId));
		const [found, decided] = await Promise.all([
			messageIds.length ? messages.findSources({ orgId, groupId, messageIds }) : new Map(),
			decisionIds.length ? decisions.findDecisions({ orgId, groupId, ids: decisionIds }) : new Map(),
		]);
		return sources.flatMap(({ sourceType, n, messageId, decisionId, similarityScore, ...document }) => {
			if (sourceType === 'decision') {
				const decision = decided.get(String(decisionId));
				if (!decision) return [];
				const { id, status, statement, confirmedBy, confirmedAt, decidedBy, decidedAt } = decision;
				return [{ sourceType, n, similarityScore, decisionId: id, messageId: decision.messageId, status, snippet: statement, confirmedBy, confirmedAt, decidedBy, decidedAt }];
			}
			if (sourceType !== 'message') return [{ sourceType, n, similarityScore, ...document }];
			const message = found.get(String(messageId));
			if (!message) return [];
			found.delete(String(messageId));
			return [{ sourceType, n, similarityScore, ...toMessageSource(message) }];
		});
	}

	// Settings saved while the company's AI was off have no prompt yet. Untouched default settings never get one.
	async function missingPrompt(orgId, group) {
		if (!group || computeFingerprint(group.aiConfiguration) === computeFingerprint()) return null;
		const template = await getOrCreateWorkspacePrompt(orgId, group.aiConfiguration, logger);
		if (template) await Group.updateOne({ _id: group._id, orgId, promptTemplate: null }, { $set: { promptTemplate: template._id } });
		return template;
	}

	async function answer({ work, orgId, groupId, question, userId, stream = false, requestId, onEvent, clientMessageId, author, earlier, timeZone = 'UTC' }) {
		const startTime = Date.now();

		const emitEvent = (event, data) => emit(onEvent, event, data);

		const group = await Group.findOne({ _id: groupId, orgId })
			.select('orgId name aiConfiguration promptTemplate githubRepo')
			.populate(fromParent('promptTemplate'))
			.lean();
		const groupName = group?.name || '';

		// Backend capability & workspace policy check before calling Python RAG service
		const intentResult = detector.detectIntent(question.trim());
		const authResult = policyEngine.authorizeRequest({
			userId,
			groupId,
			question: question.trim(),
			detectedResult: intentResult,
			aiConfiguration: group?.aiConfiguration,
			requestId,
		});

		if (!authResult.allowed) {
			const policyViolationErr = new WorkspacePolicyViolation({
				requiredCapability: authResult.missingCapability,
				enabledCapabilities: authResult.enabledCapabilities,
				blockedCapabilities: authResult.blockedCapabilities,
				risk: authResult.risk,
				message: authResult.message,
			});

			throw policyViolationErr;
		}

		// Stored only now: a refused question stays with the person who asked.
		const asked = earlier ?? await messages.createUserMessage({ orgId, groupId, senderId: userId, message: question.trim(), clientMessageId, askedAi: true });
		const questionDto = toMessageDto(asked, { author });
		if (!earlier) getIO()?.to(`group:${groupId}`).emit('new-message', questionDto);

		const workspacePrompt = (group?.promptTemplate || await missingPrompt(orgId, group))?.compiledPrompt || '';

		// Built only from server config + the group's policy result; nothing here comes from the client.
		const aiOptions = {
			model: AI_CONFIG.model,
			temperature: AI_CONFIG.temperature,
			maxTokens: authResult.maxTokens || AI_CONFIG.maxTokens,
			similarityThreshold: AI_CONFIG.retrieval.similarityThreshold,
			messageSimilarityThreshold: AI_CONFIG.retrieval.messageSimilarityThreshold,
			candidateLimit: AI_CONFIG.retrieval.candidateLimit,
			contextChunkLimit: AI_CONFIG.retrieval.contextChunkLimit,
		};

		const recentLimit = Math.min(AI_CONFIG.retrieval.recentMessagesLimit, 50);
		const { currentDecisionsLimit, pastDecisionsLimit } = AI_CONFIG.retrieval;
		const [recentMessages, memberNames, current, past, githubStatus] = await Promise.all([
			messages.getRecentConversation({ orgId, groupId, limit: recentLimit, excludeId: asked._id }),
			messages.memberNames(orgId, groupId),
			// Both check the membership again.
			decisions.listDecisions({ orgId, groupId, userId, status: 'active', page: 1, limit: currentDecisionsLimit }),
			decisions.listDecisions({ orgId, groupId, userId, status: 'past', page: 1, limit: pastDecisionsLimit }),
			repoStatus(orgId, group.githubRepo),
		]);

		const shownDecisions = [...current.items, ...past.items];
		const originals = shownDecisions.length ? await messages.findSources({ orgId, groupId, messageIds: shownDecisions.map(({ messageId }) => messageId) }) : new Map();

		const githubOff = githubStatus === 'not_connected' || githubStatus === 'not_listed';
		const payload = {
			orgId: group.orgId.toString(),
			groupId: groupId.toString(),
			question: question.trim(),
			groupName,
			workspacePrompt,
			timeZone,
			recentMessages: recentMessages.map((m) => ({
				// An id marks what may be cited as a source: something a person said, not an AI answer or question.
				messageId: isCitable(m) ? m._id?.toString() : undefined,
				senderName: m.sender?.name || m.sender?.username || (m.type === 'ai' ? 'Collix AI' : 'User'),
				senderRole: m.senderRole || '',
				sentAt: m.createdAt,
				type: m.type,
				message: m.message || '',
			})),
			memberNames,
			decisions: shownDecisions.map(toAskDecision(originals)),
			decisionTotals: { current: current.total, past: past.total },
			// Streamed deltas would reach clients before validateResponse runs, so only stream when code output is allowed.
			stream: Boolean(stream) && isCapabilityEnabledInConfig(group?.aiConfiguration, 'CODE_REVIEW'),
			options: aiOptions,
			// Known beforehand, so no request to Groq is spent on planning a lookup that cannot work.
			...(githubOff && { githubNotConnected: true }),
		};

		if (!(await work.isCurrent())) throw new AiOffError();
		// Signed last: everything that can refuse the question has been checked. In a header, so it is never part of the body.
		const apps = githubOff ? null : appAccess({ orgId, groupId, userId, repo: group.githubRepo });
		const resp = await fetch(`${AI_SERVICE_URL}/ask`, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				'X-AI-Service-Token': process.env.AI_SERVICE_TOKEN || '',
				...(apps && { 'X-Gateway-Pass': apps.pass }),
			},
			// progress: events for what is happening, and the answer whole at the end.
			body: JSON.stringify(apps ? { ...payload, apps: apps.details, progress: !payload.stream } : payload),
			signal: AbortSignal.timeout(AI_CONFIG.timeoutMs),
		});

		if (!resp.ok) {
			const errText = await resp.text();
			throw new DependencyError(`AI service error (${resp.status}): ${errText}`);
		}

		const aiResult = payload.stream || resp.headers?.get('content-type')?.includes('text/event-stream')
			? await parseSseStream(resp, (ev, data) => {
				if (work.stopped()) throw new AiOffError();
				if (ev === 'ai:thinking') {
					if (PHASES.includes(data.phase)) emitEvent(ev, { phase: data.phase, groupId, clientMessageId });
				} else if (payload.stream) emitEvent(ev, { ...data, groupId }); // else no text may leave before it is checked
			})
			: await resp.json();

		let answerText = aiResult.answer || '';
		const responseCheck = responsePolicyScanner.validateResponse({
			responseText: answerText,
			aiConfiguration: group?.aiConfiguration,
		});
		if (responseCheck.violatesPolicy) {
			answerText = responseCheck.sanitizedResponse;
		}

		const processingTime = Date.now() - startTime;
		const confidence = aiResult.confidence || { level: 'LOW', score: 0 };
		const given = aiResult.sources || [];
		const sources = (await verifiedSources(orgId, groupId, given.filter((source) => !isGithubSource(source))))
			.filter((source) => source.sourceType !== 'decision' || citesOneOf(answerText, [source]));
		// They belong to the answer as it was written, not to the sentence that replaced it.
		if (!responseCheck.violatesPolicy) sources.push(...checkedGithubSources(given.filter(isGithubSource), apps?.details.repo));
		// Said by the app, not the model: the answer may rest on chat, which is not a confirmed decision. The app cannot know
		// whether a cited decision fits the answer, so one does not remove the note. Neither does an answer that names no source.
		const sentChat = recentMessages.some(isCitable);
		const usesChat = sources.some((source) => source.sourceType === 'message')
			|| (sentChat && (sources.some((source) => source.sourceType === 'decision' || isGithubSource(source)) || !citesOneOf(answerText, sources)));
		const trimmed = Boolean(aiResult.contextTrimmed) || (aiResult.retryAttempts || 0) > 0;

		const aiMetadata = {
			provider: aiResult.provider || 'groq',
			model: aiResult.model || aiOptions.model,
			displayName: AI_CONFIG.identity.displayName,
			promptVersion: aiResult.promptVersion || AI_CONFIG.promptVersion,
			confidence,
			citations: sources,
			sources,
			usesChat,
			ai: true,
			processingTime,
			retryAttempts: aiResult.retryAttempts || 0,
			contextTrimmed: trimmed,
			trimmedNote: trimmed
				? 'For this response, recent conversation and top document excerpts were prioritized to stay within context limits.'
				: null,
			usage: aiResult.usage || {},
		};

		if (!(await work.isCurrent())) throw new AiOffError(); // turned off meanwhile: not saved, not shown
		const savedMessage = await messages.createSystemMessage({
			orgId,
			groupId,
			message: answerText,
			type: 'ai',
			aiMetadata,
			replyTo: asked._id,
		});

		const messageDto = toMessageDto(savedMessage);

		const io = getIO();
		if (io) io.to(`group:${groupId}`).emit('new-message', messageDto);

		eventBus.publish('AI_RESPONSE_READY', {
			orgId: orgId.toString(),
			groupId: groupId.toString(),
			askedBy: userId,
			messageId: savedMessage._id.toString(),
		});
		emitEvent('new-message', messageDto);
		emitEvent('ai:complete', {
			message: messageDto,
			answer: answerText,
			confidence,
			sources,
			aiMetadata,
			groupId,
		});

		return {
			question: questionDto,
			message: messageDto,
			answer: answerText,
			confidence,
			sources,
			aiMetadata,
		};
	}

	// What was already stored, for a repeat of an answered question.
	function answeredBefore(question, saved, author) {
		const message = toMessageDto(saved);
		const { aiMetadata } = saved;
		return { repeat: true, question: toMessageDto(question, { author }), message, answer: saved.message, confidence: aiMetadata?.confidence, sources: aiMetadata?.sources || [], aiMetadata };
	}

	// The one door for AI questions from HTTP and socket, so the limits are applied here.
	async function ask(request = {}) {
		const { orgId, groupId, question, userId, clientMessageId, author } = request;
		if (!groupId) throw new ValidationError('Group ID is required');
		if (!question || typeof question !== 'string' || !question.trim()) {
			throw new ValidationError('Question content is required');
		}
		if (!userId) throw new ValidationError('Authenticated user ID is required');
		if (!orgId) throw new ValidationError('Company context is required');

		validateClientMessageId(clientMessageId);

		let finish;
		let key;
		try {
			await messages.requireMembership(orgId, groupId, userId);
			const work = await startAiWork(orgId);
			if (!work) throw new AiOffError();
			let earlier;
			if (clientMessageId) {
				const id = `${orgId}:${groupId}:${userId}:${clientMessageId}`;
				if (beingAnswered.has(id)) throw new ConflictError('This question is still being answered. The answer will appear in the group.');
				beingAnswered.add(id);
				key = id;
				const stored = await messages.findAskedQuestion({ orgId, groupId, userId, clientMessageId });
				if (stored?.answer) return answeredBefore(stored.question, stored.answer, author);
				earlier = stored?.question;
			}
			finish = await startAiQuestion({ orgId, userId });
			// A second try asks what the group can already see.
			return await answer({ ...request, work, ...(earlier && { question: earlier.message, earlier }) });
		} catch (error) {
			const safe = isPublicError(error)
				? error
				: toPublicError(error, { what: 'Collix AI could not answer just now', context: { groupId, userId }, log: logger });
			const { code, message, requiredCapability, enabledCapabilities, blockedCapabilities, risk } = safe;
			emit(request.onEvent, 'ai:error', code === 'CAPABILITY_DENIED'
				? { groupId, code, message, requiredCapability, enabledCapabilities, blockedCapabilities, risk }
				: { groupId, message, error: { code, message } });
			throw safe;
		} finally {
			finish?.();
			beingAnswered.delete(key);
		}
	}

	return { ask };
}

const aiOrchestrator = createAiOrchestrator();
export default aiOrchestrator;
