// The `state` value of a Google sign-in. It is signed, and it only works in the
// browser that started the flow: that browser holds the matching cookie.
import { randomUUID } from "crypto";
import jsonwebtoken from "jsonwebtoken";
import { createHttpError } from "./httpError.js";

const MAX_AGE_SECONDS = 15 * 60;

const cookieOptions = (redirectUri) => ({
  httpOnly: true,
  sameSite: "lax", // sent when Google redirects back
  secure: redirectUri.startsWith("https:"),
  path: new URL(redirectUri).pathname,
});

export const createOAuthState = (res, { purpose, redirectUri, ...data }) => {
  const nonce = randomUUID();
  res.cookie(purpose, nonce, {
    ...cookieOptions(redirectUri),
    maxAge: MAX_AGE_SECONDS * 1000,
  });
  return jsonwebtoken.sign({ ...data, purpose, nonce }, process.env.JWT_SECRET, {
    expiresIn: MAX_AGE_SECONDS,
  });
};

export const readOAuthState = (req, res, { purpose, redirectUri }) => {
  const cookies = (req.headers.cookie || "").split(";").map((c) => c.trim());
  res.clearCookie(purpose, cookieOptions(redirectUri));
  try {
    const state = jsonwebtoken.verify(req.query.state, process.env.JWT_SECRET);
    if (state.purpose === purpose && cookies.includes(`${purpose}=${state.nonce}`)) {
      return state;
    }
  } catch {
    // refused below
  }
  throw createHttpError(400, "This sign-in link is invalid or expired. Please try again.");
};
