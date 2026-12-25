import { isCapabilityEnabledInConfig } from './workspacePolicyEngine.service.js';

const PROHIBITED_CODE_PATTERNS = [
	/```[\s\S]*?```/m, // Fenced code blocks
	/\bimport\s+[\w{}*,\s]+\s+from\s+['"][^'"]+['"]/i, // ES imports (import React from 'react')
	/^[ \t]*import\s+[\w.*]+;[ \t]*\r?$/m, // Java imports, on their own line
	/\bpublic\s+(?:static\s+|final\s+)*(?:class|interface|enum|void)\s+\w+[^.\n]*[{(]/, // Java/C# declaration
	/\bdef\s+\w+\s*\([^)]*\)\s*:/i, // Python function definition
	/\bfunction\s+\w+\s*\([^)]*\)\s*\{/i, // JS function definition
	/\bconst\s+\w+\s*=\s*\([^)]*\)\s*=>/i, // JS arrow function
	// SQL: capitals as written in code, or a lower-case statement with the shape of a query. Plain sentences pass.
	/\bSELECT\s+[\s\S]{1,200}?\s+FROM\s+[\w.]+/,
	/\bselect\s+(?:\*|[\w.]+(?:\s*,\s*[\w.]+)+)\s+from\s+[\w.]+/i,
	/\bselect\s+[\w.]+\s+from\s+[\w.]+\s+where\s+[\w.]+\s*(?:=|<|>|\bin\b|\blike\b)/i,
	/\b(?:INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b/,
	/\binsert\s+into\s+[\w.]+\s*(?:\(|values\b)/i,
	/\bupdate\s+[\w.]+\s+set\s+[\w.]+\s*=/i,
	/\bdelete\s+from\s+[\w.]+\s+where\s+[\w.]+\s*(?:=|<|>|\bin\b|\blike\b)/i,
	/\bnpm\s+(install|i|run|build)\b/i, // npm command
	/\bdocker\s+(compose|run|build|exec)\b/i, // Docker command
	/^[ \t]*FROM[ \t]+[\w./-]+(?::[\w.-]+)?[ \t]*\r?\n[ \t]*(?:RUN|COPY|WORKDIR|ENV|CMD)\s/m, // Dockerfile content
	/\bkubectl\s+(apply|get|delete|exec|logs)\b/i, // kubectl command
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
