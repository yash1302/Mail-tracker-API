import { randomUUID } from "crypto";
import { encodeHeaderValue, stripHtml } from "./utils.js";

// A line break in a header value could add another header.
const oneLine = (value) => String(value).replace(/[\r\n]+/g, " ");

const attachmentPart = ({ filename, mimeType, base64 }) => {
  const name = oneLine(filename || "file").replace(/"/g, "'");
  const type = /^[\w.+-]+\/[\w.+-]+$/.test(mimeType)
    ? mimeType
    : "application/octet-stream";
  return [
    `Content-Type: ${type}; name="${name}"`,
    "Content-Transfer-Encoding: base64",
    `Content-Disposition: attachment; filename="${name}"`,
    "",
    base64,
    "",
  ];
};

/** Builds an email in the base64url form that the Gmail API expects. */
export const buildRawEmail = ({
  from,
  to,
  cc = [],
  bcc = [],
  subject,
  html,
  inReplyTo,
  attachments = [],
}) => {
  const outer = `mixed_${randomUUID()}`;
  const inner = `alt_${randomUUID()}`;

  const lines = [
    `To: ${to.map(oneLine).join(", ")}`,
    ...(cc.length ? [`Cc: ${cc.map(oneLine).join(", ")}`] : []),
    ...(bcc.length ? [`Bcc: ${bcc.map(oneLine).join(", ")}`] : []),
    `Subject: ${encodeHeaderValue(subject)}`,
    `From: ${from}`,
    ...(inReplyTo
      ? [`In-Reply-To: ${oneLine(inReplyTo)}`, `References: ${oneLine(inReplyTo)}`]
      : []),
    `Date: ${new Date().toUTCString()}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${outer}"`,
    "",
    `--${outer}`,
    `Content-Type: multipart/alternative; boundary="${inner}"`,
    "",
    `--${inner}`,
    'Content-Type: text/plain; charset="UTF-8"',
    "",
    stripHtml(html),
    "",
    `--${inner}`,
    'Content-Type: text/html; charset="UTF-8"',
    "",
    html,
    "",
    `--${inner}--`,
    "",
    ...attachments.flatMap((file) => [`--${outer}`, ...attachmentPart(file)]),
    `--${outer}--`,
  ];
  return Buffer.from(lines.join("\r\n")).toString("base64url");
};
