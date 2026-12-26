import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { JWT_SECRET, models } from "./harness.js";

let n = 0;

export const MISSING_ID = "64b000000000000000000000"; // valid shape, no record
export const BAD_ID = "not-an-id";
export const DAY = 24 * 60 * 60 * 1000;

export const signToken = (user, options = { expiresIn: "1h" }) =>
  jwt.sign(
    { id: String(user._id), email: user.email, name: user.name, type: "access" },
    JWT_SECRET,
    options,
  );

/** A user with one connected Gmail account and a login token. */
export const newUser = async (overrides = {}) => {
  n += 1;
  const user = await models.User.create({
    name: `User ${n}`,
    email: `user${n}@test.dev`,
    provider: "google",
    googleId: `google-${n}`,
    ...overrides,
  });
  const gmail = await models.Gmail.create({
    userId: user._id,
    email: `user${n}@gmail.test`,
    accessToken: "access",
    refreshToken: `refresh-${n}`,
    tokenExpiry: new Date(Date.now() + DAY),
    scopes: ["https://www.googleapis.com/auth/gmail.send"],
  });
  return { user, gmail, gmailId: String(gmail._id), token: signToken(user) };
};

/** One sent email with its thread and a follow-up that is due. */
export const newThread = async ({ user, gmail }, message = {}) => {
  n += 1;
  const threadId = (0xdef000 + n).toString(16);
  const own = { userId: user._id, gmailAccountId: gmail._id };
  const sentAt = new Date(Date.now() - 8 * DAY);
  await models.Thread.create({ ...own, gmailThreadId: threadId, subject: "Hi" });
  const sent = await models.Message.create({
    ...own,
    threadId,
    gmailMessageId: `${threadId}0`,
    type: "initial",
    direction: "outgoing",
    from: gmail.email,
    to: ["lead@acme.test"],
    subject: "Hi",
    htmlBody: "<p>Hello</p>",
    textBody: "Hello",
    trackingId: `track-${n}`,
    sentAt,
    ...message,
  });
  const followUp = await models.FollowUp.create({
    ...own,
    threadId,
    nextFollowUpDate: new Date(Date.now() - DAY),
  });
  return { threadId, message: sent, followUp };
};

export const newDraft = ({ user, gmail }, files = 0) =>
  models.Draft.create({
    userId: user._id,
    gmailAccountId: gmail._id,
    draftTitle: "Title",
    subject: "Subject",
    htmlBody: "<p>Body</p>",
    attachmentsMeta: Array.from({ length: files }, (_, i) => ({
      filename: `file${i + 1}.pdf`,
      mimeType: "application/pdf",
      size: 10,
      url: `https://cloudinary.test/${objectId()}`,
    })),
  });

export const newScheduled = ({ user, gmail }, overrides = {}) => {
  const at = new Date(Date.now() + DAY);
  return models.Scheduled.create({
    userId: user._id,
    gmailAccountId: gmail._id,
    to: ["lead@acme.test"],
    subject: "Later",
    htmlBody: "<p>Later</p>",
    scheduledAt: at,
    nextAttemptAt: at,
    ...overrides,
  });
};

export const newContact = ({ user }, overrides = {}) =>
  models.Contact.create({
    userId: user._id,
    email: `contact${++n}@acme.test`,
    firstName: "Priya",
    ...overrides,
  });

export const objectId = () => String(new mongoose.Types.ObjectId());

const show = (res) => `got ${res.status}: ${res.text.slice(0, 200)}`;

/** The request was refused as the caller's mistake, not a server crash. */
export const assertRefused = (res) =>
  assert.ok(res.status >= 400 && res.status < 500, `expected 4xx, ${show(res)}`);

export const assertStatus = (res, status) =>
  assert.equal(res.status, status, `expected ${status}, ${show(res)}`);
