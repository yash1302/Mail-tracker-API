// Missing fields, wrong types, invalid ids and very long text on every route.
// Rule: the caller's mistake gets a 4xx answer and changes nothing.
import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import { api, fakes, finish, models } from "./helpers/harness.js";
import {
  assertRefused,
  BAD_ID,
  MISSING_ID,
  newContact,
  newDraft,
  newScheduled,
  newThread,
  newUser,
} from "./helpers/data.js";

after(finish);
const me = await newUser();
const { token, gmailId } = me;
const contact = await newContact(me);
const draft = await newDraft(me);
const scheduled = await newScheduled(me);
const thread = await newThread(me);
const soon = new Date(Date.now() + 3600e3).toISOString();

const send = { gmailAccountId: gmailId, to: ["a@acme.test"], subject: "s", body: "b" };
const plan = { ...send, scheduledAt: soon };
const followUp = {
  gmailAccountId: gmailId,
  messageId: thread.message._id,
  body: "b",
  attachmentIds: "[]",
};
const without = (object, key) => ({ ...object, [key]: undefined });
const status = `/api/followup/${thread.followUp._id}/status`;
const files = (count, bytes, field = "files") => {
  const form = new FormData();
  form.append("gmailAccountId", gmailId);
  for (let i = 0; i < count; i++) {
    form.append(field, new Blob([new Uint8Array(bytes)]), `f${i}.pdf`);
  }
  return form;
};

const groups = {
  "missing fields": [
    ["refresh, no body", "POST", "/api/auth/refresh"],
    ["refresh, no token", "POST", "/api/auth/refresh", { json: {} }],
    ["Google sign-in callback, no code", "GET", "/api/auth/oauth/callback"],
    ["Gmail callback, no state", "GET", "/api/gmail/oauth/callback"],
    ["click tracking, no url", "GET", "/api/gmail/t/click/x"],
    ["send, no body", "POST", "/api/gmail/send"],
    ["send, no Gmail account", "POST", "/api/gmail/send", { json: without(send, "gmailAccountId") }],
    ["send, no recipient", "POST", "/api/gmail/send", { json: without(send, "to") }],
    ["send, no subject and no body", "POST", "/api/gmail/send", { json: { gmailAccountId: gmailId, to: ["a@acme.test"] } }],
    ["emails list, no Gmail account", "GET", "/api/gmail"],
    ["dashboard, no Gmail account", "GET", "/api/gmail/dashboard-kpi"],
    ["disconnect Gmail, no id", "DELETE", "/api/gmail/accounts"],
    ["draft list, no Gmail account", "GET", "/api/draft"],
    ["draft create, no Gmail account", "POST", "/api/draft", { json: { title: "x" } }],
    ["draft update, no id", "PUT", "/api/draft", { json: { title: "x" } }],
    ["follow-up list, no Gmail account", "GET", "/api/followup/list"],
    ["follow-up status, no body", "PATCH", status],
    ["follow-up status, no action", "PATCH", status, { json: {} }],
    ["send follow-up, no body", "POST", "/api/followup/send-followup"],
    ["send follow-up, no message id", "POST", "/api/followup/send-followup", { json: without(followUp, "messageId") }],
    ["send follow-up, no text", "POST", "/api/followup/send-followup", { json: without(followUp, "body") }],
    ["AI reply, no body", "POST", "/api/ai/generate-reply"],
    ["AI reply, no thread", "POST", "/api/ai/generate-reply", { json: {} }],
    ["schedule, no body", "POST", "/api/schedule"],
    ["schedule, no time", "POST", "/api/schedule", { json: without(plan, "scheduledAt") }],
    ["schedule, no Gmail account", "POST", "/api/schedule", { json: without(plan, "gmailAccountId") }],
    ["schedule, no recipient", "POST", "/api/schedule", { json: without(plan, "to") }],
    ["personalize preview, no body", "POST", "/api/personalize/preview"],
    ["personalize validate, no recipient", "POST", "/api/personalize/validate", { json: { gmailAccountId: gmailId } }],
    ["parse sheet, no file", "POST", "/api/personalize/parse-sheet"],
    ["contact create, no body", "POST", "/api/contacts"],
    ["contact bulk, no body", "POST", "/api/contacts/bulk"],
  ],
  "wrong types": [
    ["broken JSON", "POST", "/api/contacts", { raw: "{oops" }],
    ["refresh, garbage token", "POST", "/api/auth/refresh", { json: { refreshToken: "abc" } }],
    ["send, `to` is plain text", "POST", "/api/gmail/send", { json: { ...send, to: "not json" } }],
    ["send, invalid address", "POST", "/api/gmail/send", { json: { ...send, to: ["nope"] } }],
    ["send, body is an object", "POST", "/api/gmail/send", { json: { ...send, body: { a: 1 } } }],
    ["send, unknown onMissing", "POST", "/api/gmail/send", { json: { ...send, onMissing: "x" } }],
    ["send, file in the wrong field", "POST", "/api/gmail/send", { form: files(1, 5, "wrong") }],
    ["click tracking, broken % code", "GET", "/api/gmail/t/click/x?url=%25"],
    ["draft, body is a number", "POST", "/api/draft", { json: { gmailAccountId: gmailId, body: 5 } }],
    ["draft, title is an object", "POST", "/api/draft", { json: { gmailAccountId: gmailId, title: { a: 1 } } }],
    ["follow-up status, unknown action", "PATCH", status, { json: { action: "explode" } }],
    ["AI reply, thread is an object", "POST", "/api/ai/generate-reply", { json: { threadId: { $ne: null } } }],
    ["schedule, invalid address", "POST", "/api/schedule", { json: { ...plan, to: ["nope"] } }],
    ["schedule, time is not a date", "POST", "/api/schedule", { json: { ...plan, scheduledAt: "tomorrow" } }],
    ["schedule, time in the past", "POST", "/api/schedule", { json: { ...plan, scheduledAt: "2020-01-01" } }],
    ["schedule, unknown timezone", "POST", "/api/schedule", { json: { ...plan, timezone: "Mars/Base" } }],
    ["schedule edit, body is a number", "PUT", `/api/schedule/${scheduled._id}`, { json: { body: 5 } }],
    ["schedule edit, subject is an object", "PUT", `/api/schedule/${scheduled._id}`, { json: { subject: { a: 1 } } }],
    ["schedule list, unknown status", "GET", "/api/schedule?status=x"],
    ["personalize, recipients is a number", "POST", "/api/personalize/preview", { json: { gmailAccountId: gmailId, recipients: 5 } }],
    ["contact, first name is an object", "POST", "/api/contacts", { json: { email: "o@acme.test", firstName: { a: 1 } } }],
    ["contact, variables is a list", "POST", "/api/contacts", { json: { email: "p@acme.test", variables: [1] } }],
    ["contact list, search sent twice", "GET", "/api/contacts?search=a&search=b"],
    ["contact bulk, not a list", "POST", "/api/contacts/bulk", { json: { contacts: "x" } }],
  ],
  "invalid ids": [
    ["contact read", "GET", `/api/contacts/${BAD_ID}`],
    ["contact update", "PUT", `/api/contacts/${BAD_ID}`, { json: { firstName: "x" } }],
    ["contact delete", "DELETE", `/api/contacts/${BAD_ID}`],
    ["draft list", "GET", `/api/draft?gmailAccountId=${BAD_ID}`],
    ["draft create", "POST", "/api/draft", { json: { gmailAccountId: BAD_ID } }],
    ["draft create, unknown Gmail account", "POST", "/api/draft", { json: { gmailAccountId: MISSING_ID } }],
    ["draft update", "PUT", `/api/draft?id=${BAD_ID}`, { json: { title: "x" } }],
    ["draft delete", "DELETE", `/api/draft/${BAD_ID}?id=${BAD_ID}`],
    ["schedule create", "POST", "/api/schedule", { json: { ...plan, gmailAccountId: BAD_ID } }],
    ["schedule list", "GET", `/api/schedule?gmailAccountId=${BAD_ID}`],
    ["schedule read", "GET", `/api/schedule/${BAD_ID}`],
    ["schedule update", "PUT", `/api/schedule/${BAD_ID}`, { json: { subject: "x" } }],
    ["schedule cancel", "PATCH", `/api/schedule/${BAD_ID}/cancel`],
    ["follow-up list", "GET", `/api/followup/list?gmailAccountId=${BAD_ID}`],
    ["follow-up status", "PATCH", `/api/followup/${BAD_ID}/status`, { json: { action: "dismiss" } }],
    ["send follow-up", "POST", "/api/followup/send-followup", { json: { ...followUp, messageId: BAD_ID } }],
    ["send follow-up, unknown message", "POST", "/api/followup/send-followup", { json: { ...followUp, messageId: MISSING_ID } }],
    ["send", "POST", "/api/gmail/send", { json: { ...send, gmailAccountId: BAD_ID } }],
    ["send, unknown Gmail account", "POST", "/api/gmail/send", { json: { ...send, gmailAccountId: MISSING_ID } }],
    ["emails list", "GET", `/api/gmail?gmailAccountId=${BAD_ID}`],
    ["dashboard", "GET", `/api/gmail/dashboard-kpi?gmailAccountId=${BAD_ID}`],
    ["disconnect Gmail", "DELETE", "/api/gmail/accounts", { json: { gmailAccountId: BAD_ID } }],
    ["personalize", "POST", "/api/personalize/preview", { json: { gmailAccountId: BAD_ID, to: ["a@acme.test"] } }],
    ["AI reply, unknown thread", "POST", "/api/ai/generate-reply", { json: { threadId: "ffff" } }],
  ],
  "very long input": [
    ["JSON over the limit", "POST", "/api/contacts", { json: { email: "l@acme.test", firstName: "x".repeat(200_000) } }],
    ["contact, 90,000-letter first name", "POST", "/api/contacts", { json: { email: "m@acme.test", firstName: "x".repeat(90_000) } }],
    ["draft, 90,000-letter subject", "POST", "/api/draft", { json: { gmailAccountId: gmailId, subject: "x".repeat(90_000) } }],
    ["schedule, 90,000-letter subject", "POST", "/api/schedule", { json: { ...plan, subject: "x".repeat(90_000) } }],
    ["AI reply, 90,000-letter tone", "POST", "/api/ai/generate-reply", { json: { threadId: thread.threadId, tone: "x".repeat(90_000) } }],
    ["draft, form field over 1 MB", "POST", "/api/draft", { form: { gmailAccountId: gmailId, body: "x".repeat(1_100_000) } }],
    ["sheet over 5 MB", "POST", "/api/personalize/parse-sheet", { form: files(1, 6_000_000, "file") }],
    ["draft, 30 MB attachment (Gmail's limit is 25)", "POST", "/api/draft", { form: files(1, 30_000_000) }],
    ["draft, 200 attachments", "POST", "/api/draft", { form: files(200, 5) }],
  ],
};

for (const [group, cases] of Object.entries(groups)) {
  describe(group, () => {
    for (const [name, method, url, options] of cases) {
      test(name, async () => {
        const sent = fakes.gmailSent.length;
        const res = await api(method, url, { token, ...options });
        assert.equal(fakes.gmailSent.length, sent, "an email was sent");
        assertRefused(res);
      });
    }
  });
}

test("a draft edit without any fields changes nothing", async () => {
  const res = await api("PUT", `/api/draft?id=${draft._id}`, { token });
  assert.equal(res.status, 200, res.text);
  const saved = await models.Draft.findById(draft._id);
  assert.equal(saved.draftTitle, "Title");
  assert.equal(saved.htmlBody, "<p>Body</p>");
});

test("odd page numbers do not crash the contact list", async () => {
  for (const page of ["99999999999999999999", "-1", "abc"]) {
    const res = await api("GET", `/api/contacts?page=${page}`, { token });
    assert.ok(res.status < 500, res.text);
  }
});

test("errors do not reveal database details", async () => {
  const res = await api("GET", `/api/contacts/${BAD_ID}`, { token });
  assert.doesNotMatch(res.text, /ObjectId|collection|for model/);
});

describe("long text must not freeze the server (under 1 second)", () => {
  const SIZE = 900_000;
  const base = { gmailAccountId: gmailId };
  const to = ["a@b.co"];
  const cases = {
    "draft body of '<'": ["/api/draft", { ...base, body: "<".repeat(SIZE) }],
    "unclosed {{ in a subject": ["/api/personalize/preview", { ...base, to, subject: `{{a${" ".repeat(SIZE)}` }],
    "many {{ in a body": ["/api/personalize/preview", { ...base, to, body: "{{a".repeat(SIZE / 3) }],
    "unclosed fallbacks": ["/api/personalize/preview", { ...base, to, body: "{{a|“".repeat(SIZE / 7) }],
    "contact email of dots": ["/api/contacts", { email: `a@${"a.".repeat(SIZE / 2)}@` }],
    "recipient of '<'": ["/api/personalize/preview", { ...base, to: ["<".repeat(SIZE)] }],
  };
  for (const [name, [url, json]] of Object.entries(cases)) {
    test(name, async () => {
      const { ms } = await api("POST", url, { token, json });
      assert.ok(ms < 1000, `took ${Math.round(ms)} ms`);
    });
  }
});

test("500 contacts, the documented maximum, fit in one request", async () => {
  const contacts = Array.from({ length: 500 }, (_, i) => ({
    email: `person.number${i}@company-name.test`,
    firstName: "Alexandria",
    lastName: "Montgomery",
    company: "Company Name Private Limited",
    variables: { role: "Senior Backend Engineer", jobLink: `https://jobs.company-name.test/openings/${i}` },
  }));
  const res = await api("POST", "/api/contacts/bulk", { token, json: { contacts } });
  assert.equal(res.status, 200, res.text);
});

test("nothing above damaged the stored records", async () => {
  const saved = await models.Contact.findById(contact._id);
  assert.equal(saved.firstName, "Priya");
  assert.equal((await models.Scheduled.findById(scheduled._id)).subject, "Later");
});
