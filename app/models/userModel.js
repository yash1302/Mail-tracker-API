import mongoose from "mongoose";

const userSchema = new mongoose.Schema({
  name: { type: String, required: true },
  email: { type: String, required: true, unique: true },

  provider: {
    type: String,
    enum: ["local", "google"], // "local": an old password account
    default: "google",
  },

  googleId: { type: String, default: null }, // optional

  createdAt: { type: Date, default: Date.now },
});
const User = mongoose.model("User", userSchema);

export default User;
