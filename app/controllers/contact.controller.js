import { createHttpError } from "../../common/httpError.js";
import { toVariableKey } from "../../common/template.js";
import {
  bulkUpsertContactsService,
  createContactService,
  deleteContactService,
  getContactByIdService,
  getContactsService,
  updateContactService,
} from "../services/contact.services.js";
import { isValidEmail, normalizeEmail } from "../../common/email.js";
import { LIMITS, optionalString, requireId } from "../../common/validate.js";

const MAX_BULK = 500;
const NAME_FIELDS = ["firstName", "lastName", "company"];

const formatContact = (c) => ({
  id: c._id,
  email: c.email,
  firstName: c.firstName || null,
  lastName: c.lastName || null,
  company: c.company || null,
  variables:
    c.variables instanceof Map
      ? Object.fromEntries(c.variables)
      : c.variables || {},
  lastContactedAt: c.lastContactedAt,
  createdAt: c.createdAt,
  updatedAt: c.updatedAt,
});

// Keeps only string values with safe keys ("Job Link" -> "jobLink").
const cleanVariables = (variables = {}) => {
  if (typeof variables === "string") {
    try {
      variables = JSON.parse(variables);
    } catch {
      throw createHttpError(400, "variables must be an object");
    }
  }
  if (!variables || typeof variables !== "object" || Array.isArray(variables)) {
    throw createHttpError(400, "variables must be an object");
  }
  const out = {};
  for (const [rawKey, value] of Object.entries(variables)) {
    const key = toVariableKey(rawKey);
    if (!key || value === undefined || value === null) continue;
    if (typeof value === "object") continue;
    out[key] = optionalString(String(value), key, LIMITS.field).trim();
  }
  return out;
};

// Turns a request body into contact fields; name fields given inside
// `variables` are moved to their own fields.
const toContactFields = (body = {}, { partial = false } = {}) => {
  const fields = {};
  if (body.variables !== undefined) {
    const variables = cleanVariables(body.variables);
    for (const f of NAME_FIELDS) {
      if (variables[f] !== undefined) {
        fields[f] = optionalString(variables[f], f, LIMITS.title) || null;
        delete variables[f];
      }
    }
    fields.variables = variables;
  }
  for (const f of NAME_FIELDS) {
    if (body[f] !== undefined) {
      fields[f] = optionalString(body[f], f, LIMITS.title)?.trim() || null;
    }
  }
  if (!partial || body.email !== undefined) {
    const email = normalizeEmail(body.email || "");
    if (!isValidEmail(email)) throw createHttpError(400, "A valid email is required");
    fields.email = email;
  }
  return fields;
};

// GET /api/contacts?search=&emails=a@x.com,b@y.com&page=&limit=
export const getContactsController = async (userId, query = {}) => {
  const emails = query.emails
    ? String(query.emails).split(",").map(normalizeEmail).filter(Boolean)
    : [];
  const page = Math.max(parseInt(query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(query.limit, 10) || 50, 1), 200);

  const { items, total } = await getContactsService({
    userId,
    search: optionalString(query.search, "search")?.trim(),
    emails,
    page,
    limit: emails.length ? Math.max(limit, emails.length) : limit,
  });
  return { items: items.map(formatContact), total, page, limit };
};

export const getContactController = async (userId, contactId) => {
  requireId(contactId, "contactId");
  const contact = await getContactByIdService(userId, contactId);
  if (!contact) throw createHttpError(404, "Contact not found");
  return formatContact(contact);
};

export const createContactController = async (userId, body) => {
  const fields = toContactFields(body);
  try {
    const contact = await createContactService({ ...fields, userId });
    return formatContact(contact);
  } catch (error) {
    if (error?.code === 11000) {
      throw createHttpError(409, "A contact with this email already exists");
    }
    throw error;
  }
};

// PUT replaces `variables` as a whole when it is sent; other fields are partial.
export const updateContactController = async (userId, contactId, body) => {
  requireId(contactId, "contactId");
  const fields = toContactFields(body, { partial: true });
  try {
    const contact = await updateContactService(userId, contactId, fields);
    if (!contact) throw createHttpError(404, "Contact not found");
    return formatContact(contact);
  } catch (error) {
    if (error?.code === 11000) {
      throw createHttpError(409, "A contact with this email already exists");
    }
    throw error;
  }
};

export const deleteContactController = async (userId, contactId) => {
  requireId(contactId, "contactId");
  const contact = await deleteContactService(userId, contactId);
  if (!contact) throw createHttpError(404, "Contact not found");
  return { id: contact._id, deleted: true };
};

// POST /api/contacts/bulk  { contacts: [{ email, firstName, ..., variables }] }
// Adds or updates; existing values not in the request are kept.
export const bulkUpsertContactsController = async (userId, body = {}) => {
  let list = body.contacts;
  if (typeof list === "string") {
    try {
      list = JSON.parse(list);
    } catch {
      throw createHttpError(400, "contacts must be a JSON array");
    }
  }
  if (!Array.isArray(list) || !list.length) {
    throw createHttpError(400, "contacts must be a non-empty array");
  }
  if (list.length > MAX_BULK) {
    throw createHttpError(413, `At most ${MAX_BULK} contacts per request`);
  }

  const valid = [];
  const errors = [];
  const seen = new Set();
  list.forEach((item, index) => {
    try {
      if (!item || typeof item !== "object") {
        throw createHttpError(400, "Each contact must be an object");
      }
      const fields = toContactFields(item);
      if (seen.has(fields.email)) return;
      seen.add(fields.email);
      valid.push(fields);
    } catch (error) {
      errors.push({ index, email: item?.email ?? null, error: error.message });
    }
  });

  const result = await bulkUpsertContactsService(userId, valid);
  return { ...result, errors };
};
