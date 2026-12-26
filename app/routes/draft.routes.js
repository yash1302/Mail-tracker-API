import express from "express";
import { draftRoutesConstants } from "../../constants/routes.constants.js";
import {
  createDraftController,
  deleteDraftController,
  getAllDraftsController,
  updateDraftController,
} from "../controllers/draft.controller.js";
import { responseHandler } from "../../common/messageHandlers.js";
import { uploadAttachments } from "../middleware/multer.js";
import { isId } from "../../common/validate.js";
import { authenticateJwtToken } from "../../middleware/authentication.middleware.js";

const draftRoutes = express.Router();
// userId always comes from the JWT (res.locals.id), never from the request.
const { GET_DRAFTS, CREATE_DRAFT, UPDATE_DRAFT, DELETE_DRAFT } =
  draftRoutesConstants;

draftRoutes.post(
  CREATE_DRAFT,
  authenticateJwtToken,
  uploadAttachments,
  async (req, res, next) => {
    try {
      const files = req?.files || [];
      const body = req?.body || {};
      const result = await createDraftController(res.locals.id, files, body);
      res.status(200).json(new responseHandler(result));
    } catch (error) {
      next(error);
    }
  },
);

draftRoutes.get(GET_DRAFTS, authenticateJwtToken, async (req, res, next) => {
  try {
    const { id: userId } = res.locals;
    const { gmailAccountId } = req?.query || {};

    const result = await getAllDraftsController(userId, gmailAccountId);
    res.status(200).json(new responseHandler(result));
  } catch (error) {
    next(error);
  }
});

draftRoutes.put(UPDATE_DRAFT, authenticateJwtToken, uploadAttachments, async (req, res, next) => {
  try {
    const { id } = req.query;
    const body = req.body;
    const files = req.files || [];
    const result = await updateDraftController(res.locals.id, id, body, files);
    res.status(200).json(new responseHandler(result));
  } catch (error) {
    next(error);
  }
});

draftRoutes.delete(DELETE_DRAFT, authenticateJwtToken, async (req, res, next) => {
  try {
    const { draftId } = req.params;
    // The website sends the text ":id" in the path and the real id in ?id=
    const id = isId(draftId) ? draftId : (req.query.id ?? draftId);
    const result = await deleteDraftController(res.locals.id, id);
    res.status(200).json(new responseHandler(result));
  } catch (error) {
    next(error);
  }
});

export default draftRoutes;
