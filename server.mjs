import { randomBytes, createHash, createCipheriv, createDecipheriv, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createStorage } from './storage.mjs';

const env = process.env;
const origin = new URL(env.ORIGIN || (env.VERCEL_PROJECT_PRODUCTION_URL
  ? 'https://' + env.VERCEL_PROJECT_PRODUCTION_URL : 'http://localhost:3000')).origin;
const secure = origin.startsWith('https:');
const callback = origin + '/oauth/callback';
const locationId = env.LOCATION_ID || 'fFLUTA2P3fkv6gTSri2a';
const installType = env.HIGHLEVEL_INSTALL_TYPE || 'Company';
if (!['Company', 'Location'].includes(installType)) throw new Error('Invalid HighLevel install type.');
const timezone = env.BOOKING_TIMEZONE || 'Asia/Kolkata';
const firebase = JSON.parse(env.FIREBASE_CONFIG || '{}');
const operatorEmail = env.OPERATOR_EMAIL?.trim().toLowerCase();
const key = Buffer.from(env.TOKEN_KEY || '', 'base64');
const storage = createStorage(locationId);
const configured = Boolean(storage && env.HIGHLEVEL_INSTALL_URL && env.HIGHLEVEL_CLIENT_ID &&
  env.HIGHLEVEL_CLIENT_SECRET && key.length === 32);
const scopes = ['contacts.readonly', 'contacts.write', 'calendars.readonly', 'calendars/events.write'];
const upstream = 'https://services.leadconnectorhq.com';
new Intl.DateTimeFormat('en', { timeZone: timezone });
const assets = new Map([
  ['/', ['text/html', 'index.html']], ['/probe', ['text/html', 'index.html']],
  ['/app.js', ['text/javascript', 'app.js']], ['/style.css', ['text/css', 'style.css']],
].map(([path, [type, file]]) => [path, [type, readFileSync(new URL('./public/' + file, import.meta.url))]]));

class Failure extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const fail = (status, message) => { throw new Failure(status, message); };
const hash = value => createHash('sha256').update(value).digest('hex');
const nonce = () => randomBytes(32).toString('base64url');

async function storeToken(token) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(token)), cipher.final()]);
  const payload = Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
  await storage.setToken(payload);
}

async function readToken() {
  const stored = await storage?.getToken();
  if (!stored) return null;
  const bytes = Buffer.from(stored, 'base64');
  const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  cipher.setAuthTag(bytes.subarray(12, 28));
  const record = JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]));
  return record.access_token ? { location: record } : record;
}

async function exchange(userType, fields) {
  const response = await fetch(upstream + '/oauth/token', {
    method: 'POST', signal: AbortSignal.timeout(10000),
    headers: { Accept: 'application/json' },
    body: new URLSearchParams({
      client_id: env.HIGHLEVEL_CLIENT_ID, client_secret: env.HIGHLEVEL_CLIENT_SECRET,
      user_type: userType, redirect_uri: callback, ...fields,
    }),
  });
  if (!response.ok) fail(502, 'HighLevel rejected the token exchange (' + response.status + ').');
  const token = await response.json();
  if (token.userType !== userType) fail(403, 'HighLevel returned a different OAuth token type.');
  if (!token.refresh_token) fail(502, 'HighLevel did not provide a refresh token.');
  if (userType === 'Company') {
    if (!token.companyId || !token.scope?.split(/\s+/).includes('oauth.write'))
      fail(403, 'The agency install must grant oauth.write.');
    return validToken(token);
  }
  return validLocationToken(token);
}

function validToken(token) {
  if (!token.access_token || !(Number(token.expires_in) > 0))
    fail(502, 'HighLevel returned incomplete token data.');
  return { ...token, expiresAt: Date.now() + Number(token.expires_in) * 1000 };
}

function validLocationToken(token) {
  if (token.locationId !== locationId) fail(403, 'HighLevel returned a token for a different location.');
  if (!scopes.every(scope => token.scope?.split(/\s+/).includes(scope)))
    fail(403, 'The install is missing one or more required scopes.');
  return validToken(token);
}

async function locationToken(company) {
  const response = await fetch(upstream + '/oauth/locationToken', {
    method: 'POST', signal: AbortSignal.timeout(10000),
    headers: { Authorization: 'Bearer ' + company.access_token, Version: '2021-07-28', Accept: 'application/json' },
    body: new URLSearchParams({ companyId: company.companyId, locationId }),
  });
  if (!response.ok) fail(502, 'HighLevel could not create a token for the sandbox location (' + response.status + ').');
  return validLocationToken(await response.json());
}

async function withInstallLock(action) {
  const owner = nonce();
  if (!await storage.lockInstall(owner)) fail(503, 'The HighLevel connection is updating. Try again shortly.');
  try { return await action(); }
  finally {
    try { await storage.unlockInstall(owner); }
    catch { console.warn('HighLevel installation lock release failed. The lock will expire.'); }
  }
}

let refreshing;
async function accessToken() {
  if (!storage) fail(503, 'Configure persistent storage for the HighLevel connection.');
  const token = await readToken();
  if (!token) fail(409, 'Install the Marketplace app in the sandbox first.');
  if (token.location.expiresAt > Date.now() + 60000) return token.location.access_token;
  refreshing ??= withInstallLock(async () => {
    const latest = await readToken();
    if (latest.location.expiresAt > Date.now() + 60000) return latest.location.access_token;
    if (latest.company) {
      if (latest.company.expiresAt <= Date.now() + 60000) {
        latest.company = await exchange('Company', { grant_type: 'refresh_token', refresh_token: latest.company.refresh_token });
        await storeToken(latest);
      }
      latest.location = await locationToken(latest.company);
    } else {
      latest.location = await exchange('Location', { grant_type: 'refresh_token', refresh_token: latest.location.refresh_token });
    }
    await storeToken(latest);
    return latest.location.access_token;
  }).finally(() => { refreshing = undefined; });
  return refreshing;
}

async function ghl(path, { query, body, token, version = 'v3' } = {}) {
  const url = new URL(path, upstream);
  if (query) url.search = new URLSearchParams(query);
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(12000),
    headers: { Authorization: 'Bearer ' + (token || await accessToken()),
      Version: version, Accept: 'application/json', 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  if (!response.ok) {
    const status = response.status;
    if (status === 429) fail(429, 'HighLevel is rate limiting requests. Try again shortly.');
    if (status === 401 || status === 403) fail(502, 'HighLevel denied the API call. Check installation and scopes.');
    if (body && [400, 409, 422].includes(status))
      fail(409, 'HighLevel rejected the request. Refresh availability or check the contact details.');
    fail(status === 404 ? 404 : 502, 'HighLevel returned HTTP ' + status + '.');
  }
  return response.json();
}

let certificates = {};
let certExpiry = 0;
async function authorize(req) {
  if (!firebase.projectId || !operatorEmail) fail(503, 'Configure Firebase and the demo operator email.');
  const raw = req.headers.authorization?.match(/^Bearer ([\w.-]+)$/)?.[1] || '';
  const parts = raw.split('.');
  if (parts.length !== 3 || raw.length > 8192) fail(401, 'Choose your Google account first.');
  let header, claims;
  try {
    [header, claims] = parts.slice(0, 2).map(part => JSON.parse(Buffer.from(part, 'base64url')));
  } catch { fail(401, 'Invalid Firebase ID token.'); }
  if (header?.alg !== 'RS256' || typeof header.kid !== 'string' || !claims)
    fail(401, 'Invalid Firebase ID token.');
  if (Date.now() >= certExpiry) {
    const response = await fetch('https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com',
      { signal: AbortSignal.timeout(8000) });
    if (!response.ok) fail(503, 'Google token verification is temporarily unavailable.');
    certificates = await response.json();
    certExpiry = Date.now() + 1000 * Number(response.headers.get('cache-control')?.match(/max-age=(\d+)/)?.[1] || 60);
  }
  const certificate = Object.hasOwn(certificates, header.kid) && certificates[header.kid];
  const now = Math.floor(Date.now() / 1000);
  if (!certificate || !verify('RSA-SHA256', Buffer.from(parts.slice(0, 2).join('.')),
    certificate, Buffer.from(parts[2], 'base64url')) ||
    claims.aud !== firebase.projectId || claims.iss !== 'https://securetoken.google.com/' + firebase.projectId ||
    typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 128 ||
    !Number.isFinite(claims.auth_time) || claims.auth_time > now || !Number.isFinite(claims.exp) || claims.exp <= now ||
    !Number.isFinite(claims.iat) || claims.iat > now)
    fail(401, 'Google session expired or could not be verified.');
  if (claims.email_verified !== true || claims.firebase?.sign_in_provider !== 'google.com' ||
    typeof claims.email !== 'string' || claims.email.toLowerCase() !== operatorEmail)
    fail(403, 'This Google account has no access to the sandbox desk.');
  return { email: claims.email };
}

function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

async function body(req) {
  if (req.headers['content-type'] !== 'application/json') fail(415, 'Expected JSON.');
  let data = req.body;
  if (data === undefined) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 8192) fail(413, 'Request too large.');
      chunks.push(chunk);
    }
    data = Buffer.concat(chunks);
  }
  const encoded = typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data);
  if (Buffer.byteLength(encoded) > 8192) fail(413, 'Request too large.');
  try {
    const parsed = JSON.parse(encoded);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {}
  fail(400, 'Invalid JSON.');
}

function identifier(value) {
  if (typeof value !== 'string' || !/^[\w-]{1,80}$/.test(value)) fail(400, 'Invalid HighLevel record ID.');
  return value;
}

function contactInput(value) {
  if (typeof value !== 'string') fail(400, 'Enter an email or international phone number.');
  const query = value.trim().toLowerCase();
  if (query.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(query)) return { email: query };
  const phone = query.replace(/[\s()-]/g, '');
  if (/^\+[1-9]\d{7,14}$/.test(phone)) return { phone };
  fail(400, 'Enter an email or a phone number with its country code.');
}

async function findContact(identity) {
  const result = await ghl('/contacts/search', { body: {
    locationId, page: 1, pageLimit: 20,
    filters: Object.entries(identity).map(([field, value]) => ({ field, operator: 'eq', value })),
  } });
  return result.contacts || [];
}

function calendars(token) {
  return ghl('/calendars/', { token, query: { locationId } });
}

async function slots(calendarId, from, to) {
  const availability = await ghl('/calendars/' + calendarId + '/free-slots',
    { query: { startDate: from, endDate: to, timezone } });
  return [...new Set(Object.values(availability).flatMap(day => Array.isArray(day?.slots) ? day.slots : []))]
    .filter(slot => Date.parse(slot) > Date.now()).sort((a, b) => Date.parse(a) - Date.parse(b));
}

async function book(data) {
  const calendarId = identifier(data.calendarId);
  const contactId = identifier(data.contactId);
  const start = typeof data.start === 'string' ? Date.parse(data.start) : NaN;
  if (!Number.isFinite(start) || start > Date.now() + 8 * 86400000) fail(400, 'Choose an available start time.');
  const fingerprint = hash(JSON.stringify([calendarId, contactId, start]));
  if (!storage) fail(503, 'Configure persistent storage for the booking desk.');
  const existing = await storage.getBooking(fingerprint);
  if (existing === 'pending') fail(409, 'This booking is pending or its result is uncertain. Check HighLevel Calendars before retrying.');
  if (existing) return JSON.parse(existing);
  if (start <= Date.now()) fail(400, 'Choose a future start time.');
  if (!await storage.reserveBooking(fingerprint)) fail(409, 'This booking is already being processed.');
  let submitted = false;
  try {
    const matching = (await slots(calendarId, start, start + 86400000)).find(slot => Date.parse(slot) === start);
    if (!matching) fail(409, 'That time is no longer available. Refresh the slots.');
    submitted = true;
    const result = await ghl('/calendars/events/appointments', { body: {
      calendarId, contactId, locationId, startTime: matching, title: 'Agency Booking Desk · Consultation',
      toNotify: false, ignoreFreeSlotValidation: false,
    } });
    const appointmentId = result.id || result.event?.id;
    if (!appointmentId) fail(502, 'HighLevel accepted the request without a booking ID. Check Calendars.');
    const receipt = { appointmentId, contactId, start: matching, locationId };
    await storage.saveBooking(fingerprint, JSON.stringify(receipt));
    return receipt;
  } catch (error) {
    if (!submitted || error.status === 409 || error.status === 429)
      await storage.releaseBooking(fingerprint);
    throw error;
  }
}

function finishInstall(res, result) {
  res.writeHead(303, { Location: '/probe?install=' + result,
    'Set-Cookie': 'desk_install=; Path=/oauth/callback; Max-Age=0; HttpOnly; SameSite=Lax' + (secure ? '; Secure' : '') });
  res.end();
}

async function route(req, res) {
  const url = new URL(req.url, origin);
  const path = url.pathname === '/api/desk' ? url.searchParams.get('__desk_route') || '/' : url.pathname;
  const method = req.method;
  if (method === 'GET' && assets.has(path)) {
    const [type, bytes] = assets.get(path);
    res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' });
    return res.end(bytes);
  }
  if (method === 'GET' && path === '/api/config')
    return json(res, 200, { firebase, timezone });
  if (method === 'GET' && path === '/oauth/callback') {
    const state = url.searchParams.get('state');
    const cookie = req.headers.cookie?.match(/(?:^|;\s*)desk_install=([\w-]+)/)?.[1];
    if (!state || state !== cookie ||
        !await storage?.consumeState(hash(state)))
      return finishInstall(res, 'state');
    if (url.searchParams.has('error')) return finishInstall(res, 'denied');
    const code = url.searchParams.get('code');
    if (!code || code.length > 2048) return finishInstall(res, 'code');
    try {
      await withInstallLock(async () => {
        const token = await exchange(installType, { grant_type: 'authorization_code', code });
        const record = installType === 'Company'
          ? { company: token, location: await locationToken(token) }
          : { location: token };
        await calendars(record.location.access_token);
        await storeToken(record);
      });
      return finishInstall(res, 'connected');
    } catch (error) {
      console.warn('HighLevel install failed:', error instanceof Failure ? error.message : error.name);
      return finishInstall(res, error.status === 403 ? 'scope' : 'exchange');
    }
  }
  if (!path.startsWith('/api/')) fail(404, 'Page unavailable.');
  if (method === 'POST' && req.headers.origin !== origin) fail(403, 'Unexpected request origin.');
  const user = await authorize(req);
  if (method === 'GET' && path === '/api/status') {
    const installed = Boolean(await storage?.getToken());
    return json(res, 200, { user, locationId, installed, configured, callback });
  }
  if (method === 'POST' && path === '/api/install') {
    if (!configured) fail(503, 'HighLevel install settings are incomplete.');
    const install = new URL(env.HIGHLEVEL_INSTALL_URL);
    if (!['https://marketplace.gohighlevel.com', 'https://marketplace.leadconnectorhq.com'].includes(install.origin) ||
      !/^\/(?:v2\/)?oauth\/chooselocation\/?$/.test(install.pathname))
      fail(503, 'Use the Marketplace OAuth chooser URL from App Auth.');
    const state = nonce();
    await storage.createState(hash(state));
    install.searchParams.set('state', state);
    res.setHeader('Set-Cookie', 'desk_install=' + state + '; Path=/oauth/callback; Max-Age=600; HttpOnly; SameSite=Lax' +
      (secure ? '; Secure' : ''));
    return json(res, 200, { url: install.href });
  }
  if (method === 'GET' && path === '/api/calendars') return json(res, 200, await calendars());
  if (method === 'GET' && path === '/api/contacts')
    return json(res, 200, { contacts: await findContact(contactInput(url.searchParams.get('q'))) });
  if (method === 'POST' && path === '/api/contacts') {
    const data = await body(req);
    const identity = contactInput(data.query);
    const firstName = typeof data.firstName === 'string' && data.firstName.trim();
    if (!firstName || firstName.length > 80) fail(400, 'Enter a first name of up to 80 characters.');
    const found = await findContact(identity);
    if (found.length === 1) return json(res, 200, { contact: found[0], existing: true });
    if (found.length > 1) fail(409, 'Multiple contacts match. Search and select the right record.');
    const result = await ghl('/contacts/', { body: { locationId, firstName, ...identity } });
    if (!result.contact?.id) fail(502, 'HighLevel did not return a contact ID. Search before retrying.');
    return json(res, 201, { contact: result.contact, existing: false });
  }
  if (method === 'GET' && path === '/api/slots') {
    const now = Date.now();
    return json(res, 200, { slots: await slots(identifier(url.searchParams.get('calendarId')), now, now + 7 * 86400000) });
  }
  if (method === 'POST' && path === '/api/bookings') return json(res, 201, await book(await body(req)));
  fail(404, 'Endpoint unavailable.');
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy',
    "frame-ancestors 'self' https://app.gohighlevel.com https://app.leadconnectorhq.com https://marketplace.gohighlevel.com; object-src 'none'; base-uri 'none'");
  try { await route(req, res); }
  catch (error) {
    if (!(error instanceof Failure)) console.error('Request failed:', error.name);
    if (!res.headersSent) json(res, error.status || 502, { error: error.status ? error.message : 'The request could not be completed. Check the connection and try again.' });
    else res.end();
  }
}
