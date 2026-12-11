import { mkdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { postgres } from './storage-postgres.mjs';

const restUrl = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const restToken = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
const pending = 'pending';
const installed = 'install';

function sqlite() {
  process.umask(0o077);
  mkdirSync('data', { recursive: true });
  const db = new DatabaseSync('data/desk.sqlite');
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS install (id INTEGER PRIMARY KEY CHECK(id = 1), payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS states (digest TEXT PRIMARY KEY, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS bookings (fingerprint TEXT PRIMARY KEY, receipt TEXT);
    CREATE TABLE IF NOT EXISTS install_lock (id INTEGER PRIMARY KEY CHECK(id = 1), owner TEXT NOT NULL, expires INTEGER NOT NULL);
  `);
  return {
    getToken: () => db.prepare('SELECT payload FROM install WHERE id = 1').get()?.payload,
    setToken: payload => db.prepare('INSERT OR REPLACE INTO install VALUES (1, ?)').run(payload),
    createState(digest) {
      db.prepare('DELETE FROM states WHERE expires <= ?').run(Date.now());
      db.prepare('INSERT INTO states VALUES (?, ?)').run(digest, Date.now() + 600000);
    },
    consumeState: digest => Boolean(db.prepare('DELETE FROM states WHERE digest = ? AND expires > ?').run(digest, Date.now()).changes),
    getBooking(fingerprint) {
      const row = db.prepare('SELECT receipt FROM bookings WHERE fingerprint = ?').get(fingerprint);
      return row && (row.receipt ?? pending);
    },
    reserveBooking: fingerprint => Boolean(db.prepare('INSERT OR IGNORE INTO bookings VALUES (?, NULL)').run(fingerprint).changes),
    saveBooking: (fingerprint, receipt) => db.prepare('UPDATE bookings SET receipt = ? WHERE fingerprint = ?').run(receipt, fingerprint),
    releaseBooking: fingerprint => db.prepare('DELETE FROM bookings WHERE fingerprint = ?').run(fingerprint),
    lockInstall(owner) {
      db.prepare('DELETE FROM install_lock WHERE expires <= ?').run(Date.now());
      return Boolean(db.prepare('INSERT OR IGNORE INTO install_lock VALUES (1, ?, ?)').run(owner, Date.now() + 75000).changes);
    },
    unlockInstall: owner => db.prepare('DELETE FROM install_lock WHERE owner = ?').run(owner),
  };
}

function redis(locationId) {
  const prefix = 'agency-booking-desk:' + locationId + ':';
  const key = value => prefix + value;
  async function command(...args) {
    const response = await fetch(restUrl, {
      method: 'POST', signal: AbortSignal.timeout(5000), redirect: 'error',
      headers: { Authorization: 'Bearer ' + restToken, 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    });
    if (!response.ok) throw new Error('Temporary Redis storage failure.');
    const result = await response.json();
    if (result.error) throw new Error('Redis could not execute the storage operation.');
    return result.result;
  }
  return {
    getToken: () => command('GET', key(installed)),
    setToken: payload => command('SET', key(installed), payload),
    createState: digest => command('SET', key('state:' + digest), '1', 'EX', 600),
    consumeState: async digest => await command('GETDEL', key('state:' + digest)) === '1',
    getBooking: fingerprint => command('GET', key('booking:' + fingerprint)),
    reserveBooking: async fingerprint => await command('SET', key('booking:' + fingerprint), pending, 'NX') === 'OK',
    saveBooking: (fingerprint, receipt) => command('SET', key('booking:' + fingerprint), receipt),
    releaseBooking: fingerprint => command('DEL', key('booking:' + fingerprint)),
    lockInstall: async owner => await command('SET', key('install-lock'), owner, 'NX', 'EX', 75) === 'OK',
    unlockInstall: owner => command('EVAL',
      "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0",
      1, key('install-lock'), owner),
  };
}

export function createStorage(locationId) {
  if (restUrl && restToken) {
    if (!restUrl.startsWith('https://')) throw new Error('Redis REST URL must use HTTPS.');
    return redis(locationId);
  }
  const databaseUrl = process.env.BOOKING_DATABASE_URL || process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (databaseUrl) return postgres(locationId, databaseUrl);
  return process.env.VERCEL ? null : sqlite();
}
