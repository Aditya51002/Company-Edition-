import 'dotenv/config';
import { createServer } from 'node:http';
import connectDatabase from './src/config/database.js';
import app from './src/app.js';
import { assertJwtSecret } from './src/config/jwt.js';
import { startTemporaryPasswordClock } from './src/services/auth.service.js';
import Message from './src/models/Message.js';
import documentProcessor from './src/services/rag/documentProcessor.service.js';
import { startDocumentDeletionRetries } from './src/services/document.service.js';
import { initializeSocketServer } from './src/socket/index.js';

const PORT = process.env.PORT || 5000;

async function startServer() {
	if (!process.env.AI_SERVICE_TOKEN) {
		throw new Error('AI_SERVICE_TOKEN is not defined');
	}
	assertJwtSecret();
	await connectDatabase();
	await Message.init(); // the unique index that stops double posts must exist before the first send
	await startTemporaryPasswordClock();
	startDocumentDeletionRetries();
	await documentProcessor.resumePending();
	const httpServer = createServer(app);
	initializeSocketServer(httpServer);
	httpServer.listen(PORT, () => {
		console.log(`Server running on port ${PORT}`);
	});
}

startServer().catch((error) => {
	console.error('Failed to start server:', error);
	process.exit(1);
});

