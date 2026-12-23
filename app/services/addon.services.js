import { google } from "googleapis";
import followupModel from "../models/followup.model.js";
import messageModel from "../models/messageModel.js";
import threadModel from "../models/threadModel.js";

const verifier = new google.auth.OAuth2();

export const getAddonConfig = () => ({
  // Must be the exact URL in addon/deployment.json.
  messageUrl: `${process.env.API_URL}api/addon/gmail/message`,
  serviceAccountEmail: process.env.ADDON_SERVICE_ACCOUNT_EMAIL,
  clientId: process.env.ADDON_OAUTH_CLIENT_ID,
});

// Confirms that the request came from Google for this add-on.
export const verifyGoogleRequest = async (idToken) => {
  const { messageUrl, serviceAccountEmail } = getAddonConfig();
  const ticket = await verifier.verifyIdToken({ idToken, audience: messageUrl });
  const { email, email_verified: verified } = ticket.getPayload();
  if (!verified || email !== serviceAccountEmail) {
    throw new Error("Request is not from this add-on's service account");
  }
};

// Returns the email address of the person using the add-on.
export const getAddonUserEmail = async (idToken) => {
  const { clientId } = getAddonConfig();
  const ticket = await verifier.verifyIdToken({ idToken, audience: clientId });
  const { email, email_verified: verified } = ticket.getPayload();
  if (!email || !verified) throw new Error("No verified email in user token");
  return email;
};

// Gmail can send ids as "msg-f:123" or "thread-f:123", where the number is the
// decimal form of the hex id the API uses. Other forms have no API equivalent.
export const toGmailApiId = (id = "") => {
  if (/^[0-9a-f]+$/i.test(id)) return id;
  const decimal = id.match(/^(?:msg|thread)-f:(\d+)$/)?.[1];
  return decimal ? BigInt(decimal).toString(16) : null;
};

export const createAddonGmailClient = ({ userOAuthToken, messageToken }) => {
  const auth = new google.auth.OAuth2();
  auth.setCredentials({ access_token: userOAuthToken });
  const gmail = google.gmail({ version: "v1", auth });
  const options = { headers: { "X-Goog-Gmail-Access-Token": messageToken } };

  return {
    getMessage: async (id, format = "full") => {
      const params = { userId: "me", id, format };
      return (await gmail.users.messages.get(params, options)).data;
    },
    getThreadMessages: async (id) => {
      const params = { userId: "me", id, format: "full" };
      return (await gmail.users.threads.get(params, options)).data.messages;
    },
  };
};

export const findTrackedThreadsService = async (accounts, gmailThreadId) =>
  threadModel
    .find({
      gmailThreadId,
      $or: accounts.map((a) => ({ userId: a.userId, gmailAccountId: a._id })),
    })
    .lean();

export const getThreadSummaryService = async (account, threadId) => {
  const filter = { threadId, userId: account.userId, gmailAccountId: account._id };
  const [messages, followUp] = await Promise.all([
    messageModel.find(filter).lean(),
    followupModel.findOne(filter).lean(),
  ]);
  return {
    subject: messages.find((m) => m.type === "initial")?.subject,
    clicks: messages.reduce((sum, m) => sum + (m.clicksCount || 0), 0),
    replies: messages.filter((m) => m.direction === "incoming").length,
    isReplied: messages.some((m) => m.isReplied),
    followUpCount: followUp?.followUpCount || 0,
    followUpStatus: followUp?.status,
  };
};
