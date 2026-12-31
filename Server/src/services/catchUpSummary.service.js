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

async function askAi({ orgId, userId, messages, recorded, timeZone, work }) {
	const finish = await startAiQuestion({ orgId, userId });
	try {
		if (!(await work.isCurrent())) throw new AiOffError();
		const response = await fetch(`${AI_SERVICE_URL}/catch-up`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', 'X-AI-Service-Token': process.env.AI_SERVICE_TOKEN || '' },
			body: JSON.stringify({
				timeZone,
				options: { model: AI_CONFIG.model },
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
	return {
		// One that only repeats a recorded decision is left out: the records tell it better.
		points: points.filter((item) => !cited(item).every(isRecorded)).map(worded).filter(isNew),
		tasks: tasks.filter((item) => cited(item).length).map((item) => {
			const [message] = cited(item);
			const source = toMessageSource(message);
			const named = typeof item.person === 'string' ? item.person.trim() : '';
			const writer = source.senderName.toLowerCase();
			const isWriter = named.toLowerCase() === writer || (item.kind === 'offered' && named.toLowerCase() === writer.split(' ')[0]);
			// Only the writer can offer to do something. A name that the message does not contain is not shown.
			const offered = item.kind === 'offered' && (!named || isWriter);
			const isNamed = named && !isWriter && textOf(message).toLowerCase().includes(named.toLowerCase());
			const person = offered ? source.senderName : isNamed ? named : null;
			return { ...worded(item), kind: offered ? 'offered' : 'asked', person, writtenBy: source.senderName, sources: [source] };
		}),
		questions: questions.filter((item) => cited(item).length).map((item) => ({ text: item.text, sources: cited(item).map(toMessageSource) })),
	};
}

// messages: the newest of the period, oldest first. total: how many the period has. Throws when there is no summary to show.
export async function summarize({ orgId, groupId, userId, timeZone = 'UTC', messages, recorded, total }) {
	const work = await startAiWork(orgId);
	if (!work) throw new AiOffError();
	const key = [orgId, groupId, userId, messages[0]._id, messages.at(-1)._id, total, timeZone, work.run].join(':');
	const found = await once(key, () => askAi({ orgId, userId, messages, recorded, timeZone, work }));
	if (!(await work.isCurrent())) throw new AiOffError(); // turned off meanwhile: not shown
	return { ...withSources(found, messages, recorded), messagesRead: found.included, messagesNotRead: total - found.included, messagesShortened: found.shortened };
}
