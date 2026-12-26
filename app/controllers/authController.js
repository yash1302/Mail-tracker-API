import jwt from "jsonwebtoken";
import dotenv from "dotenv";
import { google } from "googleapis";
import {
  createUserService,
  findUserByEmailService,
  findUserByGoogleIdService,
  getUserByIdService,
} from "../services/user.services.js";
import utils from "../../common/utils.js";
import { createHttpError } from "../../common/httpError.js";
import { createOAuthState, readOAuthState } from "../../common/oauthState.js";
import { requireString } from "../../common/validate.js";
import { logError } from "../services/logs.services.js";
import { createOAuth2Client } from "../config/google.js";

dotenv.config();

const { generateJwtToken, generateRefreshToken } = utils;

const createAccessToken = (user) =>
  generateJwtToken({ id: user.id, email: user.email, name: user.name });

const googleSignIn = () => ({
  purpose: "google-signin",
  redirectUri: process.env.GMAIL_SIGNUP_OAUTH_REDIRECT_URI,
});

export const signupWithGoogle = async (req, res) => {
  try {
    const { redirectUri } = googleSignIn();
    const url = createOAuth2Client(redirectUri).generateAuthUrl({
      access_type: "offline",
      scope: [
        "https://www.googleapis.com/auth/userinfo.email",
        "https://www.googleapis.com/auth/userinfo.profile",
      ],
      state: createOAuthState(res, googleSignIn()),
    });
    res.redirect(url);
  } catch (error) {
    logError(`Google auth error: ${error.message}`);
    res.status(500).json({
      message: "Google authentication failed",
    });
  }
};

// Finds or creates the user for a Google profile.
const getGoogleUser = async ({ id: googleId, email, name, verified_email }) => {
  const known = await findUserByGoogleIdService(googleId);
  if (known) return known;
  if (verified_email === false) {
    throw createHttpError(403, "Verify your email with Google first");
  }

  const user = await findUserByEmailService(email);
  if (!user) {
    return createUserService({
      name: name || email.split("@")[0],
      email: email.toLowerCase(),
      provider: "google",
      googleId,
    });
  }
  if (user.googleId) {
    throw createHttpError(409, "This email belongs to another Google account");
  }
  // An older account from when signup used a password.
  user.googleId = googleId;
  user.provider = "google";
  return user.save();
};

export const googleAuthCallback = async (req, res) => {
  try {
    readOAuthState(req, res, googleSignIn());
    const code = requireString(req.query.code, "code");

    const oauth2Client = createOAuth2Client(googleSignIn().redirectUri);
    const { tokens } = await oauth2Client.getToken(code);
    oauth2Client.setCredentials(tokens);

    const { data: profile } = await google
      .oauth2({ auth: oauth2Client, version: "v2" })
      .userinfo.get();

    const user = await getGoogleUser(profile);
    const token = await createAccessToken(user);
    const refreshToken = await generateRefreshToken({ id: user.id });

    res.redirect(
      `${process.env.FRONTEND_URL}/oauth-success` +
        `?token=${token}` +
        `&refreshToken=${refreshToken}`,
    );
  } catch (error) {
    logError(`Google auth error: ${error.message}`);
    console.error("Google auth error:", error.message);
    res
      .status(error.statusCode || 500)
      .send(error.statusCode ? error.message : "Google login failed");
  }
};

export const refreshAccessTokenController = async (refreshToken) => {
  let decoded;
  try {
    decoded = jwt.verify(refreshToken, process.env.JWT_SECRET);
  } catch {
    throw createHttpError(401, "Invalid refresh token");
  }
  const user = decoded.type === "refresh" && (await getUserByIdService(decoded.id));
  if (!user) throw createHttpError(401, "Invalid refresh token");
  return createAccessToken(user);
};
