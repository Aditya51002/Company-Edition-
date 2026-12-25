import mongoose from 'mongoose';
import requireOrgFilter from './plugins/requireOrgFilter.js';

const { Schema } = mongoose;

const departmentSchema = new Schema(
	{
		orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
		name: { type: String, required: true, trim: true, maxlength: 80 },
		slug: { type: String, required: true, trim: true, lowercase: true },
		managerIds: { type: [Schema.Types.ObjectId], ref: 'User', default: [] },
		defaultGroupId: { type: Schema.Types.ObjectId, ref: 'Group', default: null },
		archived: { type: Boolean, default: false },
	},
	{ timestamps: true }
);

departmentSchema.index({ orgId: 1, slug: 1 }, { unique: true });
departmentSchema.plugin(requireOrgFilter);

const Department = mongoose.models.Department || mongoose.model('Department', departmentSchema);

export default Department;
