import DraftModel from "../models/draftModels.js";
import { createHttpError } from "../../common/httpError.js";
import { requireId } from "../../common/validate.js";

export const createDraftService = async (data) => {
  try {
    const {
      userId,
      gmailAccountId,
      subject,
      draftTitle,
      attachmentsMeta,
      htmlBody,
      textBody,
      bodyPreview
    } = data;

    const draft = await DraftModel.create({
      userId,
      gmailAccountId,
      subject,
      htmlBody: htmlBody,
      textBody: textBody,
      bodyPreview: bodyPreview,
      draftTitle: draftTitle,
      attachmentsMeta,
    });

    return draft;
  } catch (error) {
    throw error;
  }
};

export const getAllDraftsService = async (userId, gmailAccountId) => {
  try {
    const query = {
      userId,
      gmailAccountId,
    };

    const drafts = await DraftModel.find(query).sort({ updatedAt: -1 }).lean();

    return drafts;
  } catch (error) {
    throw error;
  }
};

export const updateDraftService = async (userId, draftId, updateData) => {
  try {
    return await DraftModel.findOneAndUpdate(
      { _id: draftId, userId },
      {
        ...updateData,
        updatedAt: new Date(),
      },
      { new: true },
    );
  } catch (error) {
    throw error;
  }
};
export const findDraftByIdService = async (userId, draftId) => {
  try {
    const draft = await DraftModel.findOne({ _id: draftId, userId });
    return draft;
  } catch (error) {
    throw error;
  }
};

export const deleteDraftService = async (userId, draftId) => {
  try {
    await DraftModel.findOneAndDelete({ _id: draftId, userId });
    return { message: "Draft deleted successfully" };
  } catch (error) {
    throw error;
  }
};

// This service is used to fetch metadata for specific attachments within a draft.
// It takes the owner's user ID, the draft ID and an array of attachment IDs, and returns the metadata for those attachments if they exist in the draft.
// This is useful for operations that need to access or manage attachments associated with a draft email.
export const getAttachmentsMetaByDraftIdService = async (
  userId,
  draftId,
  attachmentIds,
) => {
  const draft = await findDraftByIdService(userId, requireId(draftId, "draftId"));
  const files = (draft?.attachmentsMeta || []).filter((file) =>
    attachmentIds.includes(file._id.toString()),
  );
  // Never send without a file the user chose.
  if (files.length !== attachmentIds.length) {
    throw createHttpError(404, "An attached file is no longer in the draft");
  }
  return files.map(({ filename, mimeType, size, url }) => ({
    filename,
    mimeType,
    size,
    url,
  }));
};
