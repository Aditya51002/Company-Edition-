import { AppError, AuthenticationError, AuthorizationError, ValidationError } from '../utils/AppError.js';
import { toPublicError } from '../utils/publicError.js';

function normalizeZodError(error) {
	const issues = error?.issues || [];
	const details = issues.map((issue) => ({
		path: issue.path || [],
		message: issue.message,
	}));

	return {
		statusCode: 400,
		code: 'VALIDATION_ERROR',
		message: details[0]?.message || 'Validation failed',
		details,
	};
}

function normalizeMongooseError(error) {
	if (error?.name === 'CastError') {
		return {
			statusCode: 400,
			code: 'INVALID_ID',
			message: 'Invalid identifier provided',
			details: { field: error.path, value: error.value },
		};
	}

	if (error?.name === 'ValidationError') {
		return {
			statusCode: 400,
			code: 'MONGOOSE_VALIDATION_ERROR',
			message: error.message,
			details: error.errors,
		};
	}

	return {
		statusCode: 500,
		code: 'DATABASE_ERROR',
		message: 'Database operation failed',
		details: error?.message,
	};
}

function normalizeJwtError(error) {
	return {
		statusCode: 401,
		code: 'UNAUTHORIZED',
		message: 'Invalid or expired token',
		details: error?.message,
	};
}

function normalizeMulterError(error) {
	const statusCode = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
	const tooLarge = `${error.fileName ? `"${error.fileName}": ` : ''}File is too large (max 10 MB)`;
	const message = error.code === 'LIMIT_FILE_SIZE' ? tooLarge : error.message;
	return { statusCode, code: error.code || 'UPLOAD_ERROR', message };
}

function normalizeError(error) {
	if (error?.name === 'MulterError') {
		return normalizeMulterError(error);
	}

	// From reading the body. Its text quotes the body, which can hold a password or a token.
	if (error?.type?.startsWith?.('entity.')) {
		const tooLarge = error.type === 'entity.too.large';
		return { statusCode: tooLarge ? 413 : 400, code: 'INVALID_BODY', message: tooLarge ? 'The request is too large' : 'The request could not be read' };
	}

	if (error instanceof AppError) {
		return {
			statusCode: error.statusCode,
			code: error.code,
			message: error.message,
			details: error.details,
		};
	}

	if (error instanceof ValidationError) {
		return {
			statusCode: error.statusCode,
			code: error.code,
			message: error.message,
			details: error.details,
		};
	}

	if (error instanceof AuthenticationError || error instanceof AuthorizationError) {
		return {
			statusCode: error.statusCode,
			code: error.code,
			message: error.message,
			details: error.details,
		};
	}

	if (error?.name === 'ZodError') {
		return normalizeZodError(error);
	}

	if (error?.name === 'MongooseError' || error?.name === 'CastError' || error?.name === 'ValidationError') {
		return normalizeMongooseError(error);
	}

	if (error?.name === 'JsonWebTokenError' || error?.name === 'TokenExpiredError') {
		return normalizeJwtError(error);
	}

	return {
		statusCode: 500,
		code: 'INTERNAL_SERVER_ERROR',
		message: 'Internal server error',
		details: error?.message,
	};
}

export default function errorMiddleware(err, req, res, next) {
	if (err?.code === 'CAPABILITY_DENIED' || err?.name === 'WorkspacePolicyViolation') {
		return res.status(403).json({
			success: false,
			code: 'CAPABILITY_DENIED',
			message: err.message || 'This workspace does not permit this type of AI request.',
			requiredCapability: err.requiredCapability || 'CODE_REVIEW',
			enabledCapabilities: err.enabledCapabilities || [],
			blockedCapabilities: err.blockedCapabilities || [],
			risk: err.risk || 'MEDIUM',
		});
	}

	const normalized = normalizeError(err);

	// Server faults: the details go to the log, the person gets a fixed message with a request ID.
	if (normalized.statusCode >= 500) {
		const safe = err?.isPublic ? err : toPublicError(err, { context: { path: req?.originalUrl, method: req?.method } });
		normalized.message = safe.message;
		normalized.details = undefined;
	}

	const payload = {
		success: false,
		message: normalized.message,
		error: {
			code: normalized.code,
			statusCode: normalized.statusCode,
			details: normalized.details,
		},
	};

	res.status(normalized.statusCode).json(payload);
}
