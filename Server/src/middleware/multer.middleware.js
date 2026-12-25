import multer from 'multer';
import { DOC_REFUSED, UPLOAD_CONSTANTS } from '../constants/upload.js';
import { ValidationError } from '../utils/AppError.js';

const storage = multer.memoryStorage();

const fileFilter = (req, file, cb) => {
	req.currentFileName = file.originalname; // the size limit error does not say which file
	const refuse = (reason) => cb(new ValidationError(`"${file.originalname}": ${reason}`));

	const extension = file.originalname.slice(file.originalname.lastIndexOf('.')).toLowerCase();
	const mimeType = file.mimetype?.toLowerCase();

	if (extension === '.doc') {
		return refuse(DOC_REFUSED);
	}

	if (!UPLOAD_CONSTANTS.ALLOWED_EXTENSIONS.includes(extension)) {
		return refuse('Unsupported file extension');
	}

	if (!UPLOAD_CONSTANTS.ALLOWED_MIME_TYPES.includes(mimeType)) {
		return refuse('Unsupported file type');
	}

	cb(null, true);
};

const upload = multer({
	storage,
	limits: {
		fileSize: UPLOAD_CONSTANTS.MAX_FILE_SIZE_BYTES,
		files: UPLOAD_CONSTANTS.MAX_FILES,
	},
	fileFilter,
});

const receive = upload.array('documents', UPLOAD_CONSTANTS.MAX_FILES);

export const uploadDocuments = (req, res, next) => receive(req, res, (error) => {
	if (error?.code === 'LIMIT_FILE_SIZE') error.fileName = req.currentFileName;
	next(error);
});
export default uploadDocuments;
