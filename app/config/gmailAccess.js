import dotenv from "dotenv";
dotenv.config();

export const GMAIL_READONLY_SCOPE =
  "https://www.googleapis.com/auth/gmail.readonly";
export const GMAIL_SEND_SCOPE = "https://www.googleapis.com/auth/gmail.send";
export const USERINFO_EMAIL_SCOPE =
  "https://www.googleapis.com/auth/userinfo.email";

// Full mailbox access stays on until GMAIL_MAILBOX_ACCESS=false is set.
// When it is off, the app only sends mail, and replies come from the Gmail add-on.
export const hasMailboxAccess = () =>
  process.env.GMAIL_MAILBOX_ACCESS !== "false";

export const getConnectScopes = () => [
  ...(hasMailboxAccess() ? [GMAIL_READONLY_SCOPE] : []),
  GMAIL_SEND_SCOPE,
  USERINFO_EMAIL_SCOPE,
];

// Accounts connected before scopes were stored have none, and hold the old access.
export const accountNeedsReconnect = (account) =>
  !hasMailboxAccess() &&
  (!account.scopes?.length || account.scopes.includes(GMAIL_READONLY_SCOPE));
