export const OPEN_MESSAGE = 'collix:open-message';

// Opens one message of a group, highlighted among its neighbours, from any page inside the app.
// MessageViewer does the showing; the server checks that this person may see it.
export function openMessage(groupId, messageId) {
  window.dispatchEvent(new CustomEvent(OPEN_MESSAGE, { detail: { groupId, messageId } }));
}
