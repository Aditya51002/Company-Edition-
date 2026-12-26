import mongoose from 'mongoose';
import requireOrgFilter from './plugins/requireOrgFilter.js';

const { Schema } = mongoose;

const documentMetadataSchema = new Schema(
	{
		pageCount: { type: Number, min: 0 },
		language: { type: String, trim: true, maxlength: 32 },
		chunkCount: { type: Number, min: 0 },
		embeddingModel: { type: String, trim: true, maxlength: 128 },
		summary: { type: String, trim: true, maxlength: 20000 },
	},
	{ _id: false, strict: false }
);

const documentSchema = new Schema(
	{
		orgId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true, index: true },
		group: { type: Schema.Types.ObjectId, ref: 'Group', required: true },
		uploadedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
		name: { type: String, required: true, trim: true, maxlength: 255 },
		originalName: { type: String, required: true, trim: true, maxlength: 255 },
		mimeType: { type: String, required: true, trim: true, maxlength: 150 },
		size: { type: Number, required: true, min: 0 },
		storage: {
			provider: { type: String, required: true, trim: true, maxlength: 64 },
			key: { type: String, required: true, trim: true },
			url: { type: String, required: true, trim: true },
			bucket: { type: String, trim: true, default: null },
			fileId: { type: String, trim: true, default: null },
			// Set for private files; legacy public files (before migrate-private-files.js) only have url.
			filePath: { type: String, trim: true, default: null },
		},
		processingStatus: {
			type: String,
			enum: ['uploaded', 'queued', 'processing', 'ready', 'failed'],
			default: 'uploaded',
		},
		vectorIds: { type: [String], default: [] },
		metadata: { type: documentMetadataSchema, default: () => ({}) },
		version: { type: Number, default: 1, min: 1 },
		deletedAt: { type: Date, default: null },
		deletionPending: { type: Boolean, default: false, index: true },
		uploadedAt: { type: Date, default: Date.now },
	},
	{ timestamps: true, toJSON: { virtuals: true }, toObject: { virtuals: true } }
);

documentSchema.virtual('groupId').get(function groupId() {
	return this.group?._id || this.group || null;
});

documentSchema.index({ orgId: 1, group: 1, uploadedAt: -1 });
documentSchema.index({ group: 1, processingStatus: 1 });
documentSchema.index({ uploadedBy: 1, uploadedAt: -1 });

documentSchema.plugin(requireOrgFilter);

const Document = mongoose.models.Document || mongoose.model('Document', documentSchema);

export default Document;
