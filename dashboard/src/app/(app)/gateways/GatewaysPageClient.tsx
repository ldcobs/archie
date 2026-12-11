'use client';
import { useState, useEffect, useCallback } from 'react';
import { apiUrl } from '@/lib/api-path';
import { fetchJson } from '@/lib/fetch-json';
import { useI18n } from '@/lib/i18n';
import PreviewPill from '@/components/PreviewPill';
import { protocolName } from '@/lib/protocol-catalog';
import type { AuthRole } from '@/lib/auth-users';
import type { StatsResponse } from '@/lib/types';

// ── Types ─────────────────────────────────────────────────────────────────────

interface Gateway {
  tag: string;
  name: string;
  protocol: string;
  address: string;
  port: number;
  auth_user?: string;
  has_auth_pass?: boolean;
  flag?: string;
  created_at?: string;
  updated_at?: string;
  xray_active?: boolean;
}

interface GatewaysData {
  gateways: Gateway[];
  user_assignments: Record<string, string>;
}

interface TestResult {
  ok: boolean;
  reachable?: boolean;
  internet?: boolean | null;
  ms?: number | null;
  error?: string;
}

interface KeyInfo {
  email: string;
  name: string;
  /** Protocols on this key that Xray does not carry, so the gateway rule cannot apply to them. */
  outside: string[];
}

type ApiResult = { ok: boolean; error?: string; restarted?: boolean };

// Protocols served by their own engines. A gateway rule lives in Xray, so
// connections made with these leave from the server itself.
const OUTSIDE_XRAY = ['hysteria2', 'wireguard'];

// ── Styles ────────────────────────────────────────────────────────────────────

const page: React.CSSProperties = { padding: '28px 32px', minHeight: '100vh', background: 'transparent', color: 'var(--text-bright)', fontFamily: 'inherit' };
const card: React.CSSProperties = { background: 'var(--surface)', border: '1px solid var(--border-subtle)', borderRadius: 10, padding: '18px 20px', marginBottom: 14 };
const label: React.CSSProperties = { fontSize: 10, fontWeight: 700, letterSpacing: 1, color: 'var(--text-dim)', textTransform: 'uppercase', marginBottom: 5 };
const inp: React.CSSProperties = { width: '100%', background: 'var(--surface)', border: '1px solid var(--border-subtle)', borderRadius: 7, padding: '8px 10px', color: 'var(--text-bright)', fontSize: 13, outline: 'none', boxSizing: 'border-box', fontFamily: 'inherit' };
const btn = (color: string, bg: string, disabled = false): React.CSSProperties => ({ background: bg, color, border: 'none', borderRadius: 7, padding: '7px 16px', fontSize: 12, fontWeight: 600, cursor: disabled ? 'default' : 'pointer', letterSpacing: 0.5, fontFamily: 'inherit', opacity: disabled ? 0.5 : 1, whiteSpace: 'nowrap' });
const pill = (color: string, bg: string): React.CSSProperties => ({ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '3px 10px', borderRadius: 999, background: bg, color, fontSize: 11, fontWeight: 700, whiteSpace: 'nowrap' });
const dot = (color: string): React.CSSProperties => ({ width: 7, height: 7, borderRadius: '50%', background: color, flexShrink: 0 });
const note = (color: string, bg: string): React.CSSProperties => ({ padding: '8px 10px', background: bg, borderRadius: 6, fontSize: 12, color, lineHeight: 1.45 });

const PROTOCOLS = [
  { value: 'socks5',       label: 'SOCKS5' },
  { value: 'shadowsocks',  label: 'Shadowsocks' },
];

async function post(path: string, body?: unknown, method = 'POST'): Promise<ApiResult> {
  try {
    const r = await fetch(apiUrl(path), {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return await r.json().catch(() => ({ ok: false }));
  } catch {
    return { ok: false };
  }
}

// ── How it works ──────────────────────────────────────────────────────────────

function HowItWorks() {
  const { t } = useI18n();
  const step: React.CSSProperties = { padding: '5px 12px', borderRadius: 7, border: '1px solid var(--border-subtle)', fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' };
  const arrow: React.CSSProperties = { color: 'var(--text-faint)', fontSize: 13 };
  return (
    <div style={{ ...card, marginBottom: 20 }}>
      <div style={label}>{t('gateways.howTitle')}</div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', margin: '8px 0 10px' }}>
        <span style={step}>{t('gateways.howKey')}</span><span style={arrow}>→</span>
        <span style={step}>{t('gateways.howServer')}</span><span style={arrow}>→</span>
        <span style={{ ...step, borderColor: 'var(--accent)', color: 'var(--accent)' }}>{t('gateways.howGateway')}</span><span style={arrow}>→</span>
        <span style={step}>{t('gateways.howInternet')}</span>
      </div>
      <div style={{ fontSize: 13, color: 'var(--text-dim)', lineHeight: 1.5, maxWidth: 720 }}>{t('gateways.howText')}</div>
    </div>
  );
}

// ── Empty state ───────────────────────────────────────────────────────────────

function EmptyState({ msg, onAdd, canEdit }: { msg: string; onAdd: () => void; canEdit: boolean }) {
  const { t } = useI18n();
  return (
    <div style={{ ...card, textAlign: 'center', padding: '40px 24px' }}>
      <div style={{ color: 'var(--text-dim)', fontSize: 13, maxWidth: 440, margin: '0 auto 20px' }}>{msg}</div>
      {canEdit && <button style={btn('var(--bg)', 'var(--accent)')} onClick={onAdd}>{t('gateways.add')}</button>}
    </div>
  );
}

// ── Gateway form (add and edit) ───────────────────────────────────────────────

function GatewayForm({ initial, gateways, keys, assignments, onClose, onSaved }: {
  initial?: Gateway;
  gateways: Gateway[];
  keys: KeyInfo[];
  assignments: Record<string, string>;
  onClose: () => void;
  onSaved: (res: ApiResult) => void;
}) {
  const { t } = useI18n();
  const editing = !!initial;
  // Keys already on this gateway, including any whose key was deleted since.
  const before = initial ? Object.keys(assignments).filter(e => assignments[e] === initial.tag).sort() : [];
  const [picked, setPicked] = useState<string[]>(before);
  const [form, setForm] = useState({
    name: initial?.name ?? '', tag: initial?.tag ?? '', protocol: initial?.protocol ?? 'socks5',
    address: initial?.address ?? '', port: String(initial?.port ?? 1080),
    auth_user: initial?.auth_user ?? '', auth_pass: '', flag: initial?.flag ?? '',
  });
  const [clearPass, setClearPass] = useState(false);
  const [tagEdited, setTagEdited] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  function autoTag(name: string) {
    return name.toLowerCase().replace(/[^a-z0-9]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  }

  function field(k: keyof typeof form, val: string) {
    const update: Partial<typeof form> = { [k]: val };
    if (!editing && k === 'name' && !tagEdited) update.tag = autoTag(val);
    if (k === 'tag') setTagEdited(true);
    setForm(f => ({ ...f, ...update }));
  }

  const keysChanged = picked.length !== before.length || picked.some(e => !before.includes(e));
  const rows = [
    ...keys,
    ...before.filter(e => !keys.some(k => k.email === e)).map(e => ({ email: e, name: e, outside: [] as string[], gone: true })),
  ] as (KeyInfo & { gone?: boolean })[];
  const [query, setQuery] = useState('');
  const [listOpen, setListOpen] = useState(false);
  const MAX_SHOWN = 8;
  const q = query.trim().toLowerCase();
  const matches = rows.filter(k => !picked.includes(k.email) && (!q || k.name.toLowerCase().includes(q) || k.email.toLowerCase().includes(q)));
  const otherGateway = (email: string) => gateways.find(g => g.tag === assignments[email] && g.tag !== initial?.tag);
  // The list closes after each pick so it does not sit over the Save button.
  const addKey = (email: string) => { setPicked(p => p.includes(email) ? p : [...p, email]); setQuery(''); setListOpen(false); };
  const dropKey = (email: string) => setPicked(p => p.filter(e => e !== email));

  // In edit mode, only these changes make Xray restart.
  const needsRestart = !editing || keysChanged
    || form.protocol !== initial.protocol || form.address.trim() !== initial.address
    || parseInt(form.port, 10) !== initial.port || form.auth_user !== (initial.auth_user ?? '')
    || !!form.auth_pass || clearPass;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr('');
    setBusy(true);
    const res = editing
      ? await post(`/api/gateways/${initial.tag}`, {
          name: form.name || initial.tag,
          flag: form.flag,
          protocol: form.protocol,
          address: form.address.trim(),
          port: parseInt(form.port, 10),
          auth_user: form.auth_user,
          auth_pass: form.auth_pass || undefined,
          clear_auth_pass: clearPass || undefined,
          users: picked,
        }, 'PUT')
      : await post('/api/gateways', {
          tag: form.tag,
          name: form.name || form.tag,
          protocol: form.protocol,
          address: form.address.trim(),
          port: parseInt(form.port, 10),
          auth_user: form.auth_user || undefined,
          auth_pass: form.auth_pass || undefined,
          flag: form.flag || undefined,
          users: picked,
        });
    setBusy(false);
    if (res.ok) { onSaved(res); onClose(); }
    else setErr(res.error ?? t('gateways.failed'));
  }

  const fieldRow = (lbl: string, key: keyof typeof form, type = 'text', placeholder = '', hint = '', readOnly = false) => (
    <div style={{ marginBottom: 12 }}>
      <div style={label}>{lbl}{hint && <span style={{ color: 'var(--text-faint)', fontWeight: 400, textTransform: 'none', letterSpacing: 0 }}> — {hint}</span>}</div>
      <input style={{ ...inp, opacity: readOnly ? 0.6 : 1 }} type={type} value={form[key]} onChange={e => field(key, e.target.value)} placeholder={placeholder} name={`gw-${key}`} autoComplete={type === 'password' ? 'new-password' : 'off'} readOnly={readOnly} />
    </div>
  );

  const incomplete = !form.tag || !form.address.trim() || !form.port;

  return (
    <div style={editing ? { borderTop: '1px solid var(--border-subtle)', marginTop: 16, paddingTop: 14 } : { ...card, border: '1px solid var(--accent)' }}>
      <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 16, color: 'var(--accent)' }}>{editing ? t('gateways.editTitle') : t('gateways.add')}</div>
      <form onSubmit={submit}>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 16px' }}>
          <div>{fieldRow(t('gateways.name'), 'name', 'text', 'Home US')}</div>
          <div>{fieldRow(t('gateways.tag'), 'tag', 'text', 'my-gateway', editing ? t('gateways.tagFixed') : t('gateways.tagHint'), editing)}</div>
          <div>
            <div style={{ marginBottom: 12 }}>
              <div style={label}>{t('gateways.protocol')}</div>
              <select style={{ ...inp, appearance: 'none' }} value={form.protocol} onChange={e => field('protocol', e.target.value)}>
                {PROTOCOLS.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
              </select>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <div style={{ flex: 1 }}>{fieldRow(t('gateways.address'), 'address', 'text', '192.0.2.10', t('gateways.addressHint'))}</div>
            <div style={{ width: 80 }}>{fieldRow(t('gateways.port'), 'port', 'number', '1080')}</div>
          </div>
          <div>{fieldRow(t('gateways.authUser'), 'auth_user', 'text')}</div>
          <div>
            {fieldRow(t('gateways.authPass'), 'auth_pass', 'password', '', editing && initial.has_auth_pass ? t('gateways.passKeepHint') : '')}
            {editing && initial.has_auth_pass && (
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-dim)', margin: '-6px 0 12px', cursor: 'pointer' }}>
                <input type="checkbox" checked={clearPass} onChange={e => setClearPass(e.target.checked)} />
                {t('gateways.passClear')}
              </label>
            )}
          </div>
          <div>{fieldRow(t('gateways.flag'), 'flag', 'text', '🇺🇸')}</div>
        </div>

        {/* Keys that leave through this gateway */}
        <div style={{ marginBottom: 14 }}>
          <div style={label}>{t('gateways.keysField')}<span style={{ color: 'var(--text-faint)', fontWeight: 400, textTransform: 'none', letterSpacing: 0 }}> — {t('gateways.keysHint')}</span></div>
          {rows.length === 0 ? (
            <div style={{ fontSize: 13, color: 'var(--text-dim)' }}>{t('gateways.noKeysToPick')}</div>
          ) : (
            <>
              {/* Chosen keys */}
              {picked.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
                  {picked.map(email => {
                    const k = rows.find(r => r.email === email);
                    const other = otherGateway(email);
                    return (
                      <span key={email} style={{ display: 'inline-flex', alignItems: 'center', gap: 7, padding: '4px 6px 4px 12px', borderRadius: 7, border: '1px solid var(--accent)', fontSize: 13 }}>
                        <span style={{ fontWeight: 600 }}>{k?.name ?? email}</span>
                        {other && <span style={{ fontSize: 11, color: 'var(--amber)' }}>{t('gateways.willMove', { name: other.name || other.tag })}</span>}
                        {k?.gone && <span style={{ fontSize: 11, color: 'var(--amber)' }}>{t('gateways.keyGone')}</span>}
                        <button type="button" onClick={() => dropKey(email)} aria-label={`${t('gateways.removeKey')} ${k?.name ?? email}`} title={t('gateways.removeKey')} style={{ background: 'none', border: 'none', color: 'var(--text-dim)', cursor: 'pointer', fontSize: 14, lineHeight: 1, padding: '2px 5px', fontFamily: 'inherit' }}>✕</button>
                      </span>
                    );
                  })}
                </div>
              )}

              {/* Find a key to add */}
              <div style={{ position: 'relative', maxWidth: 420 }}>
                <input
                  style={inp}
                  type="text"
                  value={query}
                  placeholder={t('gateways.keySearch')}
                  name="gw-key-search"
                  autoComplete="off"
                  role="combobox"
                  aria-expanded={listOpen}
                  aria-controls="gw-key-options"
                  onChange={e => { setQuery(e.target.value); setListOpen(true); }}
                  onFocus={() => setListOpen(true)}
                  onClick={() => setListOpen(true)}
                  onBlur={() => setListOpen(false)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') { e.preventDefault(); if (listOpen && matches[0]) addKey(matches[0].email); }
                    else if (e.key === 'Escape') setListOpen(false);
                  }}
                />
                {listOpen && (
                  <div id="gw-key-options" role="listbox" style={{ position: 'absolute', zIndex: 20, top: 'calc(100% + 4px)', left: 0, right: 0, background: 'var(--surface)', border: '1px solid var(--border-subtle)', borderRadius: 7, boxShadow: '0 8px 24px rgba(0,0,0,0.35)', overflow: 'hidden' }}>
                    {matches.length === 0 ? (
                      <div style={{ padding: '8px 10px', fontSize: 12, color: 'var(--text-dim)' }}>{t('gateways.keyNoMatch')}</div>
                    ) : (
                      <>
                        {matches.slice(0, MAX_SHOWN).map((k, i) => {
                          const other = otherGateway(k.email);
                          return (
                            // onMouseDown, not onClick: the field's blur would close the list before a click lands.
                            <div key={k.email} role="option" aria-selected={false} onMouseDown={e => { e.preventDefault(); addKey(k.email); }} style={{ padding: '7px 10px', fontSize: 13, cursor: 'pointer', display: 'flex', alignItems: 'baseline', gap: 8, background: i === 0 && q ? 'var(--surface-active)' : 'transparent' }}>
                              <span style={{ fontWeight: 600 }}>{k.name}</span>
                              {k.name !== k.email && <span style={{ fontSize: 11, color: 'var(--text-faint)', fontFamily: 'monospace' }}>{k.email}</span>}
                              {other && <span style={{ fontSize: 11, color: 'var(--amber)', marginLeft: 'auto' }}>{t('gateways.onOther', { name: other.name || other.tag })}</span>}
                            </div>
                          );
                        })}
                        {matches.length > MAX_SHOWN && (
                          <div style={{ padding: '6px 10px', fontSize: 11, color: 'var(--text-faint)', borderTop: '1px solid var(--border-subtle)' }}>{t('gateways.keyMore', { n: String(matches.length - MAX_SHOWN) })}</div>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
          {rows.filter(k => picked.includes(k.email) && k.outside.length > 0).map(k => (
            <div key={k.email} style={{ ...note('var(--amber)', 'var(--amber-dim)'), marginTop: 8 }}>
              <b>{k.name}:</b> {t('gateways.mixedWarn', { protos: k.outside.map(protocolName).join(', ') })}
            </div>
          ))}
        </div>
        <div style={{ ...note(needsRestart ? 'var(--amber)' : 'var(--text-dim)', needsRestart ? 'var(--amber-dim)' : 'var(--border-subtle)'), marginBottom: 14 }}>
          {needsRestart ? t('gateways.restartNote') : t('gateways.noRestartNote')}
        </div>
        {err && <div style={{ color: 'var(--red)', fontSize: 12, marginBottom: 10 }}>{err}</div>}
        <div style={{ display: 'flex', gap: 10 }}>
          <button type="submit" disabled={busy || incomplete} style={btn('var(--bg)', 'var(--accent)', busy || incomplete)}>
            {busy ? t('gateways.applying') : editing ? t('gateways.save') : t('gateways.add')}
          </button>
          <button type="button" onClick={onClose} disabled={busy} style={btn('var(--text-dim)', 'var(--border-subtle)', busy)}>{t('gateways.cancel')}</button>
        </div>
      </form>
    </div>
  );
}

// ── Gateway card ──────────────────────────────────────────────────────────────

function GatewayCard({ gw, gateways, keys, assignments, canEdit, onChanged }: {
  gw: Gateway;
  gateways: Gateway[];
  keys: KeyInfo[];
  assignments: Record<string, string>;
  canEdit: boolean;
  onChanged: () => Promise<void>;
}) {
  const { t } = useI18n();
  const [test, setTest] = useState<TestResult | 'checking' | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; msg: string } | null>(null);

  const runTest = useCallback(async () => {
    setTest('checking');
    const res = await post(`/api/gateways/${gw.tag}/test`) as TestResult;
    setTest(res.ok ? res : null);
  }, [gw.tag]);

  useEffect(() => {
    // The check needs the operator role; viewers simply see no live status.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (canEdit) runTest();
  }, [canEdit, runTest]);

  const addr = `${gw.address}:${gw.port}`;
  const keyByEmail = new Map(keys.map(k => [k.email, k]));
  const here = Object.entries(assignments).filter(([, tag]) => tag === gw.tag).map(([email]) => email).sort();

  // Status shown at the top of the card.
  let status: { text: string; color: string; bg: string; hint?: string; detail?: string };
  if (!gw.xray_active) {
    status = { text: t('gateways.statusNotLoaded'), color: 'var(--red)', bg: 'var(--red-dim)', hint: t('gateways.notLoadedHint') };
  } else if (test === 'checking') {
    status = { text: t('gateways.statusChecking'), color: 'var(--text-dim)', bg: 'var(--border-subtle)' };
  } else if (!test) {
    status = { text: t('gateways.statusLoaded'), color: 'var(--text-dim)', bg: 'var(--border-subtle)' };
  } else if (!test.reachable) {
    status = { text: t('gateways.statusDown'), color: 'var(--red)', bg: 'var(--red-dim)', hint: t('gateways.downHint', { addr }), detail: test.error };
  } else if (test.internet === false) {
    status = { text: t('gateways.statusNoInternet'), color: 'var(--amber)', bg: 'var(--amber-dim)', hint: t('gateways.noInternetHint'), detail: test.error };
  } else {
    status = { text: t('gateways.statusOnline') + (test.ms != null ? ` · ${test.ms} ms` : ''), color: 'var(--green)', bg: 'var(--green-dim)', detail: test.error };
  }

  async function remove() {
    setBusy(true); setResult(null);
    const res = await fetchJson<ApiResult>(apiUrl(`/api/gateways/${gw.tag}`), { method: 'DELETE' }).catch(() => ({ ok: false } as ApiResult));
    setBusy(false);
    setConfirmDelete(false);
    if (res?.ok) onChanged();
    else setResult({ ok: false, msg: res?.error ?? t('gateways.failed') });
  }

  return (
    <div style={card}>
      {/* Name and status */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
          {gw.flag && <span style={{ fontSize: 22 }}>{gw.flag}</span>}
          <span style={{ fontWeight: 700, fontSize: 16 }}>{gw.name || gw.tag}</span>
          <span style={pill(status.color, status.bg)}><span style={dot(status.color)} />{status.text}</span>
        </div>
        {canEdit && (
          <div style={{ display: 'flex', gap: 8 }}>
            <button onClick={runTest} disabled={test === 'checking'} style={btn('var(--text-dim)', 'var(--border-subtle)', test === 'checking')}>{t('gateways.checkNow')}</button>
            <button onClick={() => { setResult(null); setConfirmDelete(false); setEditing(e => !e); }} disabled={busy} style={btn(editing ? 'var(--bg)' : 'var(--text-dim)', editing ? 'var(--accent)' : 'var(--border-subtle)', busy)}>{t('gateways.edit')}</button>
            <button onClick={() => { setResult(null); setEditing(false); setConfirmDelete(true); }} disabled={busy} style={btn('var(--red)', 'var(--red-dim)', busy)}>{t('gateways.delete')}</button>
          </div>
        )}
      </div>

      {status.hint && (
        <div style={{ ...note(status.color, status.bg), marginTop: 12 }}>
          {status.hint}
          {status.detail && <div style={{ fontSize: 11, opacity: 0.8, marginTop: 3, fontFamily: 'monospace' }}>{status.detail}</div>}
        </div>
      )}

      {/* Settings of this gateway */}
      <div style={{ ...label, marginTop: 16, marginBottom: 8 }}>{t('gateways.settingsTitle')}</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: '12px 24px' }}>
        {([
          [t('gateways.name'), gw.name || gw.tag, false],
          [t('gateways.tag'), gw.tag, true],
          [t('gateways.protocol'), PROTOCOLS.find(p => p.value === gw.protocol)?.label ?? gw.protocol, false],
          [t('gateways.address'), gw.address, true],
          [t('gateways.port'), String(gw.port), true],
          [t('gateways.authUserShort'), gw.auth_user || t('gateways.none'), false],
          [t('gateways.passShort'), gw.has_auth_pass ? t('gateways.passSet') : t('gateways.none'), false],
          [t('gateways.added'), gw.created_at ? new Date(gw.created_at).toLocaleString() : '—', false],
        ] as [string, string, boolean][]).map(([k, v, mono]) => (
          <div key={k} style={{ minWidth: 0 }}>
            <div style={{ fontSize: 11, color: 'var(--text-faint)', marginBottom: 2 }}>{k}</div>
            <div style={{ fontSize: 13, fontFamily: mono ? 'monospace' : 'inherit', overflowWrap: 'anywhere' }}>{v}</div>
          </div>
        ))}
      </div>

      {/* Keys that leave through this gateway */}
      <div style={{ marginTop: 14 }}>
        <div style={{ fontSize: 11, color: 'var(--text-faint)', marginBottom: 6 }}>{t('gateways.keysTitle')} · {here.length}</div>
        {here.length === 0 ? (
          <div style={{ fontSize: 13, color: 'var(--text-dim)' }}>{t('gateways.noKeys')}{canEdit ? ` ${t('gateways.noKeysHint')}` : ''}</div>
        ) : (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {here.map(email => {
              const k = keyByEmail.get(email);
              const gone = !k && keys.length > 0;
              return (
                <span key={email} style={{ padding: '4px 12px', borderRadius: 7, border: `1px solid ${gone ? 'var(--amber)' : 'var(--accent)'}`, fontSize: 13, fontWeight: 600 }}>
                  {k?.name ?? email}
                  {gone && <span style={{ fontSize: 11, fontWeight: 400, color: 'var(--amber)', marginLeft: 8 }}>{t('gateways.keyGone')}</span>}
                </span>
              );
            })}
          </div>
        )}
        {here.map(email => keyByEmail.get(email)).filter((k): k is KeyInfo => !!k && k.outside.length > 0).map(k => (
          <div key={k.email} style={{ ...note('var(--amber)', 'var(--amber-dim)'), marginTop: 8 }}>
            <b>{k.name}:</b> {t('gateways.mixedWarn', { protos: k.outside.map(protocolName).join(', ') })}
          </div>
        ))}
      </div>

      {editing && (
        <GatewayForm
          initial={gw}
          gateways={gateways}
          keys={keys}
          assignments={assignments}
          onClose={() => setEditing(false)}
          // The API answers one request at a time and the check takes seconds when the
          // gateway is down, so the card is refreshed first and the check runs after it.
          onSaved={res => { setResult({ ok: true, msg: res.restarted ? t('gateways.done') : t('gateways.saved') }); onChanged().then(runTest); }}
        />
      )}

      {confirmDelete && (
        <div style={{ ...note('var(--amber)', 'var(--amber-dim)'), marginTop: 14 }}>
          <div style={{ fontWeight: 600, marginBottom: 3 }}>{t('gateways.confirmDeleteGw', { gw: gw.name || gw.tag })}</div>
          <div>{t('gateways.restartNote')}</div>
          <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
            <button onClick={remove} disabled={busy} style={btn('var(--bg)', 'var(--red)', busy)}>{busy ? t('gateways.applying') : t('gateways.confirm')}</button>
            <button onClick={() => setConfirmDelete(false)} disabled={busy} style={btn('var(--text-dim)', 'var(--border-subtle)', busy)}>{t('gateways.cancel')}</button>
          </div>
        </div>
      )}

      {result && (
        <div style={{ fontSize: 12, color: result.ok ? 'var(--green)' : 'var(--red)', marginTop: 12 }}>{result.msg}</div>
      )}
    </div>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────

export default function GatewaysPageClient() {
  const { t } = useI18n();
  const [data, setData] = useState<GatewaysData | null>(null);
  const [failed, setFailed] = useState(false);
  const [keys, setKeys] = useState<KeyInfo[]>([]);
  const [role, setRole] = useState<AuthRole | null>(null);
  const [showAdd, setShowAdd] = useState(false);

  const load = useCallback(() => {
    return fetchJson<Partial<GatewaysData> & { ok?: boolean }>(apiUrl('/api/gateways')).then(d => {
      if (d && Array.isArray(d.gateways)) { setData({ gateways: d.gateways, user_assignments: d.user_assignments ?? {} }); setFailed(false); }
      else setFailed(true);
    }).catch(() => setFailed(true));
  }, []);

  useEffect(() => {
    load();
    fetchJson<{ user: { role?: AuthRole } | null }>(apiUrl('/api/auth/session'))
      .then(d => setRole(d?.user?.role ?? 'viewer')).catch(() => setRole('viewer'));
    fetchJson<StatsResponse>(apiUrl('/api/stats')).then(d => {
      if (!d || !Array.isArray(d.active)) return;
      setKeys(d.active.map(u => ({
        email: u.email,
        name: u.meta?.displayName || u.email,
        outside: (u.meta?.protocols ?? []).filter(p => OUTSIDE_XRAY.includes(p)),
      })).sort((a, b) => a.name.localeCompare(b.name)));
    }).catch(() => {});
  }, [load]);

  const gateways = data?.gateways ?? [];
  const assignments = data?.user_assignments ?? {};
  const canEdit = role !== null && role !== 'viewer';

  return (
    <div style={page}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, marginBottom: 20 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 22, fontWeight: 800, letterSpacing: -0.5, display: 'flex', alignItems: 'center', gap: 10 }}>{t('gateways.title')}<PreviewPill style={{ letterSpacing: 0 }} /></h1>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--text-dim)', maxWidth: 640 }}>{t('gateways.subtitle')}</p>
        </div>
        {canEdit && gateways.length > 0 && !showAdd && (
          <button style={btn('var(--bg)', 'var(--accent)')} onClick={() => setShowAdd(true)}>{t('gateways.add')}</button>
        )}
      </div>

      <HowItWorks />

      {role === 'viewer' && <div style={{ ...note('var(--text-dim)', 'var(--border-subtle)'), marginBottom: 14 }}>{t('gateways.viewOnly')}</div>}

      {/* Add form */}
      {showAdd && <GatewayForm gateways={gateways} keys={keys} assignments={assignments} onClose={() => setShowAdd(false)} onSaved={load} />}

      {/* List */}
      {failed && data === null ? (
        <div style={note('var(--red)', 'var(--red-dim)')}>{t('gateways.loadFailed')}</div>
      ) : data === null ? (
        <div style={{ color: 'var(--text-faint)', fontSize: 13 }}>{t('gateways.statusChecking')}</div>
      ) : gateways.length === 0 && !showAdd ? (
        <EmptyState msg={t('gateways.empty')} onAdd={() => setShowAdd(true)} canEdit={canEdit} />
      ) : (
        gateways.map(gw => (
          <GatewayCard
            key={gw.tag}
            gw={gw}
            gateways={gateways}
            keys={keys}
            assignments={assignments}
            canEdit={canEdit}
            onChanged={load}
          />
        ))
      )}
    </div>
  );
}
