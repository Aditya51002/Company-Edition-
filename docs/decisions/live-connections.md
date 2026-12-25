# Closing live connections

**Problem.** A live connection is checked when it opens, so leaving a group, logging out, changing a password or an expired token must end its access later.

**Options.**
- On a password change, keep the current tab's connection open and close the others, or close all of them and let the tab reconnect.
- Check every outgoing message against the database, or remove connections when something changes.

**Choice.**
- Act at the moment of the change: `removeUserFromGroupRoom` (one person loses one group), `closeGroupRoom` (a group closes), `revokeUserSessions` (every connection of a person ends). All are in `Server/src/socket/realtime.js`. New code that deletes a membership or ends a session must call one of them.
- A password change closes every connection. The tab that made it saves the new token and reconnects; it ignores the notice and stale 401 answers while the change is in flight.
- A connection closes when its token expires, using repeated timers for lifetimes over 24.8 days.
- A tab that is signed out by the server clears itself locally and does not call the logout route.

**Trade-off.** Another tab in the same browser waits up to 5 seconds for the new token. Rooms are per server.

**Revisit when** a second server instance is added, or sessions get their own ids so one device can be signed out alone.
