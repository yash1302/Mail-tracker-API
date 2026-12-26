# Gmail add-on: how it works and what changed

The add-on is a small MailTracker panel inside Gmail. When you open a tracked email with the panel open, it records any replies and shows the email's stats. Because of this, the app no longer needs permission to read the whole mailbox.

| | Before | Now |
|---|---|---|
| **Finding replies** | A job scanned threads every 4 hours | Google calls our API when you open the email |
| **Gmail permission** | `gmail.readonly` + `gmail.send` | `gmail.send` + `userinfo.email` |

**The trade-off:** a reply is recorded only when the user opens that thread in Gmail with the panel open. Otherwise they can mark it as replied by hand.

For setup and deployment steps, see [README.md](README.md).

## How it works

1. You open an email, and Google sends `POST /api/addon/gmail/message` to our API.
2. **Security check:** we verify Google's signed token, then get the user's email from a second token. Our login JWT isn't used here.
3. If a permission is missing, Gmail asks the user for it.
4. We find the connected Gmail account. If there is none, the card says "not connected".
5. We check that the thread is tracked **before reading its content**. If it isn't, nothing from the email is saved.
6. We read the thread. If Google refuses, we read only the open message.
7. We save new replies, mark the email as replied and complete the follow-up.
8. The card shows subject, clicks, replies, follow-ups sent and follow-up status.

## New files

- [addon.routes.js](../app/routes/addon.routes.js): the route Google calls.
- [addon.controller.js](../app/controllers/addon.controller.js): runs the steps above.
- [addon.services.js](../app/services/addon.services.js): checks tokens, converts Gmail IDs, reads Gmail and builds the stats.
- [reply.services.js](../app/services/reply.services.js): cleans and saves replies, and stores Message-IDs.
- [cards.js](../app/addon/cards.js): the cards shown in Gmail.
- [gmailAccess.js](../app/config/gmailAccess.js): the permission list and the "needs reconnect" check.
- [deployment.json](deployment.json) and [README.md](README.md): Google's add-on config and the setup guide.

## Changes to existing code

- **Database**
  - Gmail accounts now store `scopes` and `addonLastSeenAt`.
  - Messages store `rfcMessageId`, and a unique index stops duplicate replies.
- **Gmail connect**
  - The OAuth `state` is now signed and expires in 15 minutes, so nobody can attach a Gmail account to another person's login.
  - Connecting fails if send permission isn't given.
- **Accounts API:** it no longer returns access tokens. It now returns `needsReconnect` and `addonLastSeenAt`.
- **Follow-ups**
  - There is a new `replied` action for marking a reply by hand.
  - Threading uses the Message-ID saved by the add-on. Without one, the email still sends but may not appear in the recipient's original thread.
- **Email and follow-up lists:** both return a `gmailUrl` link, and emails also return `followUpId`.
- **Dashboard:** the replied count now uses sent emails marked as replied, so its date filter works.
- **Safety**
  - Reply HTML is sanitized.
  - Reply and follow-up updates are limited to the correct user and Gmail account.
  - Login tokens without a user ID are rejected.
  - Logs that printed `CLIENT_SECRET` and account data were removed.

## Removed

- The 4-hour reply job (`checkReplies.js`)
- The `/check-replies` route
- The attachment download route
- The temporary `GMAIL_MAILBOX_ACCESS` switch

## Still to do (as of 26 December 2026)

1. **Don't commit the current `.env`.** Git tracks the file, and the uncommitted version appears to contain real keys and passwords. Also consider rotating `CLIENT_SECRET`, since it used to be printed in the logs.
2. **Replace the `localhost` URLs in `deployment.json`.** Google can't reach them, so the add-on won't work until they are public HTTPS addresses.
3. **Set `ADDON_SERVICE_ACCOUNT_EMAIL` and `ADDON_OAUTH_CLIENT_ID` in Azure**, or the route returns 503. The local `.env` has each one twice, so remove the first pair.
4. **Ask existing users to reconnect Gmail.** To fully drop the old read permission, they must first remove MailTracker from their Google account's connections.
5. **Commit the README update.** It removes the old switch instructions.

This overview was written from the code and git history. The add-on was not run or tested as part of writing it.
