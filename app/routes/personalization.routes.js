import express from "express";
import multer from "multer";
import { personalizeRoutesConstants } from "../../constants/routes.constants.js";
import { responseHandler } from "../../common/messageHandlers.js";
import { createHttpError } from "../../common/httpError.js";
import { authenticateJwtToken } from "../../middleware/authentication.middleware.js";
import {
  parseSheetController,
  previewPersonalizationController,
  validatePersonalizationController,
} from "../controllers/personalization.controller.js";

const { PARSE_SHEET, PREVIEW, VALIDATE } = personalizeRoutesConstants;

const MAX_SHEET_BYTES = 5 * 1024 * 1024;

const sheetUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_SHEET_BYTES, files: 1 },
}).single("file");

// turns multer's "file too large" into a 413 instead of a 500
const uploadSheet = (req, res, next) =>
  sheetUpload(req, res, (error) => {
    if (error?.code === "LIMIT_FILE_SIZE") {
      return next(createHttpError(413, "The file is larger than 5 MB"));
    }
    if (error) return next(createHttpError(400, error.message));
    next();
  });

const personalizeRoutes = express.Router();

personalizeRoutes.post(
  PARSE_SHEET,
  authenticateJwtToken,
  uploadSheet,
  async (req, res, next) => {
    try {
      const result = await parseSheetController(req.file, req.body || {});
      res.status(200).json(new responseHandler(result));
    } catch (error) {
      next(error);
    }
  },
);

personalizeRoutes.post(PREVIEW, authenticateJwtToken, async (req, res, next) => {
  try {
    const { id } = res.locals;
    const result = await previewPersonalizationController(id, req.body || {});
    res.status(200).json(new responseHandler(result));
  } catch (error) {
    next(error);
  }
});

personalizeRoutes.post(VALIDATE, authenticateJwtToken, async (req, res, next) => {
  try {
    const { id } = res.locals;
    const result = await validatePersonalizationController(id, req.body || {});
    res.status(200).json(new responseHandler(result));
  } catch (error) {
    next(error);
  }
});

export default personalizeRoutes;
