import mongoose from 'mongoose';
import requireOrgFilter from './plugins/requireOrgFilter.js';

const { Schema } = mongoose;

export const MAX_STATEMENT_LENGTH = 500;
export const MAX_REASON_LENGTH = 500;

// What was decided never changes afterwards: only the status and the withdrawal are written later.
const fixed = (definition) => ({ ...definition, immutable: true });

const decisionSchema = new Schema(
	{
		orgId: fixed({ type: Schema.Types.ObjectId, ref: 'Organization', required: true }),
		group: fixed({ type: Schema.Types.ObjectId, ref: 'Group', required: true }),
		statement: fixed({ type: String, required: true, trim: true, maxlength: MAX_STATEMENT_LENGTH }),
		message: fixed({ type: Schema.Types.ObjectId, ref: 'Message', required: true }),
		// Who wrote the message and when. Not the person who marked it as a decision: that is confirmedBy, at createdAt.
		decidedBy: fixed({ type: Schema.Types.ObjectId, ref: 'User', required: true }),
		decidedAt: fixed({ type: Date, required: true }),
		confirmedBy: fixed({ type: Schema.Types.ObjectId, ref: 'User', required: true }),
		replaces: fixed({ type: Schema.Types.ObjectId, ref: 'Decision' }),
		status: { type: String, enum: ['active', 'replaced', 'withdrawn'], default: 'active' },
		withdrawnBy: { type: Schema.Types.ObjectId, ref: 'User' },
		withdrawnAt: { type: Date },
		withdrawReason: { type: String, trim: true, maxlength: MAX_REASON_LENGTH },
	},
	{ timestamps: true }
);

// The database itself allows one active decision per message and one replacement per decision.
decisionSchema.index({ message: 1 }, { unique: true, partialFilterExpression: { status: 'active' } });
decisionSchema.index({ replaces: 1 }, { unique: true, partialFilterExpression: { replaces: { $type: 'objectId' } } });
decisionSchema.index({ orgId: 1, group: 1, createdAt: -1, _id: -1 });

decisionSchema.plugin(requireOrgFilter);

const Decision = mongoose.models.Decision || mongoose.model('Decision', decisionSchema);

export default Decision;
