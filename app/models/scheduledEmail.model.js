import mongoose from "mongoose";

export const SCHEDULED_EMAIL_STATUS = {
  SCHEDULED: "Scheduled",
  PROCESSING: "Processing",
  SENT: "Sent",
  PARTIALLY_SENT: "PartiallySent",
  FAILED: "Failed",
  CANCELLED: "Cancelled",
};

const scheduledEmailSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, index: true, required: true },
  gmailAccountId: {
    type: mongoose.Schema.Types.ObjectId,
    index: true,
    required: true,
  },

  to: { type: [String], required: true },
  cc: { type: [String], default: [] },
  bcc: { type: [String], default: [] },
  subject: String,
  htmlBody: String,
  bodyPreview: String,

  // attachments are persisted (Cloudinary URLs) at schedule time, so the email
  // can still be sent even if the source draft is edited or deleted later.
  attachmentsMeta: [
    {
      filename: String,
      mimeType: String,
      size: Number,
      url: String,
    },
  ],
  draftId: { type: mongoose.Schema.Types.ObjectId, default: null },

  // personalization: values for each recipient, rendered when the email is sent
  recipients: [
    {
      _id: false,
      email: String,
      variables: { type: Map, of: String, default: {} },
    },
  ],
  onMissing: {
    type: String,
    enum: ["reject", "skip", "blank"],
    default: "reject",
  },
  useContacts: { type: Boolean, default: true },
  guessFromEmail: { type: Boolean, default: false },
  saveContacts: { type: Boolean, default: true },

  // the time the user asked for
  scheduledAt: { type: Date, required: true },
  // the time the dispatcher will pick it up (equals scheduledAt, moved forward on retry)
  nextAttemptAt: { type: Date, required: true },
  timezone: { type: String, default: null },

  status: {
    type: String,
    enum: Object.values(SCHEDULED_EMAIL_STATUS),
    default: SCHEDULED_EMAIL_STATUS.SCHEDULED,
    index: true,
  },
  attempts: { type: Number, default: 0 },
  lastError: { type: String, default: null },
  lockedAt: { type: Date, default: null },

  sentAt: { type: Date, default: null },
  cancelledAt: { type: Date, default: null },
  results: [
    {
      recipient: String,
      success: Boolean,
      skipped: { type: Boolean, default: false },
      error: String,
    },
  ],

  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

// used by the dispatcher to find due emails
scheduledEmailSchema.index({ status: 1, nextAttemptAt: 1 });

export default mongoose.model("ScheduledEmail", scheduledEmailSchema);
