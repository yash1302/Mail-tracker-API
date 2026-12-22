import ContactModel from "../models/contact.model.js";

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const getContactsService = async ({
  userId,
  search,
  emails,
  page = 1,
  limit = 50,
}) => {
  const query = { userId };
  if (emails?.length) {
    query.email = { $in: emails.map((e) => e.toLowerCase()) };
  } else if (search) {
    const regex = new RegExp(escapeRegex(search), "i");
    query.$or = [
      { email: regex },
      { firstName: regex },
      { lastName: regex },
      { company: regex },
    ];
  }

  const skip = (page - 1) * limit;
  const [items, total] = await Promise.all([
    ContactModel.find(query)
      .sort({ lastContactedAt: -1, updatedAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    ContactModel.countDocuments(query),
  ]);
  return { items, total };
};

export const getContactsByEmailsService = async (userId, emails = []) => {
  if (!emails.length) return [];
  return ContactModel.find({
    userId,
    email: { $in: emails.map((e) => e.toLowerCase()) },
  }).lean();
};

export const getContactByIdService = async (userId, contactId) =>
  ContactModel.findOne({ _id: contactId, userId });

export const createContactService = async (data) => ContactModel.create(data);

export const updateContactService = async (userId, contactId, update) =>
  ContactModel.findOneAndUpdate(
    { _id: contactId, userId },
    { $set: { ...update, updatedAt: new Date() } },
    { new: true, runValidators: true },
  );

export const deleteContactService = async (userId, contactId) =>
  ContactModel.findOneAndDelete({ _id: contactId, userId });

/**
 * Upserts many contacts at once. Only the fields given are changed: existing
 * values that are not in the update are kept.
 * @param {string} userId
 * @param {Array<{ email, firstName?, lastName?, company?, variables?, lastContactedAt? }>} contacts
 */
export const bulkUpsertContactsService = async (userId, contacts = []) => {
  if (!contacts.length) return { upserted: 0, modified: 0 };
  const now = new Date();

  const ops = contacts.map((c) => {
    const $set = { updatedAt: now };
    for (const field of ["firstName", "lastName", "company"]) {
      if (c[field]) $set[field] = c[field];
    }
    for (const [key, value] of Object.entries(c.variables || {})) {
      // Map keys cannot contain "." or start with "$"
      if (value && !key.includes(".") && !key.startsWith("$")) {
        $set[`variables.${key}`] = String(value);
      }
    }
    if (c.lastContactedAt) $set.lastContactedAt = c.lastContactedAt;

    return {
      updateOne: {
        filter: { userId, email: c.email.toLowerCase() },
        update: {
          $set,
          // userId and email come from the filter on insert
          $setOnInsert: { createdAt: now },
        },
        upsert: true,
      },
    };
  });

  const result = await ContactModel.bulkWrite(ops, { ordered: false });
  return { upserted: result.upsertedCount, modified: result.modifiedCount };
};
