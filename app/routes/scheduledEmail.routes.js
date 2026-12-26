import express from "express";
import { scheduleRoutesConstants } from "../../constants/routes.constants.js";
import { responseHandler } from "../../common/messageHandlers.js";
import { uploadAttachments } from "../middleware/multer.js";
import { runOnce } from "../services/limit.services.js";
import { authenticateJwtToken } from "../../middleware/authentication.middleware.js";
import {
  cancelScheduledEmailController,
  getScheduledEmailController,
  getScheduledEmailsController,
  scheduleEmailController,
  updateScheduledEmailController,
} from "../controllers/scheduledEmail.controller.js";

const {
  SCHEDULE_EMAIL,
  GET_SCHEDULED_EMAILS,
  GET_SCHEDULED_EMAIL,
  UPDATE_SCHEDULED_EMAIL,
  CANCEL_SCHEDULED_EMAIL,
} = scheduleRoutesConstants;

const scheduleRoutes = express.Router();

// userId always comes from the JWT (res.locals.id), never from the request,
// so a user can only see and change their own scheduled emails.

scheduleRoutes.post(
  SCHEDULE_EMAIL,
  authenticateJwtToken,
  uploadAttachments,
  async (req, res, next) => {
    try {
      const { id } = res.locals;
      const { body, files = [] } = req;
      const result = await runOnce(
        { userId: id, action: "schedule", body, files },
        () => scheduleEmailController(id, body, files),
      );
      res.status(201).json(new responseHandler(result));
    } catch (error) {
      next(error);
    }
  },
);

scheduleRoutes.get(
  GET_SCHEDULED_EMAILS,
  authenticateJwtToken,
  async (req, res, next) => {
    try {
      const { id } = res.locals;
      const { gmailAccountId, status } = req.query;
      const result = await getScheduledEmailsController(
        id,
        gmailAccountId,
        status,
      );
      res.status(200).json(new responseHandler(result));
    } catch (error) {
      next(error);
    }
  },
);

scheduleRoutes.get(
  GET_SCHEDULED_EMAIL,
  authenticateJwtToken,
  async (req, res, next) => {
    try {
      const { id } = res.locals;
      const result = await getScheduledEmailController(
        id,
        req.params.scheduledEmailId,
      );
      res.status(200).json(new responseHandler(result));
    } catch (error) {
      next(error);
    }
  },
);

scheduleRoutes.put(
  UPDATE_SCHEDULED_EMAIL,
  authenticateJwtToken,
  uploadAttachments,
  async (req, res, next) => {
    try {
      const { id } = res.locals;
      const result = await updateScheduledEmailController(
        id,
        req.params.scheduledEmailId,
        req.body || {},
        req.files || [],
      );
      res.status(200).json(new responseHandler(result));
    } catch (error) {
      next(error);
    }
  },
);

scheduleRoutes.patch(
  CANCEL_SCHEDULED_EMAIL,
  authenticateJwtToken,
  async (req, res, next) => {
    try {
      const { id } = res.locals;
      const result = await cancelScheduledEmailController(
        id,
        req.params.scheduledEmailId,
      );
      res.status(200).json(new responseHandler(result));
    } catch (error) {
      next(error);
    }
  },
);

export default scheduleRoutes;
