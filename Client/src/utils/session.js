// Decides what a tab does when the server says its login is no longer good.
// Kept free of imports so it can be tested on its own.

// True while this tab is changing its password: the old token stops working before the new one arrives.
export const session = { changingPassword: false };

// A rejection that says nothing about the login this browser holds now.
export function isStaleSession(usedToken, storedToken) {
  return session.changingPassword || Boolean(storedToken && usedToken !== storedToken);
}

// For the 'session:revoked' socket event: 'ignore', 'adopt' the stored token, 'wait' for it, or 'sign_out'.
export function revocationAction({ reason, socketToken, storedToken }) {
  if (session.changingPassword) return 'ignore';
  if (storedToken && storedToken !== socketToken) return 'adopt';
  // Another tab of this browser may be about to save the new token.
  return reason === 'password_changed' && storedToken ? 'wait' : 'sign_out';
}

const MESSAGES = {
  logged_out: 'You have been signed out',
  password_changed: 'Your password was changed. Please sign in again',
  expired: 'Your session has expired. Please sign in again',
};

export function revocationMessage(reason) {
  return MESSAGES[reason] || 'Your session was ended by an administrator';
}
