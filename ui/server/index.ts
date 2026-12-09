import { Hono } from 'hono';
import type { Context } from 'hono';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Entry } from '@napi-rs/keyring';
import pg from 'pg';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const PROFILES_FILE = join(root, 'profiles.json');
const SERVICE = 'zoom-api-toolbox';
const PORT = Number(process.env.PORT) || 5178;
const DEV = process.argv.includes('--dev');
const VITE_PORT = 5173;

const SCHEMA_RE = /^[a-z_][a-z0-9_]*$/;
const NAME_RE = /^[A-Za-z0-9_-]{1,40}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Profile {
  name: string;
  label: string;
  schema: string;
}

// ---------- profiles ----------
function readProfiles(): Profile[] {
  if (!existsSync(PROFILES_FILE)) return [];
  try {
    const data = JSON.parse(readFileSync(PROFILES_FILE, 'utf8'));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}
function writeProfiles(list: Profile[]) {
  writeFileSync(PROFILES_FILE, JSON.stringify(list, null, 2) + '\n', 'utf8');
}
function getSecret(name: string): string | null {
  try {
    return new Entry(SERVICE, name).getPassword() ?? null;
  } catch {
    return null;
  }
}

// ---------- pools ----------
const pools = new Map<string, pg.Pool>();
function dropPool(name: string) {
  const p = pools.get(name);
  if (p) {
    pools.delete(name);
    p.end().catch(() => {});
  }
}
function getPool(name: string): pg.Pool {
  const existing = pools.get(name);
  if (existing) return existing;
  const url = getSecret(name);
  if (!url) throw new HttpError(400, 'No connection URL stored for this profile');
  const pool = new pg.Pool({ connectionString: url, max: 2 });
  pool.on('error', () => {});
  pools.set(name, pool);
  return pool;
}

/**
 * Every read runs in its own READ ONLY transaction with a 10 s statement
 * timeout (works through transaction poolers, unlike session SETs).
 */
async function readOnly<R extends pg.QueryResultRow = any>(
  pool: pg.Pool,
  sql: string,
  params: unknown[] = []
): Promise<pg.QueryResult<R>> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN READ ONLY');
    await client.query("SET LOCAL statement_timeout = '10s'");
    const res = await client.query<R>(sql, params);
    await client.query('COMMIT');
    return res;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function resolveProfile(c: Context): { pool: pg.Pool; table: string; name: string } {
  const name = c.req.query('profile');
  if (!name) throw new HttpError(400, 'profile is required');
  const profile = readProfiles().find((p) => p.name === name);
  if (!profile) throw new HttpError(404, 'Unknown profile');
  if (!SCHEMA_RE.test(profile.schema)) throw new HttpError(400, 'Invalid schema name');
  return { pool: getPool(name), table: `"${profile.schema}"."zoom_api_log"`, name };
}

// ---------- filters ----------
function csvList(v: string | undefined): string[] {
  return (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
}
function parseDate(v: string | undefined, label: string): string {
  if (!v) throw new HttpError(400, `${label} is required`);
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new HttpError(400, `${label} is not a valid date`);
  return d.toISOString();
}
function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (m) => '\\' + m);
}

function buildWhere(c: Context, withFilters = true): { where: string; params: unknown[]; from: string } {
  const params: unknown[] = [];
  const clauses: string[] = [];
  const from = parseDate(c.req.query('from'), 'from');
  const to = parseDate(c.req.query('to'), 'to');
  params.push(from);
  clauses.push(`"createdAt" >= $${params.length}`);
  params.push(to);
  clauses.push(`"createdAt" <= $${params.length}`);
  if (withFilters) {
    const statuses = csvList(c.req.query('status'));
    if (statuses.length) {
      const ints: number[] = [];
      let network = false;
      for (const s of statuses) {
        if (s === 'network') network = true;
        else if (/^\d{3}$/.test(s)) ints.push(Number(s));
        else throw new HttpError(400, 'Invalid status');
      }
      const parts: string[] = [];
      if (ints.length) {
        params.push(ints);
        parts.push(`status = ANY($${params.length}::int[])`);
      }
      if (network) parts.push('status IS NULL');
      clauses.push(`(${parts.join(' OR ')})`);
    }
    const ops = csvList(c.req.query('op'));
    if (ops.length) {
      params.push(ops);
      clauses.push(`op = ANY($${params.length}::text[])`);
    }
    const sources = csvList(c.req.query('source'));
    if (sources.length) {
      params.push(sources);
      clauses.push(`source = ANY($${params.length}::text[])`);
    }
    const runId = c.req.query('runId');
    if (runId) {
      if (!UUID_RE.test(runId)) throw new HttpError(400, 'Invalid runId');
      params.push(runId);
      clauses.push(`"runId" = $${params.length}::uuid`);
    }
    const q = c.req.query('q');
    if (q) {
      params.push(escapeLike(q));
      const n = params.length;
      clauses.push(`("responseBody" ILIKE '%' || $${n} || '%' OR path ILIKE '%' || $${n} || '%')`);
    }
  }
  return { where: clauses.join(' AND '), params, from };
}

const LIST_COLUMNS =
  'id, "createdAt", method, op, path, status, outcome, "durationMs", "zoomTrackingId", "rateLimitType", source, "runId", retry, "bodyTruncated", "bodyBytes"';
const ALL_COLUMNS = LIST_COLUMNS.replace('"bodyBytes"', '"responseBody", "bodyBytes"');

// ---------- csv ----------
function csvCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  const s = v instanceof Date ? v.toISOString() : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// ---------- app ----------
const app = new Hono();

app.use('*', async (c, next) => {
  const host = c.req.header('host') ?? '';
  const ports = [PORT, ...(DEV ? [VITE_PORT] : [])];
  const ok = ports.some((p) => host === `127.0.0.1:${p}` || host === `localhost:${p}`);
  if (!ok) return c.text('Forbidden', 403);
  // Cross-site guard: a page on another origin can reach 127.0.0.1 too.
  const origin = c.req.header('origin');
  if (origin && !ports.some((p) => origin === `http://127.0.0.1:${p}` || origin === `http://localhost:${p}`)) {
    return c.text('Forbidden', 403);
  }
  if (c.req.method !== 'GET' && !(c.req.header('content-type') ?? '').includes('application/json')) {
    return c.text('Unsupported Media Type', 415);
  }
  await next();
});

app.onError((err, c) => {
  if (err instanceof HttpError) return c.json({ error: err.message }, err.status as 400);
  // never log connection details: message only for known pg errors
  const msg = err instanceof Error ? err.message : 'Internal error';
  console.error('Request failed:', msg.replace(/postgres(ql)?:\/\/\S+/gi, '[redacted]'));
  return c.json({ error: 'Database error: ' + msg.replace(/postgres(ql)?:\/\/\S+/gi, '[redacted]') }, 500);
});

app.get('/api/profiles', (c) =>
  c.json(readProfiles().map((p) => ({ name: p.name, label: p.label, schema: p.schema, hasSecret: getSecret(p.name) !== null })))
);

app.post('/api/profiles', async (c) => {
  const body = await c.req.json().catch(() => null);
  const { name, label, schema, url } = (body ?? {}) as Record<string, unknown>;
  if (typeof name !== 'string' || !NAME_RE.test(name)) throw new HttpError(400, 'Invalid name');
  if (typeof schema !== 'string' || !SCHEMA_RE.test(schema)) throw new HttpError(400, 'Invalid schema name');
  if (typeof url !== 'string' || !/^postgres(ql)?:\/\//i.test(url)) throw new HttpError(400, 'Invalid connection URL');
  const lbl = typeof label === 'string' && label.trim() ? label.trim() : name;
  new Entry(SERVICE, name).setPassword(url);
  dropPool(name);
  const list = readProfiles().filter((p) => p.name !== name);
  list.push({ name, label: lbl, schema });
  writeProfiles(list);
  return c.json({ name, label: lbl, schema, hasSecret: true });
});

app.delete('/api/profiles/:name', (c) => {
  const name = c.req.param('name');
  dropPool(name);
  try {
    new Entry(SERVICE, name).deletePassword();
  } catch {
    /* no secret stored */
  }
  writeProfiles(readProfiles().filter((p) => p.name !== name));
  return c.json({ ok: true });
});

app.get('/api/logs', async (c) => {
  const { pool, table } = resolveProfile(c);
  const { where, params } = buildWhere(c);
  const limit = Math.min(Math.max(parseInt(c.req.query('limit') ?? '200', 10) || 200, 1), 1000);
  const offset = Math.max(parseInt(c.req.query('offset') ?? '0', 10) || 0, 0);
  const total = await readOnly(pool, `SELECT count(*)::int AS n FROM ${table} WHERE ${where}`, params);
  const rows = await readOnly(pool, 
    `SELECT ${LIST_COLUMNS} FROM ${table} WHERE ${where} ORDER BY "createdAt" DESC, id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset]
  );
  return c.json({ total: total.rows[0].n, limit, offset, rows: rows.rows });
});

app.get('/api/logs.csv', async (c) => {
  const { pool, table, name } = resolveProfile(c);
  const { where, params, from } = buildWhere(c);
  const res = await readOnly(pool, 
    `SELECT ${ALL_COLUMNS} FROM ${table} WHERE ${where} ORDER BY "createdAt" DESC, id DESC LIMIT 50000`,
    params
  );
  const cols = ALL_COLUMNS.split(',').map((s) => s.trim().replace(/"/g, ''));
  const lines = [cols.join(',')];
  for (const r of res.rows) lines.push(cols.map((k) => csvCell(r[k])).join(','));
  const safeFrom = from.replace(/[^0-9TZ-]/g, '').slice(0, 20);
  return new Response('\uFEFF' + lines.join('\r\n') + '\r\n', {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="zoom-logs-${name}-${safeFrom}.csv"`,
    },
  });
});

app.get('/api/logs/:id', async (c) => {
  const { pool, table } = resolveProfile(c);
  const id = c.req.param('id');
  if (!/^\d{1,18}$/.test(id)) throw new HttpError(400, 'Invalid id');
  const res = await readOnly(pool, `SELECT ${ALL_COLUMNS} FROM ${table} WHERE id = $1`, [id]);
  if (!res.rows.length) throw new HttpError(404, 'Not found');
  return c.json(res.rows[0]);
});

app.get('/api/facets', async (c) => {
  const { pool, table } = resolveProfile(c);
  const { where, params } = buildWhere(c, false);
  const facet = (col: string) =>
    readOnly(pool, `SELECT ${col} AS value, count(*)::int AS count FROM ${table} WHERE ${where} GROUP BY ${col} ORDER BY count DESC, ${col}`, params);
  const [op, source, status] = await Promise.all([facet('op'), facet('source'), facet('status')]);
  return c.json({ op: op.rows, source: source.rows, status: status.rows });
});

// static front (npm start)
const dist = join(root, 'dist');
if (existsSync(dist)) {
  app.use('/*', serveStatic({ root: './dist' }));
  app.get('*', serveStatic({ path: './dist/index.html' }));
}

serve({ fetch: app.fetch, port: PORT, hostname: '127.0.0.1' }, () => {
  console.log(`zoom-logs viewer on http://127.0.0.1:${PORT}${DEV ? ` (dev, front on http://127.0.0.1:${VITE_PORT})` : ''}`);
});
