import { AI_CONFIG } from '../config/ai.config.js';
import { toMessageSource } from '../mappers/message.mapper.js';
import { AiOffError } from '../utils/AppError.js';
import { soundsLikeDecision } from '../utils/decisionWording.js';
import { startAiWork } from './aiSwitch.service.js';
import { startAiQuestion } from './rateLimit.service.js';

const AI_SERVICE_URL = (process.env.AI_SERVICE_URL || 'http://localhost:8000').replace(/\/+$/, '');
const KEEP_MS = 10 * 60 * 1000;
const MAX_KEPT = 500;
const MAX_ITEMS = 30;
const MAX_TEXT = 500;
const MAX_QUOTE = 200;

// Never carries the reply of the AI service, which could quote the chat into the log.
class SummaryFailed extends Error {
	constructor({ status, code } = {}) {
		super('No usable summary');
		Object.assign(this, { name: 'SummaryFailed', status, code });
	}
}

// What the AI found, by who asked for which messages. Two tabs asking at once share one call.
// shortcut: in memory, so a restart or a second server asks the AI again; use a shared store before scaling out.
const kept = new Map();

function once(key, work) {
	if (kept.has(key)) return kept.get(key);
	if (kept.size >= MAX_KEPT) kept.delete(kept.keys().next().value);
	const result = work();
	kept.set(key, result);
	const forget = () => { if (kept.get(key) === result) kept.delete(key); };
	const timer = setTimeout(forget, KEEP_MS);
	timer.unref();
	result.catch(() => { clearTimeout(timer); forget(); });
	return result;
}

// Only the expected shape. withSources checks the ids.
function checked(result, messages) {
	const { included, shortened } = result ?? {};
	if (!Number.isInteger(included) || included < 1 || included > messages.length || !Number.isInteger(shortened)) throw new SummaryFailed();
	const items = (list) => {
		if (!Array.isArray(list)) throw new SummaryFailed();
		return list.flatMap((item) => {
			const text = typeof item?.text === 'string' ? item.text.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT) : '';
			return text && Array.isArray(item.messageIds) ? [{ ...item, text, messageIds: [...new Set(item.messageIds)] }] : [];
		}).slice(0, MAX_ITEMS);
	};
	return { points: items(result.points), tasks: items(result.tasks), questions: items(result.questions), included, shortened };
}

async function askAi({ orgId, userId, messages, memberNames, recorded, timeZone, work }) {
	const finish = await startAiQuestion({ orgId, userId });
	try {
		if (!(await work.isCurrent())) throw new AiOffError();
		const response = await fetch(`${AI_SERVICE_URL}/catch-up`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', 'X-AI-Service-Token': process.env.AI_SERVICE_TOKEN || '' },
			body: JSON.stringify({
				timeZone,
				options: { model: AI_CONFIG.model },
				memberNames,
				messages: messages.map((message) => ({
					messageId: String(message._id),
					senderName: message.sender?.name || message.sender?.username || 'User',
					senderRole: message.senderRole || '',
					sentAt: message.createdAt,
					message: textOf(message),
					recorded: recorded.has(String(message._id)),
				})),
			}),
			signal: AbortSignal.timeout(AI_CONFIG.timeoutMs),
		});
		const result = await response.json().catch(() => null);
		if (!response.ok) throw new SummaryFailed({ status: response.status, code: result?.detail?.code === 'BUSY' ? 'AI_BUSY' : undefined });
		return checked(result, messages);
	} finally {
		finish();
	}
}

const textOf = (message) => message.message || `(sent ${(message.attachments || []).map(({ name }) => name).join(', ') || 'a file'})`;

// shortcut: English words only, add others when groups decide in other languages.
const talksOfDecision = (text) => /\b(?:decid(?:ed|es)|decisions?|agreed|approved|confirmed)\b/i.test(text) || soundsLikeDecision(text);

// Is this only a remark, although the AI calls it a task? Only when it is plain: the message offers nothing and asks for nothing,
// and is a statement. In doubt it stays a task.
// shortcut: English words only, so in other languages every remark stays a task; add words when groups write in them.
const WORK_WORDS = /\b(?:i|i'?ll|i'?m|me|my|we|we'?ll|us|our|will|on it|let'?s?|please|can|could|should|would|must|need(?:s|ed)?|ha(?:ve|s) to|remember|don'?t|some(?:one|body)|any(?:one|body)|every(?:one|body)|all|team|who)\b|\?/i;
const isRemark = (kind, text) => !WORK_WORDS.test(text.replace(/’/g, "'"))
	&& (kind === 'offered' ? /\b(?:the|is|are|was|were|has|have)\b/i : /^\W*(?:the|an?|this|that|it|there|these|those)\b/i).test(text);

// messages are all of this group and period, so an id that is not among them is dropped, and so is an item without any other.
// Who wrote what is taken from the stored messages, and the app says what is not confirmed, whatever the AI wrote.
function withSources({ points, tasks, questions }, messages, recorded) {
	const byId = new Map(messages.map((message) => [String(message._id), message]));
	const cited = (item) => item.messageIds.map((id) => byId.get(id)).filter(Boolean);
	const isRecorded = (message) => recorded.has(String(message._id));
	// Talk of a decision without a record is shown as a quote of the person who wrote it, never as the AI put it.
	const worded = (item) => {
		const messagesCited = cited(item);
		const claim = messagesCited.find((message) => !isRecorded(message) && talksOfDecision(textOf(message)))
			|| (talksOfDecision(item.text) && !messagesCited.some(isRecorded) && messagesCited[0]);
		if (!claim) return { text: item.text, unconfirmed: false, sources: messagesCited.map(toMessageSource) };
		const source = toMessageSource(claim);
		const quote = textOf(claim).replace(/\s+/g, ' ');
		return { text: `${source.senderName} wrote: "${quote.length > MAX_QUOTE ? `${quote.slice(0, MAX_QUOTE)}...` : quote}"`, unconfirmed: true, sources: [source] };
	};
	const seen = new Set();
	const isNew = ({ text }) => !seen.has(text) && seen.add(text); // two points may end up as the same quote
	// One that only repeats a recorded decision is left out: the records tell it better.
	const shownPoints = points.filter((item) => !cited(item).every(isRecorded)).map(worded).filter(isNew);
	const inPoints = new Set(shownPoints.flatMap(({ sources }) => sources.map(({ messageId }) => messageId)));
	const shownTasks = tasks.filter((item) => cited(item).length).flatMap((item) => {
		const [message] = cited(item);
		const source = toMessageSource(message);
		const named = typeof item.person === 'string' ? item.person.trim() : '';
		const writer = source.senderName.toLowerCase();
		const isWriter = named.toLowerCase() === writer || (item.kind === 'offered' && named.toLowerCase() === writer.split(' ')[0]);
		// Only the writer can offer to do something. A name that the message does not contain is not shown.
		const offered = item.kind === 'offered' && (!named || isWriter);
		const isNamed = named && !isWriter && textOf(message).toLowerCase().includes(named.toLowerCase());
		const person = offered ? source.senderName : isNamed ? named : null;
		// Nobody is named and a point says it already. For an offer the name is always the writer's, so only the message can tell.
		if ((offered || !person) && inPoints.has(source.messageId) && isRemark(offered ? 'offered' : 'asked', textOf(message))) return [];
		return { ...worded(item), kind: offered ? 'offered' : 'asked', person, writtenBy: source.senderName, sources: [source] };
	});
	const inTasks = new Set(shownTasks.map(({ sources }) => sources[0].messageId));
	return {
		// One that only repeats a task is left out. What is not confirmed is always shown.
		points: shownPoints.filter(({ unconfirmed, sources }) => unconfirmed || !sources.every(({ messageId }) => inTasks.has(messageId))),
		tasks: shownTasks,
		questions: questions.filter((item) => cited(item).length).map(worded),
	};
}

// messages: the newest of the period, oldest first. total: how many the period has. Throws when there is no summary to show.
export async function summarize({ orgId, groupId, userId, timeZone = 'UTC', messages, memberNames, recorded, total }) {
	const work = await startAiWork(orgId);
	if (!work) throw new AiOffError();
	const key = [orgId, groupId, userId, messages[0]._id, messages.at(-1)._id, total, timeZone, work.run].join(':');
	const found = await once(key, () => askAi({ orgId, userId, messages, memberNames, recorded, timeZone, work }));
	if (!(await work.isCurrent())) throw new AiOffError(); // turned off meanwhile: not shown
	return { ...withSources(found, messages, recorded), messagesRead: found.included, messagesNotRead: total - found.included, messagesShortened: found.shortened };
}
