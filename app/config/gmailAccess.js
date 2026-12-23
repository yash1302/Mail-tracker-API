export const GMAIL_SEND_SCOPE = "https://www.googleapis.com/auth/gmail.send";
export const USERINFO_EMAIL_SCOPE =
  "https://www.googleapis.com/auth/userinfo.email";

// The app only sends mail. Replies are recorded by the Gmail add-on.
export const CONNECT_SCOPES = [GMAIL_SEND_SCOPE, USERINFO_EMAIL_SCOPE];

const GMAIL_SCOPE_PREFIX = "https://www.googleapis.com/auth/gmail.";

// Accounts connected before scopes were stored have none, and older ones hold
// mailbox access the app no longer asks for. Both should connect again.
export const accountNeedsReconnect = (account) =>
  !account.scopes?.length ||
  account.scopes.some(
    (scope) => scope.startsWith(GMAIL_SCOPE_PREFIX) && scope !== GMAIL_SEND_SCOPE,
  );
