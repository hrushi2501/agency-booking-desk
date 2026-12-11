import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';

if (process.env.DESK_SMOKE_CHILD === '1') {
  const { publicKey, start } = JSON.parse(process.env.DESK_FIXTURE);
  let created = false;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input);
    const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
    if (url.hostname === 'www.googleapis.com') return reply({ test: publicKey });
    if (url.hostname !== 'services.leadconnectorhq.com') return realFetch(input, options);
    const path = url.pathname;
    if (path === '/oauth/token') {
      assert.equal(options.body.get('code'), 'test-code');
      return reply({
        access_token: 'test-access', refresh_token: 'test-refresh', expires_in: 86400,
        userType: 'Location', locationId: 'fixture',
        scope: 'contacts.readonly contacts.write calendars.readonly calendars/events.write',
      });
    }
    assert.equal(options.headers.Authorization, 'Bearer test-access');
    if (path === '/calendars/') return reply({ calendars: [{ id: 'calendar', name: 'Consultations' }] });
    if (path === '/contacts/search')
      return reply({ contacts: created ? [{ id: 'contact', firstName: 'Demo' }] : [] });
    if (path === '/contacts/') { created = true; return reply({ contact: { id: 'contact', firstName: 'Demo' } }, 201); }
    if (path === '/calendars/calendar/free-slots') return reply({ [start.slice(0, 10)]: { slots: [start] } });
    if (path === '/calendars/events/appointments') {
      assert.equal(JSON.parse(options.body).ignoreFreeSlotValidation, false);
      return reply({ id: 'appointment' }, 201);
    }
    throw new Error('Unexpected provider request');
  };
  await import('./local.mjs');
} else {
  const portProbe = createServer();
  await new Promise(resolve => portProbe.listen(0, '127.0.0.1', resolve));
  const port = portProbe.address().port;
  await new Promise(resolve => portProbe.close(resolve));
  const origin = 'http://127.0.0.1:' + port;
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const start = new Date(Date.now() + 3600000).toISOString();
  const temp = mkdtempSync(join(tmpdir(), 'booking-desk-'));
  const child = spawn(process.execPath, [new URL(import.meta.url).pathname], {
    cwd: temp, stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, DESK_SMOKE_CHILD: '1', PORT: String(port), ORIGIN: origin,
      DESK_FIXTURE: JSON.stringify({ publicKey: publicKey.export({ type: 'spki', format: 'pem' }), start }),
      BIND_HOST: '127.0.0.1', LOCATION_ID: 'fixture', OPERATOR_EMAIL: 'demo@example.com',
      FIREBASE_CONFIG: '{"projectId":"fixture"}', TOKEN_KEY: randomBytes(32).toString('base64'),
      HIGHLEVEL_CLIENT_ID: 'test', HIGHLEVEL_CLIENT_SECRET: 'test',
      HIGHLEVEL_INSTALL_URL: 'https://marketplace.gohighlevel.com/oauth/chooselocation',
    },
  });
  try {
    await new Promise((resolve, reject) => {
      child.stdout.once('data', resolve);
      child.once('exit', code => reject(new Error('Server exited: ' + code)));
    });
    const now = Math.floor(Date.now() / 1000);
    const encode = data => Buffer.from(JSON.stringify(data)).toString('base64url');
    const unsigned = encode({ alg: 'RS256', kid: 'test' }) + '.' + encode({
      sub: 'uid', iat: now, auth_time: now, exp: now + 3600,
      aud: 'fixture', iss: 'https://securetoken.google.com/fixture',
      email: 'demo@example.com', email_verified: true, firebase: { sign_in_provider: 'google.com' },
    });
    const token = unsigned + '.' + sign('RSA-SHA256', Buffer.from(unsigned), privateKey).toString('base64url');
    const api = (path, payload) => fetch(origin + '/api/' + path, {
      method: payload ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + token, Origin: origin, 'Content-Type': 'application/json' },
      body: payload && JSON.stringify(payload),
    });
    assert.equal((await fetch(origin + '/probe')).status, 200);
    assert.equal((await fetch(origin + '/api/status')).status, 401);
    assert.equal((await api('status').then(r => r.json())).installed, false);
    const launched = await api('install', {});
    const state = new URL((await launched.json()).url).searchParams.get('state');
    const cookie = launched.headers.get('set-cookie').split(';')[0];
    const complete = callbackState => fetch(origin + '/oauth/callback?code=test-code&state=' + callbackState,
      { redirect: 'manual', headers: { Cookie: cookie } });
    assert.equal((await complete('invalid')).headers.get('location'), '/probe?install=state');
    assert.equal((await complete(state)).headers.get('location'), '/probe?install=connected');
    assert.equal((await complete(state)).headers.get('location'), '/probe?install=state');
    assert.equal((await api('status').then(r => r.json())).installed, true);
    assert.equal((await api('calendars').then(r => r.json())).calendars[0].id, 'calendar');
    assert.deepEqual((await api('contacts?q=demo%40example.com').then(r => r.json())).contacts, []);
    assert.equal((await api('contacts', { query: 'demo@example.com', firstName: 'Demo' })).status, 201);
    assert.equal((await api('contacts?q=demo%40example.com').then(r => r.json())).contacts[0].id, 'contact');
    assert.deepEqual((await api('slots?calendarId=calendar').then(r => r.json())).slots, [start]);
    const payload = { calendarId: 'calendar', contactId: 'contact', start };
    const receipt = await api('bookings', payload).then(r => r.json());
    assert.equal(receipt.appointmentId, 'appointment');
    assert.deepEqual(await api('bookings', payload).then(r => r.json()), receipt);
    console.log('Passed: authenticated access, OAuth state rejection and replay prevention, location install, contacts, slots, booking and retry.');
  } finally {
    child.kill();
    await new Promise(resolve => child.once('close', resolve));
    rmSync(temp, { recursive: true, force: true });
  }
}
