import { createHttpError } from "../../common/httpError.js";
import { sanitizeEmailHtml } from "../../common/utils.js";
import { getGmailAccountByIdService } from "../services/gmail.services.js";
import {
  buildRecipientContexts,
  isValidEmail,
  normalizeEmail,
  parseBooleanFlag,
  parseRecipientSheet,
  parseRecipientsInput,
  personalizeForRecipients,
} from "../services/personalization.services.js";

const MAX_PREVIEW = 500;

const parseList = (value) => {
  if (value === undefined || value === null || value === "") return [];
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return String(value).split(",").map((v) => v.trim()).filter(Boolean);
  }
};

// Shared by preview and validate: renders the template for every recipient.
const runPersonalization = async (userId, body = {}) => {
  if (!body.gmailAccountId) throw createHttpError(400, "gmailAccountId is required");
  const account = await getGmailAccountByIdService(body.gmailAccountId, userId);
  if (!account) throw createHttpError(404, "Gmail account not found");

  const recipients = parseRecipientsInput(body.recipients);
  let to = parseList(body.to).map(normalizeEmail);
  if (!to.length) to = recipients.map((r) => r.email);
  if (!to.length) throw createHttpError(400, "At least one recipient is required");

  const invalidEmails = to.filter((e) => !isValidEmail(e));

  const contexts = await buildRecipientContexts({
    userId,
    senderEmail: account.email,
    recipientEmails: to,
    recipientsInput: recipients,
    useContacts: parseBooleanFlag(body.useContacts, true),
    guess: parseBooleanFlag(body.guessFromEmail, false),
  });

  const result = personalizeForRecipients({
    subject: body.subject || "",
    html: body.body || "",
    contexts,
  });
  return { result, invalidEmails };
};

const summarize = ({ result, invalidEmails }) => {
  const missing = result.items
    .filter((i) => i.missing.length)
    .map((i) => ({ email: i.email, missing: i.missing }));
  return {
    personalized: result.active,
    variablesUsed: result.variablesUsed.map(({ key, hasFallback }) => ({
      key,
      required: !hasFallback,
    })),
    invalidPlaceholders: result.invalid,
    invalidEmails,
    total: result.items.length,
    readyCount: result.items.length - missing.length,
    missing,
    // true when a normal send (onMissing: "reject") would go through
    canSend:
      !result.invalid.length && !missing.length && !invalidEmails.length,
  };
};

// POST /api/personalize/validate — report only, nothing rendered back
export const validatePersonalizationController = async (userId, body) =>
  summarize(await runPersonalization(userId, body));

// POST /api/personalize/preview — rendered subject/body per recipient. Sends nothing.
export const previewPersonalizationController = async (userId, body = {}) => {
  const run = await runPersonalization(userId, body);
  const offset = Math.max(parseInt(body.offset, 10) || 0, 0);
  const limit = Math.min(Math.max(parseInt(body.limit, 10) || 20, 1), MAX_PREVIEW);

  const items = run.result.items.slice(offset, offset + limit).map((i) => ({
    email: i.email,
    subject: i.subject,
    // sanitized the same way as a real send, so it is safe to render in the UI
    html: sanitizeEmailHtml(i.html),
    variables: i.variables,
    missing: i.missing,
  }));

  return { ...summarize(run), offset, limit, items };
};

const CSV_MIME_TYPES = new Set([
  "text/csv",
  "application/csv",
  "text/plain",
  "application/vnd.ms-excel", // what Windows reports for .csv files
  "application/octet-stream",
]);

// POST /api/personalize/parse-sheet (multipart, field "file")
export const parseSheetController = async (file, body = {}) => {
  if (!file) throw createHttpError(400, 'Upload a CSV file in the "file" field');

  const name = (file.originalname || "").toLowerCase();
  if (/\.(xlsx|xls|ods|numbers)$/.test(name)) {
    throw createHttpError(
      415,
      "Excel files are not supported yet. In Excel use File → Save As → CSV and upload that.",
    );
  }
  if (!name.endsWith(".csv") && !CSV_MIME_TYPES.has(file.mimetype)) {
    throw createHttpError(415, "Only .csv files are supported");
  }

  return parseRecipientSheet(file.buffer, {
    emailColumn: body.emailColumn,
    subject: body.subject,
    body: body.body,
  });
};
