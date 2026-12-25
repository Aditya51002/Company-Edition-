import mongoose from 'mongoose';
import requireOrgFilter from './plugins/requireOrgFilter.js';

const { Schema } = mongoose;

const auditLogSchema = new Schema(
	{
		orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
		actorId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
		action: { type: String, required: true, trim: true },
		targetType: { type: String, trim: true, default: null },
		targetId: { type: String, trim: true, default: null },
		meta: { type: Schema.Types.Mixed, default: {} },
		ip: { type: String, default: null },
	},
	{ timestamps: { createdAt: true, updatedAt: false } }
);

auditLogSchema.index({ orgId: 1, createdAt: -1 });
auditLogSchema.plugin(requireOrgFilter);

const AuditLog = mongoose.models.AuditLog || mongoose.model('AuditLog', auditLogSchema);

export default AuditLog;
