import {
  createAddonGmailClient,
  findTrackedThreadsService,
  getAddonConfig,
  getAddonUserEmail,
  getThreadSummaryService,
  toGmailApiId,
  verifyGoogleRequest,
} from "../services/addon.services.js";
import {
  getActiveGmailAccountsByEmailService,
  markAddonSeenService,
} from "../services/gmail.services.js";
import {
  recordRepliesService,
  saveMessageIdsService,
} from "../services/reply.services.js";
import {
  errorCard,
  notConnectedCard,
  notTrackedCard,
  requestAllScopes,
  trackedThreadCard,
} from "../addon/cards.js";

const REQUIRED_SCOPES = [
  "https://www.googleapis.com/auth/gmail.addons.current.message.readonly",
  "https://www.googleapis.com/auth/userinfo.email",
];

// The whole thread is better, because the open message may be our own email
// with the reply next to it. Fall back to the open message if Google refuses.
const readMessages = async (gmail, threadId, messageId) => {
  try {
    const messages = await gmail.getThreadMessages(threadId);
    if (messages?.length) return messages;
  } catch (error) {
    console.warn("Add-on could not read the thread:", error.message);
  }
  const message = messageId && (await gmail.getMessage(messageId));
  return message ? [message] : [];
};

// Google calls this when a user opens an email with the add-on panel open.
export const openMessageController = async (req, res) => {
  const { serviceAccountEmail, clientId } = getAddonConfig();
  if (!serviceAccountEmail || !clientId) {
    console.error("Add-on environment variables are missing");
    return res.status(503).json({ message: "Add-on is not configured" });
  }

  const event = req.body || {};
  const authorization = event.authorizationEventObject || {};

  try {
    await verifyGoogleRequest(req.headers.authorization?.split(" ")[1]);
  } catch (error) {
    console.warn("Rejected add-on request:", error.message);
    return res.status(401).json({ message: "Unauthorized" });
  }

  const granted = authorization.authorizedScopes;
  const isMissingScope =
    Array.isArray(granted) &&
    REQUIRED_SCOPES.some((scope) => !granted.includes(scope));
  if (
    isMissingScope ||
    !authorization.userIdToken ||
    !authorization.userOAuthToken
  ) {
    return res.json(requestAllScopes());
  }

  let email;
  try {
    email = await getAddonUserEmail(authorization.userIdToken);
  } catch (error) {
    console.warn("Rejected add-on user token:", error.message);
    return res.status(401).json({ message: "Unauthorized" });
  }

  try {
    const accounts = await getActiveGmailAccountsByEmailService(email);
    if (!accounts.length) return res.json(notConnectedCard(email));
    await markAddonSeenService(accounts.map((a) => a._id));

    const gmail = createAddonGmailClient({
      userOAuthToken: authorization.userOAuthToken,
      messageToken: event.gmail?.accessToken,
    });

    const messageId = toGmailApiId(event.gmail?.messageId);
    let threadId = toGmailApiId(event.gmail?.threadId);
    if (!threadId && messageId) {
      threadId = (await gmail.getMessage(messageId, "minimal")).threadId;
    }
    if (!threadId) return res.json(notTrackedCard());

    // Check that the thread is tracked before reading any email content.
    const threads = await findTrackedThreadsService(accounts, threadId);
    if (!threads.length) return res.json(notTrackedCard());

    const messages = await readMessages(gmail, threadId, messageId);
    const cards = [];
    for (const account of accounts) {
      const isTracked = threads.some((t) => t.userId.equals(account.userId));
      if (!isTracked) continue;
      const added = await recordRepliesService({ account, threadId, messages });
      await saveMessageIdsService({ account, messages });
      const summary = await getThreadSummaryService(account, threadId);
      cards.push(trackedThreadCard(summary, added));
    }
    // When several logins track this email, show the first one's numbers.
    return res.json(cards[0]);
  } catch (error) {
    console.error("Add-on error:", error.message);
    return res.json(errorCard());
  }
};
