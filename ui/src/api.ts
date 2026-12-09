export interface Profile {
  name: string;
  label: string;
  schema: string;
  hasSecret: boolean;
}

export interface LogRow {
  id: string;
  createdAt: string;
  method: string;
  op: string;
  path: string;
  status: number | null;
  outcome: string;
  durationMs: number;
  zoomTrackingId: string | null;
  rateLimitType: string | null;
  source: string;
  runId: string | null;
  retry: boolean;
  bodyTruncated: boolean;
  bodyBytes: number | null;
  responseBody?: string | null;
}

export interface Filters {
  from: string; // ISO
  to: string; // ISO
  status: string[];
  op: string[];
  source: string[];
  runId: string;
  q: string;
}

export interface Facet {
  value: string | number | null;
  count: number;
}
export interface Facets {
  op: Facet[];
  source: Facet[];
  status: Facet[];
}

async function json<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `HTTP ${res.status}`);
  return data as T;
}

export function filterParams(profile: string, f: Filters): URLSearchParams {
  const p = new URLSearchParams({ profile, from: f.from, to: f.to });
  if (f.status.length) p.set('status', f.status.join(','));
  if (f.op.length) p.set('op', f.op.join(','));
  if (f.source.length) p.set('source', f.source.join(','));
  if (f.runId) p.set('runId', f.runId);
  if (f.q) p.set('q', f.q);
  return p;
}

export const api = {
  profiles: () => fetch('/api/profiles').then((r) => json<Profile[]>(r)),
  addProfile: (body: { name: string; label: string; schema: string; url: string }) =>
    fetch('/api/profiles', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).then((r) => json<Profile>(r)),
  deleteProfile: (name: string) =>
    fetch(`/api/profiles/${encodeURIComponent(name)}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' } }).then((r) => json<{ ok: true }>(r)),
  logs: (profile: string, f: Filters, limit: number, offset: number) => {
    const p = filterParams(profile, f);
    p.set('limit', String(limit));
    p.set('offset', String(offset));
    return fetch(`/api/logs?${p}`).then((r) => json<{ total: number; rows: LogRow[] }>(r));
  },
  log: (profile: string, id: string) =>
    fetch(`/api/logs/${id}?profile=${encodeURIComponent(profile)}`).then((r) => json<LogRow>(r)),
  facets: (profile: string, f: Filters) => {
    const p = new URLSearchParams({ profile, from: f.from, to: f.to });
    return fetch(`/api/facets?${p}`).then((r) => json<Facets>(r));
  },
  csvUrl: (profile: string, f: Filters) => `/api/logs.csv?${filterParams(profile, f)}`,
};
