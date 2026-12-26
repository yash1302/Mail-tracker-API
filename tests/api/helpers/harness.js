// Runs the real Express app against a throw-away MongoDB and fake Google, Gmail,
// Gemini and Cloudinary services.
//
// Safety, in order:
//   1. The process moves to an empty temp folder BEFORE the app is imported, so
//      dotenv never finds the project's .env (it holds real keys).
//   2. Every variable the app reads is set to a fake value here.
//   3. Outside services are replaced with the fakes below.
//   4. If something is missed, any connection that is not to this computer is
//      refused and recorded. finish() fails the run if that ever happened.
//
// app/cron is never imported, so the scheduled-email job does not run by itself.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { MongoMemoryServer } from "mongodb-memory-server-core";

export const JWT_SECRET = "test-only-secret-that-is-long-enough-to-be-safe";
export const API_URL = "http://api.test/";
export const FRONTEND_URL = "http://frontend.test";

const mongo = await MongoMemoryServer.create({
  instance: { dbName: "mailtracker_test" },
});

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "mailtracker-test-"));
process.chdir(sandbox);
Object.assign(process.env, {
  NODE_ENV: "test",
  JWT_SECRET,
  JWT_EXPIRES_IN: "1h",
  MONGODB_URI: mongo.getUri("mailtracker_test"),
  API_URL,
  FRONTEND_URL,
  CLIENT_ID: "fake-client-id",
  CLIENT_SECRET: "fake-client-secret",
  REDIRECT_URI: "http://api.test/api/gmail/oauth/callback",
  GMAIL_SIGNUP_OAUTH_REDIRECT_URI: "http://api.test/api/auth/oauth/callback",
  CLOUDINARY_NAME: "fake",
  CLOUDINARY_API_KEY: "fake",
  CLOUDINARY_SECRET_KEY: "fake",
  GEMINI_API_KEY: "fake",
  ADDON_SERVICE_ACCOUNT_EMAIL: "addon@fake.iam.gserviceaccount.com",
  ADDON_OAUTH_CLIENT_ID: "fake-addon-client",
});

// ---------- network guard ----------
const LOCAL = new Set(["127.0.0.1", "::1", "localhost"]);
export const blockedConnections = [];
const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guardedConnect(...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host =
    typeof options === "object"
      ? options.host || options.hostname || "localhost"
      : typeof args[1] === "string"
        ? args[1]
        : "localhost";
  if (!options?.path && !LOCAL.has(host)) {
    blockedConnections.push(host);
    queueMicrotask(() =>
      this.destroy(new Error(`Blocked by test harness: ${host}`)),
    );
    return this;
  }
  return realConnect.apply(this, args);
};

// ---------- fakes ----------
export const fakes = {
  gmailSent: [], // { raw, headers, threadId, refreshToken }
  gmailError: null, // set to an Error to make Gmail refuse every send
  uploads: [],
  downloads: [],
  aiPrompts: [],
  aiReply: JSON.stringify({ subject: "Re: Hi", body: "<p>AI reply</p>" }),
  aiError: null,
  googleCodes: new Map(), // code -> { tokens, profile }
  idTokens: new Map(), // token -> { audience, email }
  inbox: new Map(), // threadId -> Gmail messages, for the add-on
};

let counter = 0;
const nextId = () => (++counter + 0xabc000).toString(16);

const SIMPLE_EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
const addressOf = (value) => (value.match(/<([^>]+)>/)?.[1] || value).trim();

export const parseHeaders = (raw) => {
  const headers = {};
  for (const line of raw.split("\r\n\r\n")[0].split("\r\n")) {
    const at = line.indexOf(":");
    (headers[line.slice(0, at).toLowerCase()] ??= []).push(
      line.slice(at + 1).trim(),
    );
  }
  return headers;
};

const { google } = await import("googleapis");
const { v2: cloudinary } = await import("cloudinary");
const { default: axios } = await import("axios");

google.gmail = ({ auth }) => ({
  users: {
    messages: {
      send: async ({ requestBody }) => {
        // the same refusals real Gmail gives
        const refreshToken = auth.credentials.refresh_token;
        if (!refreshToken) throw new Error("No refresh token is set.");
        if (fakes.gmailError) throw fakes.gmailError;
        const raw = Buffer.from(requestBody.raw, "base64url").toString("utf8");
        const headers = parseHeaders(raw);
        for (const name of ["to", "cc", "bcc"]) {
          const list = (headers[name] || []).join(",").split(",");
          if (name === "to" || headers[name]) {
            if (!list.every((a) => SIMPLE_EMAIL.test(addressOf(a)))) {
              throw new Error(`Invalid ${name} header`);
            }
          }
        }
        const id = nextId();
        const threadId = requestBody.threadId || id;
        fakes.gmailSent.push({ id, raw, headers, threadId, refreshToken });
        return { data: { id, threadId } };
      },
      get: async ({ id }) => {
        const all = [...fakes.inbox.values()].flat();
        const found = all.find((m) => m.id === id);
        if (!found) throw new Error("Requested entity was not found.");
        return { data: found };
      },
    },
    threads: {
      get: async ({ id }) => ({ data: { messages: fakes.inbox.get(id) } }),
    },
  },
});

google.oauth2 = ({ auth }) => ({
  userinfo: {
    get: async () => ({ data: fakes.googleCodes.get(auth.testCode).profile }),
  },
});

const OAuth2 = google.auth.OAuth2.prototype;
OAuth2.getToken = async function getToken(code) {
  if (!fakes.googleCodes.has(code)) throw new Error("invalid_grant");
  this.testCode = code;
  return { tokens: fakes.googleCodes.get(code).tokens };
};
OAuth2.verifyIdToken = async ({ idToken, audience }) => {
  const found = fakes.idTokens.get(idToken);
  if (!found || found.audience !== audience) throw new Error("Invalid token");
  return {
    getPayload: () => ({ email: found.email, email_verified: true }),
  };
};

cloudinary.uploader.upload_stream = (options, callback) => ({
  end: (buffer) => {
    const url = `https://cloudinary.test/${options.public_id}`;
    fakes.uploads.push({ url, size: buffer.length });
    callback(null, { secure_url: url, public_id: options.public_id });
  },
});

axios.get = async (url) => {
  fakes.downloads.push(url);
  return { data: Buffer.from(`content of ${url}`) };
};

// The app logs a lot, including on purpose-made errors. Set SHOW_LOGS=1 to see it.
if (!process.env.SHOW_LOGS) {
  for (const level of ["log", "warn", "error", "info"]) console[level] = () => {};
}

// ---------- the app ----------
const { default: app } = await import("../../../app/app.js");
const { geminiAI } = await import("../../../app/config/gemini.js");
const { default: mongoose } = await import("mongoose");
geminiAI.models.generateContent = async (request) => {
  fakes.aiPrompts.push(request);
  if (fakes.aiError) throw fakes.aiError;
  return { text: fakes.aiReply };
};

await mongoose.connection.asPromise();
assert.equal(mongoose.connection.host, "127.0.0.1", "must use the test database");
assert.equal(mongoose.connection.name, "mailtracker_test");

const load = async (file) =>
  (await import(`../../../app/models/${file}.js`)).default;
export const models = {
  User: await load("userModel"),
  Gmail: await load("gmailAccountsModels"),
  Draft: await load("draftModels"),
  Contact: await load("contact.model"),
  FollowUp: await load("followup.model"),
  Message: await load("messageModel"),
  Scheduled: await load("scheduledEmail.model"),
  Thread: await load("threadModel"),
  Log: (await import("../../../app/models/logs.model.js")).LogModel,
};
await Promise.all(Object.values(models).map((m) => m.init()));

const server = http.createServer(app);
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;

/** Sends one request. Use json, form (object or FormData) or raw for the body. */
export const api = async (method, url, options = {}) => {
  const { token, json, form, raw, headers = {} } = options;
  const init = { method, headers: { ...headers }, redirect: "manual" };
  if (token) init.headers.authorization = `Bearer ${token}`;
  if (json !== undefined) {
    init.headers["content-type"] = "application/json";
    init.body = JSON.stringify(json);
  } else if (raw !== undefined) {
    init.headers["content-type"] ??= "application/json";
    init.body = raw;
  } else if (form) {
    init.body = form instanceof FormData ? form : new FormData();
    if (!(form instanceof FormData)) {
      for (const [k, v] of Object.entries(form)) init.body.append(k, v);
    }
  }
  const started = performance.now();
  const res = await fetch(base + url, init);
  const text = await res.text();
  let body = text;
  try {
    body = JSON.parse(text);
  } catch {
    // not JSON
  }
  return {
    status: res.status,
    body,
    text,
    location: res.headers.get("location"),
    setCookie: res.headers.get("set-cookie"),
    ms: performance.now() - started,
  };
};

export const finish = async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  await mongo.stop();
  process.chdir(os.tmpdir());
  fs.rmSync(sandbox, { recursive: true, force: true });
  assert.deepEqual(blockedConnections, [], "the app tried to reach the internet");
};
