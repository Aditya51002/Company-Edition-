// Fixed rules that say whether a message sounds like a decision. No AI call: see docs/decisions/decision-offers.md.
// Every pattern takes time in step with the text length, because a message may have 10,000 characters.
// shortcut: English wording only, add patterns when groups decide in other languages.

const CLEAR = [
	/\bwe(?:'?ve)?(?: have| all| both| now| finally| just| already){0,3} (?:decided|agreed|settled) /,
	/\b(?:made (?:the|a|our) (?:final )?decision\b|decision is (?:to|that)\b)/,
	/\bdecision ?(?::|[-–—] )/,
	/^\W*final ?:/,
	/\b(?:it is|it's|this is|that is|that's)(?: now)? (?:decided|settled|final)(?= ?(?:[.,!:;–—-]|and\b|now\b|$))/,
	/\blet'?s go (?:ahead )?with (?!the flow\b)/,
	/\bwe(?:'ll| will)(?: now| all)? (?:use|go with) /,
	/\bwe(?:'re| are)(?: now| all)? going with /,
	/^\W*approved ?(?:[.,!:;–—-]|$)/,
	/\b(?:is|are|was|were|been)(?: now| hereby)? approved\b/,
	/\b(?:i|we)(?: hereby)? approve /,
	/\bfrom now on\b/,
];

// In the same sentence, these make it a question, an idea, a condition, or what somebody else said.
const UNSURE = [
	/\?/,
	/^\W*(?:is|are|was|were|do|does|did|have|has|had|can|could|should|shall|will|would|may|who|what|when|where|why|which|how)\b/,
	/\b(?:should|could|would|might|maybe|perhaps|probably|hopefully|i think|doubt|imagine|assuming|if|once|before|unless|until|whether|wondering|undecided|suggest|propose|yet)\b/,
	/(?:\bnot|n't|\bnever|\bnothing is) (?:\w{1,20} ){0,2}(?:decided|agreed|settled|approved|final)\b/,
	/\bno (?:final )?decision\b|\bdecided nothing\b/,
	/(?<!\bas i )\b(?:said|says|told|wrote|writes|asked|asks|claims|claimed|heard|according to)\b/,
];

// "Asha (owner): ..." or "[10:32] Ravi: ...", as copied from a chat. A label such as "Decision:" is not a person.
const COPIED_CHAT = /^[\d\s/:,.[\]*_~@-]{0,30}\p{L}[\p{L}\d_.'-]{0,30}(?: \p{Lu}[\p{L}\d_.'-]{0,30}){0,2}(?: \([^()\n]{0,30}\))?[*_~]{0,2}:(?:[*_~ ]|$)/u;
const LABEL = /^[\d\s/:,.[\]*_~@-]{0,30}(?:decision|final|approved|update|note|fyi|info|summary|result|conclusion|reminder|news|important|announcement|agreed|all|team|everyone|hi|ok)\b/i;

// The text without what it quotes: "> lines", "quoted words", and copied chat up to the next empty line.
function ownWords(text) {
	let copied = false;
	return text.split('\n').filter((line) => {
		if (!line.trim()) copied = false;
		else if (!LABEL.test(line) && COPIED_CHAT.test(line)) copied = true;
		return !copied && !line.trimStart().startsWith('>');
	}).join('\n').replace(/"[^"]*"|[“„][^“„”]*”|(?<!\w)'(?:[^']|'(?=\w)){0,500}'(?!\w)/g, ' ');
}

export function soundsLikeDecision(text) {
	const plain = ownWords(text.replace(/[’‘]/g, "'").replace(/[^\S\n]+/g, ' ')).toLowerCase();
	return plain.split(/(?<=[.!?]) |\n/).some((sentence) => CLEAR.some((rule) => rule.test(sentence)) && !UNSURE.some((rule) => rule.test(sentence)));
}
