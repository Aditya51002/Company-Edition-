import { isCapabilityEnabledInConfig } from './workspacePolicyEngine.service.js';

// A command counts when a line starts with it, as in a block to copy. A sentence that mentions one does not.
const COMMAND_LINE = /^[ \t]*(?:(?:[$>]|[-*]|\d{1,3}\.)[ \t]+)?`?(?:sudo[ \t]+)?(?:npm (?:install|i|ci|run|build|start|test)|docker[ -]compose (?:up|down|build|run|exec|logs|pull|ps)|docker (?:run|build|exec|pull|push)|kubectl (?:apply|get|delete|exec|logs))(?![\w-])(?![^\n#]{0,200}[ \t](?:is|are|was|will|would|should|must|before|after|the|to|for|we|you)\b)/m;

const PROHIBITED_CODE_PATTERNS = [
	/```[\s\S]*?```/m, // Fenced code blocks
	/\bimport\b[^'";.]{1,200}?\bfrom[ \t]*['"][^'"\n]{1,200}['"]/i, // ES imports (import React from 'react')
	/^[ \t]*import\s+[\w.*]+;[ \t]*\r?$/m, // Java imports, on their own line
	/\bpublic\s+(?:static\s+|final\s+)*(?:class|interface|enum|void)\s+\w+[^.\n]{0,200}[{(]/, // Java/C# declaration
	/\bdef\s+\w+\s*\([^)]{0,300}\)\s*:/i, // Python function definition
	/\bfunction\s+\w+\s*\([^)]{0,300}\)\s*\{/i, // JS function definition
	/\bconst\s+\w+\s*=\s*\([^)]{0,300}\)\s*=>/i, // JS arrow function
	// SQL: capitals as written in code, or a lower-case statement with the shape of a query. Plain sentences pass.
	/\bSELECT\s[\s\S]{1,200}?\sFROM\s+[\w.]+/,
	/\bselect\s+(?:\*|[\w.]+(?:\s*,\s*[\w.]+)+)\s+from\s+[\w.]+/i,
	/\bselect\s+[\w.]+\s+from\s+[\w.]+\s+where\s+[\w.]+\s*(?:=|<|>|\bin\b|\blike\b)/i,
	/\b(?:INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b/,
	/\binsert\s+into\s+[\w.]+\s*(?:\(|values\b)/i,
	/\bupdate\s+[\w.]+\s+set\s+[\w.]+\s*=/i,
	/\bdelete\s+from\s+[\w.]+\s+where\s+[\w.]+\s*(?:=|<|>|\bin\b|\blike\b)/i,
	COMMAND_LINE,
	/^[ \t]*FROM[ \t]+[\w./-]+(?::[\w.-]+)?[ \t]*\r?\n[ \t]*(?:RUN|COPY|WORKDIR|ENV|CMD)\s/m, // Dockerfile content
	/^\s*<!DOCTYPE\s+html>/i, // HTML document
	/^\s*<\?xml\s+/i, // XML header
	/<(div|span|button|input|form|script|style)[\s>]/i, // HTML/JSX tags
	/^#!\/(bin|usr\/bin)\/(bash|sh|zsh|python)/m, // Shell shebang
	/\bSet-ExecutionPolicy\b/i, // PowerShell policy
];

export function createResponsePolicy() {
	function containsProhibitedCode(text = '') {
		if (typeof text !== 'string' || !text.trim()) return false;

		for (const pattern of PROHIBITED_CODE_PATTERNS) {
			if (pattern.test(text)) {
				return true;
			}
		}
		return false;
	}

	function validateResponse({ responseText = '', aiConfiguration = {} } = {}) {
		const isCodeAllowed = isCapabilityEnabledInConfig(aiConfiguration, 'CODE_REVIEW');

		// If code review is enabled, no policy block on code responses
		if (isCodeAllowed) {
			return { violatesPolicy: false };
		}

		// If code review is DISABLED, scan output for code signatures
		if (containsProhibitedCode(responseText)) {
			return {
				violatesPolicy: true,
				sanitizedResponse: 'This response violates workspace policy.',
			};
		}

		return { violatesPolicy: false };
	}

	return { validateResponse, containsProhibitedCode };
}

const responsePolicy = createResponsePolicy();
export default responsePolicy;
