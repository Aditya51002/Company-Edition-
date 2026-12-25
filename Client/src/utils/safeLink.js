// Links written by the AI may only open a web page or an email.
export function isSafeLink(url) {
  return /^(https?:|mailto:)/i.test(String(url || ''));
}
