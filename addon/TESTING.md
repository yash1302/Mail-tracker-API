# Gmail add-on: design reasons and test plan

[OVERVIEW.md](OVERVIEW.md) says what was built. This file says why, and how to prove it works. Setup commands are in [README.md](README.md).

## Part 1: why it is built this way

| Decision | Why |
|---|---|
| Use an add-on instead of scanning the mailbox | `gmail.readonly` exposes every email a user has. The add-on works on the email they open, so a leak or bug exposes far less. |
| Ask only for `gmail.send` and `userinfo.email` | Send is needed to send mail. The email address tells us which account was connected. |
| Verify Google's token on every call | The route is public. Without this, anyone could post fake replies. |
| Check the token's audience and service account | A real Google token issued for another app must not work here. |
| Take the user's email from a signed token, not the request body | A caller could write any address in the body and read someone else's stats. |
| Return 503 when the `ADDON_` variables are missing | A half-configured server must refuse calls, not skip the security check. |
| Look up the thread before reading content | Private emails that MailTracker did not send are never read as content or saved. |
| Read the whole thread, then fall back to one message | The user may open their own sent email while the reply sits next to it. Google may refuse the full thread. |
| Convert Gmail IDs (`msg-f:123` to hex) | The add-on event and the Gmail API can write the same ID differently. Without conversion, tracked threads would not match. |
| Upsert replies, with a unique index | Users reopen emails, and two requests can arrive together. The index stops duplicates even then. |
| Complete the follow-up only for a new reply | Otherwise reopening an old reply would stop a follow-up the user had resumed. |
| Filter by user and Gmail account | One Gmail address can belong to several logins. One user's data must not change another's. |
| Sanitize reply HTML | Replies come from strangers and are shown on our website. A script in one could run in the user's browser. |
| Save the Message-ID header | A follow-up refers to it so the recipient's mail app keeps it in the same thread. We can no longer fetch it when sending. |
| Sign the OAuth `state`, with a 15-minute limit | It used to be a plain user ID. Someone could change it and attach a Gmail account to another login. |
| Keep a manual "replied" action | The add-on cannot see a reply until the user opens it in Gmail with the panel open. |

## Part 2: test plan

Go from cheap to expensive. **Why:** if a wrong ID conversion is caught in seconds offline, you do not have to debug it through Gmail, a tunnel and Google Cloud.

### Before you start: use a separate database

Set `MONGODB_URI` in your local `.env` to a test database.

**Why:** starting the server also starts the scheduled-email job. It runs at once and then every minute, and **sends every due email in whichever database it is connected to**. The current local `.env` points at a hosted MongoDB, so check which one it is before running `npm run dev`.

Also check the port. The local `.env` has `API_URL` on port 5001 but sets no `PORT`, so the server uses 5000. **Why:** tracking links and token checks are built from `API_URL`, so a mismatch breaks both.

### Level 1: logic, with no server or database

The project has no automated tests (`npm test` only prints an error). These cases were checked with a one-off script on 26 December 2026, and all passed:

| Case | Expected | Why it matters |
|---|---|---|
| ID `msg-f:255` | `ff` | Wrong conversion means nothing is ever tracked |
| ID `msg-a:r123` | `null` | No API equivalent, so it must not be guessed |
| From is our own address, in capitals | Not a reply | Our own emails must not count as replies |
| From is another person | Reply | The main case |
| Account with no scopes, or with `gmail.readonly` | Needs reconnect | Finds users still on the old access |
| Account with only the new scopes | No reconnect | Avoids asking for no reason |
| Reply HTML with a script, `onclick` and a `javascript:` link | All removed | Protects the website |
| `ADDON_` variables missing | 503 | Refuses calls when not configured |
| No token, or a fake token | 401 | Blocks outsiders |

### Level 2: the running API

Start the server with the test database, then send a fake request:

```
curl -i -X POST http://localhost:5000/api/addon/gmail/message -H "Authorization: Bearer fake" -H "Content-Type: application/json" -d "{}"
```

Expect `401`. A `503` means the `ADDON_` variables are missing, and a `404` means the route is not registered.

**Why:** this proves that the route is connected and that security is on. You cannot get a `200` this way, because only Google can create the token.

Then check that the unique index exists, in `mongosh`:

```
db.messages.getIndexes()
```

Look for `userId_1_gmailAccountId_1_gmailMessageId_1` with `unique: true`. **Why:** MongoDB refuses to build it if duplicate replies already exist, and the app keeps running without the protection. Check this on production too.

### Level 3: end to end in real Gmail

1. Start an HTTPS tunnel to port 5000 and set `API_URL` to its address, ending in `/`. **Why:** Google cannot reach `localhost`.
2. Put the tunnel URL in `onTriggerFunction` in `deployment.json`, and fix the logo and frontend URLs. **Why:** the token's audience is this URL, so it must equal `API_URL` + `api/addon/gmail/message`. One different character gives 401.
3. Restart the API, then create and install the deployment with the commands in the README. **Why:** environment variables are read only at startup.
4. Use two Gmail accounts: A is connected to MailTracker, and B receives the emails. **Why:** a reply from A to itself is ignored on purpose.

Run these in order:

| # | Do this | Expected | Why |
|---|---|---|---|
| 1 | Open the panel for the first time | Google asks for permission | Checks the scope request |
| 2 | Open an email MailTracker did not send | "Not tracked", and no new database record | **Privacy: the most important check** |
| 3 | Send a tracked email from A to B, then open it in A's Sent folder | "Tracked email", no reply; `rfcMessageId` is saved | Checks thread matching and the Message-ID |
| 4 | Reply from B, then open it in A | "Reply recorded"; the website shows it; follow-up is Completed | The main flow |
| 5 | Close and reopen the same reply | "Tracked email", still 1 reply | No duplicates |
| 6 | Reply from B with an attachment, and once in plain text | The text is saved correctly | These emails are structured differently |
| 7 | Resume the follow-up, then reopen the old reply | Follow-up stays active | Old replies must not stop it |
| 8 | Send a follow-up from A after test 3 | It appears in the same thread for B | Checks threading |
| 9 | Send a new tracked email and a follow-up without opening the panel | It sends, but may be a separate thread | Known limit: it must not fail |
| 10 | Mark a thread as replied on the website | Replied, and follow-up is Completed | Checks the manual route |
| 11 | Open the panel in a Gmail account that is not connected | "Not connected" | A clear message, not an error |
| 12 | Connect the same Gmail to two logins, but send from only one | Only that login's data changes | Checks data separation |

### Level 4: existing features

These files were also changed, so retest them:

- **Connect Gmail:** Google should ask only for send and email access. Untick send, and connecting should fail with a clear message.
- **Tampered `state`:** change it in the Google URL and finish connecting. It must fail, and no account may be added.
- **Accounts API:** the response must not contain `accessToken` or `refreshToken`.
- **Removed routes:** `/check-replies` and `/attachment/...` should return 404. Check that the frontend no longer calls them.
- **Dashboard:** the replied count should match the email list for the same dates.
- **Normal and scheduled sending:** both should still work.

### Level 5: production

Every push to `main` deploys straight to production, and the workflow runs no tests. So:

1. Set the Azure variables **before** pushing. **Why:** without them, the add-on returns 503.
2. Work on a branch and merge only after levels 1 to 4 pass. **Why:** nothing else stops a broken build.
3. Point `deployment.json` at the production URL and run `deployments replace`. **Why:** otherwise Gmail keeps calling your tunnel.
4. Repeat tests 2, 4 and 5, and watch the log. **Why:** they cover privacy, the main flow and duplicates.

## When something fails

| Sign | Likely cause |
|---|---|
| 503 | `ADDON_` variables missing, or the server was not restarted |
| 401, `Rejected add-on request` | `API_URL`, `onTriggerFunction` or the service account email does not match |
| 401, `Rejected add-on user token` | `ADDON_OAUTH_CLIENT_ID` is wrong |
| Gmail error, and nothing in the server log | Google cannot reach the URL: check the tunnel and HTTPS |
| "Not tracked" on a tracked email | It was sent from another account, or the test server uses a different database |
| "Could not read this email" | Look for `Add-on error:` in the log |

## Next step: automate it

Turn the level 1 cases into tests with Node's built-in runner (`node --test`), and run them in the GitHub workflow before the deploy step. **Why:** the add-on's checks are easy to break by accident, and today nothing would catch it before production.
