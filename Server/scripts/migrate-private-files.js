// Re-uploads legacy public document files as private files under /collix/<orgId>/<groupId>/,
// then deletes the public copy. Idempotent and resumable: run it again after any failure.
//   node scripts/migrate-private-files.js [--dry-run] [--limit=100]
// Run after migrate-to-orgs.js (documents need orgId).
//
// Per document: 1) upload private copy  2) save new storage + storage.legacyFileId  3) delete public copy
// 4) unset legacyFileId. A crash after 2) is finished by the next run (step 3 only); a crash between
// 1) and 2) leaves an orphan private copy, which is harmless.
import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';

export async function migratePrivateFiles({ db = mongoose.connection.db, provider, fetchFile = fetch, dryRun = false, limit = Infinity, log = console.log }) {
	const documents = db.collection('documents');
	const summary = { dryRun, migrated: 0, cleanedUp: 0, failed: [] };

	// Resume: private copy saved, public copy not yet deleted.
	for (const doc of await documents.find({ 'storage.legacyFileId': { $type: 'string' } }).toArray()) {
		if (dryRun) { summary.cleanedUp += 1; continue; }
		try {
			await provider.deleteFile({ key: doc.storage.legacyFileId });
			await documents.updateOne({ _id: doc._id }, { $unset: { 'storage.legacyFileId': '' } });
			summary.cleanedUp += 1;
		} catch (error) {
			summary.failed.push({ documentId: doc._id.toString(), step: 'delete-public', error: error.message });
		}
	}

	const pending = documents.find({ orgId: { $exists: true }, 'storage.url': { $type: 'string' }, $or: [{ 'storage.filePath': null }, { 'storage.filePath': { $exists: false } }] });
	for await (const doc of pending) {
		if (summary.migrated + summary.failed.length >= limit) break;
		if (dryRun) { summary.migrated += 1; continue; }
		try {
			const response = await fetchFile(doc.storage.url);
			if (!response.ok) throw new Error(`download failed (${response.status})`);
			const buffer = Buffer.from(await response.arrayBuffer());
			const uploaded = await provider.uploadFile(
				{ buffer, originalname: doc.originalName || doc.name, mimetype: doc.mimeType, size: buffer.length },
				{ folder: `/collix/${doc.orgId}/${doc.group}/` },
			);
			await documents.updateOne({ _id: doc._id }, {
				$set: {
					'storage.provider': uploaded.provider,
					'storage.key': uploaded.key,
					'storage.url': uploaded.url,
					'storage.fileId': uploaded.fileId,
					'storage.filePath': uploaded.filePath,
					'storage.legacyFileId': doc.storage.key,
				},
			});
			await provider.deleteFile({ key: doc.storage.key });
			await documents.updateOne({ _id: doc._id }, { $unset: { 'storage.legacyFileId': '' } });
			summary.migrated += 1;
		} catch (error) {
			summary.failed.push({ documentId: doc._id.toString(), step: 'migrate', error: error.message });
		}
	}

	log(JSON.stringify(summary, null, 2));
	return summary;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
	const dryRun = process.argv.includes('--dry-run');
	const limitArg = process.argv.find((arg) => arg.startsWith('--limit='));
	if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not defined');
	const { default: provider } = await import('../src/providers/storage/imagekit.provider.js');
	mongoose.set('autoIndex', false);
	await mongoose.connect(process.env.MONGODB_URI);
	try {
		const summary = await migratePrivateFiles({ provider, dryRun, limit: limitArg ? Number(limitArg.split('=')[1]) : Infinity });
		if (summary.failed.length) process.exitCode = 1;
		console.log(dryRun ? 'Dry run: nothing was changed.' : 'Done. Re-run to retry any failures.');
	} finally {
		await mongoose.disconnect();
	}
}
