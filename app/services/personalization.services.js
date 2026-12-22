import {
  extractVariables,
  findInvalidPlaceholders,
  hasPlaceholders,
  normalizeTemplateHtml,
  renderEmail,
  toMatchKey,
  toVariableKey,
} from "../../common/template.js";
import { createHttpError } from "../../common/httpError.js";
import { parseCsv } from "../../common/csv.js";
import { getUserByIdService } from "./user.services.js";
import {
  bulkUpsertContactsService,
  getContactsByEmailsService,
} from "./contact.services.js";

export const ON_MISSING = ["reject", "skip", "blank"];
export const MAX_SHEET_ROWS = 500;

// Variables the server fills in itself. They are never saved to a contact.
const SENDER_KEYS = ["senderName", "senderEmail"];
const CONTACT_FIELDS = ["firstName", "lastName", "company"];

const FREE_MAIL_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "yahoo.co.in", "outlook.com",
  "hotmail.com", "live.com", "msn.com", "icloud.com", "me.com", "aol.com",
  "proton.me", "protonmail.com", "zoho.com", "yandex.com", "gmx.com",
  "rediffmail.com", "mail.com",
]);

// Common role mailboxes that are not a person's name (hr@, info@ ...)
const ROLE_MAILBOXES = new Set([
  "hr", "info", "careers", "career", "jobs", "job", "hiring", "recruiting",
  "recruitment", "talent", "contact", "hello", "support", "admin", "team",
  "sales", "noreply", "no-reply", "office", "mail",
]);

const EMAIL_REGEX = /^[^\s@<>()[\],;:"]+@[^\s@<>()[\],;:"]+\.[^\s@<>()[\],;:"]{2,}$/;

// "Priya <PRIYA@acme.com>" -> "priya@acme.com"
export const normalizeEmail = (raw = "") => {
  const str = String(raw).trim();
  const angle = str.match(/<([^>]+)>/);
  return (angle ? angle[1] : str).trim().toLowerCase();
};

export const isValidEmail = (email) => EMAIL_REGEX.test(email);

const capitalize = (word) =>
  word ? word[0].toUpperCase() + word.slice(1).toLowerCase() : word;

// priya.sharma@acme.co.in -> { firstName: "Priya", lastName: "Sharma", company: "Acme" }
export const guessFromEmail = (email) => {
  const [local = "", domain = ""] = normalizeEmail(email).split("@");
  const guess = {};

  const localWord = local.split("+")[0];
  if (!ROLE_MAILBOXES.has(localWord)) {
    const parts = localWord.split(/[._-]+/).filter((p) => /^[a-z]{2,}$/.test(p));
    if (parts.length >= 1 && parts.length <= 3 && /[._-]/.test(localWord)) {
      guess.firstName = capitalize(parts[0]);
      if (parts.length > 1) guess.lastName = capitalize(parts[parts.length - 1]);
    }
  }

  if (domain && !FREE_MAIL_DOMAINS.has(domain)) {
    // acme.co.in -> acme, mail.acme.com -> acme
    const labels = domain.split(".");
    const sld = labels.length >= 3 && labels[labels.length - 2].length <= 3
      ? labels[labels.length - 3]
      : labels[labels.length - 2];
    if (sld) guess.company = capitalize(sld);
  }

  return guess;
};

// Accepts { firstName: "x", "Job Link": "y" } -> { firstName: "x", jobLink: "y" }
const normalizeVariableObject = (obj = {}) => {
  const out = {};
  const entries = obj instanceof Map ? obj.entries() : Object.entries(obj || {});
  for (const [rawKey, rawValue] of entries) {
    const key = toVariableKey(rawKey);
    if (!key || rawValue === undefined || rawValue === null) continue;
    if (typeof rawValue === "object") continue;
    const value = String(rawValue).trim();
    if (value) out[key] = value;
  }
  return out;
};

/**
 * Parses the `recipients` request field.
 * Accepts a JSON string or an array of:
 *   { email, variables: {...} }  or  { email, firstName, company, ... }
 * Returns [{ email, variables }] with normalized emails and variable keys.
 */
export const parseRecipientsInput = (value) => {
  if (value === undefined || value === null || value === "") return [];
  let list = value;
  if (typeof value === "string") {
    try {
      list = JSON.parse(value);
    } catch {
      throw createHttpError(400, "recipients must be a JSON array");
    }
  }
  if (!Array.isArray(list)) {
    throw createHttpError(400, "recipients must be an array");
  }

  return list
    .filter((item) => item && typeof item === "object" && item.email)
    .map(({ email, variables, ...rest }) => ({
      email: normalizeEmail(email),
      variables: normalizeVariableObject({ ...rest, ...(variables || {}) }),
    }));
};

export const parseOnMissing = (value) => {
  if (value === undefined || value === null || value === "") return "reject";
  if (!ON_MISSING.includes(value)) {
    throw createHttpError(400, `onMissing must be one of: ${ON_MISSING.join(", ")}`);
  }
  return value;
};

export const parseBooleanFlag = (value, defaultValue) => {
  if (value === undefined || value === null || value === "") return defaultValue;
  if (typeof value === "boolean") return value;
  return ["true", "1", "yes", "on"].includes(String(value).toLowerCase());
};

// Fills in fullName from first/last name and the other way around.
const deriveNameFields = (vars) => {
  const out = { ...vars };
  if (!out.fullName && (out.firstName || out.lastName)) {
    out.fullName = [out.firstName, out.lastName].filter(Boolean).join(" ");
  }
  if (out.fullName && !out.firstName) {
    const parts = out.fullName.split(/\s+/);
    out.firstName = parts[0];
    if (!out.lastName && parts.length > 1) out.lastName = parts[parts.length - 1];
  }
  return out;
};

const contactToVariables = (contact) => {
  if (!contact) return {};
  const vars = normalizeVariableObject(contact.variables || {});
  for (const field of CONTACT_FIELDS) {
    if (contact[field]) vars[field] = contact[field];
  }
  return vars;
};

/**
 * Builds the variables for each recipient.
 * Priority: values sent in the request > saved contact > guessed from email
 * (only if guessFromEmail). Built-ins (email, senderName, senderEmail) are always set.
 * @returns {Map<string, { variables, provided }>}  keyed by normalized email
 */
export const buildRecipientContexts = async ({
  userId,
  senderEmail,
  recipientEmails,
  recipientsInput = [],
  useContacts = true,
  guess = false,
}) => {
  const emails = [...new Set(recipientEmails.map(normalizeEmail))];

  const providedByEmail = new Map(
    recipientsInput.map((r) => [r.email, r.variables]),
  );

  const [contacts, user] = await Promise.all([
    useContacts ? getContactsByEmailsService(userId, emails) : [],
    getUserByIdService(userId).catch(() => null),
  ]);
  const contactByEmail = new Map(contacts.map((c) => [c.email, c]));

  const sender = {
    senderName: user?.name || "",
    senderEmail: senderEmail || "",
  };

  const contexts = new Map();
  for (const email of emails) {
    const provided = providedByEmail.get(email) || {};
    const merged = deriveNameFields({
      ...(guess ? guessFromEmail(email) : {}),
      ...contactToVariables(contactByEmail.get(email)),
      ...provided,
    });
    contexts.set(email, {
      provided,
      variables: { ...merged, ...sender, email },
    });
  }
  return contexts;
};

/**
 * Renders subject/body for every recipient.
 * @returns {{ active, variablesUsed, items: [{ email, subject, html, variables, provided, missing }], invalid }}
 * `active` is false when the template has no placeholders: callers then send
 * the template exactly as before.
 */
export const personalizeForRecipients = ({ subject = "", html = "", contexts }) => {
  const normalizedHtml = normalizeTemplateHtml(html);
  const invalid = findInvalidPlaceholders(subject, normalizedHtml);
  const active = hasPlaceholders(subject, normalizedHtml) || invalid.length > 0;

  const items = [];
  for (const [email, { variables, provided }] of contexts) {
    if (!active) {
      items.push({ email, subject, html, variables, provided, missing: [] });
      continue;
    }
    const rendered = renderEmail({ subject, html: normalizedHtml }, variables);
    items.push({
      email,
      subject: rendered.subject,
      html: rendered.html,
      variables,
      provided,
      missing: rendered.missing,
    });
  }

  return {
    active,
    variablesUsed: active ? extractVariables(subject, normalizedHtml) : [],
    templateHtml: normalizedHtml,
    items,
    invalid,
  };
};

/**
 * Applies the onMissing policy. Throws 422 (nothing is sent) for "reject" or
 * when there are malformed placeholders.
 * @returns {{ toSend: items[], skipped: [{ email, missing }] }}
 */
export const applyMissingPolicy = (result, onMissing = "reject") => {
  if (result.invalid.length) {
    throw createHttpError(
      422,
      "The email contains placeholders that can't be filled in",
      { invalidPlaceholders: result.invalid },
    );
  }

  const withMissing = result.items.filter((i) => i.missing.length);
  if (withMissing.length && onMissing === "reject") {
    throw createHttpError(
      422,
      `${withMissing.length} recipient(s) are missing personalization values`,
      {
        missingVariables: withMissing.map((i) => ({
          email: i.email,
          missing: i.missing,
        })),
      },
    );
  }

  if (onMissing === "skip") {
    return {
      toSend: result.items.filter((i) => !i.missing.length),
      skipped: withMissing.map((i) => ({ email: i.email, missing: i.missing })),
    };
  }
  // "blank": missing values were already rendered as empty text
  return { toSend: result.items, skipped: [] };
};

/**
 * One call for send/schedule: builds contexts, renders, applies onMissing.
 * @returns {{ active, byEmail: Map<email, item>, skipped, templateHtml }}
 */
export const preparePersonalizedSend = async ({
  userId,
  senderEmail,
  subject,
  html,
  to,
  recipients = [],
  onMissing = "reject",
  useContacts = true,
  guess = false,
}) => {
  const contexts = await buildRecipientContexts({
    userId,
    senderEmail,
    recipientEmails: to,
    recipientsInput: recipients,
    useContacts,
    guess,
  });
  const result = personalizeForRecipients({ subject, html, contexts });
  if (!result.active) {
    return { active: false, byEmail: new Map(), skipped: [], templateHtml: html };
  }
  const { toSend, skipped } = applyMissingPolicy(result, onMissing);
  return {
    active: true,
    byEmail: new Map(toSend.map((i) => [i.email, i])),
    skipped,
    templateHtml: result.templateHtml,
  };
};

// After a send, remember the values the user typed or uploaded for each recipient.
export const saveContactsFromSend = async (userId, items = []) => {
  const contacts = items
    .map(({ email, provided = {} }) => {
      const variables = { ...provided };
      const contact = { email, lastContactedAt: new Date() };
      for (const field of CONTACT_FIELDS) {
        if (variables[field]) contact[field] = variables[field];
        delete variables[field];
      }
      for (const key of [...SENDER_KEYS, "email", "fullName"]) delete variables[key];
      contact.variables = variables;
      return contact;
    })
    .filter((c) => isValidEmail(c.email));

  return bulkUpsertContactsService(userId, contacts);
};

/**
 * Parses an uploaded CSV of recipients.
 * @param {Buffer} buffer
 * @param {{ emailColumn?: string, subject?: string, body?: string }} options
 *   subject/body (optional) let the response report which rows are missing
 *   values the template needs.
 */
export const parseRecipientSheet = (buffer, options = {}) => {
  const rows = parseCsv(buffer);
  if (rows.length < 2) {
    throw createHttpError(400, "The sheet needs a header row and at least one data row");
  }

  const [headerRow, ...dataRows] = rows;
  if (dataRows.length > MAX_SHEET_ROWS) {
    throw createHttpError(
      413,
      `The sheet has ${dataRows.length} rows; the limit is ${MAX_SHEET_ROWS}`,
    );
  }

  const headers = headerRow.map((h) => h.trim());
  const columns = headers.map((header, index) => ({
    index,
    header,
    key: toVariableKey(header) || `column${index + 1}`,
  }));

  let emailColumn;
  if (options.emailColumn) {
    const wanted = toVariableKey(options.emailColumn);
    emailColumn = columns.find(
      (c) => c.header === options.emailColumn || c.key === wanted,
    );
    if (!emailColumn) {
      throw createHttpError(400, `Column "${options.emailColumn}" was not found`);
    }
  } else {
    emailColumn =
      columns.find((c) => /^e-?mail(\s*(address|id))?$/i.test(c.header)) ||
      columns.find((c) => /e-?mail/i.test(c.header));
    if (!emailColumn) {
      throw createHttpError(
        400,
        "Could not find an email column. Name it \"Email\" or pass emailColumn.",
        { columns: headers },
      );
    }
  }

  const templateVars =
    options.subject || options.body
      ? extractVariables(options.subject || "", normalizeTemplateHtml(options.body || ""))
      : [];
  const required = templateVars.filter((v) => !v.hasFallback);

  const recipients = [];
  const rowErrors = [];
  const seen = new Set();

  dataRows.forEach((cells, i) => {
    const rowNumber = i + 2; // 1-based, header is row 1
    const email = normalizeEmail(cells[emailColumn.index] || "");

    if (!isValidEmail(email)) {
      rowErrors.push({ row: rowNumber, email, error: "Invalid email" });
      return;
    }
    if (seen.has(email)) {
      rowErrors.push({ row: rowNumber, email, error: "Duplicate email (first row kept)" });
      return;
    }
    seen.add(email);

    const variables = {};
    for (const col of columns) {
      if (col.index === emailColumn.index) continue;
      const value = (cells[col.index] || "").trim();
      if (value) variables[col.key] = value;
    }

    const withDerived = deriveNameFields(variables);
    const missing = required
      .filter((v) => !["email", ...SENDER_KEYS].includes(v.key))
      .filter((v) => !Object.keys(withDerived).some(
        (k) => toMatchKey(k) === toMatchKey(v.name),
      ))
      .map((v) => v.key);

    if (missing.length) {
      rowErrors.push({
        row: rowNumber,
        email,
        error: "Missing values used in the template",
        missing,
      });
    }
    recipients.push({ row: rowNumber, email, variables });
  });

  return {
    columns: columns.map(({ header, key }) => ({ header, key })),
    emailColumn: emailColumn.header,
    totalRows: dataRows.length,
    recipients,
    rowErrors,
  };
};
