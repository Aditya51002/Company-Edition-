// Where a typed message goes. Only the exact word "@AI" at the start asks the AI.
export function routeMessage(input) {
  const text = input.trim();
  const mention = /^@ai(?=\s|$)/i.exec(text);
  return mention ? { to: 'ai', text: text.slice(mention[0].length).trim() } : { to: 'group', text };
}
