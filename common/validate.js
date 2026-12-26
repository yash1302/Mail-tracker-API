// Checks for request input. Each one throws a 400 that names the field.
import { createHttpError } from "./httpError.js";

export const LIMITS = { name: 100, title: 300, subject: 998, field: 2000 };

export const isId = (value) =>
  typeof value === "string" && /^[0-9a-f]{24}$/i.test(value);

export const requireId = (value, name) => {
  if (value === undefined || value === null || value === "") {
    throw createHttpError(400, `${name} is required`);
  }
  if (!isId(value)) throw createHttpError(400, `${name} is not a valid id`);
  return value;
};

export const optionalString = (value, name, max = Infinity) => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw createHttpError(400, `${name} must be text`);
  if (value.length > max) {
    throw createHttpError(400, `${name} can have at most ${max} characters`);
  }
  return value;
};

export const requireString = (value, name, max) => {
  const text = optionalString(value, name, max)?.trim();
  if (!text) throw createHttpError(400, `${name} is required`);
  return text;
};

// multipart sends arrays as JSON strings, JSON bodies send real arrays, and a
// single value or a comma-separated list is accepted too.
export const parseJsonList = (value) => {
  if (value === undefined || value === null || value === "") return [];
  let list = value;
  if (typeof value === "string") {
    try {
      list = JSON.parse(value);
    } catch {
      list = value.split(",").map((v) => v.trim());
    }
  }
  return (Array.isArray(list) ? list : [list]).filter(Boolean);
};

// Accepts ids or objects with an _id.
export const parseIdList = (value, name) => [
  ...new Set(parseJsonList(value).map((v) => requireId(v?._id ?? v, name))),
];

export const requireContent = ({ subject, body, attachments = 0 }) => {
  const hasText = [subject, body].some((t) => t?.replace(/<[^<>]*>|&nbsp;/g, "").trim());
  if (!hasText && !attachments) throw createHttpError(400, "The email is empty");
};
