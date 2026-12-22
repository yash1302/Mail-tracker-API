import mongoose from "mongoose";

// A person the user emails, with the values used to personalize emails to them.
const contactSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  // always stored lower-case
  email: { type: String, required: true, trim: true, lowercase: true },

  firstName: { type: String, default: null },
  lastName: { type: String, default: null },
  company: { type: String, default: null },

  // any other personalization values, e.g. { role: "Backend Engineer", jobLink: "..." }
  variables: { type: Map, of: String, default: {} },

  lastContactedAt: { type: Date, default: null },

  // reserved for future features (unsubscribe / not interested / bounce detection)
  // unsubscribed: Boolean, notInterested: Boolean, bounced: Boolean,

  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

contactSchema.index({ userId: 1, email: 1 }, { unique: true });

export default mongoose.model("Contact", contactSchema);
