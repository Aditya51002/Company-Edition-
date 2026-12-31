// The running socket server, or null in tests and scripts. In its own file, so a service can use it without importing the
// services that index.js starts, which would be a circle.
let ioInstance = null;

export const getIO = () => ioInstance;

export function setIO(io) {
	ioInstance = io;
}
