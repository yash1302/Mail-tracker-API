import multer from "multer";
import { createHttpError } from "../../common/httpError.js";

const MB = 1024 * 1024;
const MAX_FILES = 20;
const MAX_ATTACHMENT_MB = 25; // Gmail's limit for one email

// Turns multer's errors into a 413 or 400 instead of a 500.
const withUploadErrors = (upload, maxMb) => (req, res, next) =>
  upload(req, res, (error) => {
    const total = (req.files || []).reduce((sum, file) => sum + file.size, 0);
    if (error?.code === "LIMIT_FILE_SIZE" || total > maxMb * MB) {
      return next(createHttpError(413, `Files can be at most ${maxMb} MB in total`));
    }
    next(error && createHttpError(400, error.message));
  });

const memoryUpload = (maxMb, files) =>
  multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxMb * MB, files },
  });

export const uploadAttachments = withUploadErrors(
  memoryUpload(MAX_ATTACHMENT_MB, MAX_FILES).array("files"),
  MAX_ATTACHMENT_MB,
);

export const uploadSheet = withUploadErrors(memoryUpload(5, 1).single("file"), 5);
