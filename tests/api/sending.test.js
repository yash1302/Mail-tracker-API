// What is really sent, and whether the API's answer matches it.
import assert from "node:assert/strict";
import { afterEach, after, describe, test } from "node:test";
import { api, API_URL, fakes, finish, models } from "./helpers/harness.js";
import {
  assertRefused,
  assertStatus,
  newDraft,
  newScheduled,
  newThread,
  newUser,
} from "./helpers/data.js";

const { processDueScheduledEmailsController: runDispatcher } = await import(
  "../../app/controllers/scheduledEmail.controller.js"
);

after(finish);
afterEach(() => {
  fakes.gmailError = null;
});

const sendAs = (me, json) =>
  api("POST", "/api/gmail/send", {
    token: me.token,
    json: { gmailAccountId: me.gmailId, subject: "Hi", body: "<p>Hi</p>", ...json },
  });
const followUpAs = (me, message, json = {}) =>
  api("POST", "/api/followup/send-followup", {
    token: me.token,
    json: {
      gmailAccountId: me.gmailId,
      messageId: message._id,
      body: "<p>Again</p>",
      attachmentIds: "[]",
      ...json,
    },
  });
const sentBy = (me) =>
  fakes.gmailSent.filter((m) => m.refreshToken === me.gmail.refreshToken);
const attachmentsIn = (raw) => raw.match(/Content-Disposition: attachment/g) || [];

test("a normal send works and is recorded", async () => {
  const me = await newUser();
  assertStatus(await sendAs(me, { to: ["a@acme.test"] }), 200);
  assert.equal(sentBy(me).length, 1);
  for (const model of [models.Message, models.Thread, models.FollowUp]) {
    assert.equal(await model.countDocuments({ userId: me.user._id }), 1);
  }
});

describe("the answer matches what happened", () => {
  test("all sends failing is not reported as success", async () => {
    const me = await newUser();
    fakes.gmailError = new Error("Gmail is down");
    const res = await sendAs(me, { to: ["a@acme.test"] });
    assert.ok(res.status >= 400 || res.body.data.success === false, res.text);
  });

  test("a disconnected Gmail account is refused", async () => {
    const me = await newUser();
    await api("DELETE", "/api/gmail/accounts", {
      token: me.token,
      json: { gmailAccountId: me.gmailId },
    });
    assertRefused(await sendAs(me, { to: ["a@acme.test"] }));
  });

  test("an email Gmail accepted is not reported as failed", async () => {
    const me = await newUser();
    const { updateOne } = models.Thread;
    models.Thread.updateOne = async () => {
      throw new Error("database hiccup");
    };
    const res = await sendAs(me, { to: ["a@acme.test"] });
    models.Thread.updateOne = updateOne;
    assert.equal(sentBy(me).length, 1);
    assert.equal(res.body.data.results[0].success, true, res.text);
  });

  test("a failed follow-up is not answered with 200", async () => {
    const me = await newUser();
    const { message } = await newThread(me);
    fakes.gmailError = new Error("Gmail is down");
    const res = await followUpAs(me, message);
    assert.ok(res.status >= 400, res.text);
  });

  test("a follow-up Gmail accepted is not reported as failed", async () => {
    const me = await newUser();
    const { message } = await newThread(me);
    const { create } = models.Message;
    models.Message.create = async () => {
      throw new Error("database hiccup");
    };
    const res = await followUpAs(me, message);
    models.Message.create = create;
    assert.equal(sentBy(me).length, 1);
    assert.equal(res.body.data.success, true);
  });
});

describe("recipients", () => {
  test("a line break in an address cannot add hidden recipients", async () => {
    const me = await newUser();
    await sendAs(me, { to: ["a@acme.test\r\nBcc: hidden@evil.test"] });
    for (const mail of sentBy(me)) assert.equal(mail.headers.bcc, undefined);
  });

  test("the same person listed twice gets one email", async () => {
    const me = await newUser();
    await sendAs(me, { to: ["a@acme.test", "A@acme.test"] });
    assert.equal(sentBy(me).length, 1);
  });

  test("a CC person gets one copy, not one per recipient", async () => {
    const me = await newUser();
    await sendAs(me, { to: ["a@acme.test", "b@acme.test", "c@acme.test"], cc: ["boss@acme.test"] });
    assert.equal(sentBy(me).length, 3);
    assert.equal(sentBy(me).filter((m) => m.headers.cc).length, 1);
  });
});

describe("draft attachments", () => {
  test("every chosen file is sent", async () => {
    const me = await newUser();
    const draft = await newDraft(me, 3);
    const attachmentIds = draft.attachmentsMeta.map((a) => a._id);
    await sendAs(me, { to: ["a@acme.test"], draftId: draft._id, attachmentIds });
    assert.equal(attachmentsIn(sentBy(me)[0].raw).length, 3);
  });

  test("someone else's draft file is refused, not silently left out", async () => {
    const [me, other] = [await newUser(), await newUser()];
    const draft = await newDraft(other, 1);
    const attachmentIds = [draft.attachmentsMeta[0]._id];
    const res = await sendAs(me, { to: ["a@acme.test"], draftId: draft._id, attachmentIds });
    assert.ok(!fakes.downloads.includes(draft.attachmentsMeta[0].url));
    assertRefused(res);
  });

  test("changing only the title keeps the files", async () => {
    const me = await newUser();
    const draft = await newDraft(me, 2);
    await api("PUT", `/api/draft?id=${draft._id}`, { token: me.token, json: { title: "New" } });
    const saved = await models.Draft.findById(draft._id);
    assert.equal(saved.draftTitle, "New");
    assert.equal(saved.attachmentsMeta.length, 2);
  });

  test("DELETE /api/draft/:draftId deletes the draft in the path", async () => {
    const me = await newUser();
    const draft = await newDraft(me);
    assertStatus(await api("DELETE", `/api/draft/${draft._id}`, { token: me.token }), 200);
    assert.equal(await models.Draft.findById(draft._id), null);
  });

  test("the website's delete call (/:id?id=...) works", async () => {
    const me = await newUser();
    const draft = await newDraft(me);
    const url = `/api/draft/:id?id=${draft._id}`;
    assertStatus(await api("DELETE", url, { token: me.token }), 200);
    assert.equal(await models.Draft.findById(draft._id), null);
  });

  test("the website's edit call keeps only the listed files", async () => {
    const me = await newUser();
    const draft = await newDraft(me, 3);
    const [first] = draft.attachmentsMeta;
    const edit = (existingAttachments) =>
      api("PUT", `/api/draft/?id=${draft._id}`, {
        token: me.token,
        form: { title: "New", existingAttachments },
      });
    assertStatus(await edit(JSON.stringify([{ _id: first._id }])), 200);
    assert.equal((await models.Draft.findById(draft._id)).attachmentsMeta.length, 1);
    assertStatus(await edit("[]"), 200);
    assert.equal((await models.Draft.findById(draft._id)).attachmentsMeta.length, 0);
  });
});

describe("links and opens", () => {
  // Sends a link, then opens it the way a mail app does.
  const clickThrough = async (url) => {
    const me = await newUser();
    const href = url.replaceAll("&", "&amp;");
    await sendAs(me, { to: ["a@acme.test"], body: `<a href="${href}">x</a>` });
    const [, inEmail] = sentBy(me)[0].raw.match(/href="([^"]+)"/);
    const tracked = inEmail.replaceAll("&amp;", "&").replace(API_URL, "/");
    const res = await api("GET", tracked);
    const message = await models.Message.findOne({ userId: me.user._id });
    return { res, clicks: message.clicksCount };
  };

  test("a simple link works and the click is counted", async () => {
    const { res, clicks } = await clickThrough("https://acme.test/jobs");
    assert.equal(res.location, "https://acme.test/jobs");
    assert.equal(clicks, 1);
  });

  test("a link with two parameters reaches the right page", async () => {
    const { res } = await clickThrough("https://acme.test/?job=1&ref=2");
    assert.equal(res.location, "https://acme.test/?job=1&ref=2");
  });

  test("a link with an encoded & in a value reaches the right page", async () => {
    const { res } = await clickThrough("https://acme.test/?q=R%26D");
    assert.equal(res.location, "https://acme.test/?q=R%26D");
  });

  test("links in emails sent before the & fix still work", async () => {
    const me = await newUser();
    const old = encodeURIComponent("https://acme.test/?job=1&amp;ref=2");
    const { message } = await newThread(me, { trackingId: "old-email" });
    message.htmlBody = `<a href="${API_URL}api/gmail/t/click/old-email?url=${old}" >x</a>`;
    await message.save();
    const res = await api("GET", `/api/gmail/t/click/old-email?url=${old}`);
    assert.equal(res.location, "https://acme.test/?job=1&ref=2");
  });

  test("a real tracking id cannot be used for another website", async () => {
    const me = await newUser();
    await sendAs(me, { to: ["a@acme.test"], body: '<a href="https://acme.test/jobs">x</a>' });
    const { trackingId } = await models.Message.findOne({ userId: me.user._id });
    for (const url of ["https://evil.test", "https://acme.test"]) {
      const res = await api("GET", `/api/gmail/t/click/${trackingId}?url=${url}`);
      assertStatus(res, 404);
    }
  });

  test("an opened email is counted", async () => {
    const me = await newUser();
    const { message } = await newThread(me);
    await api("GET", `/api/gmail/t/open/${message.trackingId}`);
    const list = await api("GET", `/api/gmail?gmailAccountId=${me.gmailId}`, { token: me.token });
    assert.equal(list.body.data[0].messages[0].opensCount, 1);
  });

  test("a tracking link cannot send people to any website", async () => {
    const res = await api("GET", "/api/gmail/t/click/made-up?url=https://evil.test");
    assert.notEqual(res.status, 302, `redirects to ${res.location}`);
  });

  test("the open-tracking image in every email exists", async () => {
    const res = await api("GET", "/api/gmail/t/open/some-id");
    assertStatus(res, 200);
  });
});

describe("follow-ups", () => {
  test("works when the optional attachmentIds is left out", async () => {
    const me = await newUser();
    const { message } = await newThread(me);
    const res = await followUpAs(me, message, { attachmentIds: undefined });
    assertStatus(res, 200);
  });

  test("works for an email that was sent without a subject", async () => {
    const me = await newUser();
    const { message } = await newThread(me, { subject: undefined });
    await followUpAs(me, message);
    assert.equal(sentBy(me).length, 1);
  });

  test("a subject with accents is encoded like the first email", async () => {
    const me = await newUser();
    const { message } = await newThread(me, { subject: "Para José" });
    await followUpAs(me, message);
    assert.match(sentBy(me)[0].headers.subject[0], /^[\x20-\x7e]+$/);
  });

  test("answering a reply goes to the person who replied", async () => {
    const me = await newUser();
    const { message } = await newThread(me, {
      type: "reply",
      direction: "incoming",
      from: "Lead <lead@acme.test>",
      to: [me.gmail.email],
      isReplied: true,
    });
    await followUpAs(me, message);
    assert.match(sentBy(me)[0].headers.to[0], /lead@acme\.test/);
  });

  // The website shows "snooze" as "Stop following up", with a Resume button.
  test("a stopped follow-up stays listed and can be resumed", async () => {
    const me = await newUser();
    const { followUp } = await newThread(me);
    for (const [action, status] of [["snooze", "Stopped"], ["resume", "Pending"]]) {
      const url = `/api/followup/${followUp._id}/status`;
      assertStatus(await api("PATCH", url, { token: me.token, json: { action } }), 200);
      const list = await api("GET", `/api/followup/list?gmailAccountId=${me.gmailId}`, {
        token: me.token,
      });
      assert.equal(list.body.data.data[0].status, status);
    }
  });
});

describe("the same request sent twice", () => {
  const twice = (run) => Promise.all([run(), run()]);

  test("a double-clicked send emails the person once", async () => {
    const me = await newUser();
    await twice(() => sendAs(me, { to: ["a@acme.test"] }));
    assert.equal(sentBy(me).length, 1);
  });

  test("a failed send can be repeated right away", async () => {
    const me = await newUser();
    fakes.gmailError = new Error("Gmail is down");
    assertStatus(await sendAs(me, { to: ["a@acme.test"] }), 502);
    fakes.gmailError = null;
    assertStatus(await sendAs(me, { to: ["a@acme.test"] }), 200);
  });

  test("a different email to the same person is not blocked", async () => {
    const me = await newUser();
    await sendAs(me, { to: ["a@acme.test"] });
    assertStatus(await sendAs(me, { to: ["a@acme.test"], subject: "Other" }), 200);
  });

  test("a double-clicked follow-up emails the person once", async () => {
    const me = await newUser();
    const { message } = await newThread(me);
    await twice(() => followUpAs(me, message));
    assert.equal(sentBy(me).length, 1);
  });

  test("a double-clicked schedule makes one scheduled email", async () => {
    const me = await newUser();
    const json = {
      gmailAccountId: me.gmailId,
      to: ["a@acme.test"],
      subject: "Hi",
      scheduledAt: new Date(Date.now() + 3600e3).toISOString(),
    };
    await twice(() => api("POST", "/api/schedule", { token: me.token, json }));
    assert.equal(await models.Scheduled.countDocuments({ userId: me.user._id }), 1);
  });

  test("contact: second create gets 409, second delete gets 404", async () => {
    const { token } = await newUser();
    const json = { email: "a@acme.test" };
    const made = await twice(() => api("POST", "/api/contacts", { token, json }));
    assert.deepEqual(made.map((r) => r.status).sort(), [201, 409]);
    const id = made.find((r) => r.status === 201).body.data.id;
    const gone = await twice(() => api("DELETE", `/api/contacts/${id}`, { token }));
    assert.deepEqual(gone.map((r) => r.status).sort(), [200, 404]);
  });

  test("contact bulk import twice adds no duplicates", async () => {
    const { token, user } = await newUser();
    const json = { contacts: [{ email: "a@acme.test" }, { email: "b@acme.test" }] };
    const both = await twice(() => api("POST", "/api/contacts/bulk", { token, json }));
    assert.equal(await models.Contact.countDocuments({ userId: user._id }), 2);
    for (const res of both) assertStatus(res, 200);
  });

  test("cancelling twice gets 409", async () => {
    const me = await newUser();
    const { _id } = await newScheduled(me);
    const url = `/api/schedule/${_id}/cancel`;
    const both = await twice(() => api("PATCH", url, { token: me.token }));
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  });
});

describe("the scheduled email job", () => {
  const due = { scheduledAt: new Date(0), nextAttemptAt: new Date(0) };

  test("two runs at once send a due email once", async () => {
    const me = await newUser();
    const { _id } = await newScheduled(me, due);
    await Promise.all([runDispatcher(), runDispatcher()]);
    assert.equal(sentBy(me).length, 1);
    assert.equal((await models.Scheduled.findById(_id)).status, "Sent");
  });

  test("tries again later when Gmail is down for a moment", async () => {
    const me = await newUser();
    const { _id } = await newScheduled(me, due);
    fakes.gmailError = Object.assign(new Error("Backend Error"), { code: 503 });
    await runDispatcher();
    assert.equal((await models.Scheduled.findById(_id)).status, "Scheduled");
  });

  test("stops after 3 tries, and does not repeat a refused email", async () => {
    const me = await newUser();
    const tried = await newScheduled(me, { ...due, attempts: 2 });
    fakes.gmailError = Object.assign(new Error("Backend Error"), { code: 503 });
    await runDispatcher();
    const refused = await newScheduled(me, due);
    fakes.gmailError = Object.assign(new Error("invalid_grant"), { code: 400 });
    await runDispatcher();
    for (const { _id } of [tried, refused]) {
      const saved = await models.Scheduled.findById(_id);
      assert.equal(saved.status, "Failed");
      assert.equal(saved.results.length, 1);
    }
  });
});
