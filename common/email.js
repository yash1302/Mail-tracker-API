// Email address checks shared by sending, scheduling, contacts and login.
import { createHttpError } from "./httpError.js";
import { parseJsonList } from "./validate.js";

const EMAIL_REGEX = /^[^\s@<>()[\],;:"]+@[^\s@<>()[\],;:"]+\.[^\s@<>()[\],;:"]{2,}$/;
const MAX_EMAIL_LENGTH = 254; // also keeps the regex fast

// "Priya <PRIYA@acme.com>" -> "priya@acme.com"
export const normalizeEmail = (raw = "") => {
  const str = String(raw).trim();
  const angle = str.match(/<([^<>]+)>/);
  return (angle ? angle[1] : str).trim().toLowerCase();
};

export const isValidEmail = (email) =>
  email.length <= MAX_EMAIL_LENGTH && EMAIL_REGEX.test(email);

// Reads a To/Cc/Bcc field. Refuses invalid addresses and control characters
// (a line break could add a hidden recipient), and removes repeated people.
export const parseAddresses = (value, name) => {
  const byEmail = new Map();
  const invalidEmails = [];
  for (const item of parseJsonList(value)) {
    const address = typeof item === "string" ? item.trim() : "";
    const email = normalizeEmail(address);
    // eslint-disable-next-line no-control-regex
    if (/[\x00-\x1f\x7f]/.test(address) || !isValidEmail(email)) {
      invalidEmails.push(String(item).slice(0, 100));
    } else if (!byEmail.has(email)) {
      byEmail.set(email, address);
    }
  }
  if (invalidEmails.length) {
    throw createHttpError(400, `"${name}" has an invalid email address`, {
      invalidEmails,
    });
  }
  return [...byEmail.values()];
};
