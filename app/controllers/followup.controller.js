import { google } from "googleapis";
import {
  addTrackingPixel,
  getGmailThreadUrl,
  getOAuthClient,
  linkifyIfNeeded,
  replaceLinksWithTracking,
  sanitizeEmailHtml,
  stripHtml,
} from "../../common/utils.js";
import {
  checkRepliesService,
  getGmailAccountByIdService,
  updateTrackedEmailService,
} from "../services/gmail.services.js";
import {
  getFollowUpsService,
  updateFollowUpService,
} from "../services/followup.services.js";
import {
  getHeader,
  recordRepliesService,
} from "../services/reply.services.js";
import { hasMailboxAccess } from "../config/gmailAccess.js";
import followupModel from "../models/followup.model.js";
import messageModel from "../models/messageModel.js";
import { v4 as uuidv4 } from "uuid";
import { getAttachmentsMetaByDraftIdService } from "../services/draft.services.js";
import utils from "../../common/utils.js";
import { createHttpError } from "../../common/httpError.js";
import {
  normalizeEmail,
  preparePersonalizedSend,
} from "../services/personalization.services.js";
const { downloadFileFromUrl } = utils;

export const checkRepliesController = async (userId, gmailAccountId) => {
  try {
    const account = await getGmailAccountByIdService(gmailAccountId, userId);
    if (!account) throw createHttpError(404, "Gmail account not found");

    const emails = await checkRepliesService(userId, gmailAccountId);

    if (!emails.length) {
      return {
        success: true,
        totalChecked: 0,
        repliesFound: 0,
        data: [],
      };
    }

    const auth = getOAuthClient(account.refreshToken);

    const gmail = google.gmail({
      version: "v1",
      auth,
    });

    const results = [];

    for (const email of emails) {
      try {
        const thread = await gmail.users.threads.get({
          userId: "me",
          id: email.threadId,
        });

        const replies = await recordRepliesService({
          account,
          threadId: email.threadId,
          messages: thread.data.messages || [],
        });

        if (!replies) continue;

        results.push({
          threadId: email.threadId,
          subject: email.subject,
          replied: true,
        });
      } catch (err) {
        console.error("Error checking thread:", err.message);
      }
    }

    return {
      success: true,
      totalChecked: emails.length,
      repliesFound: results.length,
      data: results,
    };
  } catch (error) {
    console.error("Check Replies Error:", error);
    return {
      success: false,
      message: "Failed to check replies",
    };
  }
};

export const getFollowUpsController = async (userId, gmailAccountId) => {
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

export const updateFollowUpStatusController = async (
  userId,
  followUpId,
  action,
) => {
  // The user says the person replied, for a reply the add-on did not see.
  if (action === "replied") {
    const followUp = await followupModel.findOne({ _id: followUpId, userId });
    if (!followUp) throw createHttpError(404, "Follow-up not found");

    const { threadId, gmailAccountId } = followUp;
    await updateTrackedEmailService(threadId, userId, gmailAccountId);
    await updateFollowUpService(threadId, userId, gmailAccountId);
    return followupModel.findById(followUp._id);
  }

  let update = {};

  if (action === "snooze") {
    update = { status: "Stopped", isActive: true, stoppedReason: "MANUAL" };
  }

  if (action === "dismiss") {
    update = { status: "Stopped", isActive: false, stoppedReason: "MANUAL" };
  }

  if (action === "complete") {
    update = {
      status: "Completed",
      isActive: false,
      stoppedReason: "MANUAL",
      lastFollowUpSentAt: new Date(),
    };
  }

  if (action === "resume") {
    update = { status: "Pending", isActive: true };
  }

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
    if (attachmentIds.length > 0 && !draftId) {
      throw new Error("draftId is required when using attachmentIds");
    }

    const account = await getGmailAccountByIdService(gmailAccountId, userId);
    if (!account) throw new Error("Gmail account not found");

    const email = await messageModel.findOne({
      _id: messageId,
      userId,
      gmailAccountId,
    });
    if (!email) throw new Error("Message not found");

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

    // The last email's Message-ID keeps this one in the recipient's thread.
    let gmailMessageId;
    if (hasMailboxAccess()) {
      const thread = await gmail.users.threads.get({
        userId: "me",
        id: email.threadId,
      });
      gmailMessageId = getHeader(thread.data.messages?.at(-1), "Message-ID");
    } else {
      // Without mailbox access, use the newest one the add-on has seen.
      const known = await messageModel
        .find({
          threadId: email.threadId,
          userId,
          gmailAccountId,
          rfcMessageId: { $ne: null },
        })
        .lean();
      const time = (m) => new Date(m.sentAt || m.receivedAt).getTime();
      gmailMessageId = known.sort((a, b) => time(b) - time(a))[0]?.rfcMessageId;
    }

    const trackingId = uuidv4();

    let finalHtml = html;

    // {{placeholders}} in a follow-up are filled with the values used for the
    // original email (plus saved contact data and built-ins). Throws 422 if a
    // value is missing, before anything is sent.
    const [recipientEmail] = email.to || [];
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
    // finalHtml = linkifyIfNeeded(finalHtml);
    finalHtml = replaceLinksWithTracking(finalHtml, trackingId);
    finalHtml = addTrackingPixel(finalHtml, trackingId);

    const subject = email.subject.startsWith("Re:")
      ? email.subject
      : `Re: ${email.subject}`;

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
        return { ...file, buffer };
      }),
    );

    const outerBoundary = `mixed_${Date.now()}`;
    const innerBoundary = `alt_${Date.now()}`;

    const headers = [
      `To: ${email.to.join(", ")}`,
      email.cc?.length ? `Cc: ${email.cc.join(", ")}` : null,
      email.bcc?.length ? `Bcc: ${email.bcc.join(", ")}` : null,
      `Subject: ${subject}`,
      `From: ${account.email}`,
      gmailMessageId ? `In-Reply-To: ${gmailMessageId}` : null,
      gmailMessageId ? `References: ${gmailMessageId}` : null,
      `Date: ${new Date().toUTCString()}`,
      "MIME-Version: 1.0",
      `Content-Type: multipart/mixed; boundary="${outerBoundary}"`,
    ].filter(Boolean);

    const alternativePart = [
      `--${outerBoundary}`,
      `Content-Type: multipart/alternative; boundary="${innerBoundary}"`,
      "",
      `--${innerBoundary}`,
      `Content-Type: text/plain; charset="UTF-8"`,
      "",
      stripHtml(finalHtml),
      "",
      `--${innerBoundary}`,
      `Content-Type: text/html; charset="UTF-8"`,
      "",
      finalHtml,
      "",
      `--${innerBoundary}--`,
      "",
    ].join("\r\n");

    const attachmentParts = [];

    for (const file of storedFilesWithBuffer) {
      attachmentParts.push(
        [
          `--${outerBoundary}`,
          `Content-Type: ${file.mimeType}; name="${file.filename}"`,
          "Content-Transfer-Encoding: base64",
          `Content-Disposition: attachment; filename="${file.filename}"`,
          "",
          file.buffer.toString("base64"),
          "",
        ].join("\r\n"),
      );
    }

    for (const file of processedFiles) {
      attachmentParts.push(
        [
          `--${outerBoundary}`,
          `Content-Type: ${file.mimeType}; name="${file.filename}"`,
          "Content-Transfer-Encoding: base64",
          `Content-Disposition: attachment; filename="${file.filename}"`,
          "",
          file.base64,
          "",
        ].join("\r\n"),
      );
    }

    const message = [
      headers.join("\r\n"),
      "",
      alternativePart,
      ...attachmentParts,
      `--${outerBoundary}--`,
    ].join("\r\n");

    const encodedMessage = Buffer.from(message)
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");

    const response = await gmail.users.messages.send({
      userId: "me",
      requestBody: {
        raw: encodedMessage,
        threadId: email.threadId,
      },
    });

    await messageModel.create({
      userId,
      gmailAccountId,
      threadId: email.threadId,
      gmailMessageId: response.data.id,
      type: finalType,
      direction: "outgoing",

      from: account.email,
      to: email.to,
      cc: email.cc,
      bcc: email.bcc,

      subject,
      htmlBody: finalHtml,
      textBody: stripHtml(finalHtml),
      bodyPreview: stripHtml(finalHtml).slice(0, 200),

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

    return {
      success: true,
      message:
        finalType === "reply"
          ? "Reply sent successfully"
          : "Follow-up sent successfully",
    };
  } catch (error) {
    console.error("Send Follow-up Error:", error);
    return {
      success: false,
      message: error.message || "Failed to send follow-up",
      // e.g. { missingVariables: [{ email, missing: ["company"] }] }
      ...(error.details !== undefined && { details: error.details }),
    };
  }
};
