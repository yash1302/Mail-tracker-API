// Dashboard numbers and the plain-text previews lists show.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { api, finish, models } from "./helpers/harness.js";
import { newThread, newUser } from "./helpers/data.js";

// Loaded only after the harness has moved to its empty folder, so the
// project's .env is never read (see helpers/harness.js).
const { previewText, stripHtml } = await import("../../common/utils.js");

after(finish);

test("clicks count once per thread, so the click rate stays at or under 100%", async () => {
  const alice = await newUser();
  // Clicked on the first email and again on the follow-up: one clicked thread.
  const twice = await newThread(alice, { clicksCount: 3 });
  await models.Message.create({
    userId: alice.user._id,
    gmailAccountId: alice.gmail._id,
    threadId: twice.threadId,
    gmailMessageId: `${twice.threadId}1`,
    type: "followup",
    direction: "outgoing",
    subject: "Re: Hi",
    clicksCount: 2,
    sentAt: new Date(),
  });
  await newThread(alice, { clicksCount: 1, isReplied: true }); // clicked and replied
  await newThread(alice); // not clicked

  const q = `gmailAccountId=${alice.gmailId}&filter=year`;
  const res = await api("GET", `/api/gmail/dashboard-kpi?${q}`, { token: alice.token });
  const kpi = res.body.data.data;
  assert.equal(kpi.totalSent, 3);
  assert.equal(kpi.totalClicked, 2);
  assert.equal(kpi.clickRate, 67);
  assert.equal(kpi.totalReplied, 1);
  assert.equal(kpi.interestedLeads, 1); // clicked, no reply
});

test("paragraphs and line breaks keep a space between them in text and previews", () => {
  const html = "<p>Hi Bartholomew,</p><p>I&#39;m applying.</p><p><br></p><p>Best,<br>Aleksandra</p>";
  assert.equal(stripHtml(html), "Hi Bartholomew,\nI'm applying.\n\nBest,\nAleksandra");
  assert.equal(previewText(html), "Hi Bartholomew, I'm applying. Best, Aleksandra");
  assert.equal(previewText(`<p>${"word ".repeat(100)}</p>`).length, 200);
  assert.equal(stripHtml(""), "");
  assert.equal(previewText(null), "");
});
