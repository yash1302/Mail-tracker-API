import messageModel from "../models/messageModel.js";
import {
  cleanReplyBody,
  previewText,
  sanitizeReplyHtml,
  stripHtml,
  textToHtml,
} from "../../common/utils.js";
import { updateFollowUpService } from "./followup.services.js";
import { updateTrackedEmailService } from "./gmail.services.js";

export const getHeader = (message, name) =>
  message?.payload?.headers?.find(
    (h) => h.name.toLowerCase() === name.toLowerCase(),
  )?.value;

const getAddress = (value = "") =>
  (value.match(/<([^<>]+)>/)?.[1] || value).trim().toLowerCase();

// "Address not found" and similar messages from a mail server.
const isBounce = (message, from) =>
  /^(mailer-daemon|postmaster)@/.test(from) ||
  !!getHeader(message, "X-Failed-Recipients");

export const isIncomingMessage = (message, accountEmail) => {
  const from = getAddress(getHeader(message, "From"));
  return (
    !!from && from !== accountEmail.toLowerCase() && !isBounce(message, from)
  );
};

// The body can be nested, for example when the reply has attachments.
const findBody = (part, mimeType) => {
  if (!part) return "";
  if (part.mimeType === mimeType && part.body?.data && !part.filename) {
    return Buffer.from(part.body.data, "base64").toString("utf8");
  }
  for (const child of part.parts || []) {
    const body = findBody(child, mimeType);
    if (body) return body;
  }
  return "";
};

const getReplyHtml = (message) => {
  const html = findBody(message.payload, "text/html");
  if (html) return sanitizeReplyHtml(cleanReplyBody(html));
  const text = findBody(message.payload, "text/plain");
  return textToHtml(text.split(/^On .+wrote:\s*$/m)[0].trim());
};

// Saves the replies found in one tracked thread and completes its follow-up.
// Safe to call again with the same messages. Returns how many were new.
export const recordRepliesService = async ({ account, threadId, messages }) => {
  const userId = account.userId;
  const gmailAccountId = account._id;
  const replies = messages.filter((m) => isIncomingMessage(m, account.email));
  if (!replies.length) return 0;

  let added = 0;
  for (const reply of replies) {
    const htmlBody = getReplyHtml(reply);
    const textBody = stripHtml(htmlBody);
    const to = getHeader(reply, "To");

    try {
      const result = await messageModel.updateOne(
        { userId, gmailAccountId, gmailMessageId: reply.id },
        {
          $setOnInsert: {
            threadId,
            type: "reply",
            direction: "incoming",
            from: getHeader(reply, "From"),
            to: to ? [to] : [],
            subject: getHeader(reply, "Subject"),
            htmlBody,
            textBody,
            bodyPreview: previewText(htmlBody),
            rfcMessageId: getHeader(reply, "Message-ID"),
            isReplied: true,
            receivedAt: new Date(Number(reply.internalDate)),
          },
        },
        { upsert: true },
      );
      added += result.upsertedCount;
    } catch (error) {
      // Another request saved the same reply at the same moment.
      if (error.code !== 11000) throw error;
    }
  }

  await updateTrackedEmailService(threadId, userId, gmailAccountId);
  // Only a new reply completes the follow-up, so reopening an old reply
  // does not undo a follow-up the user resumed.
  if (added) await updateFollowUpService(threadId, userId, gmailAccountId);
  return added;
};

// Keeps the Message-ID of our own sent mail, which later follow-ups refer to.
export const saveMessageIdsService = async ({ account, messages }) => {
  for (const message of messages) {
    const rfcMessageId = getHeader(message, "Message-ID");
    if (!rfcMessageId) continue;
    await messageModel.updateOne(
      {
        userId: account.userId,
        gmailAccountId: account._id,
        gmailMessageId: message.id,
      },
      { $set: { rfcMessageId } },
    );
  }
};
