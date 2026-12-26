import mongoose from "mongoose";

const messageSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, index: true },
  gmailAccountId: { type: mongoose.Schema.Types.ObjectId, index: true },
  threadId: { type: String, index: true },
  gmailMessageId: String,
  rfcMessageId: String, // the Message-ID email header
  type: {
    type: String,
    enum: ["initial", "followup", "reply"],
    index: true,
  },
  direction: {
    type: String,
    enum: ["outgoing", "incoming"],
    required: true,
    index: true,
  },
  from: String,
  to: [String],
  cc: [String],
  bcc: [String],
  subject: String,
  htmlBody: String,
  textBody: String,
  bodyPreview: String,
  attachmentsMeta: [
    {
      filename: String,
      mimeType: String,
      size: Number,
      url: String,
    },
  ],
  trackingId: String,
  clicksCount: { type: Number, default: 0 },
  opensCount: { type: Number, default: 0 },
  lastOpenedAt: Date,
  lastClickedAt: Date,
  isReplied: { type: Boolean, default: false },
  sentAt: Date,
  receivedAt: Date,
  // personalized emails: the template before rendering and the values used for
  // this recipient (subject/htmlBody above hold what the recipient received)
  templateSubject: { type: String, default: undefined },
  templateHtml: { type: String, default: undefined },
  variables: { type: Map, of: String, default: undefined },
  createdAt: { type: Date, default: Date.now },
});

messageSchema.index({ threadId: 1, sentAt: 1 });
messageSchema.index({ trackingId: 1 });
// Stops the same reply from being saved twice.
messageSchema.index(
  { userId: 1, gmailAccountId: 1, gmailMessageId: 1 },
  { unique: true, partialFilterExpression: { direction: "incoming" } },
);

export default mongoose.model("Message", messageSchema);
