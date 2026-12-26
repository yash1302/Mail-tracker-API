// Google sign-in, token refresh and connecting Gmail.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import jwt from "jsonwebtoken";
import { api, fakes, finish, FRONTEND_URL, models } from "./helpers/harness.js";
import { assertRefused, assertStatus, newUser, signToken } from "./helpers/data.js";

after(finish);
const post = (path, json) => api("POST", `/api/auth/${path}`, { json });
const googleCode = (code, profile) =>
  fakes.googleCodes.set(code, {
    tokens: {
      access_token: "a",
      refresh_token: "r",
      expiry_date: Date.now() + 3600e3,
      scope: "https://www.googleapis.com/auth/gmail.send",
    },
    profile,
  });

// Follows a Google flow the way one browser does, keeping its cookies.
const FROM_WEBSITE = { referer: `${FRONTEND_URL}/` };
const startGoogle = async (path, headers = FROM_WEBSITE) => {
  const res = await api("GET", path, { headers });
  assertStatus(res, 302);
  return {
    state: new URL(res.location).searchParams.get("state"),
    cookie: res.setCookie.split(";")[0],
  };
};
const googleSignIn = async (code) => {
  const { state, cookie } = await startGoogle("/api/auth/googleSignin");
  return api("GET", `/api/auth/oauth/callback?code=${code}&state=${state}`, {
    headers: { cookie },
  });
};

test("refresh: a login token cannot be used to get new login tokens", async () => {
  const { user } = await newUser();
  assertRefused(await post("refresh", { refreshToken: signToken(user) }));
});

test("refresh: an expired token gets a 4xx answer", async () => {
  const { user } = await newUser();
  const refreshToken = signToken(user, { expiresIn: -10 });
  assertRefused(await post("refresh", { refreshToken }));
});

test("Google sign-in: twice gives one user", async () => {
  googleCode("g1", { email: "g@test.dev", name: "G", id: "g-1" });
  for (let i = 0; i < 2; i++) {
    const res = await googleSignIn("g1");
    assertStatus(res, 302);
    assert.match(res.location, /token=/);
  }
  assert.equal(await models.User.countDocuments({ email: "g@test.dev" }), 1);
});

test("there is no password signup, login or OTP", async () => {
  for (const path of ["signup", "login", "send-otp", "verify-otp"]) {
    assertStatus(await post(path, { email: "a@test.dev", password: "x" }), 404);
  }
});

test("Google sign-in opens an old password account with the same email", async () => {
  const email = "Old@test.dev";
  const { user, token } = await newUser({ email, googleId: null, provider: "local" });
  googleCode("g3", { email: "old@test.dev", name: "Owner", id: "g-3" });
  const { location } = await googleSignIn("g3");
  const opened = new URL(location).searchParams.get("token");
  assert.equal(jwt.decode(opened).id, jwt.decode(token).id);
  assert.equal((await models.User.findById(user._id)).googleId, "g-3");
});

test("Google sign-in refuses an email Google has not verified", async () => {
  const { user } = await newUser({ googleId: null });
  googleCode("g6", { email: user.email, name: "X", id: "g-6", verified_email: false });
  assertStatus(await googleSignIn("g6"), 403);
});

test("Google sign-in cannot be finished in another browser", async () => {
  googleCode("g4", { email: "g4@test.dev", name: "G", id: "g-4" });
  const { state } = await startGoogle("/api/auth/googleSignin");
  const url = `/api/auth/oauth/callback?code=g4&state=${state}`;
  assertStatus(await api("GET", url), 400);
  assertStatus(await api("GET", url, { headers: { cookie: "google-signin=x" } }), 400);
});

test("the tokens from Google sign-in work: login and refresh", async () => {
  googleCode("g5", { email: "g5@test.dev", name: "G", id: "g-5" });
  const { location } = await googleSignIn("g5");
  const params = new URL(location).searchParams;
  const token = params.get("token");
  assertStatus(await api("GET", "/api/contacts", { token }), 200);
  const res = await post("refresh", { refreshToken: params.get("refreshToken") });
  assertStatus(await api("GET", "/api/contacts", { token: res.body.data }), 200);
});

test("Google sign-in sends a state value to stop forged logins", async () => {
  const res = await api("GET", "/api/auth/googleSignin");
  assert.ok(new URL(res.location).searchParams.get("state"), "no state in the URL");
});

const connectPath = (me) => `/api/gmail/connect?token=${me.token}`;
const linkedTo = (me, email) =>
  models.Gmail.countDocuments({ userId: me.user._id, email });

test("Gmail connect: works from the website, and again for the same account", async () => {
  const me = await newUser();
  googleCode("own", { email: "own@gmail.test" });
  for (let i = 0; i < 2; i++) {
    const { state, cookie } = await startGoogle(connectPath(me));
    const url = `/api/gmail/oauth/callback?code=own&state=${state}`;
    const res = await api("GET", url, { headers: { cookie } });
    assertStatus(res, 302);
  }
  assert.equal(await linkedTo(me, "own@gmail.test"), 1);
});

test("Gmail connect: a link started by one person cannot be finished by another", async () => {
  // The attacker starts connecting, then gives the Google link to a victim.
  const attacker = await newUser();
  const { state } = await startGoogle(connectPath(attacker));
  googleCode("victim", { email: "victim@gmail.test" });
  // The victim's browser has none of the attacker's cookies.
  const url = `/api/gmail/oauth/callback?code=victim&state=${state}`;
  assertStatus(await api("GET", url), 400);
  assert.equal(await linkedTo(attacker, "victim@gmail.test"), 0);
});

test("Gmail connect: cannot be started from a link outside the website", async () => {
  const attacker = await newUser();
  const origins = [{}, { referer: "https://evil.test/" }, { referer: `${FRONTEND_URL}.evil.test/` }];
  for (const headers of origins) {
    assertStatus(await api("GET", connectPath(attacker), { headers }), 403);
  }
});

test("Gmail connect: a changed or unrelated state is refused", async () => {
  const { user } = await newUser();
  googleCode("c1", { email: "c1@gmail.test" });
  for (const state of [String(user._id), signToken(user)]) {
    await api("GET", `/api/gmail/oauth/callback?code=c1&state=${state}`);
  }
  assert.equal(await models.Gmail.countDocuments({ email: "c1@gmail.test" }), 0);
});
