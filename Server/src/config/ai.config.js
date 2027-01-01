import dotenv from 'dotenv';

dotenv.config();

export const AI_CONFIG = Object.freeze({
	provider: process.env.AI_PROVIDER || 'groq',
	model: process.env.GROQ_MODEL || 'openai/gpt-oss-20b',
	temperature: parseFloat(process.env.AI_TEMPERATURE || '0.2'),
	maxTokens: parseInt(process.env.AI_MAX_TOKENS || '2500', 10),
	topP: parseFloat(process.env.AI_TOP_P || '1.0'),
	timeoutMs: parseInt(process.env.AI_TIMEOUT_MS || '30000', 10),

	// RAG & Retrieval parameters
	retrieval: Object.freeze({
		similarityThreshold: parseFloat(process.env.AI_SIMILARITY_THRESHOLD || '0.35'),
		messageSimilarityThreshold: parseFloat(process.env.AI_MESSAGE_SIMILARITY_THRESHOLD || '0.35'),
		candidateLimit: parseInt(process.env.AI_CANDIDATE_LIMIT || '10', 10),
		contextChunkLimit: parseInt(process.env.AI_CONTEXT_CHUNK_LIMIT || '4', 10),
		// Newest first. The AI service picks from these what fits the question; more would make it slow.
		// shortcut: an older one is only counted, not sent; search them in the database if a group ever has more current ones.
		currentDecisionsLimit: 300,
		pastDecisionsLimit: 100,
		recentMessagesLimit: parseInt(process.env.AI_RECENT_MESSAGES_LIMIT || '15', 10),
	}),

	// Identity & Metadata
	identity: Object.freeze({
		displayName: 'Collix AI',
		type: 'ai',
	}),

	// Versioning
	promptVersion: 'v1.5',
});

export default AI_CONFIG;
