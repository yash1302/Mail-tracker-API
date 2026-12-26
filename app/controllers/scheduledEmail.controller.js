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
import { requireActiveGmailAccount } from "../services/gmail.services.js";
import { getAttachmentsMetaByDraftIdService } from "../services/draft.services.js";
import { sendEmailController } from "./gmail.controller.js";
import { createHttpError } from "../../common/httpError.js";
import { parseAddresses } from "../../common/email.js";
import {
  LIMITS,
  optionalString,
  parseIdList,
  requireContent,
  requireId,
} from "../../common/validate.js";
import {
  parseBooleanFlag,
  parseOnMissing,
  parseRecipientsInput,
  preparePersonalizedSend,
} from "../services/personalization.services.js";

const { uploadFilesToCloudinary } = utils;
const { SCHEDULED, SENT, PARTIALLY_SENT, FAILED, CANCELLED } =
  SCHEDULED_EMAIL_STATUS;

const MAX_SCHEDULE_DAYS_AHEAD = 365;
const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MINUTES = 5;
// a send that has been "Processing" longer than this is treated as interrupted
const STALE_PROCESSING_MINUTES = 15;

const parseTimezone = (value) => {
  if (!value) return null;
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return value;
  } catch {
    throw createHttpError(400, "timezone is not valid");
  }
};

const parseScheduledAt = (value) => {
  const date = dayjs(value);
  if (!value || !date.isValid()) {
    throw createHttpError(400, "scheduledAt must be a valid ISO date-time");
  }
  if (!date.isAfter(dayjs())) {
    throw createHttpError(400, "scheduledAt must be in the future");
  }
  if (date.isAfter(dayjs().add(MAX_SCHEDULE_DAYS_AHEAD, "day"))) {
    throw createHttpError(
      400,
      `scheduledAt cannot be more than ${MAX_SCHEDULE_DAYS_AHEAD} days ahead`,
    );
  }
  return date.toDate();
};

const mapToObject = (value) =>
  value instanceof Map ? Object.fromEntries(value) : value || {};

// Personalization settings from a request, falling back to the stored ones on edit.
const readPersonalization = (body = {}, existing = null) => ({
  recipients:
    body.recipients !== undefined
      ? parseRecipientsInput(body.recipients)
      : (existing?.recipients || []).map((r) => ({
          email: r.email,
          variables: mapToObject(r.variables),
        })),
  onMissing:
    body.onMissing !== undefined
      ? parseOnMissing(body.onMissing)
      : existing?.onMissing || "reject",
  useContacts: parseBooleanFlag(body.useContacts, existing?.useContacts ?? true),
  guessFromEmail: parseBooleanFlag(
    body.guessFromEmail,
    existing?.guessFromEmail ?? false,
  ),
  saveContacts: parseBooleanFlag(
    body.saveContacts,
    existing?.saveContacts ?? true,
  ),
});

// Checks placeholders now, so a problem shows up when scheduling instead of
// as a failed send later. Throws 422 like a normal send.
const validatePersonalization = (userId, account, email) =>
  preparePersonalizedSend({
    userId,
    senderEmail: account.email,
    subject: email.subject,
    html: email.htmlBody,
    to: email.to,
    recipients: email.personalization.recipients,
    onMissing: email.personalization.onMissing,
    useContacts: email.personalization.useContacts,
    guess: email.personalization.guessFromEmail,
  });

const formatScheduledEmail = (email) => ({
  id: email._id,
  gmailAccountId: email.gmailAccountId,
  to: email.to,
  cc: email.cc,
  bcc: email.bcc,
  recipients: (email.recipients || []).map((r) => ({
    email: r.email,
    variables: mapToObject(r.variables),
  })),
  onMissing: email.onMissing || "reject",
  useContacts: email.useContacts ?? true,
  guessFromEmail: email.guessFromEmail ?? false,
  saveContacts: email.saveContacts ?? true,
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
  const personalization = readPersonalization(body);
  const subject = optionalString(body.subject, "subject", LIMITS.subject) || "";
  const html = optionalString(body.body, "body") || "";
  const attachmentIds = parseIdList(body.attachmentIds, "attachmentIds");
  let to = parseAddresses(body.to, "to");
  const cc = parseAddresses(body.cc, "cc");
  const bcc = parseAddresses(body.bcc, "bcc");
  const timezone = parseTimezone(body.timezone);
  if (!to.length) to = personalization.recipients.map((r) => r.email);
  if (!to.length) throw createHttpError(400, "At least one recipient is required");
  requireContent({
    subject,
    body: html,
    attachments: files.length + attachmentIds.length,
  });

  const scheduledAt = parseScheduledAt(body.scheduledAt);

  const account = await requireActiveGmailAccount(body.gmailAccountId, userId);

  // before uploading files, so a 422 does not leave orphan uploads
  await validatePersonalization(userId, account, {
    subject,
    htmlBody: html,
    to,
    personalization,
  });

  // copy chosen draft attachments + upload new files now, so the scheduled
  // email does not depend on in-memory uploads or on the draft later on
  const draftAttachments =
    attachmentIds.length
      ? await getAttachmentsMetaByDraftIdService(
          userId,
          body.draftId,
          attachmentIds,
        )
      : [];
  const uploadedAttachments = await uploadFilesToCloudinary(files);

  const scheduledEmail = await createScheduledEmailService({
    userId,
    gmailAccountId: body.gmailAccountId,
    to,
    cc,
    bcc,
    subject,
    htmlBody: html,
    bodyPreview: stripHtml(html).slice(0, 200),
    attachmentsMeta: [...draftAttachments, ...uploadedAttachments],
    draftId: body.draftId ? requireId(body.draftId, "draftId") : null,
    ...personalization,
    scheduledAt,
    nextAttemptAt: scheduledAt,
    timezone,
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
    throw createHttpError(400, "Invalid status filter");
  }
  if (gmailAccountId) requireId(gmailAccountId, "gmailAccountId");
  const emails = await getScheduledEmailsService({
    userId,
    gmailAccountId,
    status,
  });
  return emails.map(formatScheduledEmail);
};

// GET /api/schedule/:scheduledEmailId
export const getScheduledEmailController = async (userId, scheduledEmailId) => {
  requireId(scheduledEmailId, "scheduledEmailId");
  const email = await getScheduledEmailByIdService(scheduledEmailId, userId);
  if (!email) throw createHttpError(404, "Scheduled email not found");
  return formatScheduledEmail(email);
};

// PUT /api/schedule/:scheduledEmailId — edit or reschedule (only while Scheduled)
export const updateScheduledEmailController = async (
  userId,
  scheduledEmailId,
  body = {},
  files = [],
) => {
  requireId(scheduledEmailId, "scheduledEmailId");
  const existing = await getScheduledEmailByIdService(scheduledEmailId, userId);
  if (!existing) throw createHttpError(404, "Scheduled email not found");
  if (existing.status !== SCHEDULED) {
    throw createHttpError(409, `Cannot edit an email that is ${existing.status}`);
  }

  const update = {};
  const personalization = readPersonalization(body, existing);

  if (body.scheduledAt !== undefined) {
    update.scheduledAt = parseScheduledAt(body.scheduledAt);
    update.nextAttemptAt = update.scheduledAt;
  }
  if (body.to !== undefined || body.recipients !== undefined) {
    update.to =
      body.to !== undefined ? parseAddresses(body.to, "to") : [...existing.to];
    if (!update.to.length) {
      update.to = personalization.recipients.map((r) => r.email);
    }
    if (!update.to.length) {
      throw createHttpError(400, "At least one recipient is required");
    }
  }
  if (body.cc !== undefined) update.cc = parseAddresses(body.cc, "cc");
  if (body.bcc !== undefined) update.bcc = parseAddresses(body.bcc, "bcc");
  if (body.subject !== undefined) {
    update.subject = optionalString(body.subject, "subject", LIMITS.subject) || "";
  }
  if (body.body !== undefined) {
    update.htmlBody = optionalString(body.body, "body") || "";
    update.bodyPreview = stripHtml(update.htmlBody).slice(0, 200);
  }
  requireContent({
    subject: update.subject ?? existing.subject,
    body: update.htmlBody ?? existing.htmlBody,
    attachments: files.length + existing.attachmentsMeta.length,
  });
  if (body.timezone !== undefined) update.timezone = parseTimezone(body.timezone);

  // re-check placeholders whenever something they depend on changed
  const personalizationKeys = [
    "to", "subject", "body", "recipients", "onMissing", "useContacts",
    "guessFromEmail", "saveContacts",
  ];
  if (personalizationKeys.some((k) => body[k] !== undefined)) {
    Object.assign(update, personalization);
    const account = await requireActiveGmailAccount(
      String(existing.gmailAccountId),
      userId,
    );
    await validatePersonalization(userId, account, {
      subject: update.subject ?? existing.subject,
      htmlBody: update.htmlBody ?? existing.htmlBody,
      to: update.to ?? existing.to,
      personalization,
    });
  }

  // existingAttachments: JSON list of attachment ids (or objects with _id) to keep
  if (body.existingAttachments !== undefined || files.length) {
    let kept = existing.attachmentsMeta;
    if (body.existingAttachments !== undefined) {
      const keepIds = parseIdList(body.existingAttachments, "existingAttachments");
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
  if (!updated) throw createHttpError(409, "Email is already being sent");

  return formatScheduledEmail(updated);
};

// PATCH /api/schedule/:scheduledEmailId/cancel
export const cancelScheduledEmailController = async (
  userId,
  scheduledEmailId,
) => {
  requireId(scheduledEmailId, "scheduledEmailId");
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
    if (!existing) throw createHttpError(404, "Scheduled email not found");
    throw createHttpError(409, `Cannot cancel an email that is ${existing.status}`);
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
      String(email.gmailAccountId),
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
      {
        recipients: (email.recipients || []).map((r) => ({
          email: r.email,
          variables: mapToObject(r.variables),
        })),
        onMissing: email.onMissing || "reject",
        useContacts: email.useContacts ?? true,
        guessFromEmail: email.guessFromEmail ?? false,
        saveContacts: email.saveContacts ?? true,
      },
    );

    // Nobody got it and the reason is temporary, so it is safe to try again.
    if (!result.success && result.results.every((r) => r.retryable)) {
      if (email.attempts < MAX_ATTEMPTS) throw new Error(result.results[0].error);
    }

    const results = [
      ...result.results.map((r) => ({
        recipient: r.recipient,
        success: r.success,
        error: r.error || r.warning || null,
      })),
      // not sent because a value was missing and onMissing is "skip"
      ...result.skipped.map((s) => ({
        recipient: s.email,
        success: false,
        skipped: true,
        error: `Skipped, missing: ${s.missing.join(", ")}`,
      })),
    ];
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
    // no recipient got the email (the send failed before it started, or Gmail
    // was down for all of them), so retrying cannot send duplicates
    const message = error?.message || String(error);
    // 4xx (e.g. 422: a saved contact value used at schedule time was deleted)
    // will fail the same way again, so don't retry those
    const isClientError = error?.statusCode >= 400 && error?.statusCode < 500;
    const canRetry = !isClientError && email.attempts < MAX_ATTEMPTS;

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
