import imagekitProvider from './imagekit.provider.js';

export class StorageProvider {
	async uploadFile(_file, _options = {}) {
		throw new Error('Storage provider must implement uploadFile');
	}

	getSignedUrl(_storage, _expireSeconds) {
		throw new Error('Storage provider must implement getSignedUrl');
	}

	async deleteFile(_storageRef, _options = {}) {
		throw new Error('Storage provider must implement deleteFile');
	}
}

// Private files get a signed URL; legacy public files (not yet migrated) keep their public URL.
export function signedUrlFor(provider, storage, expireSeconds) {
	return storage?.filePath ? provider.getSignedUrl(storage, expireSeconds) : storage?.url || null;
}

export default imagekitProvider;
