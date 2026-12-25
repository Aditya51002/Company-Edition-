import AuditLog from '../models/AuditLog.js';
import defaultLogger from '../utils/logger.js';

// Fire-and-forget: an audit failure is logged and never breaks the caller. Never put secrets in meta.
export function record({ orgId, actorId = null, action, targetType = null, targetId = null, meta = {}, ip = null }, logger = defaultLogger) {
	void AuditLog.create({ orgId, actorId, action, targetType, targetId: targetId ? String(targetId) : null, meta, ip })
		.catch((error) => logger.error('Audit log write failed', { error, action, orgId: String(orgId) }));
}

export default { record };
