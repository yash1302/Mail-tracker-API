import jsonwebtoken from "jsonwebtoken";
import dotenv from "dotenv";
import { v2 as cloudinary } from "cloudinary";
import { google } from "googleapis";
import sanitizeHtml from "sanitize-html";
import axios from "axios";
import { convert } from "html-to-text";
import { geminiAI } from "../app/config/gemini.js";
import * as cheerio from "cheerio";

dotenv.config();

const secretKey = process.env.JWT_SECRET;

const generateJwtToken = async (data) => {
  const options = { expiresIn: "1h" };
  return jsonwebtoken.sign({ ...data, type: "access" }, secretKey, options);
};

const generateRefreshToken = async (data) => {
  const options = { expiresIn: "7d" };
  return jsonwebtoken.sign({ ...data, type: "refresh" }, secretKey, options);
};

// Accepts login tokens only. Refresh tokens live longer and must not log in.
const verifyToken = async (token) => {
  try {
    const decoded = jsonwebtoken.verify(token, secretKey);
    if (decoded.type !== "access") throw new Error("Not a login token");
    return { success: true, data: decoded };
  } catch (err) {
    return { success: false, message: err.message };
  }
};

const imageUpload = async (dataURI) => {
  try {
    const data = await cloudinary.uploader.upload_large(dataURI, {
      resource_type: "auto",
    });
    return data.secure_url;
  } catch (error) {
    throw error;
  }
};

export const getOAuthClient = (refreshToken) => {
  const client = new google.auth.OAuth2(
    process.env.CLIENT_ID,
    process.env.CLIENT_SECRET,
    process.env.REDIRECT_URI,
  );

  client.setCredentials({
    refresh_token: refreshToken,
  });

  return client;
};

// helps to add tracking pixels to check if email is opened or not
export const addTrackingPixel = (html, trackingId) => {
  const pixel = ` <img 
      src="${process.env.API_URL}api/gmail/t/open/${trackingId}?r=${Math.random()}" 
      width="1" 
      height="1" 
      style="opacity:0;" 
      alt=""
    />`;
  return html + pixel;
};

// Used to convert link into trackable links by appending the tracking ID and original URL as query parameters.
export const replaceLinksWithTracking = (html, trackingId) => {
  if (!html) return html;

  return html.replace(
    /<a\s+([^>]*?)href=["'](.*?)["']([^>]*)>/gi,
    (match, pre, url, post) => {
      // leaves mailto:, tel:, #anchors and links that are already tracked
      if (!/^https?:\/\//i.test(url) || url.includes("/t/click/")) {
        return match;
      }

      // in HTML the "&" of a URL is written as "&amp;"
      const encoded = encodeURIComponent(decodeEntities(url));
      const trackedUrl = `${process.env.API_URL}api/gmail/t/click/${trackingId}?url=${encoded}`;

      return `<a ${pre}href="${trackedUrl}" ${post}>`;
    },
  );
};

// Email headers must be ASCII. Non-ASCII text (e.g. a personalized subject with
// "José") is encoded as RFC 2047 UTF-8 base64; CR/LF are removed so a value can
// never inject another header.
export const encodeHeaderValue = (value = "") => {
  const clean = String(value).replace(/[\r\n]+/g, " ");
  // eslint-disable-next-line no-control-regex
  if (/^[\x00-\x7F]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, "utf8").toString("base64")}?=`;
};

export const decodeEntities = (text) =>
  text
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");

// Block ends and <br> become line breaks first, so "<p>Hi,</p><p>I'm"
// reads "Hi,\nI'm" and not "Hi,I'm".
// [^<>] instead of [^>] keeps this fast on long text full of "<".
const BLOCK_END = /<\/(?:p|div|li|h[1-6]|tr|blockquote)\s*>|<br\s*\/?>/gi;

export const stripHtml = (html) =>
  html
    ? decodeEntities(html.replace(BLOCK_END, "\n").replace(/<[^<>]*>/g, ""))
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim()
    : "";

// One line of plain text for list previews.
export const previewText = (html, max = 200) =>
  stripHtml(html).replace(/\s+/g, " ").slice(0, max);

// This util is used to sanitize the HTML content of emails to prevent XSS attacks
// and ensure that only safe and allowed HTML tags and attributes are included.
export const sanitizeEmailHtml = (html) => {
  return sanitizeHtml(html, {
    allowedTags: [
      "p",
      "br",
      "b",
      "i",
      "strong",
      "em",
      "u",
      "a",
      "ul",
      "ol",
      "li",
      "div",
      "span",
    ],
    allowedAttributes: {
      a: ["href", "target", "rel"],
      "*": ["style"],
    },
    allowedSchemes: ["http", "https", "mailto"],
  });
};

// This util is used to convert link in emial body to clickable links if they are not already wrapped in anchor tags.
export const linkifyIfNeeded = (html) => {
  if (!html) return html;

  if (/<a\s+href=/i.test(html)) return html;

  const urlRegex = /(https?:\/\/[^\s<]+)/g;

  return html.replace(urlRegex, (url) => {
    return `<a href="${url}">${url}</a>`;
  });
};

// Replies come from outside, so remove scripts and event handlers before storing them.
export const sanitizeReplyHtml = (html) =>
  sanitizeHtml(html, {
    allowedAttributes: { a: ["href", "target", "rel"] },
    allowedSchemes: ["http", "https", "mailto"],
  });

export const escapeHtml = (text = "") =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

export const textToHtml = (text) =>
  escapeHtml(text).replace(/\r?\n/g, "<br />");

export const getGmailThreadUrl = (email, threadId) =>
  email && threadId
    ? `https://mail.google.com/mail/?authuser=${encodeURIComponent(email)}#all/${threadId}`
    : null;

const getResourceType = (mimeType) => {
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("video/")) return "video";
  return "raw"; // 🔥 pdf, doc, zip, etc.
};

// Cloudinary rejects public_ids containing characters like & # ? % ' or
// non-ASCII letters, so keep only safe characters. The original name is still
// stored in `filename` and used as the attachment name in the email.
const toSafePublicId = (originalName = "") => {
  const safeName =
    originalName
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "") // é -> e
      .replace(/[^A-Za-z0-9._-]+/g, "_")
      .replace(/_+/g, "_")
      .replace(/^[_.]+|[_.]+$/g, "")
      .slice(0, 100) || "file";

  const uniqueSuffix = Math.random().toString(36).slice(2, 8);
  return `${Date.now()}_${uniqueSuffix}_${safeName}`;
};

const uploadFilesToCloudinary = async (files = [], draftId, messageId) => {
  if (!files.length) return [];

  return await Promise.all(
    files.map((file) => {
      return new Promise((resolve, reject) => {
        const resourceType = getResourceType(file.mimetype);
        const stream = cloudinary.uploader.upload_stream(
          {
            folder: "email_drafts",

            resource_type: resourceType,

            type: "upload",

            access_mode: "public",

            public_id: toSafePublicId(file.originalname),

            overwrite: false,
          },
          (error, result) => {
            if (error) return reject(error);

            resolve({
              filename: file.originalname,
              mimeType: file.mimetype,
              size: file.size,
              url: result.secure_url,
              public_id: result.public_id,
            });
          },
        );

        stream.end(file.buffer);
      });
    }),
  );
};

// gets file from a given URL and returns it as a buffer, whichhas been uploaded to Cloudinary to send as gmail attachment.
const downloadFileFromUrl = async (url) => {
  const response = await axios.get(url, {
    responseType: "arraybuffer",
  });

  return Buffer.from(response.data);
};

export const cleanReplyBody = (html) => {
  if (!html) return "";

  const $ = cheerio.load(html);

  $(".gmail_quote").remove();
  $(".gmail_quote_container").remove();
  $("blockquote.gmail_quote").remove();
  $("#divRplyFwdMsg").remove();

  return $("body").html() || $.html();
};

export const cleanAiEmailBody = (html = "") => {
  return convert(html, {
    wordwrap: false,
    selectors: [
      {
        selector: "a",
        options: {
          ignoreHref: true,
        },
      },
    ],
  }).trim();
};

export const formatConversationForAI = (messages = []) => {
  return messages
    .map((msg) => {
      const sender = msg.direction === "incoming" ? "Client" : "Me";
      return `
          ${sender}:
          Subject: ${msg.subject || ""}

          ${msg.cleanBody || ""}
        `.trim();
    })
    .join("\n-------------------\n");
};

export const buildAIReplyPrompt = ({
  tone = "professional",
  conversation,
  type = "reply",
  followupStage = 1,
  subject = "",
  senderName = "",
}) => {
  const isFollowup = type === "followup";

  return `
You are an advanced AI email assistant.

Your job is to generate ${
    isFollowup ? "a follow-up email" : "an email reply"
  } based on the COMPLETE conversation history.

==========================================================
OUTPUT FORMAT (IMPORTANT)
==========================================================

Return ONLY valid JSON.

No markdown.
No explanation.
No \`\`\`json.
No extra text.

Return EXACTLY in this format:

{
  "subject": "...",
  "body": "<p>...</p>"
}

==========================================================
SUBJECT RULES
==========================================================

${
  subject
    ? `
The existing subject is:

"${subject}"

Return this SAME subject.
Do NOT invent a new one.

Example:

{
  "subject": "${subject}",
  "body": "<p>...</p>"
}
`
    : `
No subject currently exists.

Generate a concise professional subject.

Example:

{
  "subject": "Backend Developer Opportunity",
  "body": "<p>...</p>"
}
`
}

==========================================================
BODY RULES
==========================================================

Return ONLY clean HTML.

Allowed tags:

<p>
<br>
<strong>
<em>
<u>
<ul>
<ol>
<li>
<a>

Do NOT use:

<html>
<head>
<body>
<style>
table
div
span
markdown

==========================================================
FORMATTING
==========================================================

- Use paragraphs.
- Keep spacing clean.
- Use <strong> for emphasis.
- Use bullet points when appropriate.
- Use proper clickable links.
- Keep email modern.
- Sound like a human.
- Never explain what you're doing.

==========================================================
GENERAL RULES
==========================================================

- Understand entire conversation.
- Respond to latest context.
- Maintain conversation continuity.
- Never repeat previous emails.
- Never hallucinate.
- Keep concise.
- Professional language.
- Natural tone.

${
  isFollowup
    ? `
==========================================================
FOLLOW-UP RULES
==========================================================

This is follow-up number ${followupStage}.

Recipient has NOT replied.

Do NOT sound desperate.

Politely remind them.

Reference previous email naturally.

Keep it short.

End with a simple CTA.
`
    : `
==========================================================
REPLY RULES
==========================================================

Reply ONLY to the latest incoming message.

Answer every question.

Acknowledge what they said.

If they ask multiple questions,
answer all of them.

Do not ignore context.
`
}

==========================================================
TONE
==========================================================

${tone}

==========================================================
CONVERSATION
==========================================================

${conversation}

==========================================================
EXAMPLE OUTPUT
==========================================================

{
  "subject": "${subject || "Backend Developer Opportunity"}",
  "body": "<p>Hi John,</p><p>Thank you for your email.</p><p>I appreciate your response and would be happy to discuss the opportunity further.</p><p>Looking forward to hearing from you.</p><p>Best regards,<br/>${senderName}</p>"
}
`;
};

export const generateGeminiReply = async ({ prompt, systemInstruction }) => {
  const response = await geminiAI.models.generateContent({
    model: "gemini-3.1-flash-lite",

    contents: prompt,

    config: {
      temperature: 0.7,

      systemInstruction:
        systemInstruction ||
        `
You are an AI email assistant.
`,
    },
  });

  return response.text?.trim();
};

export default {
  generateJwtToken,
  verifyToken,
  generateRefreshToken,
  imageUpload,
  uploadFilesToCloudinary,
  downloadFileFromUrl,
};
