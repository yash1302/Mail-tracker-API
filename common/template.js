// Template rendering for personalized emails.
//
// Syntax:
//   {{firstName}}                 -> value of firstName
//   {{ First Name }}              -> same variable (names are matched case- and
//                                    separator-insensitively: firstName, first_name,
//                                    "First Name" and FIRSTNAME are all the same)
//   {{firstName | "there"}}       -> fallback when the value is missing or blank
//   \{{notAVariable}}             -> literal "{{notAVariable}}"
//
// Everything here is pure (no DB, no I/O) so it can be unit-tested and reused by
// sending, scheduling, follow-ups and preview.

const ESCAPED_OPEN_SENTINEL = "\u0000LBRACE2\u0000";

// name: starts with a letter/underscore, then letters, digits, _, -, . or spaces
// fallback: "double", 'single' or “smart” quoted text without "{{"
// The name ends with a non-space and the fallback stops at the next "{{", so
// that long unfinished placeholders cannot make this regex slow.
const PLACEHOLDER_REGEX =
  /\{\{\s*([A-Za-z_](?:[\w .-]*[\w.-])?)\s*(?:\|\s*(?:"((?:(?!\{\{)[^"])*)"|'((?:(?!\{\{)[^'])*)'|“((?:(?!\{\{)[^”])*)”)\s*)?\}\}/g;

// anything still looking like a placeholder after rendering is malformed
const LEFTOVER_REGEX = /\{\{[^{}]*\}\}/g;

const HTML_ESCAPES = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export const escapeHtml = (value) =>
  String(value).replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]);

// key used to match a placeholder to a variable: "First Name" / first_name / firstName -> "firstname"
export const toMatchKey = (name = "") =>
  String(name)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

// key used to store a variable: "First Name" / first_name -> "firstName"
export const toVariableKey = (name = "") => {
  const parts = String(name)
    .trim()
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
  if (!parts.length) return "";
  if (parts.length === 1) {
    const [word] = parts;
    // keep existing camelCase ("firstName"), lowercase ALLCAPS ("EMAIL")
    return word === word.toUpperCase()
      ? word.toLowerCase()
      : word[0].toLowerCase() + word.slice(1);
  }
  return parts
    .map((p, i) =>
      i === 0
        ? p.toLowerCase()
        : p[0].toUpperCase() + p.slice(1).toLowerCase(),
    )
    .join("");
};

// Rich-text editors can wrap part of a placeholder in tags or encode its
// characters ({{<b>first</b>Name}}, {{name&nbsp;| &quot;x&quot;}}). Clean up
// the inside of every {{ ... }} so it is matched as one token.
export const normalizeTemplateHtml = (html = "") =>
  // longer than 300 characters is not a placeholder
  String(html).replace(/\{\{((?:(?!\{\{)[\s\S]){0,300}?)\}\}/g, (match, inner) => {
    const cleaned = inner
      .replace(/<[^<>]*>/g, "")
      .replace(/&nbsp;|&#160;/g, " ")
      .replace(/&quot;|&#34;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&ldquo;/g, "“")
      .replace(/&rdquo;/g, "”")
      .replace(/&amp;/g, "&");
    return `{{${cleaned}}}`;
  });

const protectEscapes = (template) =>
  String(template ?? "").replace(/\\\{\{/g, ESCAPED_OPEN_SENTINEL);

const restoreEscapes = (text) => text.split(ESCAPED_OPEN_SENTINEL).join("{{");

// Builds a lookup that ignores case and separators, skipping blank values.
const buildLookup = (variables = {}) => {
  const lookup = new Map();
  const entries =
    variables instanceof Map
      ? variables.entries()
      : Object.entries(variables || {});
  for (const [key, value] of entries) {
    if (value === undefined || value === null) continue;
    const str = String(value).trim();
    if (!str) continue;
    lookup.set(toMatchKey(key), str);
  }
  return lookup;
};

const forEachPlaceholder = (template, callback) => {
  const text = protectEscapes(template);
  for (const match of text.matchAll(PLACEHOLDER_REGEX)) {
    const [, name, dq, sq, smart] = match;
    const fallback = dq ?? sq ?? smart;
    callback({ name: name.trim(), fallback });
  }
};

export const hasPlaceholders = (...templates) =>
  templates.some((t) => {
    let found = false;
    forEachPlaceholder(t, () => {
      found = true;
    });
    return found;
  });

// Returns the variables used, e.g. [{ name: "firstName", key: "firstName", hasFallback: true }]
export const extractVariables = (...templates) => {
  const byKey = new Map();
  for (const template of templates) {
    forEachPlaceholder(template, ({ name, fallback }) => {
      const matchKey = toMatchKey(name);
      const existing = byKey.get(matchKey);
      const hasFallback = fallback !== undefined;
      if (!existing) {
        byKey.set(matchKey, { name, key: toVariableKey(name), hasFallback });
      } else if (!hasFallback) {
        // required if ANY use of it has no fallback
        existing.hasFallback = false;
      }
    });
  }
  return [...byKey.values()];
};

// Variables used without a fallback that have no (non-blank) value.
export const findMissing = (templates, variables) => {
  const lookup = buildLookup(variables);
  return extractVariables(...templates)
    .filter((v) => !v.hasFallback && !lookup.has(toMatchKey(v.name)))
    .map((v) => v.key);
};

// Things like {{first name!}} that will never be filled in.
export const findInvalidPlaceholders = (...templates) => {
  const invalid = new Set();
  for (const template of templates) {
    const withoutValid = protectEscapes(template).replace(
      PLACEHOLDER_REGEX,
      "",
    );
    for (const m of withoutValid.matchAll(LEFTOVER_REGEX)) invalid.add(m[0]);
  }
  return [...invalid];
};

/**
 * Renders a template.
 * @param {string} template
 * @param {object|Map} variables
 * @param {{ mode?: "html"|"text"|"subject", missing?: "blank"|"keep" }} options
 *   mode "html"    -> values are HTML-escaped (body)
 *   mode "subject" -> values have CR/LF removed (prevents header injection)
 *   mode "text"    -> values inserted as-is
 */
export const renderTemplate = (template, variables = {}, options = {}) => {
  const { mode = "html", missing = "blank" } = options;
  const lookup = buildLookup(variables);

  const rendered = protectEscapes(template).replace(
    PLACEHOLDER_REGEX,
    (match, name, dq, sq, smart) => {
      const fallback = dq ?? sq ?? smart;
      let value = lookup.get(toMatchKey(name));
      if (value === undefined) value = fallback;
      if (value === undefined) return missing === "keep" ? match : "";

      if (mode === "html") return escapeHtml(value);
      if (mode === "subject") return value.replace(/[\r\n]+/g, " ");
      return value;
    },
  );

  return restoreEscapes(rendered);
};

// Renders subject + body for one recipient and reports problems.
export const renderEmail = ({ subject = "", html = "" }, variables) => {
  const normalizedHtml = normalizeTemplateHtml(html);
  const templates = [subject, normalizedHtml];
  return {
    subject: renderTemplate(subject, variables, { mode: "subject" }),
    html: renderTemplate(normalizedHtml, variables, { mode: "html" }),
    missing: findMissing(templates, variables),
    invalid: findInvalidPlaceholders(...templates),
  };
};
