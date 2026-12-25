import mongoose from 'mongoose';
import requireOrgFilter from './plugins/requireOrgFilter.js';
import { isValidEmail } from '../validators/auth.validator.js';

const { Schema } = mongoose;

const userSchema = new Schema(
	{
		name: {
			type: String,
			trim: true,
			maxlength: [100, 'Name cannot exceed 100 characters'],
			default: function defaultName() {
				return this.username;
			},
		},
		orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
		loginId: {
			type: String,
			required: [true, 'Login ID is required'],
			lowercase: true,
			trim: true,
			match: [/^[a-z0-9._-]{3,40}$/, 'Login ID must be 3-40 lowercase letters, numbers, dots, dashes or underscores'],
		},
		orgRole: { type: String, enum: ['org_owner', 'org_admin', 'dept_manager', 'employee'], default: 'employee' },
		departmentIds: { type: [Schema.Types.ObjectId], ref: 'Department', default: [] },
		accountStatus: { type: String, enum: ['active', 'deactivated'], default: 'active' },
		mustChangePassword: { type: Boolean, default: false },
		tempPasswordExpiresAt: { type: Date, default: null },
		tokenVersion: { type: Number, default: 0 },
		passwordChangedAt: { type: Date, default: null },
		lastLoginAt: { type: Date, default: null },
		createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
		// Display handle only; not unique.
		username: {
			type: String,
			trim: true,
			default: function defaultUsername() {
				return this.loginId;
			},
			minlength: [3, 'Username must be at least 3 characters long'],
			maxlength: [50, 'Username cannot exceed 50 characters'],
		},
		email: {
			type: String,
			trim: true,
			lowercase: true,
			validate: [(value) => !value || isValidEmail(value), 'Please provide a valid email address'],
		},
		// `passwordHash` remains the persisted name used by the existing auth service.
		// The alias exposes the requested `password` model field without serializing it.
		passwordHash: {
			type: String,
			required: [true, 'Password is required'],
			select: false,
			alias: 'password',
		},
		avatar: { type: String, trim: true, default: null },
		bio: { type: String, trim: true, maxlength: 500, default: '' },
		presence: {
			type: String,
			enum: ['online', 'offline', 'away', 'busy'],
			default: 'offline',
		},
		lastSeen: { type: Date, default: null },
		isVerified: { type: Boolean, default: false },
		refreshToken: { type: String, select: false, default: null },
		notificationPreferences: {
			browser: { type: Boolean, default: true },
			categories: {
				chat: { type: Boolean, default: true },
				documents: { type: Boolean, default: true },
				ai: { type: Boolean, default: true },
				group: { type: Boolean, default: true },
				system: { type: Boolean, default: true },
			},
		},
	},
	{
		timestamps: true,
		toJSON: {
			virtuals: true,
			transform(_doc, ret) {
				delete ret.password;
				delete ret.passwordHash;
				delete ret.refreshToken;
				delete ret.__v;
				return ret;
			},
		},
		toObject: {
			virtuals: true,
			transform(_doc, ret) {
				delete ret.password;
				delete ret.passwordHash;
				delete ret.refreshToken;
				delete ret.__v;
				return ret;
			},
		},
	}
);

userSchema.index({ orgId: 1, loginId: 1 }, { unique: true });
userSchema.index({ orgId: 1, email: 1 }, { unique: true, partialFilterExpression: { email: { $type: 'string' } } });
userSchema.index({ orgId: 1, accountStatus: 1, name: 1 });
userSchema.plugin(requireOrgFilter);

const User = mongoose.models.User || mongoose.model('User', userSchema);

export default User;
