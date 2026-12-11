import pg from 'pg';

export function postgres(locationId, connectionString) {
  const url = new URL(connectionString);
  const sslMode = url.searchParams.get('sslmode');
  const secure = Boolean(process.env.VERCEL) || (sslMode !== null && sslMode !== 'disable');
  for (const option of ['sslmode', 'sslcert', 'sslkey', 'sslrootcert']) url.searchParams.delete(option);

  const pool = new pg.Pool({
    connectionString: url.href,
    ssl: secure ? { rejectUnauthorized: true } : false,
    max: 3,
    connectionTimeoutMillis: 8000,
    idleTimeoutMillis: 10000,
    query_timeout: 8000,
  });
  pool.on('error', () => console.warn('An idle booking storage connection closed.'));

  const prefix = 'agency-booking-desk:' + locationId + ':';
  const key = value => prefix + value;
  let initialized;

  async function initialize() {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT pg_advisory_xact_lock(hashtext('agency_booking_desk_v1'))");
      await client.query(`
        CREATE TABLE IF NOT EXISTS agency_booking_desk_v1 (
          key text PRIMARY KEY,
          value text NOT NULL,
          expires_at timestamptz
        )
      `);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async function query(sql, params) {
    initialized ??= initialize().catch(error => { initialized = undefined; throw error; });
    await initialized;
    return pool.query(sql, params);
  }

  async function get(name) {
    const { rows } = await query(
      'SELECT value FROM agency_booking_desk_v1 WHERE key = $1 AND (expires_at IS NULL OR expires_at > now())',
      [key(name)],
    );
    return rows[0]?.value;
  }

  async function set(name, value) {
    await query(
      'INSERT INTO agency_booking_desk_v1 (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, expires_at = NULL',
      [key(name), value],
    );
  }

  return {
    getToken: () => get('install'),
    setToken: payload => set('install', payload),
    async createState(digest) {
      await query('DELETE FROM agency_booking_desk_v1 WHERE expires_at <= now()', []);
      await query(
        "INSERT INTO agency_booking_desk_v1 VALUES ($1, '1', now() + interval '10 minutes')",
        [key('state:' + digest)],
      );
    },
    async consumeState(digest) {
      const { rowCount } = await query(
        'DELETE FROM agency_booking_desk_v1 WHERE key = $1 AND expires_at > now()',
        [key('state:' + digest)],
      );
      return rowCount === 1;
    },
    getBooking: fingerprint => get('booking:' + fingerprint),
    async reserveBooking(fingerprint) {
      const { rowCount } = await query(
        "INSERT INTO agency_booking_desk_v1 (key, value) VALUES ($1, 'pending') ON CONFLICT DO NOTHING",
        [key('booking:' + fingerprint)],
      );
      return rowCount === 1;
    },
    saveBooking: (fingerprint, receipt) => set('booking:' + fingerprint, receipt),
    releaseBooking: fingerprint => query('DELETE FROM agency_booking_desk_v1 WHERE key = $1', [key('booking:' + fingerprint)]),
    async lockInstall(owner) {
      const { rowCount } = await query(`
        INSERT INTO agency_booking_desk_v1 VALUES ($1, $2, now() + interval '75 seconds')
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at
        WHERE agency_booking_desk_v1.expires_at <= now()
      `, [key('install-lock'), owner]);
      return rowCount === 1;
    },
    unlockInstall: owner => query(
      'DELETE FROM agency_booking_desk_v1 WHERE key = $1 AND value = $2',
      [key('install-lock'), owner],
    ),
  };
}
