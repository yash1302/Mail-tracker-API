import { draftMessages } from "../messages/draft.messages.js";
import {
  createDraftService,
  deleteDraftService,
  findDraftByIdService,
  getAllDraftsService,
  updateDraftService,
} from "../services/draft.services.js";
import { requireActiveGmailAccount } from "../services/gmail.services.js";
import utils, { previewText, stripHtml } from "../../common/utils.js";
import { createHttpError } from "../../common/httpError.js";
import {
  LIMITS,
  optionalString,
  parseIdList,
  requireId,
} from "../../common/validate.js";

const { uploadFilesToCloudinary } = utils;

const { DRAFTDELETED } = draftMessages;

const readDraftText = (body) => ({
  title: optionalString(body.title, "title", LIMITS.title),
  subject: optionalString(body.subject, "subject", LIMITS.subject),
  html: optionalString(body.body, "body"),
});

export const createDraftController = async (userId, files, body) => {
  try {
    const { title, subject, html = "" } = readDraftText(body);
    await requireActiveGmailAccount(body.gmailAccountId, userId);
    const attachmentsMeta = await uploadFilesToCloudinary(files);
    const text = stripHtml(html);

    const result = await createDraftService({
      userId,
      gmailAccountId: body.gmailAccountId,
      subject,
      htmlBody: html,
      textBody: text,
      bodyPreview: previewText(html),
      draftTitle: title,
      attachmentsMeta,
    });

    return result;
  } catch (error) {
    console.error("Create Draft Error:", error);
    throw error;
  }
};

export const getAllDraftsController = async (userId, gmailAccountId) => {
  try {
    requireId(gmailAccountId, "gmailAccountId");

    const drafts = await getAllDraftsService(userId, gmailAccountId);

    const formattedDrafts = drafts.map((draft) => ({
      id: draft._id,
      title: draft.draftTitle,
      subject: draft.subject,
      htmlBody: draft.htmlBody,
      textBody: draft.textBody,
      bodyPreview: draft.bodyPreview,
      attachments: draft.attachmentsMeta || [],
      createdAt: draft.createdAt,
      updatedAt: draft.updatedAt,
    }));

    return formattedDrafts;
  } catch (error) {
    console.error("Get Drafts Error:", error);
    throw error;
  }
};

export const updateDraftController = async (userId, id, body, files) => {
  try {
    requireId(id, "id");
    const { title, subject, html: newHtml } = readDraftText(body);
    const existingDraft = await findDraftByIdService(userId, id);

    if (!existingDraft) {
      throw createHttpError(404, "Draft not found");
    }

    // Files are only removed when the request lists the ones to keep.
    let keptAttachments = existingDraft.attachmentsMeta || [];
    if (body.existingAttachments !== undefined) {
      const keepIds = parseIdList(body.existingAttachments, "existingAttachments");
      keptAttachments = keptAttachments.filter((file) =>
        keepIds.includes(file._id.toString()),
      );
    }

    const newAttachments = files?.length
      ? await uploadFilesToCloudinary(files)
      : [];

    const finalAttachments = [...keptAttachments, ...newAttachments];

    const html = newHtml ?? existingDraft.htmlBody;
    const text = stripHtml(html);

    const updatedDraft = await updateDraftService(userId, id, {
      draftTitle: title ?? existingDraft.draftTitle,
      subject: subject ?? existingDraft.subject,
      htmlBody: html,
      textBody: text,
      bodyPreview: previewText(html),
      attachmentsMeta: finalAttachments,
      updatedAt: new Date(),
    });

    return updatedDraft;
  } catch (error) {
    console.error("Update Draft Error:", error);
    throw error;
  }
};

export const deleteDraftController = async (userId, id) => {
  try {
    requireId(id, "draftId");
    const existingDraft = await findDraftByIdService(userId, id);

    if (!existingDraft) {
      throw createHttpError(404, "Draft not found");
    }

    await deleteDraftService(userId, id);
    return { message: DRAFTDELETED };
  } catch (error) {
    console.error("Delete Draft Error:", error);
    throw error;
  }
};
