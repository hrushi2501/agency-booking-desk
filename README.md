# Agency Booking Desk

A private HighLevel Marketplace demo for one sandbox location. The connection check is available at `/probe`; the booking desk is at `/`.

[Why the booking desk starts with a single location](https://www.hrushi.tech/projects/agency-booking-desk/)

## Run locally

Use Node.js 24 LTS with SQLite support.

```sh
cp .env.example .env
npm ci
npm run check
npm start
```

## Deploy to Vercel

Import the private GitHub repository with the Other framework preset and Node.js 24. Use the stable production HTTPS URL for both the Custom Page and OAuth callback. The backend defaults to `VERCEL_PROJECT_PRODUCTION_URL`; set `ORIGIN` if using a different production domain. The production URL must accept requests from HighLevel without a Vercel sign-in challenge. The desk itself checks Firebase identity before allowing API access.

Connect a free Upstash Redis database to the Production environment. The integration injects the REST URL and token. Both `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` and `KV_REST_API_URL` / `KV_REST_API_TOKEN` are supported. Use a database dedicated to this demo. A free Neon Postgres project linked to the Production environment also works through `DATABASE_URL` or `POSTGRES_URL`; the app creates its own table over a TLS-verified connection. Use a database dedicated to the demo. Deployment without persistent storage can display the probe; OAuth installation and booking require storage.

Configure the remaining Production values, then redeploy.

| Variable | Value |
| --- | --- |
| `ORIGIN` | Stable HTTPS origin if it differs from Vercel’s production domain |
| `FIREBASE_CONFIG` | One-line Firebase web app config JSON |
| `OPERATOR_EMAIL` | Google account allowed to use the demo |
| `LOCATION_ID` | `fFLUTA2P3fkv6gTSri2a` |
| `BOOKING_TIMEZONE` | Time zone shown in the desk, such as `Asia/Kolkata` |
| `HIGHLEVEL_INSTALL_TYPE` | `Company` for the Agency-only installation setting |
| `HIGHLEVEL_CLIENT_ID` | Private Marketplace app OAuth client ID |
| `HIGHLEVEL_CLIENT_SECRET` | Private Marketplace app OAuth client secret |
| `HIGHLEVEL_INSTALL_URL` | Marketplace OAuth chooser URL from App Auth |
| `TOKEN_KEY` | Stable encrypted-at-rest token key generated with `openssl rand -base64 32` |

For a local HTTPS tunnel, point the tunnel to port 3000, set `ORIGIN` to its HTTPS URL, and keep the Node process and writable `data/` directory available. Generate the same `TOKEN_KEY` locally and keep the key, credentials and data directory private.

## Connect the live Marketplace app

1. Deploy the backend and verify `/probe` loads over the production HTTPS URL.
2. In Firebase project `temp-a631f`, register a web app, enable Google in Authentication and add the HTTPS hostname to Authorized Domains. Copy its public web config as one-line JSON into `FIREBASE_CONFIG` and set `OPERATOR_EMAIL` to the allowed Google account. Keep Firebase's configured authDomain and validate the popup from the actual HighLevel iframe.
3. In Marketplace **Advanced Settings → App Auth**, register the exact `https://YOUR-HOST/oauth/callback` redirect. Configure these scopes: `oauth.write`, `contacts.readonly`, `contacts.write`, `calendars.readonly`, `calendars/events.write`. Set the client ID and secret locally. Set `HIGHLEVEL_INSTALL_URL` to the OAuth chooser URL from App Auth, with its client, scope and redirect parameters preserved. If using the draft version's Test Link, open its install flow and use the resulting chooser URL with its version parameters preserved. Confirm the app stays private and install only in `fFLUTA2P3fkv6gTSri2a`.
4. Point the Custom Page at `https://YOUR-HOST/probe` for the first proof. In a top-level tab at that URL, choose your Google account and press **Start sandbox install**. The app binds a single-use state to the browser, exchanges the authorization code for the agency grant, derives a token for the fixed sandbox location, validates the location and scopes, and tests the token by listing calendars. A successful callback returns to a clean URL and shows a connection confirmation.
5. Switch into **Agency Booking Desk Demo** in HighLevel and open the Custom Page. Click **Continue with Google**, select the same allowed account, and verify the embedded page shows the verified identity. This is a separate proof from signing in at the top-level URL. If Chrome blocks the iframe's popup or storage, use the displayed error to diagnose the actual iframe behavior before switching the Custom Page URL.
6. In the demo sub-account, create one active native calendar with a host and a known open period. Point the Custom Page at `https://YOUR-HOST/`. Search for a clearly synthetic contact, create it if absent, select a free slot and book. Use the receipt links to show the contact and calendar in HighLevel. The appointment request keeps HighLevel's slot checks enabled and sets `toNotify: false`.

## What to show in the demo

- Open the Custom Page from the sandbox location and choose a Google account.
- Open **Integration status** to show the verified Google identity and location-scoped OAuth install. The check lists calendars without exposing tokens.
- Find or create a contact, book a slot, and show both native records. Use the appointment ID in the receipt if the Calendars screen needs filtering.

The browser uses Firebase sign-in and the server verifies the signed Firebase ID token, provider and allowed email. Booking requests use the server's fixed HighLevel location. Encrypted OAuth credentials and booking receipts persist in SQLite locally or in Upstash Redis or Postgres on Vercel. An installation lock serializes token exchange and refresh across concurrent instances. A request with an uncertain booking result requires checking native Calendars before retrying.
