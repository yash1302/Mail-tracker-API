import { google } from "googleapis";
import { createOAuth2Client } from "../config/google.js";
import {
  accountNeedsReconnect,
  CONNECT_SCOPES,
  GMAIL_SEND_SCOPE,
} from "../config/gmailAccess.js";
import dayjs from "dayjs";
import {
  createMessageService,
  createThreadService,
  deleteGmailAccountService,
  findTrackedLinkService,
  getGmailAccountByEmailAndUserIdService,
  getGmailAccountByIdService,
  getGmailAccountsService,
  getTrackedEmailsService,
  incrementClickCountService,
  incrementOpenCountService,
  insertGmailAccountService,
  requireActiveGmailAccount,
} from "../services/gmail.services.js";
import { createHttpError } from "../../common/httpError.js";
import { createOAuthState, readOAuthState } from "../../common/oauthState.js";
import { requireId, requireString } from "../../common/validate.js";
import { buildRawEmail } from "../../common/mime.js";
import { normalizeEmail } from "../../common/email.js";
import {
  preparePersonalizedSend,
  saveContactsFromSend,
} from "../services/personalization.services.js";
import utils, {
  addTrackingPixel,
  decodeEntities,
  getGmailThreadUrl,
  getOAuthClient,
  replaceLinksWithTracking,
  previewText,
  sanitizeEmailHtml,
  stripHtml,
} from "../../common/utils.js";
import { v4 as uuidv4 } from "uuid";
import { createFollowUpService } from "../services/followup.services.js";
import { getAttachmentsMetaByDraftIdService } from "../services/draft.services.js";
import DraftModel from "../models/draftModels.js";
import followupModel from "../models/followup.model.js";
import { getUserByIdService } from "../services/user.services.js";
import dotenv from "dotenv";
import messageModel from "../models/messageModel.js";
dotenv.config();

const { verifyToken, downloadFileFromUrl } = utils;

const gmailConnect = () => ({
  purpose: "gmail-connect",
  redirectUri: process.env.REDIRECT_URI,
});

const isFromWebsite = (req) => {
  try {
    const { origin } = new URL(req.headers.referer);
    return origin === new URL(process.env.FRONTEND_URL).origin;
  } catch {
    return false; // no Referer
  }
};

// this controller is used to connect user's Gmail account via OAuth and store the credentials in DB
export const connectGmail = async (req, res) => {
  const decoded = await verifyToken(req.query.token);
  if (!decoded.success || !decoded.data.id) {
    return res.status(401).json({ message: "Invalid token" });
  }
  // Otherwise someone could send a victim a link with their own token in it,
  // and the victim's Gmail would be connected to the sender's login.
  if (!isFromWebsite(req)) {
    return res
      .status(403)
      .json({ message: "Connect Gmail from the MailTracker settings page" });
  }

  const { redirectUri } = gmailConnect();
  const url = createOAuth2Client(redirectUri).generateAuthUrl({
    access_type: "offline",
    scope: CONNECT_SCOPES,
    prompt: "select_account consent",
    state: createOAuthState(res, { ...gmailConnect(), userId: decoded.data.id }),
  });
  res.redirect(url);
};

// this controller handles the OAuth callback, exchanges code for tokens, fetches user email and stores everything in DB
export const oauthCallback = async (req, res) => {
  try {
    const { userId } = readOAuthState(req, res, gmailConnect());
    const code = requireString(req.query.code, "code");

    const oauth2Client = createOAuth2Client(gmailConnect().redirectUri);
    const { tokens } = await oauth2Client.getToken(code);
    const scopes = (tokens.scope || "").split(" ").filter(Boolean);
    if (!scopes.includes(GMAIL_SEND_SCOPE)) {
      return res
        .status(400)
        .send("MailTracker needs permission to send email. Please try again.");
    }
    oauth2Client.setCredentials(tokens);

    const { data: profile } = await google
      .oauth2({ version: "v2", auth: oauth2Client })
      .userinfo.get();

    const existing = await getGmailAccountByEmailAndUserIdService(
      profile.email,
      userId,
    );

    await insertGmailAccountService({
      userId,
      email: existing?.email || profile.email,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token || existing?.refreshToken,
      tokenExpiry: tokens.expiry_date,
      scopes,
    });

    res.redirect(`${process.env.FRONTEND_URL}/dashboard/`);
  } catch (err) {
    console.error("Gmail OAuth failed:", err.message);
    res
      .status(err.statusCode || 500)
      .send(err.statusCode ? err.message : "OAuth Failed");
  }
};

// controller to fetch all connected Gmail accounts for a user
export const getGmailAccountsController = async (userId) => {
  try {
    const user = await getUserByIdService(userId);
    const gmailAccounts = await getGmailAccountsService(userId);
    const result = gmailAccounts.map((account) => ({
      _id: account._id,
      userId: account.userId,
      email: account.email,
      __v: account.__v,
      createdAt: account.createdAt,
      isPrimary: false,
      isActive: account.isActive,
      needsReconnect: accountNeedsReconnect(account),
      addonLastSeenAt: account.addonLastSeenAt || null,
      user: user && {
        _id: user._id,
        name: user.name,
        email: user.email,
        provider: user.provider,
        createdAt: user.createdAt,
      },
    }));
    return result;
  } catch (error) {
    console.error(error);
    throw error;
  }
};

// controller to delete (deactivate) a Gmail account connection
export const deleteGmailAccountController = async (userId, gmailAccountId) => {
  try {
    const result = await deleteGmailAccountService(
      userId,
      requireId(gmailAccountId, "gmailAccountId"),
    );
    if (!result) throw createHttpError(404, "Gmail account not found");
    return result;
  } catch (error) {
    console.error(error);
    throw error;
  }
};

// Errors after which the email was certainly not sent and a later try can work.
const TEMPORARY_STATUSES = [429, 500, 502, 503, 504];
const NOT_CONNECTED_CODES = ["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED"];
const isTemporaryError = (error) =>
  NOT_CONNECTED_CODES.includes(error.code) ||
  TEMPORARY_STATUSES.includes(
    Number(error.status ?? error.response?.status ?? error.code),
  );

const BATCH_SIZE = 5;
const BATCH_PAUSE_MS = 1000;

// controller to send email using Gmail API, with support for attachments, tracking pixels, and link tracking.
// It also creates corresponding records in the database for the sent email, thread, and follow-up.
export const sendEmailController = async (
  to,
  cc,
  bcc,
  subject,
  html,
  gmailAccountId,
  userId,
  attachmentIds = [],
  files = [],
  draftId = null,
  // attachments already stored in Cloudinary (e.g. by a scheduled email)
  extraStoredAttachments = [],
  // personalization options (all optional), see PERSONALIZATION_REQUIREMENTS.md:
  // { recipients, onMissing, useContacts, guessFromEmail, saveContacts }
  personalization = {},
) => {
  try {
    const account = await requireActiveGmailAccount(gmailAccountId, userId);

    const {
      recipients: recipientsInput = [],
      onMissing = "reject",
      useContacts = true,
      guessFromEmail = false,
      saveContacts = true,
    } = personalization || {};

    // `recipients` alone is enough: their emails become the To list
    if (!to?.length && recipientsInput.length) {
      to = recipientsInput.map((r) => r.email);
    }
    if (!to?.length) {
      throw createHttpError(400, "At least one recipient is required");
    }

    // Renders the template for every recipient up front. Throws 422 before
    // anything is sent if values are missing (unless onMissing says otherwise).
    // Templates without {{placeholders}} are sent exactly as before.
    const prepared = await preparePersonalizedSend({
      userId,
      senderEmail: account.email,
      subject,
      html,
      to,
      recipients: recipientsInput,
      onMissing,
      useContacts,
      guess: guessFromEmail,
    });
    const recipientsToSend = prepared.active
      ? to.filter((r) => prepared.byEmail.has(normalizeEmail(r)))
      : to;

    // getOAuthClient will create a new OAuth client instance with the account's refresh token,
    // which allows us to make authenticated requests to Gmail API on behalf of the user.
    const auth = getOAuthClient(account.refreshToken);
    const gmail = google.gmail({ version: "v1", auth });

    // storedAttachments will hold the metadata of attachments that are already uploaded and associated with the draft.
    let storedAttachments = [];
    if (attachmentIds.length) {
      storedAttachments = await getAttachmentsMetaByDraftIdService(
        userId,
        draftId,
        attachmentIds,
      );
    }
    if (extraStoredAttachments.length) {
      storedAttachments = [...storedAttachments, ...extraStoredAttachments];
    }

    // processedFiles will convert the newly uploaded files into a format suitable for sending via Gmail API,
    // including converting the file buffer to base64 string.
    const processedFiles = files.map((file) => ({
      filename: file.originalname,
      mimeType: file.mimetype,
      base64: file.buffer.toString("base64"),
    }));

    const results = [];
    // Everyone in To gets their own email. CC and BCC go on one of them only,
    // so those people do not receive a copy per recipient.
    let copiesPending = Boolean(cc?.length || bcc?.length);

    const sendTo = async (recipient, copies) => {
      // personalized subject/body for this recipient (or the plain template)
      const personalized = prepared.byEmail.get(normalizeEmail(recipient));
      const recipientSubject = personalized ? personalized.subject : subject;
      const trackingId = uuidv4();
      let finalHtml;
      let sent;

      try {
        // render placeholders first, so links inside values get tracked too
        finalHtml = sanitizeEmailHtml(personalized ? personalized.html : html);
        finalHtml = replaceLinksWithTracking(finalHtml, trackingId);
        finalHtml = addTrackingPixel(finalHtml, trackingId);

        const attachments = [...processedFiles];
        for (const file of storedAttachments) {
          const buffer = await downloadFileFromUrl(file.url);
          attachments.push({ ...file, base64: buffer.toString("base64") });
        }

        const response = await gmail.users.messages.send({
          userId: "me",
          requestBody: {
            raw: buildRawEmail({
              from: account.email,
              to: [recipient],
              ...copies,
              subject: recipientSubject,
              html: finalHtml,
              attachments,
            }),
          },
        });
        sent = response.data;
      } catch (error) {
        return {
          recipient,
          success: false,
          error: error.message,
          retryable: isTemporaryError(error),
        };
      }

      // The email is out. A problem from here on must not be reported as a
      // failed send, because the user would send it again.
      try {
        const { id: messageId, threadId } = sent;
        await createThreadService({
          threadId,
          userId,
          gmailAccountId,
          subject: recipientSubject,
          participants: [account.email, recipient, ...copies.cc, ...copies.bcc],
        });
        await createMessageService({
          userId,
          gmailAccountId,
          threadId,
          gmailMessageId: messageId,
          type: "initial",
          from: account.email,
          to: [recipient],
          ...copies,
          subject: recipientSubject,
          htmlBody: finalHtml,
          textBody: stripHtml(finalHtml),
          bodyPreview: previewText(finalHtml),
          // the template and the values used, so follow-ups can reuse them
          ...(personalized && {
            templateSubject: subject,
            templateHtml: prepared.templateHtml,
            variables: personalized.variables,
          }),
          trackingId,
          direction: "outgoing",
          attachmentsMeta: [
            ...storedAttachments.map(({ filename, mimeType, size, url }) => ({
              filename,
              mimeType,
              size,
              url,
            })),
            ...processedFiles.map((f) => ({
              filename: f.filename,
              mimeType: f.mimeType,
              size: f.base64.length,
            })),
          ],
          sentAt: new Date(),
        });
        await createFollowUpService({ threadId, userId, gmailAccountId });
        return { recipient, success: true };
      } catch (error) {
        console.error("Email sent but not saved:", error.message);
        return {
          recipient,
          success: true,
          warning: "Sent, but it could not be saved to your history",
        };
      }
    };

    for (let i = 0; i < recipientsToSend.length; i += BATCH_SIZE) {
      if (i > 0) await new Promise((res) => setTimeout(res, BATCH_PAUSE_MS));
      const batchResults = await Promise.all(
        recipientsToSend
          .slice(i, i + BATCH_SIZE)
          .map((recipient, index) =>
            sendTo(
              recipient,
              copiesPending && index === 0
                ? { cc: cc || [], bcc: bcc || [] }
                : { cc: [], bcc: [] },
            ),
          ),
      );
      if (copiesPending && batchResults[0].success) copiesPending = false;
      results.push(...batchResults);
    }

    // remember the values used for each recipient so the next email autofills
    // them. A failure here must not turn a successful send into an error.
    if (prepared.active && saveContacts) {
      const sentItems = results
        .filter((r) => r.success)
        .map((r) => prepared.byEmail.get(normalizeEmail(r.recipient)))
        .filter((item) => item && Object.keys(item.provided || {}).length);
      try {
        await saveContactsFromSend(userId, sentItems);
      } catch (error) {
        console.error("Save contacts after send failed:", error.message);
      }
    }

    return {
      success: !results.length || results.some((r) => r.success),
      total: recipientsToSend.length,
      personalized: prepared.active,
      results,
      // recipients not sent because of onMissing: "skip"
      skipped: prepared.skipped,
      // true when nobody in CC or BCC got a copy
      ...(copiesPending && { copiesNotSent: true }),
    };
  } catch (error) {
    console.error("Send Email Error:", error);
    throw error;
  }
};

// controller to track clicks on links in the email. It increments the click count for the email and redirects the user to the original URL.
export const trackClickController = async (req, res, next) => {
  try {
    const { trackingId } = req.params;
    const { url } = req.query;
    if (typeof url !== "string" || !url) {
      throw createHttpError(400, "Invalid tracking link");
    }
    // Only links that are in the email, so nobody can use our address to send
    // people to another website.
    if (!(await findTrackedLinkService(trackingId, url))) {
      throw createHttpError(404, "This link is not in the email");
    }

    const isBot = /bot|crawler|spider|crawling/i.test(req.headers["user-agent"]);
    if (!isBot) await incrementClickCountService(trackingId);

    // Emails sent before the "&amp;" fix still have it in their links.
    return res.redirect(decodeEntities(url));
  } catch (error) {
    next(error);
  }
};

const PIXEL = Buffer.from(
  "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
  "base64",
);

// controller for the tracking image. It always returns the image, so an email never shows a broken one.
export const trackOpenController = async (req, res) => {
  try {
    await incrementOpenCountService(req.params.trackingId);
  } catch (error) {
    console.error("Open tracking failed:", error.message);
  }
  res.set({ "Content-Type": "image/gif", "Cache-Control": "no-store" });
  res.send(PIXEL);
};

// controller to fetch all tracked emails for a user and Gmail account.
// It returns the email threads along with their messages and metadata,
// which can be used to display the email history and analytics in the frontend.
export const getEmailsController = async (userId, gmailAccountId) => {
  try {
    requireId(gmailAccountId, "gmailAccountId");
    const threads = await getTrackedEmailsService({
      userId,
      gmailAccountId,
    });
    const [account, followUps] = await Promise.all([
      getGmailAccountByIdService(gmailAccountId, userId),
      followupModel.find({ userId, gmailAccountId }, "threadId").lean(),
    ]);
    const followUpIds = new Map(followUps.map((f) => [f.threadId, f._id]));

    return threads.map((thread) => ({
      threadId: thread.threadId,
      subject: thread.subject,
      participants: thread.participants,
      lastActivityAt: thread.lastActivityAt,
      totalClicks: thread.totalClicks,
      isReplied: thread.isReplied,
      repliesCount: thread.repliesCount,
      followUpId: followUpIds.get(thread.threadId) || null,

      messages: thread.messages.map((email) => ({
        id: email._id,
        type: email.type, // initial | followup | reply
        from: email.from,
        to: email.to,
        cc: email.cc,
        bcc: email.bcc,
        subject: email.subject,
        preview: email.bodyPreview,
        htmlBody: email.htmlBody,
        trackingId: email.trackingId,
        sentAt: email.sentAt,
        direction: email.direction,
        status: email.status || "sent",
        attachmentsMeta: email.attachmentsMeta || [],
        messageId: email.gmailMessageId,
        gmailUrl: getGmailThreadUrl(account?.email, email.threadId),
        clicksCount: email.clicksCount || 0,
        opensCount: email.opensCount || 0,
        isReplied: email.isReplied || false,
      })),
    }));
  } catch (error) {
    console.error("Error fetching emails:", error);
    throw error;
  }
};

export const getDashboardKPIController = async (
  userId,
  gmailAccountId,
  filter = "7d",
) => {
  try {
    requireId(gmailAccountId, "gmailAccountId");

    // -----------------------------
    // DATE FILTER
    // -----------------------------
    let startDate = null;

    switch (filter) {
      case "today":
        startDate = dayjs().startOf("day").toDate();
        break;

      case "7d":
        startDate = dayjs().subtract(7, "day").toDate();
        break;

      case "30d":
        startDate = dayjs().subtract(30, "day").toDate();
        break;

      case "quarter":
        startDate = dayjs().subtract(3, "month").toDate();
        break;

      case "year":
        startDate = dayjs().subtract(1, "year").toDate();
        break;

      default:
        startDate = null;
    }

    // -----------------------------
    // BASE FILTER
    // -----------------------------
    const baseFilter = {
      userId,
      gmailAccountId,
      ...(startDate && {
        sentAt: { $gte: startDate },
      }),
    };

    const sevenDaysAgo = dayjs().subtract(7, "day").toDate();

    // 🔥 sent threads that got a reply. Incoming messages have no sentAt,
    // so the date filter only works on the sent message.
    const repliedThreads = await messageModel.distinct("threadId", {
      ...baseFilter,
      type: "initial",
      isReplied: true,
    });

    const [
      totalSent,
      clickedThreads,
      totalDrafts,
      followedUpThreads,
      oldInitialThreads,
      activeFollowupThreads,
    ] = await Promise.all([
      // -----------------------------
      // TOTAL SENT
      // -----------------------------
      messageModel.countDocuments({
        ...baseFilter,
        type: "initial",
      }),

      // -----------------------------
      // CLICKED THREADS (a thread with clicks on the first email and on a
      // follow-up counts once, so the click rate never passes 100%)
      // -----------------------------
      messageModel.distinct("threadId", {
        ...baseFilter,
        clicksCount: { $gt: 0 },
      }),

      // -----------------------------
      // DRAFTS
      // -----------------------------
      DraftModel.countDocuments({
        userId,
        gmailAccountId,
      }),

      // -----------------------------
      // FOLLOWED UP THREADS
      // -----------------------------
      followupModel.distinct("threadId", {
        userId,
        gmailAccountId,
        followUpCount: { $gt: 0 },

        ...(startDate && {
          createdAt: { $gte: startDate },
        }),
      }),

      // -----------------------------
      // OLD THREADS
      // -----------------------------
      messageModel.distinct("threadId", {
        ...baseFilter,
        type: "initial",
        sentAt: { $lte: sevenDaysAgo },
      }),

      // -----------------------------
      // ACTIVE FOLLOWUPS
      // -----------------------------
      followupModel.distinct("threadId", {
        userId,
        gmailAccountId,
        status: "Pending",
        isActive: true,

        ...(startDate && {
          createdAt: { $gte: startDate },
        }),
      }),
    ]);

    // -----------------------------
    // CALCULATIONS
    // -----------------------------
    const totalReplied = repliedThreads.length;
    const uniqueFollowedUp = followedUpThreads.length;

    const repliedSet = new Set(repliedThreads.map(String));
    const activeFollowupSet = new Set(activeFollowupThreads.map(String));

    const oldUnrepliedThreads = oldInitialThreads.filter(
      (threadId) => !repliedSet.has(threadId.toString()),
    );

    const followupNeeded = oldUnrepliedThreads.filter(
      (threadId) => !activeFollowupSet.has(threadId.toString()),
    ).length;

    const replyRate =
      totalSent > 0 ? Math.round((totalReplied / totalSent) * 100) : 0;

    const totalClicked = clickedThreads.length;

    const clickRate =
      totalSent > 0 ? Math.min(Math.round((totalClicked / totalSent) * 100), 100) : 0;

    // Clicked and not replied, counted per thread.
    const interestedLeads = clickedThreads.filter(
      (threadId) => !repliedSet.has(threadId.toString()),
    ).length;

    const noResponse = Math.max(totalSent - totalReplied, 0);

    return {
      success: true,
      data: {
        filter,

        totalSent,
        totalReplied,
        replyRate,

        totalClicked,
        clickRate,

        interestedLeads,
        noResponse,

        uniqueFollowedUp,
        followupNeeded,

        totalDrafts,
      },
    };
  } catch (error) {
    console.error("getDashboardKPI error:", error);
    throw error;
  }
};
