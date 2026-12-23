import { escapeHtml } from "../../common/utils.js";

const row = (topLabel, text) => ({
  decoratedText: { topLabel, text: escapeHtml(String(text)), wrapText: true },
});

const linkButton = (text) => ({
  buttonList: {
    buttons: [
      {
        text,
        onClick: {
          openLink: { url: `${process.env.FRONTEND_URL}/dashboard/` },
        },
      },
    ],
  },
});

const card = (subtitle, widgets) => ({
  action: {
    navigations: [
      {
        pushCard: {
          header: { title: "MailTracker", subtitle },
          sections: [{ widgets }],
        },
      },
    ],
  },
});

const textCard = (text, button) =>
  card(undefined, [
    { textParagraph: { text: escapeHtml(text) } },
    ...(button ? [linkButton(button)] : []),
  ]);

export const notConnectedCard = (email) =>
  textCard(
    `${email} is not connected to MailTracker. Connect it on the website to track replies.`,
    "Open MailTracker",
  );

export const notTrackedCard = () =>
  textCard("Not tracked by MailTracker. Nothing from this email was saved.");

export const errorCard = () =>
  textCard("MailTracker could not read this email. Close it and open it again.");

const getReplyText = ({ isReplied, replies }) => {
  if (!isReplied) return "No reply recorded";
  return replies ? `${replies} recorded` : "Marked as replied";
};

export const trackedThreadCard = (summary, newReplies) =>
  card(newReplies ? "Reply recorded" : "Tracked email", [
    row("Subject", summary.subject || "(no subject)"),
    row("Link clicks", summary.clicks),
    row("Replies", getReplyText(summary)),
    row("Follow-ups sent", summary.followUpCount),
    ...(summary.followUpStatus
      ? [row("Follow-up status", summary.followUpStatus)]
      : []),
    linkButton("Open dashboard"),
  ]);

export const requestAllScopes = () => ({
  requesting_google_scopes: { all_scopes: true },
});
