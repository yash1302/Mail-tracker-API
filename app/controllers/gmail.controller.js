import { google } from "googleapis";
import jsonwebtoken from "jsonwebtoken";
import { createOAuth2Client } from "../config/google.js";
import {
  accountNeedsReconnect,
  getConnectScopes,
  GMAIL_SEND_SCOPE,
  hasMailboxAccess,
} from "../config/gmailAccess.js";
import dayjs from "dayjs";
import {
  createMessageService,
  createThreadService,
  deleteGmailAccountService,
  getGmailAccountByEmailAndUserIdService,
  getGmailAccountByIdService,
  getGmailAccountsService,
  getTrackedEmailsService,
  incrementClickCountService,
  insertGmailAccountService,
} from "../services/gmail.services.js";
import { createHttpError } from "../../common/httpError.js";
import {
  normalizeEmail,
  preparePersonalizedSend,
  saveContactsFromSend,
} from "../services/personalization.services.js";
import utils, {
  addTrackingPixel,
  encodeHeaderValue,
  getGmailThreadUrl,
  getOAuthClient,
  linkifyIfNeeded,
  replaceLinksWithTracking,
  sanitizeEmailHtml,
  stripHtml,
} from "../../common/utils.js";
import { gmailMessages } from "../messages/gmail.messages.js";
import { v4 as uuidv4 } from "uuid";
import { createFollowUpService } from "../services/followup.services.js";
import { getAttachmentsMetaByDraftIdService } from "../services/draft.services.js";
import DraftModel from "../models/draftModels.js";
import followupModel from "../models/followup.model.js";
import { getUserByIdService } from "../services/user.services.js";
import dotenv from "dotenv";
import messageModel from "../models/messageModel.js";
dotenv.config();
const { GMAILACCOUNTNOTFOUND } = gmailMessages;

const { verifyToken, downloadFileFromUrl } = utils;

const OAUTH_STATE_PURPOSE = "gmail-connect";

// this controller is used to connect user's Gmail account via OAuth and store the credentials in DB
export const connectGmail = async (req, res) => {
  try {
    const token = req.query.token;

    const decoded = await verifyToken(token, process.env.JWT_SECRET);
    if (!decoded.success || !decoded.data.id) throw new Error("Invalid token");

    // Signed, so nobody can connect a Gmail account to someone else's login.
    const state = jsonwebtoken.sign(
      { purpose: OAUTH_STATE_PURPOSE, userId: decoded.data.id },
      process.env.JWT_SECRET,
      { expiresIn: "15m" },
    );
    const oauth2Client = createOAuth2Client(
      process.env.REDIRECT_URI,
    );
    const url = oauth2Client.generateAuthUrl({
      access_type: "offline",
      scope: getConnectScopes(),
      prompt: "select_account consent",
      state,
    });

    res.redirect(url);
  } catch (error) {
    res.status(401).json({ message: "Invalid token" });
  }
};

// this controller handles the OAuth callback, exchanges code for tokens, fetches user email and stores everything in DB
export const oauthCallback = async (req, res) => {
  try {
    const state = jsonwebtoken.verify(req.query.state, process.env.JWT_SECRET);
    if (state.purpose !== OAUTH_STATE_PURPOSE) throw new Error("Invalid state");
    const userId = state.userId;

    const oauth2Client = createOAuth2Client(process.env.REDIRECT_URI);
    const { tokens } = await oauth2Client.getToken(req.query.code);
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
    console.error("========== GMAIL OAUTH FAILED ==========");
    console.error(err);
    console.error("message:", err.message);
    console.error("stack:", err.stack);

    res.status(500).send("OAuth Failed");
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
    const result = await deleteGmailAccountService(userId, gmailAccountId);
    if (!result) throw createHttpError(404, "Gmail account not found");
    return result;
  } catch (error) {
    console.error(error);
    throw error;
  }
};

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
    const account = await getGmailAccountByIdService(gmailAccountId, userId);
    if (!account) throw new Error(GMAILACCOUNTNOTFOUND);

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

    const batch_size = 5;
    const results = [];

    for (let i = 0; i < recipientsToSend.length; i += batch_size) {
      const batch = recipientsToSend.slice(i, i + batch_size);

      const batchPromises = batch.map(async (recipient) => {
        // personalized subject/body for this recipient (or the plain template)
        const personalized = prepared.byEmail.get(normalizeEmail(recipient));
        const recipientSubject = personalized ? personalized.subject : subject;
        try {
          const trackingId = uuidv4();
          // render placeholders first, so links inside values get tracked too
          let finalHtml = personalized ? personalized.html : html;

          finalHtml = sanitizeEmailHtml(finalHtml);
          // finalHtml = linkifyIfNeeded(finalHtml);
          finalHtml = replaceLinksWithTracking(finalHtml, trackingId);
          finalHtml = addTrackingPixel(finalHtml, trackingId);

          const outerBoundary = `mixed_${Date.now()}_${Math.random()}`;
          const innerBoundary = `alt_${Date.now()}_${Math.random()}`;

          const headers = [
            `To: ${recipient}`,
            cc?.length ? `Cc: ${cc.join(", ")}` : null,
            bcc?.length ? `Bcc: ${bcc.join(", ")}` : null,
            `Subject: ${encodeHeaderValue(recipientSubject)}`,
            `From: ${account.email}`,
            `Date: ${new Date().toUTCString()}`,
            "MIME-Version: 1.0",
            `Content-Type: multipart/mixed; boundary="${outerBoundary}"`,
          ].filter(Boolean);

          const alternativePart = [
            `--${outerBoundary}`,
            `Content-Type: multipart/alternative; boundary="${innerBoundary}"`,
            "",
            `--${innerBoundary}`,
            `Content-Type: text/plain; charset="UTF-8"`,
            "",
            stripHtml(finalHtml),
            "",
            `--${innerBoundary}`,
            `Content-Type: text/html; charset="UTF-8"`,
            "",
            finalHtml,
            "",
            `--${innerBoundary}--`,
            "",
          ].join("\r\n");

          const attachmentParts = [];

          for (const file of storedAttachments) {
            const fileBuffer = await downloadFileFromUrl(file.url);

            attachmentParts.push(
              [
                `--${outerBoundary}`,
                `Content-Type: ${file.mimeType}; name="${file.filename}"`,
                "Content-Transfer-Encoding: base64",
                `Content-Disposition: attachment; filename="${file.filename}"`,
                "",
                fileBuffer.toString("base64"),
                "",
              ].join("\r\n"),
            );
          }

          for (const file of processedFiles) {
            attachmentParts.push(
              [
                `--${outerBoundary}`,
                `Content-Type: ${file.mimeType}; name="${file.filename}"`,
                "Content-Transfer-Encoding: base64",
                `Content-Disposition: attachment; filename="${file.filename}"`,
                "",
                file.base64,
                "",
              ].join("\r\n"),
            );
          }

          const message = [
            headers.join("\r\n"),
            "",
            alternativePart,
            ...attachmentParts,
            `--${outerBoundary}--`,
          ].join("\r\n");

          const encodedMessage = Buffer.from(message)
            .toString("base64")
            .replace(/\+/g, "-")
            .replace(/\//g, "_")
            .replace(/=+$/, "");

          const response = await gmail.users.messages.send({
            userId: "me",
            requestBody: { raw: encodedMessage },
          });

          const threadId = response.data.threadId;
          const messageId = response.data.id;

          const participants = [
            account.email,
            recipient,
            ...(cc || []),
            ...(bcc || []),
          ];

          // these 3 DB uploads kept sequential cuz if any of upload is failed the other would
          // be created

          // 1. THREAD
          await createThreadService({
            threadId,
            userId,
            gmailAccountId,
            subject: recipientSubject,
            participants,
          });

          // 2. MESSAGE
          await createMessageService({
            userId,
            gmailAccountId,
            threadId,
            gmailMessageId: messageId,
            type: "initial",
            from: account.email,
            to: [recipient],
            cc,
            bcc,
            subject: recipientSubject,
            htmlBody: finalHtml,
            textBody: stripHtml(finalHtml),
            bodyPreview: stripHtml(finalHtml).slice(0, 200),
            // the template and the values used, so follow-ups can reuse them
            ...(personalized && {
              templateSubject: subject,
              templateHtml: prepared.templateHtml,
              variables: personalized.variables,
            }),
            trackingId,
            direction: "outgoing",
            attachmentsMeta: [
              ...storedAttachments.map((f) => ({
                filename: f.filename,
                mimeType: f.mimeType,
                size: f.size,
                url: f.url,
              })),
              ...processedFiles.map((f) => ({
                filename: f.filename,
                mimeType: f.mimeType,
                size: f.base64.length,
              })),
            ],

            sentAt: new Date(),
          });

          // 3. FOLLOW-UP
          await createFollowUpService({
            threadId,
            userId,
            gmailAccountId,
          });

          return { recipient, success: true };
        } catch (error) {
          return { recipient, success: false, error: error.message };
        }
      });

      const batchResults = await Promise.all(batchPromises);
      results.push(...batchResults);

      await new Promise((res) => setTimeout(res, 1000));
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
      success: true,
      total: recipientsToSend.length,
      personalized: prepared.active,
      results,
      // recipients not sent because of onMissing: "skip"
      skipped: prepared.skipped,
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

    if (!trackingId || !url) {
      return res.status(400).json({
        success: false,
        message: "Invalid tracking link",
      });
    }

    const decodedUrl = decodeURIComponent(url);

    const userAgent = req.headers["user-agent"];
    const ip = req.ip;

    const isBot = /bot|crawler|spider|crawling/i.test(userAgent);
    if (!isBot) {
      await incrementClickCountService(trackingId);
    }

    return res.redirect(decodedUrl);
  } catch (error) {
    next(error);
  }
};

// controller to fetch all tracked emails for a user and Gmail account.
// It returns the email threads along with their messages and metadata,
// which can be used to display the email history and analytics in the frontend.
export const getEmailsController = async (userId, gmailAccountId) => {
  try {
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

// download attachment controller to handle attachment download requests.
// It verifies the user's access to the Gmail account, fetches the email message, finds the requested attachment,
// and sends it as a response with appropriate headers for downloading.
export const downloadAttachmentController = async (req, res, next) => {
  try {
    if (!hasMailboxAccess()) {
      return res
        .status(410)
        .json({ message: "Open this attachment in Gmail instead" });
    }

    const { messageId, filename } = req.params;
    const { id: userId } = res.locals;
    const { gmailAccountId } = req.query;

    const account = await getGmailAccountByIdService(gmailAccountId, userId);

    if (!account) {
      return res.status(404).json({ message: "Gmail account not found" });
    }

    const auth = getOAuthClient(account.refreshToken);

    const gmail = google.gmail({ version: "v1", auth });

    // 1. Get full message
    const message = await gmail.users.messages.get({
      userId: "me",
      id: messageId,
    });

    const parts = message.data.payload.parts || [];

    // 2. Find attachment by filename
    let attachmentId = null;
    let mimeType = "application/octet-stream";

    const findAttachment = (parts) => {
      for (const part of parts) {
        if (part.filename === filename && part.body?.attachmentId) {
          attachmentId = part.body.attachmentId;
          mimeType = part.mimeType;
          return;
        }
        if (part.parts) {
          findAttachment(part.parts);
        }
      }
    };

    findAttachment(parts);

    if (!attachmentId) {
      return res.status(404).json({ message: "Attachment not found" });
    }

    // 🔹 3. Fetch attachment
    const attachment = await gmail.users.messages.attachments.get({
      userId: "me",
      messageId,
      id: attachmentId,
    });

    const fileData = attachment.data.data;

    const buffer = Buffer.from(fileData, "base64");

    // 🔹 4. Send file
    res.setHeader("Content-Type", mimeType);
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);

    res.send(buffer);
  } catch (error) {
    next(error);
  }
};

export const getDashboardKPIController = async (
  userId,
  gmailAccountId,
  filter = "7d",
) => {
  try {
    if (!userId || !gmailAccountId) {
      throw new Error("userId and gmailAccountId are required");
    }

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
      totalClicked,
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
      // TOTAL CLICKS
      // -----------------------------
      messageModel.countDocuments({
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

    const clickRate =
      totalSent > 0 ? Math.round((totalClicked / totalSent) * 100) : 0;

    const interestedLeads = Math.max(totalClicked - totalReplied, 0);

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
