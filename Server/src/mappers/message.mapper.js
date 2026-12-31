import { canBeDecision } from '../constants/messageTypes.js';
import { toUserDto } from './user.mapper.js';

function getId(value) {
	// A raw ObjectId's .id is its 12-byte Buffer, so convert ObjectIds before trying .id.
	if (typeof value?.toHexString === 'function') return value.toHexString();
	return value?.id || value?._id?.toString?.() || value?._id || value?.toString?.();
}

function toReceiptDto(receipt) {
	return { user: toUserDto(receipt.user) || { id: getId(receipt.user) }, readAt: receipt.readAt };
}

// A message named as a source: who really sent it, and when, comes from the stored message.
export function toMessageSource(message) {
	const text = message.message || '';
	return {
		messageId: getId(message),
		senderName: message.sender?.name || message.sender?.username || 'User',
		senderRole: message.senderRole || '',
		sentAt: message.createdAt,
		snippet: text.length > 280 ? `${text.slice(0, 280)}...` : text,
	};
}

export function toMessageDto(message, { author } = {}) {
	if (!message) return null;
	const metadata = {
		type: message.type,
		attachments: message.attachments || [],
		replyTo: getId(message.replyTo) || null,
		mentions: (message.mentions || []).map((mention) => ({ user: getId(mention.user), createdAt: mention.createdAt })),
		reactions: (message.reactions || []).map((reaction) => ({ user: getId(reaction.user), emoji: reaction.emoji, createdAt: reaction.createdAt })),
		readBy: (message.readBy || []).map(toReceiptDto),
		edited: Boolean(message.edited),
		deleted: Boolean(message.deleted),
	};
	if (canBeDecision(message)) metadata.canBeDecision = true;
	if (message.showDecisionOffer) metadata.decisionOffer = true; // set by listMessages, only for owners and admins
	if (message.decisionId) metadata.decisionId = getId(message.decisionId);
	if (message.aiMetadata?.sources) metadata.sources = message.aiMetadata.sources;
	if (message.aiMetadata?.citations) metadata.citations = message.aiMetadata.citations;
	if (message.aiMetadata?.confidence) metadata.confidence = message.aiMetadata.confidence;
	if (message.aiMetadata?.promptVersion) metadata.promptVersion = message.aiMetadata.promptVersion;
	if (message.aiMetadata?.ai) metadata.ai = true;
	if (message.aiMetadata?.usesChat) metadata.usesChat = true;

	let authorDto;
	if (message.type === 'ai') {
		authorDto = {
			id: 'ai',
			name: message.aiMetadata?.displayName || author?.name || 'Collix AI',
			type: 'ai',
			provider: message.aiMetadata?.provider || 'groq',
			model: message.aiMetadata?.model || 'openai/gpt-oss-20b',
		};
	} else {
		authorDto = toUserDto(author || message.sender) || { id: getId(message.sender), name: 'System' };
	}

	return {
		id: getId(message),
		groupId: getId(message.group),
		author: authorDto,
		message: message.message,
		ts: message.createdAt,
		meta: metadata,
	};
}
