import express from "express";
import {
  connectGmail,
  deleteGmailAccountController,
  getDashboardKPIController,
  getEmailsController,
  getGmailAccountsController,
  oauthCallback,
  sendEmailController,
  trackClickController,
  trackOpenController,
} from "../controllers/gmail.controller.js";
import { gmailRoutesConstants } from "../../constants/routes.constants.js";
import { responseHandler } from "../../common/messageHandlers.js";
import { uploadAttachments } from "../middleware/multer.js";
import { createHttpError } from "../../common/httpError.js";
import { parseAddresses } from "../../common/email.js";
import {
  LIMITS,
  optionalString,
  parseIdList,
  requireContent,
} from "../../common/validate.js";
import { runOnce } from "../services/limit.services.js";
import { authenticateJwtToken } from "../../middleware/authentication.middleware.js";
import {
  parseBooleanFlag,
  parseOnMissing,
  parseRecipientsInput,
} from "../services/personalization.services.js";

const {
  CONNECT,
  OAUTH2CALLBACK,
  GMAIL_ACCOUNT,
  SEND_EMAIL,
  OPEN_EMAIL_TRACKING,
  CLICK_LINK_TRACKING,
  GET_EMAILS,
  DASHBOARD_KPI,
} = gmailRoutesConstants;

const gmailRoutes = express.Router();

// userId always comes from the JWT (res.locals.id), never from the request.

gmailRoutes.get(CONNECT, connectGmail);

gmailRoutes.get(OAUTH2CALLBACK, oauthCallback);

gmailRoutes.get(GMAIL_ACCOUNT, authenticateJwtToken, async (req, res, next) => {
  try {
    const { id } = res.locals;
    const result = await getGmailAccountsController(id);
    res.status(200).json(new responseHandler(result));
  } catch (error) {
    next(error);
  }
});

gmailRoutes.delete(
  GMAIL_ACCOUNT,
  authenticateJwtToken,
  async (req, res, next) => {
    try {
      const { id: userId } = res.locals;
      const { gmailAccountId } = req?.body || {};
      const result = await deleteGmailAccountController(userId, gmailAccountId);
      res.status(200).json(new responseHandler(result));
    } catch (error) {
      next(error);
    }
  },
);

gmailRoutes.post(
  SEND_EMAIL,
  authenticateJwtToken,
  uploadAttachments,
  async (req, res, next) => {
    try {
      const { body } = req;
      const { id: userId } = res.locals;
      const files = req.files || [];
      const subject = optionalString(body.subject, "subject", LIMITS.subject);
      const html = optionalString(body.body, "body");
      const attachmentIds = parseIdList(body.attachmentIds, "attachmentIds");
      requireContent({
        subject,
        body: html,
        attachments: files.length + attachmentIds.length,
      });
      const to = parseAddresses(body.to, "to");
      const cc = parseAddresses(body.cc, "cc");
      const bcc = parseAddresses(body.bcc, "bcc");
      const personalization = {
        recipients: parseRecipientsInput(body.recipients),
        onMissing: parseOnMissing(body.onMissing),
        useContacts: parseBooleanFlag(body.useContacts, true),
        guessFromEmail: parseBooleanFlag(body.guessFromEmail, false),
        saveContacts: parseBooleanFlag(body.saveContacts, true),
      };

      const result = await runOnce(
        { userId, action: "send", body, files },
        async () => {
          const sent = await sendEmailController(
            to,
            cc,
            bcc,
            subject,
            html,
            body.gmailAccountId,
            userId,
            attachmentIds,
            files,
            body.draftId,
            [],
            personalization,
          );
          if (!sent.success) {
            const { results } = sent;
            throw createHttpError(
              502,
              `The email was not sent: ${results[0].error}`,
              { results },
            );
          }
          return sent;
        },
      );
      res.status(200).json(new responseHandler(result));
    } catch (error) {
      next(error);
    }
  },
);

gmailRoutes.get(OPEN_EMAIL_TRACKING, trackOpenController);

gmailRoutes.get(CLICK_LINK_TRACKING, trackClickController);

gmailRoutes.get(GET_EMAILS, authenticateJwtToken, async (req, res, next) => {
  try {
    const { id: userId } = res.locals;
    const { gmailAccountId } = req.query;
    const emails = await getEmailsController(userId, gmailAccountId);
    res.status(200).json(new responseHandler(emails));
  } catch (error) {
    next(error);
  }
});

gmailRoutes.get(DASHBOARD_KPI, authenticateJwtToken, async (req, res, next) => {
  try {
    const { id: userId } = res.locals;
    const { gmailAccountId, filter } = req.query;
    const kpiData = await getDashboardKPIController(
      userId,
      gmailAccountId,
      filter,
    );
    res.status(200).json(new responseHandler(kpiData));
  } catch (error) {
    next(error);
  }
});

export default gmailRoutes;
