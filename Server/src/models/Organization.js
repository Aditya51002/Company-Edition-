import mongoose from 'mongoose';
import { RESERVED_SLUGS, SLUG_PATTERN } from '../constants/reservedSlugs.js';

const { Schema } = mongoose;

const organizationSchema = new Schema(
	{
		name: { type: String, required: true, trim: true, maxlength: 100 },
		slug: {
			type: String,
			required: true,
			lowercase: true,
			trim: true,
			match: [SLUG_PATTERN, 'Workspace URL must be 3-40 lowercase letters, numbers or dashes'],
			validate: { validator: (value) => !RESERVED_SLUGS.includes(value), message: 'This workspace URL is reserved' },
		},
		status: { type: String, enum: ['active', 'suspended'], default: 'active' },
		ownerId: { type: Schema.Types.ObjectId, ref: 'User' },
		settings: {
			allowEmployeeGroupCreation: { type: Boolean, default: true },
			aiEnabled: { type: Boolean, default: true },
		},
		// See aiSwitch.service.js.
		aiRun: { type: Number, default: 0 },
		aiResume: { type: Boolean },
		// Set while the company's search data must still be deleted. See searchData.service.js.
		searchDeletionAskedAt: { type: Date },
		searchDeletedAt: { type: Date },
	},
	{ timestamps: true }
);

organizationSchema.index({ slug: 1 }, { unique: true });

const Organization = mongoose.models.Organization || mongoose.model('Organization', organizationSchema);

export default Organization;
