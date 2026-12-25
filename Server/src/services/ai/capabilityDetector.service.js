import intentPatternsConfig from '../../config/intentPatterns.json' with { type: 'json' };

const DEFAULT_THRESHOLD = intentPatternsConfig.scoreThreshold || 40;

/**
 * 100% Deterministic Intent Detector Service
 * Layered Scoring Engine: Regex Rules -> Keyword Dictionary -> Pattern Matching -> Weighted Scoring -> Intent
 * Operates with 0ms LLM latency and zero token consumption.
 */
export function createCapabilityDetector({ config = intentPatternsConfig } = {}) {
	// "{ASK}" in a rule stands for the shared way a request begins.
	const rules = Object.fromEntries(Object.entries(config.capabilities).map(([key, { regexes = [] }]) => [
		key,
		regexes.map((source) => new RegExp(source.replace('{ASK}', () => config.requestStart), 'i')),
	]));

	const capabilitiesConfig = config.capabilities || {};

	// Each rule describes asking the AI for this kind of work. A word on its own never counts.
	function scorePromptForCapability(promptText, capKey) {
		return 60 * (rules[capKey] || []).filter((regex) => regex.test(promptText)).length;
	}

	function detectIntent(promptText = '') {
		if (typeof promptText !== 'string' || !promptText.trim()) {
			return {
				intent: 'UNKNOWN',
				intents: [],
				confidence: 0,
				scores: {},
			};
		}

		const text = promptText.trim();
		const scores = {};
		const detectedIntents = [];

		for (const capKey of Object.keys(capabilitiesConfig)) {
			const score = scorePromptForCapability(text, capKey);
			scores[capKey] = score;

			if (score >= DEFAULT_THRESHOLD) {
				detectedIntents.push({ capKey, score });
			}
		}

		// Sort detected intents descending by score
		detectedIntents.sort((a, b) => b.score - a.score);

		const intentsList = detectedIntents.map((item) => item.capKey);
		const primaryIntent = intentsList[0] || 'UNKNOWN';

		// Calculate confidence (capped at 1.0)
		const highestScore = detectedIntents[0]?.score || 0;
		const confidence = Math.min(1.0, highestScore / 100);

		return {
			intent: primaryIntent,
			intents: intentsList,
			confidence: Number(confidence.toFixed(2)),
			scores,
		};
	}

	return { detectIntent, scorePromptForCapability };
}

const capabilityDetector = createCapabilityDetector();
export default capabilityDetector;
