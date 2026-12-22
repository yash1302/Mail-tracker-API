import dayjs from "dayjs";
import utils, { stripHtml } from "../../common/utils.js";
import { SCHEDULED_EMAIL_STATUS } from "../models/scheduledEmail.model.js";
import {
  claimDueScheduledEmailService,
  createScheduledEmailService,
  failStaleProcessingEmailsService,
  finishScheduledEmailService,
  getScheduledEmailByIdService,
  getScheduledEmailsService,
  updatePendingScheduledEmailService,
} from "../services/scheduledEmail.services.js";
import { getGmailAccountByIdService } from "../services/gmail.services.js";
import { getAttachmentsMetaByDraftIdService } from "../services/draft.services.js";
import { sendEmailController } from "./gmail.controller.js";

const { uploadFilesToCloudinary } = utils;
const { SCHEDULED, SENT, PARTIALLY_SENT, FAILED, CANCELLED } =
  SCHEDULED_EMAIL_STATUS;

const MAX_SCHEDULE_DAYS_AHEAD = 365;
const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MINUTES = 5;
// a send that has been "Processing" longer than this is treated as interrupted
const STALE_PROCESSING_MINUTES = 15;

const httpError = (statusCode, message) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
};

// multipart/form-data sends arrays as JSON strings; JSON bodies send real arrays
const parseList = (value) => {
  if (value === undefined || value === null || value === "") return [];
  if (Array.isArray(value)) return value.filter(Boolean);
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter(Boolean) : [parsed];
  } catch {
    return String(value)
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean);
  }
};

const parseScheduledAt = (value) => {
  const date = dayjs(value);
  if (!value || !date.isValid()) {
    throw httpError(400, "scheduledAt must be a valid ISO date-time");
  }
  if (!date.isAfter(dayjs())) {
    throw httpError(400, "scheduledAt must be in the future");
  }
  if (date.isAfter(dayjs().add(MAX_SCHEDULE_DAYS_AHEAD, "day"))) {
    throw httpError(
      400,
      `scheduledAt cannot be more than ${MAX_SCHEDULE_DAYS_AHEAD} days ahead`,
    );
  }
  return date.toDate();
};

const formatScheduledEmail = (email) => ({
  id: email._id,
  gmailAccountId: email.gmailAccountId,
  to: email.to,
  cc: email.cc,
  bcc: email.bcc,
  subject: email.subject,
  htmlBody: email.htmlBody,
  bodyPreview: email.bodyPreview,
  attachments: email.attachmentsMeta || [],
  scheduledAt: email.scheduledAt,
  timezone: email.timezone,
  status: email.status,
  attempts: email.attempts,
  lastError: email.lastError,
  sentAt: email.sentAt,
  cancelledAt: email.cancelledAt,
  results: email.results || [],
  createdAt: email.createdAt,
  updatedAt: email.updatedAt,
});

// POST /api/schedule
export const scheduleEmailController = async (userId, body = {}, files = []) => {
  const to = parseList(body.to);
  if (!to.length) throw httpError(400, "At least one recipient is required");
  if (!body.gmailAccountId) throw httpError(400, "gmailAccountId is required");

  const scheduledAt = parseScheduledAt(body.scheduledAt);

  const account = await getGmailAccountByIdService(body.gmailAccountId, userId);
  if (!account || !account.isActive) {
    throw httpError(404, "Gmail account not found");
  }

  // copy chosen draft attachments + upload new files now, so the scheduled
  // email does not depend on in-memory uploads or on the draft later on
  const attachmentIds = parseList(body.attachmentIds);
  const draftAttachments =
    body.draftId && attachmentIds.length
      ? await getAttachmentsMetaByDraftIdService(body.draftId, attachmentIds)
      : [];
  const uploadedAttachments = await uploadFilesToCloudinary(files);

  const html = body.body || "";

  const scheduledEmail = await createScheduledEmailService({
    userId,
    gmailAccountId: body.gmailAccountId,
    to,
    cc: parseList(body.cc),
    bcc: parseList(body.bcc),
    subject: body.subject || "",
    htmlBody: html,
    bodyPreview: stripHtml(html).slice(0, 200),
    attachmentsMeta: [
      ...draftAttachments.map(({ filename, mimeType, size, url }) => ({
        filename,
        mimeType,
        size,
        url,
      })),
      ...uploadedAttachments,
    ],
    draftId: body.draftId || null,
    scheduledAt,
    nextAttemptAt: scheduledAt,
    timezone: body.timezone || null,
  });

  return formatScheduledEmail(scheduledEmail);
};

// GET /api/schedule
export const getScheduledEmailsController = async (
  userId,
  gmailAccountId,
  status,
) => {
  if (status && !Object.values(SCHEDULED_EMAIL_STATUS).includes(status)) {
    throw httpError(400, "Invalid status filter");
  }
  const emails = await getScheduledEmailsService({
    userId,
    gmailAccountId,
    status,
  });
  return emails.map(formatScheduledEmail);
};

// GET /api/schedule/:scheduledEmailId
export const getScheduledEmailController = async (userId, scheduledEmailId) => {
  const email = await getScheduledEmailByIdService(scheduledEmailId, userId);
  if (!email) throw httpError(404, "Scheduled email not found");
  return formatScheduledEmail(email);
};

// PUT /api/schedule/:scheduledEmailId — edit or reschedule (only while Scheduled)
export const updateScheduledEmailController = async (
  userId,
  scheduledEmailId,
  body = {},
  files = [],
) => {
  const existing = await getScheduledEmailByIdService(scheduledEmailId, userId);
  if (!existing) throw httpError(404, "Scheduled email not found");
  if (existing.status !== SCHEDULED) {
    throw httpError(409, `Cannot edit an email that is ${existing.status}`);
  }

  const update = {};

  if (body.scheduledAt !== undefined) {
    update.scheduledAt = parseScheduledAt(body.scheduledAt);
    update.nextAttemptAt = update.scheduledAt;
  }
  if (body.to !== undefined) {
    update.to = parseList(body.to);
    if (!update.to.length) {
      throw httpError(400, "At least one recipient is required");
    }
  }
  if (body.cc !== undefined) update.cc = parseList(body.cc);
  if (body.bcc !== undefined) update.bcc = parseList(body.bcc);
  if (body.subject !== undefined) update.subject = body.subject;
  if (body.body !== undefined) {
    update.htmlBody = body.body;
    update.bodyPreview = stripHtml(body.body).slice(0, 200);
  }
  if (body.timezone !== undefined) update.timezone = body.timezone || null;

  // existingAttachments: JSON list of attachment ids (or objects with _id) to keep
  if (body.existingAttachments !== undefined || files.length) {
    let kept = existing.attachmentsMeta;
    if (body.existingAttachments !== undefined) {
      const keepIds = parseList(body.existingAttachments).map((a) =>
        String(a?._id ?? a),
      );
      kept = existing.attachmentsMeta.filter((a) =>
        keepIds.includes(a._id.toString()),
      );
    }
    const uploaded = await uploadFilesToCloudinary(files);
    update.attachmentsMeta = [...kept, ...uploaded];
  }

  const updated = await updatePendingScheduledEmailService(
    scheduledEmailId,
    userId,
    update,
  );
  // status changed between the read and the write (dispatcher picked it up)
  if (!updated) throw httpError(409, "Email is already being sent");

  return formatScheduledEmail(updated);
};

// PATCH /api/schedule/:scheduledEmailId/cancel
export const cancelScheduledEmailController = async (
  userId,
  scheduledEmailId,
) => {
  const updated = await updatePendingScheduledEmailService(
    scheduledEmailId,
    userId,
    { status: CANCELLED, cancelledAt: new Date() },
  );
  if (!updated) {
    const existing = await getScheduledEmailByIdService(
      scheduledEmailId,
      userId,
    );
    if (!existing) throw httpError(404, "Scheduled email not found");
    throw httpError(409, `Cannot cancel an email that is ${existing.status}`);
  }
  return formatScheduledEmail(updated);
};

// Sends one claimed scheduled email through the normal send pipeline
// (tracking pixel, link tracking, thread/message/follow-up records).
const dispatchScheduledEmail = async (email) => {
  try {
    const result = await sendEmailController(
      email.to,
      email.cc,
      email.bcc,
      email.subject,
      email.htmlBody,
      email.gmailAccountId,
      email.userId,
      [],
      [],
      null,
      email.attachmentsMeta.map(({ filename, mimeType, size, url }) => ({
        filename,
        mimeType,
        size,
        url,
      })),
    );

    // sendEmailController returns results in the same order as `to`
    const results = (result?.results || []).map((r, i) => ({
      recipient: email.to[i],
      success: !!r.success,
      error: r.error || null,
    }));
    const sentCount = results.filter((r) => r.success).length;

    let status = FAILED;
    if (sentCount === results.length && sentCount > 0) status = SENT;
    else if (sentCount > 0) status = PARTIALLY_SENT;

    await finishScheduledEmailService(email._id, {
      status,
      results,
      sentAt: sentCount > 0 ? new Date() : null,
      lastError:
        status === SENT
          ? null
          : results.find((r) => !r.success)?.error || "Sending failed",
    });

    return status;
  } catch (error) {
    // the send failed before any recipient was processed (e.g. account
    // disconnected, token revoked), so retrying cannot send duplicates
    const message = error?.message || String(error);
    const canRetry = email.attempts < MAX_ATTEMPTS;

    await finishScheduledEmailService(email._id, {
      status: canRetry ? SCHEDULED : FAILED,
      lastError: message,
      ...(canRetry && {
        nextAttemptAt: dayjs()
          .add(RETRY_DELAY_MINUTES * email.attempts, "minute")
          .toDate(),
      }),
    });

    return canRetry ? "Retrying" : FAILED;
  }
};

// Called by the cron every minute: sends every email whose time has come.
export const processDueScheduledEmailsController = async () => {
  await failStaleProcessingEmailsService(
    dayjs().subtract(STALE_PROCESSING_MINUTES, "minute").toDate(),
  );

  const summary = { processed: 0, sent: 0, partial: 0, failed: 0, retrying: 0 };

  let email = await claimDueScheduledEmailService();
  while (email) {
    const status = await dispatchScheduledEmail(email);
    summary.processed += 1;
    if (status === SENT) summary.sent += 1;
    else if (status === PARTIALLY_SENT) summary.partial += 1;
    else if (status === FAILED) summary.failed += 1;
    else summary.retrying += 1;

    email = await claimDueScheduledEmailService();
  }

  return summary;
};
