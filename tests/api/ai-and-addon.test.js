// AI replies and the Gmail add-on endpoint.
import assert from "node:assert/strict";
import { after, afterEach, describe, test } from "node:test";
import { api, API_URL, fakes, finish, models } from "./helpers/harness.js";
import { assertStatus, newThread, newUser } from "./helpers/data.js";

after(finish);

describe("AI reply", () => {
  const goodReply = fakes.aiReply;
  afterEach(() => {
    fakes.aiReply = goodReply;
    fakes.aiError = null;
  });
  const generate = async (me) => {
    const { threadId } = await newThread(me);
    return api("POST", "/api/ai/generate-reply", { token: me.token, json: { threadId } });
  };

  test("returns the generated reply", async () => {
    const res = await generate(await newUser());
    assert.equal(res.body.data.data.reply, "<p>AI reply</p>");
  });

  test("a failing AI service is not answered with 201", async () => {
    fakes.aiError = new Error("quota");
    const res = await generate(await newUser());
    assert.ok(res.status >= 400, `got ${res.status}: ${res.text}`);
  });

  test("an AI answer that is not JSON is not answered with 201", async () => {
    fakes.aiReply = "Sorry, I cannot do that";
    const res = await generate(await newUser());
    assert.ok(res.status >= 400, `got ${res.status}: ${res.text}`);
  });

  test("the prompt has no other person's name in it", async () => {
    await generate(await newUser());
    assert.doesNotMatch(fakes.aiPrompts.at(-1).contents, /Yashvardhan/);
  });
});

describe("Gmail add-on", () => {
  const url = "/api/addon/gmail/message";
  fakes.idTokens.set("from-google", {
    audience: `${API_URL}api/addon/gmail/message`,
    email: process.env.ADDON_SERVICE_ACCOUNT_EMAIL,
  });
  fakes.idTokens.set("other-app", {
    audience: `${API_URL}api/addon/gmail/message`,
    email: "other@fake.iam.gserviceaccount.com",
  });

  const reply = (me, threadId) => ({
    id: `${threadId}9`,
    threadId,
    internalDate: String(Date.now()),
    payload: {
      mimeType: "text/html",
      headers: [
        { name: "From", value: "Lead <lead@acme.test>" },
        { name: "To", value: me.gmail.email },
        { name: "Subject", value: "Re: Hi" },
      ],
      body: {
        data: Buffer.from('<p onclick="x()">Yes</p><script>x</script>').toString("base64"),
      },
    },
  });
  const open = (me, threadId, token = "from-google") => {
    fakes.idTokens.set(`user-${me.gmailId}`, {
      audience: process.env.ADDON_OAUTH_CLIENT_ID,
      email: me.gmail.email,
    });
    return api("POST", url, {
      token,
      json: {
        authorizationEventObject: {
          userIdToken: `user-${me.gmailId}`,
          userOAuthToken: "x",
        },
        gmail: { threadId, messageId: `${threadId}9`, accessToken: "x" },
      },
    });
  };
  const replies = (me) =>
    models.Message.find({ userId: me.user._id, direction: "incoming" });

  test("refuses no token, a fake token and another app's token", async () => {
    const me = await newUser();
    for (const token of [undefined, "fake", me.token, "other-app"]) {
      assertStatus(await api("POST", url, { token, json: {} }), 401);
    }
  });

  test("asks for permission when the event is empty or malformed", async () => {
    for (const json of [{}, { authorizationEventObject: 5 }]) {
      const res = await api("POST", url, { token: "from-google", json });
      assertStatus(res, 200);
      assert.ok(res.body.requesting_google_scopes);
    }
  });

  test("the same reply opened twice is saved once, without scripts", async () => {
    const me = await newUser();
    const { threadId } = await newThread(me);
    fakes.inbox.set(threadId, [reply(me, threadId)]);
    await Promise.all([open(me, threadId), open(me, threadId)]);
    const saved = await replies(me);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].htmlBody, "<p>Yes</p>");
  });

  test("another user's thread saves nothing", async () => {
    const [alice, bob] = [await newUser(), await newUser()];
    const { threadId } = await newThread(alice);
    fakes.inbox.set(threadId, [reply(bob, threadId)]);
    const res = await open(bob, threadId);
    assert.match(res.text, /Not tracked/);
    assert.equal((await replies(alice)).length + (await replies(bob)).length, 0);
  });

  test("ids of the wrong type do not crash it", async () => {
    const me = await newUser();
    for (const id of [5, { a: 1 }, "x".repeat(50_000)]) {
      assertStatus(await open(me, id), 200);
    }
  });

  test("a bounce message is not saved as a reply", async () => {
    const me = await newUser();
    const { threadId } = await newThread(me);
    const bounce = reply(me, threadId);
    bounce.payload.headers[0].value = "Mail Delivery Subsystem <mailer-daemon@googlemail.com>";
    fakes.inbox.set(threadId, [bounce]);
    await open(me, threadId);
    assert.equal((await replies(me)).length, 0);
  });
});
