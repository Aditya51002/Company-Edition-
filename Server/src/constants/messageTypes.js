export const MESSAGE_TYPES = Object.freeze({
	TEXT: 'text',
	IMAGE: 'image',
	DOCUMENT: 'document',
	AUDIO: 'audio',
	VIDEO: 'video',
	SYSTEM: 'system',
	AI: 'ai',
});

export const MESSAGE_TYPE_VALUES = Object.freeze(Object.values(MESSAGE_TYPES));
export const USER_MESSAGE_TYPE_VALUES = Object.freeze([
	MESSAGE_TYPES.TEXT,
	MESSAGE_TYPES.IMAGE,
	MESSAGE_TYPES.DOCUMENT,
	MESSAGE_TYPES.AUDIO,
	MESSAGE_TYPES.VIDEO,
]);
export const SYSTEM_MESSAGE_TYPE_VALUES = Object.freeze([MESSAGE_TYPES.AI, MESSAGE_TYPES.SYSTEM]);
export const TEXT_REQUIRED_MESSAGE_TYPES = Object.freeze([
	MESSAGE_TYPES.TEXT,
	MESSAGE_TYPES.SYSTEM,
	MESSAGE_TYPES.AI,
]);
export const MAX_MESSAGE_LENGTH = 10_000;
