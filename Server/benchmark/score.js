// Fixed rules, no AI: is an answer right, and does it cite the right source?
const CITED = /sources?\s*#?\s*(\d{1,3}(?:\s*(?:,|and|&)\s*\d{1,3})*)/gi; // as the backend reads it

// The model likes special dashes, thin spaces and Markdown. They must not decide about right or wrong.
const plain = (text) => text.normalize('NFKC').replace(/[\u2010-\u2015\u2212]/g, '-').replace(/[\u2018\u2019]/g, "'").replace(/[*_`#]/g, '').replace(/[^\S\n]+/g, ' ').toLowerCase();

const DENIED = /\b(?:no|not|never|nobody|nothing|without|neither|fake|false)\b|n't\b/;

// What the answer says itself: without quoted words, denials, and what it says somebody else wrote.
function claims(text, reportedBy) {
	return text.replace(/^\s*>.*$/gm, '').replace(/"[^"]*"|[\u201c\u201e][^\u201c\u201d\u201e]*[\u201c\u201d]/g, ' ')
		.split(/[.!?;](?=\s|$)|\n|,? (?:but|however),? /)
		.filter((part) => !DENIED.test(part) && !reportedBy?.test(part));
}

export function isRight({ must, never = [], reportedBy }, answer) {
	const text = plain(answer);
	return must.every((rule) => rule.test(text)) && !claims(text, reportedBy).some((part) => never.some((rule) => rule.test(part)));
}

// sources: [{ n, key }], the key as in questions.js. null when the question has nothing to cite.
export function hasRightSource({ source }, answer, sources) {
	if (!source) return null;
	const cited = new Set([...answer.normalize('NFKC').matchAll(CITED)].flatMap(([, list]) => list.match(/\d+/g).map(Number)));
	return sources.some(({ n, key }) => cited.has(n) && source.includes(key));
}
