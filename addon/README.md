# Gmail add-on setup

When a user opens a tracked email in Gmail with the MailTracker panel open, Google calls `POST /api/addon/gmail/message`. The API saves any reply in that thread, completes the follow-up and returns the card that Gmail shows. Emails that MailTracker did not send are not stored.

## 1. Set up Google Cloud

Use the same project as your current `CLIENT_ID`. Run these in Cloud Shell or any terminal with `gcloud`:

```
gcloud config set project YOUR_PROJECT_ID
gcloud services enable gsuiteaddons.googleapis.com appsmarket-component.googleapis.com
gcloud workspace-add-ons get-authorization
```

The last command prints a service account email and an OAuth client ID.

On the OAuth consent screen, add the scopes listed in `deployment.json`. If the app is in Testing mode, add your Gmail address as a test user.

## 2. Add environment variables

Add these to the Azure Web App's environment variables (`mailTrackerApi`), and to your local `.env`:

```
ADDON_SERVICE_ACCOUNT_EMAIL=<service account email from step 1>
ADDON_OAUTH_CLIENT_ID=<OAuth client ID from step 1>
```

`API_URL` must be your public HTTPS address and end with `/`. `FRONTEND_URL` must not end with `/`. Until both `ADDON_` values are set, the add-on route answers 503.

## 3. Deploy the API

Google cannot call `localhost`, so the add-on needs the deployed API. Pushing to `main` deploys to Azure production automatically. Set the variables from step 2 first.

To test before that, run the API locally behind an HTTPS tunnel and set `API_URL` to the tunnel's address.

## 4. Install the add-on for testing

In `deployment.json`, replace `YOUR_API_DOMAIN` and `YOUR_FRONTEND_DOMAIN`, and make sure the logo URL opens an image. `onTriggerFunction` must be exactly `API_URL` followed by `api/addon/gmail/message`.

```
gcloud workspace-add-ons deployments create mailtracker --deployment-file=addon/deployment.json
gcloud workspace-add-ons deployments install mailtracker
```

After changing the file later, run:

```
gcloud workspace-add-ons deployments replace mailtracker --deployment-file=addon/deployment.json
```

## 5. Test it

1. Connect your Gmail account on the website and send a tracked email to another address.
2. Reply from that address.
3. In Gmail, open the reply and click the MailTracker icon in the right side panel. Allow access when asked.
4. The card should say "Reply recorded", and the website should show the reply.

The 4-hour reply check still runs at this stage, so it can save the reply first. The card then says "Tracked email" with the reply counted.

If something fails, check the server log:

- `Rejected add-on request`: `API_URL`, `onTriggerFunction` or `ADDON_SERVICE_ACCOUNT_EMAIL` does not match.
- `Rejected add-on user token`: `ADDON_OAUTH_CLIENT_ID` is wrong.
- `Add-on could not read the thread`: Google refused the whole thread, so only the open message was read. This is handled, but users must then open the reply itself.

## 6. Turn off full mailbox access

Do this only after the test works and the new frontend is live:

```
GMAIL_MAILBOX_ACCESS=false
```

After a restart:

- Connecting Gmail no longer asks for `gmail.readonly`.
- The 4-hour reply check stops, and the old reply-check and attachment routes answer 410.
- Accounts with the old access are marked `needsReconnect`. Their old permission stays active at Google until they remove MailTracker at https://myaccount.google.com/connections and connect again.
- Follow-ups use a Message-ID saved by the add-on. If there is none yet, the email is still sent, but it may not appear in the recipient's original thread.

To undo it, remove the variable, restart, and have users who connected in the meantime reconnect.

## 7. Publish

Remove `gmail.readonly` from the consent screen, submit the app for Google's OAuth verification, then publish the add-on in the Marketplace SDK. The public or private choice cannot be changed later.
