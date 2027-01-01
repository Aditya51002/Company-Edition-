import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { getAllowedOrigins } from './config/socket.js';
import { trustProxyHops } from './config/limits.js';
import authRoutes from './routes/auth.routes.js';
import groupRoutes from './routes/group.routes.js';
import messageRoutes from './routes/message.routes.js';
import decisionRoutes from './routes/decision.routes.js';
import catchUpRoutes from './routes/catchUp.routes.js';
import documentRoutes from './routes/document.routes.js';
import aiRoutes from './routes/ai.routes.js';
import notificationRoutes from './routes/notification.routes.js';
import orgRoutes from './routes/org.routes.js';
import integrationRoutes from './routes/integration.routes.js';
import departmentRoutes from './routes/department.routes.js';
import errorMiddleware from './middleware/error.middleware.js';
import { AuthorizationError } from './utils/AppError.js';

const app = express();
if (trustProxyHops()) app.set('trust proxy', trustProxyHops());

const allowedOrigins = getAllowedOrigins();
app.use(
	cors({
		origin: (origin, callback) => {
			if (!origin || allowedOrigins.includes(origin.replace(/\/+$/, ''))) {
				return callback(null, true);
			}
			return callback(new AuthorizationError('This origin is not allowed'));
		},
		credentials: true,
	})
);

app.use(helmet());

app.use(express.json({ limit: '1mb' })); // room for a 500-row employee import
app.use(express.urlencoded({ extended: true }));

app.get('/health', (req, res) => {
	res.json({ success: true, message: 'OK', data: { status: 'healthy' } });
});

app.get('/api/v1/health', (req, res) => {
	res.json({ success: true, status: 'healthy' });
});

app.use('/api/v1/auth', authRoutes);
app.use('/api/v1', groupRoutes);
app.use('/api/v1', messageRoutes);
app.use('/api/v1', decisionRoutes);
app.use('/api/v1', catchUpRoutes);
app.use('/api/v1', documentRoutes);
app.use('/api/v1', aiRoutes);
app.use('/api/v1', notificationRoutes);
app.use('/api/v1', orgRoutes);
app.use('/api/v1', integrationRoutes);
app.use('/api/v1', departmentRoutes);

app.use((req, res) => {
	res.status(404).json({ success: false, message: 'Route not found' });
});

app.use(errorMiddleware);

export default app;
