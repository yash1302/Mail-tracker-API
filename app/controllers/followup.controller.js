import { google } from "googleapis";
import utils, {
  addTrackingPixel,
  getGmailThreadUrl,
  getOAuthClient,
  replaceLinksWithTracking,
  previewText,
  sanitizeEmailHtml,
  stripHtml,
} from "../../common/utils.js";
import {
  getGmailAccountByIdService,
  requireActiveGmailAccount,
  updateTrackedEmailService,
} from "../services/gmail.services.js";
import {
  getFollowUpsService,
  updateFollowUpService,
} from "../services/followup.services.js";
import followupModel from "../models/followup.model.js";
import messageModel from "../models/messageModel.js";
import { v4 as uuidv4 } from "uuid";
import { getAttachmentsMetaByDraftIdService } from "../services/draft.services.js";
import { createHttpError } from "../../common/httpError.js";
import { normalizeEmail } from "../../common/email.js";
import { buildRawEmail } from "../../common/mime.js";
import {
  optionalString,
  requireContent,
  requireId,
} from "../../common/validate.js";
import { preparePersonalizedSend } from "../services/personalization.services.js";
const { downloadFileFromUrl } = utils;

export const getFollowUpsController = async (userId, gmailAccountId) => {
  requireId(gmailAccountId, "gmailAccountId");
  const account = await getGmailAccountByIdService(gmailAccountId, userId);
  const followUps = await getFollowUpsService(userId, gmailAccountId);
  const data = followUps.map((followUp) => ({
    ...followUp,
    gmailUrl: getGmailThreadUrl(account?.email, followUp.threadId),
  }));

  return {
    success: true,
    total: data.length,
    data,
  };
};

const STATUS_UPDATES = {
  // The website calls this "Stop following up". It stays active, so the list
  // still shows it with a Resume button.
  snooze: () => ({ status: "Stopped", isActive: true, stoppedReason: "MANUAL" }),
  dismiss: () => ({ status: "Stopped", isActive: false, stoppedReason: "MANUAL" }),
  complete: () => ({
    status: "Completed",
    isActive: false,
    stoppedReason: "MANUAL",
    lastFollowUpSentAt: new Date(),
  }),
  resume: () => ({ status: "Pending", isActive: true }),
};

export const updateFollowUpStatusController = async (
  userId,
  followUpId,
  action,
) => {
  requireId(followUpId, "followUpId");
  if (action !== "replied" && !Object.hasOwn(STATUS_UPDATES, action)) {
    const actions = ["replied", ...Object.keys(STATUS_UPDATES)].join(", ");
    throw createHttpError(400, `action must be one of: ${actions}`);
  }

  // The user says the person replied, for a reply the add-on did not see.
  if (action === "replied") {
    const followUp = await followupModel.findOne({ _id: followUpId, userId });
    if (!followUp) throw createHttpError(404, "Follow-up not found");

    const { threadId, gmailAccountId } = followUp;
    await updateTrackedEmailService(threadId, userId, gmailAccountId);
    await updateFollowUpService(threadId, userId, gmailAccountId);
    return followupModel.findById(followUp._id);
  }

  const update = STATUS_UPDATES[action]();

  const updated = await followupModel.findOneAndUpdate(
    { _id: followUpId, userId },
    { $set: update },
    { new: true },
  );
  if (!updated) throw createHttpError(404, "Follow-up not found");
  return updated;
};

export const sendFollowUpController = async (
  userId,
  messageId,
  gmailAccountId,
  html,
  files = [],
  attachmentIds = [],
  draftId = null,
) => {
  try {
    requireId(messageId, "messageId");
    requireContent({
      body: optionalString(html, "body"),
      attachments: files.length + attachmentIds.length,
    });
    const account = await requireActiveGmailAccount(gmailAccountId, userId);

    const email = await messageModel.findOne({
      _id: messageId,
      userId,
      gmailAccountId,
    });
    if (!email) throw createHttpError(404, "Message not found");

    // Answering a reply goes to the person who wrote it.
    const isAnswer = email.direction === "incoming";
    const to = isAnswer ? [email.from] : email.to;

    const auth = getOAuthClient(account.refreshToken);

    const gmail = google.gmail({
      version: "v1",
      auth,
    });

    const hasReply = await messageModel.exists({
      threadId: email.threadId,
      userId,
      gmailAccountId,
      $or: [{ type: "reply", direction: "incoming" }, { isReplied: true }],
    });

    // 🔥 DECIDE TYPE
    const finalType = hasReply ? "reply" : "followup";

    // The newest Message-ID the add-on has seen keeps this email in the
    // recipient's thread.
    const known = await messageModel
      .find({
        threadId: email.threadId,
        userId,
        gmailAccountId,
        rfcMessageId: { $ne: null },
      })
      .lean();
    const time = (m) => new Date(m.sentAt || m.receivedAt).getTime();
    const gmailMessageId = known.sort((a, b) => time(b) - time(a))[0]
      ?.rfcMessageId;

    const trackingId = uuidv4();

    let finalHtml = html;

    // {{placeholders}} in a follow-up are filled with the values used for the
    // original email (plus saved contact data and built-ins). Throws 422 if a
    // value is missing, before anything is sent.
    const [recipientEmail] = to || [];
    if (recipientEmail) {
      const storedVariables =
        email.variables instanceof Map
          ? Object.fromEntries(email.variables)
          : email.variables || {};
      const prepared = await preparePersonalizedSend({
        userId,
        senderEmail: account.email,
        subject: "",
        html: finalHtml,
        to: [recipientEmail],
        recipients: [
          { email: normalizeEmail(recipientEmail), variables: storedVariables },
        ],
        onMissing: "reject",
      });
      if (prepared.active) {
        finalHtml = prepared.byEmail.get(normalizeEmail(recipientEmail)).html;
      }
    }

    finalHtml = sanitizeEmailHtml(finalHtml);
    finalHtml = replaceLinksWithTracking(finalHtml, trackingId);
    finalHtml = addTrackingPixel(finalHtml, trackingId);

    const originalSubject = email.subject || "";
    const subject = /^re:/i.test(originalSubject)
      ? originalSubject
      : `Re: ${originalSubject}`.trim();

    let storedAttachments = [];
    if (attachmentIds.length) {
      storedAttachments = await getAttachmentsMetaByDraftIdService(
        userId,
        draftId,
        attachmentIds,
      );
    }

    const processedFiles = files.map((file) => ({
      filename: file.originalname,
      mimeType: file.mimetype,
      base64: file.buffer.toString("base64"),
    }));

    const storedFilesWithBuffer = await Promise.all(
      storedAttachments.map(async (file) => {
        const buffer = await downloadFileFromUrl(file.url);
        return { ...file, base64: buffer.toString("base64") };
      }),
    );

    const response = await gmail.users.messages
      .send({
        userId: "me",
        requestBody: {
          raw: buildRawEmail({
            from: account.email,
            to,
            cc: email.cc,
            bcc: email.bcc,
            subject,
            html: finalHtml,
            inReplyTo: gmailMessageId,
            attachments: [...storedFilesWithBuffer, ...processedFiles],
          }),
          threadId: email.threadId,
        },
      })
      .catch((error) => {
        throw createHttpError(502, `The follow-up was not sent: ${error.message}`);
      });

    const result = {
      success: true,
      message:
        finalType === "reply"
          ? "Reply sent successfully"
          : "Follow-up sent successfully",
    };

    // The email is out, so a problem from here on is not a failed send.
    try {
      await messageModel.create({
        userId,
        gmailAccountId,
        threadId: email.threadId,
        gmailMessageId: response.data.id,
        type: finalType,
        direction: "outgoing",
        from: account.email,
        to,
        cc: email.cc,
        bcc: email.bcc,
        subject,
        htmlBody: finalHtml,
        textBody: stripHtml(finalHtml),
        bodyPreview: previewText(finalHtml),
        trackingId,
        attachmentsMeta: [
          ...storedAttachments,
          ...processedFiles.map((f) => ({
            filename: f.filename,
            mimeType: f.mimeType,
            size: f.base64.length,
          })),
        ],
        sentAt: new Date(),
      });
      if (finalType === "followup") {
        await followupModel.findOneAndUpdate(
          { threadId: email.threadId, userId, gmailAccountId },
          {
            $inc: { followUpCount: 1 },
            $set: {
              lastFollowUpSentAt: new Date(),
              nextFollowUpDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
              status: "Pending",
              isActive: true,
            },
          },
        );
      }
      return result;
    } catch (error) {
      console.error("Follow-up sent but not saved:", error.message);
      return {
        ...result,
        warning: "Sent, but it could not be saved to your history",
      };
    }
  } catch (error) {
    console.error("Send Follow-up Error:", error.message);
    throw error;
  }
};
