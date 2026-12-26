import express from "express";
import { personalizeRoutesConstants } from "../../constants/routes.constants.js";
import { responseHandler } from "../../common/messageHandlers.js";
import { uploadSheet } from "../middleware/multer.js";
import { authenticateJwtToken } from "../../middleware/authentication.middleware.js";
import {
  parseSheetController,
  previewPersonalizationController,
  validatePersonalizationController,
} from "../controllers/personalization.controller.js";

const { PARSE_SHEET, PREVIEW, VALIDATE } = personalizeRoutesConstants;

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
