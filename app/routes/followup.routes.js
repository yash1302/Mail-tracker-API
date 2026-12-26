import express from "express";
import { responseHandler } from "../../common/messageHandlers.js";
import { followUpRoutesConstants } from "../../constants/routes.constants.js";
import {
  getFollowUpsController,
  sendFollowUpController,
  updateFollowUpStatusController,
} from "../controllers/followup.controller.js";
import { authenticateJwtToken } from "../../middleware/authentication.middleware.js";
import { uploadAttachments } from "../middleware/multer.js";
import { parseIdList } from "../../common/validate.js";
import { runOnce } from "../services/limit.services.js";
const { GET_FOLLOWUPS, UPDATE_FOLLOWUP_STATUS, SEND_FOLLOWUP } =
  followUpRoutesConstants;

const followUpRoutes = express.Router();

// userId always comes from the JWT (res.locals.id), never from the request.

followUpRoutes.get(
  GET_FOLLOWUPS,
  authenticateJwtToken,
  async (req, res, next) => {
    try {
      const { id: userId } = res.locals;
      const { gmailAccountId } = req?.query || {};
      const result = await getFollowUpsController(userId, gmailAccountId);
      res.status(200).json(new responseHandler(result));
    } catch (error) {
      next(error);
    }
  },
);

followUpRoutes.patch(
  UPDATE_FOLLOWUP_STATUS,
  authenticateJwtToken,
  async (req, res, next) => {
    try {
      const { followUpId } = req.params;
      const { action } = req.body;
      const result = await updateFollowUpStatusController(
        res.locals.id,
        followUpId,
        action,
      );
      res.status(200).json(new responseHandler(result));
    } catch (error) {
      next(error);
    }
  },
);

followUpRoutes.post(
  SEND_FOLLOWUP,
  authenticateJwtToken,
  uploadAttachments,
  async (req, res, next) => {
    try {
      const { body } = req;
      const { id: userId } = res.locals;
      const files = req.files || [];
      const attachmentIds = parseIdList(body.attachmentIds, "attachmentIds");
      const result = await runOnce(
        { userId, action: "follow-up", body, files },
        () =>
          sendFollowUpController(
            userId,
            body.messageId,
            body.gmailAccountId,
            body.body,
            files,
            attachmentIds,
            body.draftId,
          ),
      );
      res.status(200).json(new responseHandler(result));
    } catch (error) {
      next(error);
    }
  },
);

export default followUpRoutes;
