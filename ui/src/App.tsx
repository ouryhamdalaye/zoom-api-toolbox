import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, Facets, Filters, LogRow, Profile } from './api';

const PAGE = 200;
const pad = (n: number) => String(n).padStart(2, '0');

function toLocalInput(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function fmtTime(iso: string): string {
  const d = new Date(iso);
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
function badgeClass(status: number | null): string {
  if (status === null) return 'r';
  if (status >= 200 && status < 300) return 'g';
  if (status >= 400 && status < 500) return 'a';
  if (status >= 500) return 'r';
  return 'n';
}
function multi(e: React.ChangeEvent<HTMLSelectElement>): string[] {
  return Array.from(e.target.selectedOptions).map((o) => o.value);
}

function Highlight({ text, term }: { text: string; term: string }) {
  if (!term) return <>{text}</>;
  const re = new RegExp(`(${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
  const parts = text.split(re);
  return (
    <>
      {parts.map((p, i) => (i % 2 === 1 ? <mark key={i}>{p}</mark> : <span key={i}>{p}</span>))}
    </>
  );
}

function prettyBody(body: string | null | undefined): string {
  if (body === null || body === undefined) return '';
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    return body;
  }
}

function AddProfileDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (name: string) => void }) {
  const [name, setName] = useState('');
  const [label, setLabel] = useState('');
  const [schema, setSchema] = useState('portail');
  const [url, setUrl] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    setErr('');
    try {
      await api.addProfile({ name: name.trim(), label: label.trim(), schema: schema.trim(), url });
      onSaved(name.trim());
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3 style={{ margin: 0 }}>Add profile</h3>
        <label>
          Name (letters, digits, - _)
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="prod" />
        </label>
        <label>
          Label
          <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="ASST prod" />
        </label>
        <label>
          Schema
          <input value={schema} onChange={(e) => setSchema(e.target.value)} placeholder="portail" />
        </label>
        <label>
          Connection URL (read-only account)
          <input type="password" autoComplete="off" value={url} onChange={(e) => setUrl(e.target.value)} />
        </label>
        {err && <div className="error" style={{ margin: 0 }}>{err}</div>}
        <div className="row">
          <button onClick={onClose}>Cancel</button>
          <button className="primary" disabled={busy || !name || !schema || !url} onClick={save}>
            Save
          </button>
        </div>
      </div>
    </div>
  );
}

function SidePanel({ profile, id, term, onClose }: { profile: string; id: string; term: string; onClose: () => void }) {
  const [row, setRow] = useState<LogRow | null>(null);
  const [err, setErr] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setRow(null);
    setErr('');
    api.log(profile, id).then(setRow).catch((e) => setErr((e as Error).message));
  }, [profile, id]);

  const body = useMemo(() => prettyBody(row?.responseBody), [row]);
  const { responseBody: _omit, ...fields } = row ?? ({} as LogRow);

  return (
    <aside className="panel">
      <h2>
        Log #{id}
        <button onClick={onClose}>Close</button>
      </h2>
      {err && <div className="error" style={{ margin: 0 }}>{err}</div>}
      {row && (
        <>
          <dl>
            {Object.entries(fields).map(([k, v]) => (
              <div key={k} style={{ display: 'contents' }}>
                <dt>{k}</dt>
                <dd>{v === null ? 'null' : String(v)}</dd>
              </div>
            ))}
          </dl>
          <h2>
            responseBody
            <button
              disabled={!body}
              onClick={() => {
                navigator.clipboard.writeText(body).then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1200);
                });
              }}
            >
              {copied ? 'Copied' : 'Copy'}
            </button>
          </h2>
          {body ? (
            <pre className="body">
              <Highlight text={body} term={term} />
            </pre>
          ) : (
            <div className="empty">No body</div>
          )}
        </>
      )}
    </aside>
  );
}

export function App() {
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [profile, setProfile] = useState<string>(() => localStorage.getItem('zl-profile') ?? '');
  const [showAdd, setShowAdd] = useState(false);

  const [fromLocal, setFromLocal] = useState(() => toLocalInput(new Date(Date.now() - 24 * 3600 * 1000)));
  const [toLocal, setToLocal] = useState(() => toLocalInput(new Date()));
  const [status, setStatus] = useState<string[]>([]);
  const [ops, setOps] = useState<string[]>([]);
  const [sources, setSources] = useState<string[]>([]);
  const [runId, setRunId] = useState('');
  const [q, setQ] = useState('');
  const [applied, setApplied] = useState<Filters | null>(null);
  const [offset, setOffset] = useState(0);

  const [facets, setFacets] = useState<Facets | null>(null);
  const [rows, setRows] = useState<LogRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [selected, setSelected] = useState<string | null>(null);

  const loadProfiles = useCallback(async () => {
    const list = await api.profiles();
    setProfiles(list);
    return list;
  }, []);

  useEffect(() => {
    loadProfiles()
      .then((list) => {
        setProfile((cur) => (list.some((p) => p.name === cur) ? cur : list[0]?.name ?? ''));
      })
      .catch((e) => setErr((e as Error).message));
  }, [loadProfiles]);

  useEffect(() => {
    if (profile) localStorage.setItem('zl-profile', profile);
  }, [profile]);

  const current = (): Filters => ({
    from: new Date(fromLocal).toISOString(),
    to: new Date(toLocal).toISOString(),
    status,
    op: ops,
    source: sources,
    runId,
    q,
  });

  const apply = (override?: Partial<Filters & { runId: string }>) => {
    setOffset(0);
    setSelected(null);
    setApplied({ ...current(), ...override });
  };

  // debounced search
  useEffect(() => {
    if (!profile) return;
    const t = setTimeout(() => {
      setApplied((a) => (a && a.q !== q ? { ...a, q } : a));
      setOffset(0);
    }, 300);
    return () => clearTimeout(t);
  }, [q, profile]);

  // initial apply when a profile becomes available
  useEffect(() => {
    if (profile) apply();
    else setApplied(null);
    setRows([]);
    setTotal(0);
    setFacets(null);
    setOps([]);
    setSources([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile]);

  useEffect(() => {
    if (!profile || !applied) return;
    let cancelled = false;
    setLoading(true);
    setErr('');
    Promise.all([api.logs(profile, applied, PAGE, offset), api.facets(profile, applied)])
      .then(([l, f]) => {
        if (cancelled) return;
        setRows(l.rows);
        setTotal(l.total);
        setFacets(f);
      })
      .catch((e) => !cancelled && setErr((e as Error).message))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [profile, applied, offset]);

  // run numbering: per source, by first appearance, oldest first
  const runLabels = useMemo(() => {
    const labels = new Map<string, string>();
    const counters = new Map<string, number>();
    for (const r of [...rows].reverse()) {
      if (!r.runId || labels.has(r.runId)) continue;
      const n = (counters.get(r.source) ?? 0) + 1;
      counters.set(r.source, n);
      labels.set(r.runId, `run ${n}`);
    }
    return labels;
  }, [rows]);

  const toggleStatus = (s: string) => setStatus((cur) => (cur.includes(s) ? cur.filter((x) => x !== s) : [...cur, s]));
  const twoXX = ['200', '201', '202', '204'];
  const twoXXOn = twoXX.every((s) => status.includes(s));

  const filterByRun = (id: string) => {
    setRunId(id);
    apply({ runId: id });
  };

  const activeLabel = profiles.find((p) => p.name === profile)?.label ?? profile;
  const exportUrl = applied && profile ? api.csvUrl(profile, applied) : '#';

  return (
    <>
      <header>
        <h1>zoom-logs</h1>
        <select value={profile} onChange={(e) => setProfile(e.target.value)}>
          {profiles.length === 0 && <option value="">(no profile)</option>}
          {profiles.map((p) => (
            <option key={p.name} value={p.name}>
              {p.label} ({p.schema}){p.hasSecret ? '' : ' - no secret'}
            </option>
          ))}
        </select>
        <button onClick={() => setShowAdd(true)}>Add profile</button>
        {profile && (
          <button
            onClick={async () => {
              if (!confirm(`Delete profile "${profile}" and its stored secret?`)) return;
              await api.deleteProfile(profile);
              const list = await loadProfiles();
              setProfile(list[0]?.name ?? '');
            }}
          >
            Delete
          </button>
        )}
        <span className="spacer" />
        {profile && <span className="active">{profile}</span>}
      </header>

      {profile ? (
        <>
          <div className="filters">
            <label>
              From
              <input type="datetime-local" value={fromLocal} onChange={(e) => setFromLocal(e.target.value)} />
            </label>
            <label>
              To
              <input type="datetime-local" value={toLocal} onChange={(e) => setToLocal(e.target.value)} />
            </label>
            <label>
              Status
              <span className="chips">
                {['404', '429'].map((s) => (
                  <button key={s} className={'chip' + (status.includes(s) ? ' on' : '')} onClick={() => toggleStatus(s)}>
                    {s}
                  </button>
                ))}
                <button className={'chip' + (status.includes('network') ? ' on' : '')} onClick={() => toggleStatus('network')}>
                  network
                </button>
                <button
                  className={'chip' + (twoXXOn ? ' on' : '')}
                  onClick={() =>
                    setStatus((cur) => (twoXXOn ? cur.filter((s) => !twoXX.includes(s)) : [...new Set([...cur, ...twoXX])]))
                  }
                >
                  2xx
                </button>
                {facets?.status
                  .filter((s) => s.value !== null && !['404', '429', ...twoXX].includes(String(s.value)))
                  .map((s) => (
                    <button
                      key={String(s.value)}
                      className={'chip' + (status.includes(String(s.value)) ? ' on' : '')}
                      onClick={() => toggleStatus(String(s.value))}
                    >
                      {String(s.value)}
                    </button>
                  ))}
              </span>
            </label>
            <label>
              Op
              <select multiple value={ops} onChange={(e) => setOps(multi(e))}>
                {facets?.op.map((o) => (
                  <option key={String(o.value)} value={String(o.value)}>
                    {String(o.value)} ({o.count})
                  </option>
                ))}
              </select>
            </label>
            <label>
              Source
              <select multiple value={sources} onChange={(e) => setSources(multi(e))}>
                {facets?.source.map((o) => (
                  <option key={String(o.value)} value={String(o.value)}>
                    {String(o.value)} ({o.count})
                  </option>
                ))}
              </select>
            </label>
            <label>
              Run
              {runId ? (
                <button onClick={() => filterByRun('')}>{runLabels.get(runId) ?? 'run filter'} x</button>
              ) : (
                <span style={{ color: '#8a93a3' }}>click a run in the table</span>
              )}
            </label>
            <label>
              Search
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="body or path" />
            </label>
            <button className="primary" onClick={() => apply()}>
              Apply
            </button>
            <a href={exportUrl}>
              <button disabled={!applied}>Export CSV</button>
            </a>
          </div>

          {err && <div className="error">{err}</div>}

          <div className="main">
            <div className="tablewrap">
              <table>
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Op</th>
                    <th>Method</th>
                    <th>Status</th>
                    <th>ms</th>
                    <th>Source</th>
                    <th>Run</th>
                    <th>Path</th>
                    <th>Trunc.</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id} className={selected === r.id ? 'sel' : ''} onClick={() => setSelected(r.id)}>
                      <td>{fmtTime(r.createdAt)}</td>
                      <td>{r.op}</td>
                      <td>{r.method}</td>
                      <td>
                        <span className={'badge ' + badgeClass(r.status)}>{r.status ?? 'net'}</span>
                      </td>
                      <td className="num">{r.durationMs}</td>
                      <td>{r.source}</td>
                      <td>
                        {r.runId ? (
                          <button
                            className="runlink"
                            onClick={(e) => {
                              e.stopPropagation();
                              filterByRun(r.runId!);
                            }}
                          >
                            {runLabels.get(r.runId)}
                          </button>
                        ) : (
                          '-'
                        )}
                      </td>
                      <td className="path" title={r.path}>
                        {r.path}
                      </td>
                      <td>{r.bodyTruncated ? 'yes' : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {!loading && rows.length === 0 && !err && <div className="empty">No rows for these filters.</div>}
              <div className="pager">
                <button disabled={offset === 0 || loading} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
                  Prev
                </button>
                <button disabled={offset + PAGE >= total || loading} onClick={() => setOffset(offset + PAGE)}>
                  Next
                </button>
                <span>
                  {total === 0 ? 0 : offset + 1}-{Math.min(offset + PAGE, total)} of {total}
                  {loading ? ' (loading...)' : ''} - profile: <b>{activeLabel}</b>
                </span>
              </div>
            </div>
            {selected && <SidePanel profile={profile} id={selected} term={applied?.q ?? ''} onClose={() => setSelected(null)} />}
          </div>
        </>
      ) : (
        <div className="empty">No profile yet. Click "Add profile" to create one.</div>
      )}

      {showAdd && (
        <AddProfileDialog
          onClose={() => setShowAdd(false)}
          onSaved={async (name) => {
            setShowAdd(false);
            await loadProfiles();
            setProfile(name);
          }}
        />
      )}
    </>
  );
}
