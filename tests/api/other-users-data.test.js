// Bob is logged in and uses the ids of Alice's records.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { api, fakes, finish, models } from "./helpers/harness.js";
import {
  assertRefused,
  assertStatus,
  newContact,
  newDraft,
  newScheduled,
  newThread,
  newUser,
} from "./helpers/data.js";

after(finish);
const alice = await newUser();
const bob = await newUser();
const contact = await newContact(alice);
const draft = await newDraft(alice, 1);
const scheduled = await newScheduled(alice);
const thread = await newThread(alice);
const { token } = bob;

const unchanged = async (model, before) => {
  const now = await model.findById(before._id).lean();
  const then = await model.hydrate(before.toObject()).toObject();
  assert.deepEqual(JSON.parse(JSON.stringify(now)), JSON.parse(JSON.stringify(then)));
};

test("contacts: cannot read, change or delete", async () => {
  const url = `/api/contacts/${contact._id}`;
  assertStatus(await api("GET", url, { token }), 404);
  assertStatus(await api("PUT", url, { token, json: { firstName: "X" } }), 404);
  assertStatus(await api("DELETE", url, { token }), 404);
  await unchanged(models.Contact, contact);
  const list = await api("GET", "/api/contacts", { token });
  assert.equal(list.body.data.total, 0);
});

test("contacts: a userId in the body is ignored", async () => {
  const json = { email: "own@acme.test", userId: alice.user._id };
  const res = await api("POST", "/api/contacts", { token, json });
  const saved = await models.Contact.findById(res.body.data.id);
  assert.equal(String(saved.userId), String(bob.user._id));
});

test("drafts: cannot list, change or delete", async () => {
  const list = await api("GET", `/api/draft?gmailAccountId=${alice.gmailId}`, { token });
  assert.deepEqual(list.body.data, []);
  const url = `/api/draft?id=${draft._id}`;
  assertStatus(await api("PUT", url, { token, json: { title: "X" } }), 404);
  assertStatus(
    await api("DELETE", `/api/draft/${draft._id}?id=${draft._id}`, { token }),
    404,
  );
  await unchanged(models.Draft, draft);
});

test("drafts: cannot create one on someone else's Gmail account", async () => {
  const { token: carol } = await newUser(); // keeps Bob's own counts at zero
  const json = { gmailAccountId: alice.gmailId, title: "X" };
  assertRefused(await api("POST", "/api/draft", { token: carol, json }));
});

test("scheduled emails: cannot read, change or cancel", async () => {
  const url = `/api/schedule/${scheduled._id}`;
  assertStatus(await api("GET", url, { token }), 404);
  assertStatus(await api("PUT", url, { token, json: { subject: "X" } }), 404);
  assertStatus(await api("PATCH", `${url}/cancel`, { token }), 404);
  await unchanged(models.Scheduled, scheduled);
  const list = await api("GET", `/api/schedule?gmailAccountId=${alice.gmailId}`, { token });
  assert.deepEqual(list.body.data, []);
});

test("scheduled emails: cannot schedule from someone else's Gmail", async () => {
  const json = {
    gmailAccountId: alice.gmailId,
    to: ["a@acme.test"],
    subject: "Hi",
    scheduledAt: new Date(Date.now() + 3600e3),
  };
  assertStatus(await api("POST", "/api/schedule", { token, json }), 404);
});

test("sent emails, follow-ups and dashboard show nothing", async () => {
  const q = `gmailAccountId=${alice.gmailId}`;
  const emails = await api("GET", `/api/gmail?${q}`, { token });
  assert.deepEqual(emails.body.data, []);
  const followUps = await api("GET", `/api/followup/list?${q}`, { token });
  assert.equal(followUps.body.data.total, 0);
  const kpi = await api("GET", `/api/gmail/dashboard-kpi?${q}&filter=year`, { token });
  assert.equal(kpi.body.data.data.totalSent, 0);
  assert.equal(kpi.body.data.data.totalDrafts, 0);
});

test("follow-ups: cannot change status", async () => {
  const url = `/api/followup/${thread.followUp._id}/status`;
  for (const action of ["dismiss", "replied"]) {
    assertStatus(await api("PATCH", url, { token, json: { action } }), 404);
  }
  await unchanged(models.FollowUp, thread.followUp);
});

test("nothing is ever sent from someone else's Gmail", async () => {
  const before = fakes.gmailSent.length;
  await api("POST", "/api/gmail/send", {
    token,
    json: { gmailAccountId: alice.gmailId, to: ["a@acme.test"], body: "x" },
  });
  for (const gmailAccountId of [alice.gmailId, bob.gmailId]) {
    await api("POST", "/api/followup/send-followup", {
      token,
      json: {
        gmailAccountId,
        messageId: thread.message._id,
        body: "x",
        attachmentIds: "[]",
      },
    });
  }
  assert.equal(fakes.gmailSent.length, before);
});

test("personalize refuses someone else's Gmail account", async () => {
  const json = { gmailAccountId: alice.gmailId, to: ["a@acme.test"] };
  for (const path of ["preview", "validate"]) {
    assertStatus(await api("POST", `/api/personalize/${path}`, { token, json }), 404);
  }
});

test("AI never sees someone else's thread", async () => {
  const before = fakes.aiPrompts.length;
  await api("POST", "/api/ai/generate-reply", {
    token,
    json: { threadId: thread.threadId },
  });
  assert.equal(fakes.aiPrompts.length, before);
});

test("cannot disconnect someone else's Gmail account", async () => {
  const json = { gmailAccountId: alice.gmailId };
  assertStatus(await api("DELETE", "/api/gmail/accounts", { token, json }), 404);
  await unchanged(models.Gmail, alice.gmail);
});

test("the Gmail account list does not contain Google tokens", async () => {
  const res = await api("GET", "/api/gmail/accounts", { token });
  assert.equal(res.body.data.length, 1);
  assert.doesNotMatch(res.text, /accessToken|refreshToken|password/);
});
