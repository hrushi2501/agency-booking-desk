# Agency Booking Desk

A private HighLevel Marketplace demo for one sandbox location. The connection check is available at `/probe`; the booking desk is at `/`.

## Run locally

Requires Node.js 22.13+ with SQLite support. There are no npm dependencies.

```sh
cp .env.example .env
npm run check
npm start
```

## Live setup

1. Run a single Node instance behind a stable HTTPS origin, with a persistent writable `data/` directory. For a Mac-hosted demo, point an HTTPS tunnel to port 3000 and keep the process running. For a remote Node host, set `BIND_HOST=0.0.0.0` when required by its proxy. Set `ORIGIN` to the externally visible origin. Generate `TOKEN_KEY` with `openssl rand -base64 32`. Keep the key, OAuth client secret, and data directory private.
2. In Firebase project `temp-a631f`, register a web app, enable Google in Authentication and add the HTTPS hostname to Authorized Domains. Copy its public web config as one-line JSON into `FIREBASE_CONFIG` and set `OPERATOR_EMAIL` to the allowed Google account. Keep Firebase's configured authDomain and validate the popup from the actual HighLevel iframe.
3. In Marketplace **Advanced Settings → App Auth**, register the exact `https://YOUR-HOST/oauth/callback` redirect. Configure these scopes: `contacts.readonly`, `contacts.write`, `calendars.readonly`, `calendars/events.write`. Set the client ID and secret locally. Set `HIGHLEVEL_INSTALL_URL` to the OAuth chooser URL from App Auth, with its client, scope and redirect parameters preserved. If using the draft version's Test Link, open its install flow and use the resulting chooser URL with its version parameters preserved. Confirm the app stays private and install only in `fFLUTA2P3fkv6gTSri2a`.
4. Point the Custom Page at `https://YOUR-HOST/probe` for the first proof. In a top-level tab at that URL, choose your Google account and press **Start sandbox install**. The app binds a single-use state to the browser, exchanges the authorization code, validates the location and scopes, and tests the token by listing calendars. A successful callback returns to a clean URL and shows a connection confirmation.
5. Switch into **Agency Booking Desk Demo** in HighLevel and open the Custom Page. Click **Continue with Google**, select the same allowed account, and verify the embedded page shows the verified identity. This is a separate proof from signing in at the top-level URL. If Chrome blocks the iframe's popup or storage, use the displayed error to diagnose the actual iframe behavior before switching the Custom Page URL.
6. In the demo sub-account, create one active native calendar with a host and a known open period. Point the Custom Page at `https://YOUR-HOST/`. Search for a clearly synthetic contact, create it if absent, select a free slot and book. Use the receipt links to show the contact and calendar in HighLevel. The appointment request keeps HighLevel's slot checks enabled and sets `toNotify: false`.

## What to show in the demo

- Open the Custom Page from the sandbox location and choose a Google account.
- Open **Integration status** to show the verified Google identity and location-scoped OAuth install. The check lists calendars without exposing tokens.
- Find or create a contact, book a slot, and show both native records. Use the appointment ID in the receipt if the Calendars screen needs filtering.

The browser uses Firebase sign-in and the server verifies the signed Firebase ID token, provider and allowed email. Booking requests use the server's fixed HighLevel location. The encrypted OAuth credentials and booking receipts persist locally. Refresh is serialized within the server instance. A request with an uncertain booking result requires checking native Calendars before retrying.
