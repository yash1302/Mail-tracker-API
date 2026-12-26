import mongoose from "mongoose";

// Counts how often something happened until expiresAt.
const limitSchema = new mongoose.Schema({
  _id: String,
  count: Number,
  expiresAt: Date,
});

limitSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.model("Limit", limitSchema);
