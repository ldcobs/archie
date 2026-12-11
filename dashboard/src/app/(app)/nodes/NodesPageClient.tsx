'use client';
import { useState } from 'react';
import useSWR from 'swr';
import { apiUrl } from '@/lib/api-path';
import { fetchJson } from '@/lib/fetch-json';
import { useI18n } from '@/lib/i18n';
import PreviewPill from '@/components/PreviewPill';
import { protocolName } from '@/lib/protocol-catalog';
import type { NodeSeen, NodeView, ServerRole } from '@/lib/nodes';
import type { StatsResponse } from '@/lib/types';

// Servers page: what this server is (main, node or the only server), a picture
// of who sends keys to whom, and on a main the servers it drives (lib/nodes.ts).

const page: React.CSSProperties = { padding: '28px 32px', minHeight: '100vh', background: 'transparent', color: 'var(--text-bright)', fontFamily: 'inherit' };
const card: React.CSSProperties = { background: 'var(--surface)', border: '1px solid var(--border-subtle)', borderRadius: 10, padding: '18px 20px', marginBottom: 14 };
const label: React.CSSProperties = { fontSize: 10, fontWeight: 700, letterSpacing: 1, color: 'var(--text-dim)', textTransform: 'uppercase', marginBottom: 5 };
const inp: React.CSSProperties = { width: '100%', background: 'var(--surface)', border: '1px solid var(--border-subtle)', borderRadius: 7, padding: '8px 10px', color: 'var(--text-bright)', fontSize: 13, fontFamily: 'inherit' };
const btn = (color: string, bg: string, disabled = false): React.CSSProperties => ({ background: bg, color, border: 'none', borderRadius: 7, padding: '7px 16px', fontSize: 12, fontWeight: 600, cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.5 : 1, fontFamily: 'inherit' });
const pill = (color: string, bg: string): React.CSSProperties => ({ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '3px 10px', borderRadius: 999, background: bg, color, fontSize: 11, fontWeight: 700 });
const dot = (color: string): React.CSSProperties => ({ width: 7, height: 7, borderRadius: '50%', background: color, flexShrink: 0 });
const mono: React.CSSProperties = { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' };

const JOIN_SCRIPT = 'sudo bash /opt/archie/install/node-join.sh';

const CYAN = '#4cc9f0';
const GREEN = '#5fd38d';
const AMBER = '#ffba45';
const RED = '#ff6b75';

interface Where { ip: string; flag: string; place: string }
type NodeRow = NodeView & Partial<Where>;
interface NodesData {
  role: ServerRole; self?: Where; nodes: NodeRow[]; takeoverSet?: boolean; isOwner?: boolean; version?: string;
  replaced?: { by: string; label: string; at: string } | null;
  joined?: { joinedAt: string; seen: NodeSeen | null; main?: Where; quiet?: boolean };
}
interface MapBox { key: string; name: string; role: string; note: string; color: string; here: boolean; flag?: string; place?: string; ip?: string }

function Box({ box, hereText }: { box: MapBox; hereText: string }) {
  // The server's own public address and where it is; the address is left out
  // when the box is already named by it.
  const whereLine = [box.ip && box.ip !== box.name ? box.ip : '', box.place ?? ''].filter(Boolean).join(' · ');
  return (
    <div style={{ minWidth: 210, padding: '12px 16px', borderRadius: 10, background: 'rgba(255,255,255,0.03)', border: `${box.here ? 2 : 1}px solid ${box.here ? CYAN : 'var(--border-subtle)'}` }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        {box.flag && <span title={box.place} style={{ fontSize: 18, lineHeight: 1 }}>{box.flag}</span>}
        <span style={{ fontSize: 14, fontWeight: 800 }}>{box.name}</span>
        <span style={pill(box.color, 'rgba(255,255,255,0.06)')}><span style={dot(box.color)} />{box.role}</span>
      </div>
      <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 6 }}>{box.note}</div>
      {whereLine && <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 3 }}>{whereLine}</div>}
      {box.here && <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: 1, textTransform: 'uppercase', color: CYAN, marginTop: 6 }}>{hereText}</div>}
    </div>
  );
}

/**
 * The main on top; one branch down to each server that receives its keys.
 * A node sees only its main and itself, so there it is drawn as one short row.
 */
function ServerMap({ main, nodes, arrowText, hereText, row = false }: { main: MapBox; nodes: MapBox[]; arrowText: string; hereText: string; row?: boolean }) {
  const line = 'rgba(148,163,184,0.55)';
  const last = nodes.length - 1;
  if (row && nodes.length === 1) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', overflowX: 'auto', paddingBottom: 4 }}>
        <Box box={main} hereText={hereText} />
        <div style={{ position: 'relative', width: 150, height: 2, background: line, flexShrink: 0 }}>
          <span style={{ position: 'absolute', left: 0, right: 0, top: -18, textAlign: 'center', fontSize: 11, color: 'var(--text-dim)', whiteSpace: 'nowrap' }}>{arrowText}</span>
        </div>
        <div style={{ width: 0, height: 0, borderTop: '6px solid transparent', borderBottom: '6px solid transparent', borderLeft: `9px solid ${nodes[0].color}`, marginRight: 6, flexShrink: 0 }} />
        <Box box={nodes[0]} hereText={hereText} />
      </div>
    );
  }
  return (
    <div style={{ overflowX: 'auto', paddingBottom: 4 }}>
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: 'max-content', minWidth: '100%' }}>
        <Box box={main} hereText={hereText} />
        {nodes.length > 0 && (
          <div style={{ position: 'relative', width: 2, height: 30, background: line, marginBottom: -1 }}>
            <span style={{ position: 'absolute', left: 12, top: 7, fontSize: 11, color: 'var(--text-dim)', whiteSpace: 'nowrap' }}>{arrowText}</span>
          </div>
        )}
        <div style={{ display: 'flex' }}>
          {nodes.map((n, i) => (
            <div key={n.key} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
              <div style={{ display: 'flex', width: '100%', height: 2, marginBottom: -1 }}>
                <div style={{ flex: 1, background: i === 0 ? 'transparent' : line }} />
                <div style={{ flex: 1, background: i === last ? 'transparent' : line }} />
              </div>
              <div style={{ width: 2, height: 22, background: line }} />
              <div style={{ width: 0, height: 0, borderLeft: '6px solid transparent', borderRight: '6px solid transparent', borderTop: `9px solid ${n.color}`, marginBottom: 6 }} />
              <div style={{ padding: '0 12px' }}><Box box={n} hereText={hereText} /></div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * A section that opens and closes, in the style of the other pages' sections:
 * the closed header still says what matters. Buttons in `actions` stay usable
 * while it is closed.
 */
function Fold({ title, summary, tone, open, onToggle, children, lead, badge, actions, plain = false, danger = false }: {
  title: string; summary: string; tone: string; open: boolean; onToggle: () => void; children: React.ReactNode;
  lead?: React.ReactNode; badge?: React.ReactNode; actions?: React.ReactNode; plain?: boolean; danger?: boolean;
}) {
  return (
    <section style={{ borderRadius: 10, border: `1px solid ${danger ? 'rgba(255,107,117,0.45)' : 'var(--border-subtle)'}`, background: 'var(--surface)', marginBottom: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingRight: 14, borderBottom: open ? '1px solid var(--border-subtle)' : 'none' }}>
        <button
          type="button" aria-expanded={open} onClick={onToggle}
          style={{ display: 'flex', alignItems: 'center', gap: 12, flex: 1, minWidth: 0, textAlign: 'left', fontFamily: 'inherit', padding: '12px 0 12px 20px', border: 'none', background: 'transparent', cursor: 'pointer' }}
        >
          {lead}
          <span style={plain
            ? { fontSize: 15, fontWeight: 800, color: 'var(--text-bright)', whiteSpace: 'nowrap' }
            : { fontSize: 11, fontWeight: 800, color: 'var(--text-bright)', letterSpacing: '0.14em', textTransform: 'uppercase', whiteSpace: 'nowrap' }}
          >{title}</span>
          {badge}
          <span style={{ fontSize: 12, fontWeight: 700, color: tone, flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{summary}</span>
        </button>
        {actions}
        <button type="button" aria-hidden tabIndex={-1} onClick={onToggle} style={{ border: 'none', background: 'transparent', cursor: 'pointer', fontSize: 12, fontWeight: 800, color: 'var(--text-dim)', padding: '12px 6px', fontFamily: 'inherit' }}>{open ? '▲' : '▼'}</button>
      </div>
      {open && <div style={{ padding: '16px 20px 18px' }}>{children}</div>}
    </section>
  );
}

/** A question asked in the page's own style, with room for a field (the takeover password). */
function Ask({ title, text, confirmText, cancelText, danger = false, disabled = false, error = '', onConfirm, onCancel, children }: {
  title: string; text: string; confirmText: string; cancelText: string; danger?: boolean; disabled?: boolean; error?: string;
  onConfirm: () => void; onCancel: () => void; children?: React.ReactNode;
}) {
  return (
    <div
      role="dialog" aria-modal="true" aria-label={title}
      onClick={onCancel}
      onKeyDown={e => { if (e.key === 'Escape') onCancel(); }}
      style={{ position: 'fixed', inset: 0, zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(3,8,14,0.72)', backdropFilter: 'blur(3px)', padding: 20 }}
    >
      <div
        onClick={e => e.stopPropagation()}
        style={{ width: 'min(520px, 100%)', background: 'var(--surface)', border: `1px solid ${danger ? 'rgba(255,107,117,0.5)' : 'var(--border)'}`, borderRadius: 12, padding: '22px 24px', boxShadow: '0 24px 60px rgba(0,0,0,0.5)' }}
      >
        <div style={{ fontSize: 17, fontWeight: 800, color: 'var(--text-bright)' }}>{title}</div>
        <div style={{ fontSize: 13, color: 'var(--text-dim)', marginTop: 10, lineHeight: 1.5 }}>{text}</div>
        {children && <div style={{ marginTop: 14 }}>{children}</div>}
        {error && <div style={{ fontSize: 13, color: RED, marginTop: 12 }}>{error}</div>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 20 }}>
          <button style={btn('var(--text-bright)', 'var(--surface-2, rgba(255,255,255,0.06))')} onClick={onCancel}>{cancelText}</button>
          <button style={btn(danger ? '#fff' : '#06202b', danger ? '#d64550' : CYAN, disabled)} disabled={disabled} onClick={onConfirm}>{confirmText}</button>
        </div>
      </div>
    </div>
  );
}

export default function NodesPageClient() {
  const { t } = useI18n();
  const { data, error: loadError, mutate } = useSWR<NodesData>(apiUrl('/api/nodes'), fetchJson, { refreshInterval: 15_000 });
  const { data: stats } = useSWR<StatsResponse>(apiUrl('/api/stats'), fetchJson, { revalidateOnFocus: false });
  const nodes = data?.nodes ?? null;
  const role: ServerRole = data?.role ?? 'single';
  const isNode = role === 'node';
  // Was the main until another server took over: sends nothing, keys locked, can take back.
  const isReplaced = role === 'replaced';
  const seen = data?.joined?.seen ?? null;
  const keyCount = stats?.active?.length ?? null;
  const [actionError, setError] = useState('');
  // What the last "send keys now" did, so the button visibly answers.
  const [sent, setSent] = useState<{ ok: number; total: number; at: string } | null>(null);
  const error = actionError || (loadError ? String(loadError instanceof Error ? loadError.message : loadError) : '');
  const [busy, setBusy] = useState('');
  const [adding, setAdding] = useState(false);
  // Which sections are open. Unset means the section's own default (closed, unless it needs attention).
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  const isOpen = (key: string, byDefault = false) => opened[key] ?? byDefault;
  const toggle = (key: string, byDefault = false) => setOpened(o => ({ ...o, [key]: !(o[key] ?? byDefault) }));
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  // Shown once, right after a node is created; the server never returns it again.
  const [join, setJoin] = useState<{ label: string; token: string } | null>(null);
  const [copied, setCopied] = useState(false);
  // The takeover password is typed here and sent once; it is never kept in the page.
  const [takeover, setTakeover] = useState('');
  const [notice, setNotice] = useState('');
  // The question on screen, if any: asked in the page, not in a browser box.
  const [ask, setAsk] = useState<{ kind: 'remove' | 'block' | 'promote'; node?: NodeRow } | null>(null);
  const [askError, setAskError] = useState('');
  const closeAsk = () => { setAsk(null); setAskError(''); setTakeover(''); };

  const load = () => mutate();

  const post = async (path: string, body: unknown, method = 'POST') => {
    const res = await fetch(apiUrl(path), { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const answer = await res.json().catch(() => null);
    return { ok: res.ok, answer };
  };

  const setBlocked = async (n: NodeRow, blocked: boolean) => {
    setBusy(n.id);
    try {
      const r = await post(`/api/nodes/${encodeURIComponent(n.id)}`, { blocked }, 'PATCH');
      if (!r.ok) setError(r.answer?.error ?? t('nodes.failed')); else setError('');
      await load();
    } finally {
      setBusy('');
    }
  };

  const saveTakeover = async () => {
    setBusy('takeover'); setNotice('');
    try {
      const r = await post('/api/nodes/takeover', { password: takeover });
      if (!r.ok) { setError(r.answer?.error ?? t('nodes.failed')); return; }
      setTakeover(''); setError(''); setNotice(t('nodes.saved'));
      await load();
    } finally {
      setBusy('');
    }
  };

  // On a node: become the main. On a new main: ask again the nodes that did not follow yet.
  const promote = async (inDialog: boolean) => {
    setBusy('promote'); setNotice(''); setAskError('');
    try {
      const r = await post('/api/nodes/promote', { password: takeover });
      if (!r.ok) {
        const why = r.answer?.error ?? t('nodes.failed');
        if (inDialog) setAskError(why); else setError(why);
        return;
      }
      setError('');
      closeAsk();
      setNotice(t('nodes.promoted', { ok: String(r.answer?.adopted?.length ?? 0), failed: String(r.answer?.failed?.length ?? 0) }));
      await load();
    } finally {
      setBusy('');
    }
  };

  const add = async () => {
    setBusy('add');
    try {
      const res = await fetch(apiUrl('/api/nodes'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: name, address }),
      });
      const body = await res.json();
      if (!res.ok) { setError(body?.error ?? t('nodes.failed')); return; }
      setJoin({ label: body.node.label, token: body.token });
      setCopied(false);
      setName(''); setAddress(''); setAdding(false); setError('');
      await load();
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy('');
    }
  };

  const syncNow = async () => {
    setBusy('sync');
    setSent(null);
    try {
      const res = await fetch(apiUrl('/api/nodes/sync'), { method: 'POST' });
      const body = await res.json();
      if (res.ok) {
        const list: NodeView[] = Array.isArray(body?.nodes) ? body.nodes : [];
        setSent({ ok: list.filter(n => n.lastOk).length, total: list.length, at: new Date().toLocaleTimeString() });
        await mutate();
        setError('');
      } else setError(body?.error ?? t('nodes.failed'));
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy('');
    }
  };

  const remove = async (id: string) => {
    setBusy(id);
    try {
      await fetch(apiUrl(`/api/nodes/${encodeURIComponent(id)}`), { method: 'DELETE' });
      await load();
    } finally {
      setBusy('');
    }
  };

  const status = (n: NodeView) => {
    if (n.blocked) return { text: t('nodes.blocked'), color: AMBER, bg: 'rgba(255,186,69,0.12)' };
    if (!n.lastSyncAt) return { text: t('nodes.waiting'), color: AMBER, bg: 'rgba(255,186,69,0.12)' };
    if (n.lastOk) return { text: t('nodes.inSync'), color: GREEN, bg: 'rgba(95,211,141,0.12)' };
    return { text: t('nodes.notReached'), color: RED, bg: 'rgba(255,107,117,0.12)' };
  };
  const when = (iso?: string) => (iso ? new Date(iso).toLocaleString() : '—');
  const speed = (v?: number | null) => (v === null || v === undefined ? '—' : t('nodes.mbps', { n: v.toFixed(v < 10 ? 2 : 1) }));
  const quiet = data?.joined?.quiet === true;
  const notFollowing = !isNode && (nodes ?? []).some(n => !n.lastOk && (n.lastError ?? '').startsWith('did not follow'));
  const joinCommand = join ? `${JOIN_SCRIPT} ${join.token}` : '';

  const keysText = keyCount === null ? '' : t('nodes.keysHere', { n: String(keyCount) });
  const roleText = isNode ? t('nodes.node') : isReplaced ? t('nodes.replaced') : role === 'main' ? t('nodes.main') : t('nodes.single');
  const roleColor = isNode ? GREEN : isReplaced ? RED : CYAN;
  const mapMain: MapBox = isNode
    ? { key: 'main', name: seen?.main || t('nodes.mainServer'), role: t('nodes.main'), note: t('nodes.managedHere'), color: CYAN, here: false, flag: data?.joined?.main?.flag, place: data?.joined?.main?.place, ip: data?.joined?.main?.ip }
    : { key: 'main', name: t('nodes.thisServer'), role: roleText, note: `${t('nodes.managedHere')}${keysText ? ` · ${keysText}` : ''}`, color: CYAN, here: true, flag: data?.self?.flag, place: data?.self?.place, ip: data?.self?.ip };
  const mapNodes: MapBox[] = isNode
    ? [{ key: 'me', name: t('nodes.thisServer'), role: t('nodes.node'), note: `${t('nodes.receivesKeys')}${keysText ? ` · ${keysText}` : ''}`, color: seen ? GREEN : AMBER, here: true, flag: data?.self?.flag, place: data?.self?.place, ip: data?.self?.ip }]
    : (nodes ?? []).map(n => { const st = status(n); return { key: n.id, name: n.label, role: st.text, note: `${t('nodes.receivesKeys')} · ${n.address}`, color: st.color, here: false, flag: n.flag, place: n.place, ip: n.publicIp }; });
  // Closed, the header still says what this server is and how its nodes are doing.
  const inSync = (nodes ?? []).filter(n => n.lastOk).length;
  const allInSync = isNode ? !!seen : inSync === (nodes ?? []).length;
  const mapSummary = isNode
    ? `${roleText}${data?.self?.ip ? ` ${data.self.ip}` : ''} · ${t('nodes.mainServer')}: ${seen?.main || t('nodes.notSeenYet')}`
    : (nodes ?? []).length === 0
      ? roleText
      : `${roleText} · ${t('nodes.summary', { ok: String(inSync), total: String((nodes ?? []).length) })}`;

  return (
    <div style={page}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, marginBottom: 18 }}>
        <div>
          <h1 style={{ fontSize: 22, fontWeight: 800, margin: 0, display: 'flex', alignItems: 'center', gap: 10 }}>{t('nodes.title')}<PreviewPill /></h1>
          <div style={{ fontSize: 13, color: isReplaced ? RED : 'var(--text-dim)', marginTop: 6, maxWidth: 760 }}>
            {isNode ? t('nodes.nodeHelp') : isReplaced ? t('nodes.replacedHelp', { by: data?.replaced?.by || data?.replaced?.label || '—', time: when(data?.replaced?.at) }) : t('nodes.subtitle')}
          </div>
        </div>
        {!isNode && !isReplaced && data && <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
          <button style={btn('var(--text-bright)', 'var(--surface-2, rgba(255,255,255,0.06))', busy === 'sync' || !nodes?.length)} disabled={busy === 'sync' || !nodes?.length} onClick={syncNow}>
            {busy === 'sync' ? t('nodes.syncing') : t('nodes.syncNow')}
          </button>
          <button style={btn('#06202b', '#4cc9f0')} onClick={() => { setAdding(!adding); setError(''); }}>{t('nodes.add')}</button>
        </div>}
      </div>

      {error && <div style={{ ...card, borderColor: 'rgba(255,107,117,0.4)', color: '#ff6b75', fontSize: 13 }}>{error}</div>}
      {notice && !error && <div style={{ ...card, borderColor: 'rgba(95,211,141,0.45)', color: GREEN, fontSize: 13 }}>{notice}</div>}
      {sent && !error && (
        <div style={{ ...card, borderColor: sent.ok === sent.total ? 'rgba(95,211,141,0.45)' : 'rgba(255,186,69,0.45)', color: sent.ok === sent.total ? GREEN : AMBER, fontSize: 13 }}>
          {t('nodes.sent', { ok: String(sent.ok), total: String(sent.total), time: sent.at })}
        </div>
      )}

      {join && (
        <div style={{ ...card, borderColor: 'rgba(76,201,240,0.45)' }}>
          <div style={label}>{t('nodes.joinTitle', { name: join.label })}</div>
          <div style={{ fontSize: 13, color: 'var(--text-dim)', marginBottom: 10 }}>{t('nodes.joinHelp')}</div>
          <div style={{ ...mono, fontSize: 12, padding: '10px 12px', borderRadius: 7, background: 'rgba(0,0,0,0.25)', border: '1px solid var(--border-subtle)', wordBreak: 'break-all' }}>{joinCommand}</div>
          <div style={{ display: 'flex', gap: 8, marginTop: 10, alignItems: 'center' }}>
            <button style={btn('#06202b', '#4cc9f0')} onClick={() => { navigator.clipboard?.writeText(joinCommand).then(() => setCopied(true)).catch(() => {}); }}>
              {copied ? t('nodes.copied') : t('nodes.copy')}
            </button>
            <button style={btn('var(--text-bright)', 'var(--surface-2, rgba(255,255,255,0.06))')} onClick={() => setJoin(null)}>{t('nodes.done')}</button>
            <span style={{ fontSize: 12, color: '#ffba45' }}>{t('nodes.joinOnce')}</span>
          </div>
        </div>
      )}

      {adding && (
        <div style={card}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 12, alignItems: 'end' }}>
            <div>
              <div style={label}>{t('nodes.name')}</div>
              <input style={inp} value={name} onChange={e => setName(e.target.value)} placeholder={t('nodes.namePlaceholder')} maxLength={40} />
            </div>
            <div>
              <div style={label}>{t('nodes.address')}</div>
              <input style={{ ...inp, ...mono }} value={address} onChange={e => setAddress(e.target.value)} placeholder="10.0.0.12:8080 / https://name" />
            </div>
            <button style={btn('#06202b', '#4cc9f0', busy === 'add' || !name.trim() || !address.trim())} disabled={busy === 'add' || !name.trim() || !address.trim()} onClick={add}>
              {t('nodes.create')}
            </button>
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 10 }}>{t('nodes.addressHelp')}</div>
        </div>
      )}

      {data && (
        <div style={card}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            {data.self?.flag && <span title={data.self.place} style={{ fontSize: 20, lineHeight: 1 }}>{data.self.flag}</span>}
            <span style={{ fontSize: 16, fontWeight: 800 }}>{t('nodes.thisServer')}</span>
            <span style={pill(roleColor, 'rgba(255,255,255,0.06)')}><span style={dot(roleColor)} />{roleText}</span>
            <span style={{ fontSize: 13, color: 'var(--text-dim)' }}>{[data.self?.ip, data.self?.place, keysText, data.version ? `v${data.version}` : ''].filter(Boolean).join(' · ')}</span>
          </div>
          {isNode ? (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 16, marginTop: 14 }}>
              <div><div style={label}>{t('nodes.mainServer')}</div><div style={{ ...mono, fontSize: 13 }}>{seen?.main || t('nodes.notSeenYet')}</div></div>
              <div><div style={label}>{t('nodes.lastReceived')}</div><div style={{ fontSize: 13 }}>{seen ? when(seen.lastSyncAt) : t('nodes.notSeenYet')}</div></div>
              <div><div style={label}>{t('nodes.joined')}</div><div style={{ fontSize: 13 }}>{when(data.joined?.joinedAt)}</div></div>
              {quiet && <div style={{ gridColumn: '1 / -1', fontSize: 13, fontWeight: 700, color: RED }}>{t('nodes.quiet', { time: when(seen?.lastSyncAt ?? data.joined?.joinedAt) })}</div>}
              {seen?.blocked && <div style={{ gridColumn: '1 / -1', fontSize: 13, fontWeight: 700, color: AMBER }}>{t('nodes.bannerBlocked')}</div>}
              {seen?.mainVersion && data.version && seen.mainVersion !== data.version && <div style={{ gridColumn: '1 / -1', fontSize: 13, fontWeight: 700, color: AMBER }}>{t('nodes.versionDiffers', { theirs: data.version, ours: seen.mainVersion })}</div>}
            </div>
          ) : (
            <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 8 }}>{t('nodes.mainHelp')}</div>
          )}
        </div>
      )}

      {data && (
        <Fold
          title={t('nodes.mapTitle')} open={isOpen('map')} onToggle={() => toggle('map')}
          summary={`${data.self?.flag ? `${data.self.flag} ` : ''}${mapSummary}`} tone={allInSync ? GREEN : AMBER}
        >
          <div style={{ padding: '10px 0 2px' }}>
            <ServerMap main={mapMain} nodes={mapNodes} arrowText={t('nodes.sendsKeys')} hereText={t('nodes.you')} row={isNode} />
          </div>
        </Fold>
      )}

      {data && (isNode || isReplaced || role === 'main') && (
        <Fold
          title={isNode ? t('nodes.promoteTitle') : isReplaced ? t('nodes.takeBack') : t('nodes.takeoverTitle')}
          open={isOpen('takeover', (isNode && quiet) || isReplaced)} onToggle={() => toggle('takeover', (isNode && quiet) || isReplaced)}
          summary={isNode || isReplaced ? (data.takeoverSet ? t('nodes.takeoverReady') : t('nodes.takeoverNotSet')) : (data.takeoverSet ? t('nodes.takeoverSet') : t('nodes.takeoverNotSet'))}
          tone={(isNode && quiet) || isReplaced ? RED : data.takeoverSet ? GREEN : AMBER}
          danger={(isNode && quiet) || isReplaced}
        >
          <div style={{ fontSize: 12, color: 'var(--text-dim)', maxWidth: 820 }}>
            {isNode ? t('nodes.promoteHelp') : isReplaced ? t('nodes.takeBackHelp') : t('nodes.takeoverHelp')}
          </div>
          {!data.isOwner ? (
            <div style={{ fontSize: 12, color: AMBER, marginTop: 10 }}>{t('nodes.ownerOnly')}</div>
          ) : (isNode || isReplaced) && !data.takeoverSet ? (
            <div style={{ fontSize: 12, color: AMBER, marginTop: 10 }}>{t('nodes.promoteNoPassword')}</div>
          ) : (
            <div style={{ display: 'flex', gap: 8, marginTop: 12, alignItems: 'center', flexWrap: 'wrap' }}>
              {!isNode && !isReplaced && (
                <input
                  type="password" autoComplete="new-password" value={ask ? '' : takeover} onChange={e => setTakeover(e.target.value)}
                  placeholder={t('nodes.takeoverPlaceholder')}
                  style={{ ...inp, width: 300 }}
                />
              )}
              {isNode || isReplaced ? (
                <button style={btn('#fff', '#d64550')} onClick={() => { setTakeover(''); setAskError(''); setAsk({ kind: 'promote' }); }}>{isReplaced ? t('nodes.takeBack') : t('nodes.promote')}</button>
              ) : (
                <button style={btn('#06202b', CYAN, busy === 'takeover' || takeover.length < 12)} disabled={busy === 'takeover' || takeover.length < 12} onClick={saveTakeover}>{t('nodes.save')}</button>
              )}
              {notFollowing && !isReplaced && (
                <button style={btn('var(--text-bright)', 'var(--surface-2, rgba(255,255,255,0.06))', busy === 'promote' || !takeover)} disabled={busy === 'promote' || !takeover} onClick={() => promote(false)}>{t('nodes.followAgain')}</button>
              )}
            </div>
          )}
          {notFollowing && !isReplaced && <div style={{ fontSize: 12, color: AMBER, marginTop: 10 }}>{t('nodes.followHelp')}</div>}
        </Fold>
      )}

      {!isNode && (
        <h2 style={{ fontSize: 11, fontWeight: 800, color: 'var(--text-bright)', letterSpacing: '0.14em', textTransform: 'uppercase', margin: '22px 0 10px 20px' }}>
          {t('nodes.listTitle')}{nodes && nodes.length > 0 ? ` · ${nodes.length}` : ''}
        </h2>
      )}

      {isNode ? null : nodes === null ? (
        <div style={{ ...card, color: 'var(--text-dim)', fontSize: 13 }}>{t('nodes.loading')}</div>
      ) : nodes.length === 0 ? (
        <div style={{ ...card, color: 'var(--text-dim)', fontSize: 13 }}>{t('nodes.none')}</div>
      ) : nodes.map(n => {
        const s = status(n);
        const numbers = n.report
          ? `${t('nodes.keysHere', { n: String(n.report.keys) })} · ${n.report.online} ${t('nodes.onlineNow').toLowerCase()} · ↓ ${speed(n.report.rxMbps)} · ↑ ${speed(n.report.txMbps)}${n.version ? ` · v${n.version}` : ''}`
          : n.address;
        return (
          <Fold
            key={n.id} plain title={n.label} open={isOpen(n.id)} onToggle={() => toggle(n.id)}
            lead={<>{n.flag && <span title={n.place} style={{ fontSize: 18, lineHeight: 1 }}>{n.flag}</span>}</>}
            badge={<span style={pill(s.color, s.bg)}><span style={dot(s.color)} />{s.text}</span>}
            summary={numbers} tone={n.lastOk && data?.version && n.version !== data.version ? AMBER : 'var(--text-dim)'}
            actions={<>
              <button style={btn(n.blocked ? GREEN : AMBER, n.blocked ? 'rgba(95,211,141,0.14)' : 'rgba(255,186,69,0.12)', busy === n.id)} disabled={busy === n.id} onClick={() => (n.blocked ? setBlocked(n, false) : setAsk({ kind: 'block', node: n }))}>{n.blocked ? t('nodes.unblock') : t('nodes.block')}</button>
              <button style={btn('#ff6b75', 'rgba(255,107,117,0.12)', busy === n.id)} disabled={busy === n.id} onClick={() => setAsk({ kind: 'remove', node: n })}>{t('nodes.remove')}</button>
            </>}
          >
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 16 }}>
              <div><div style={label}>{t('nodes.keysCount')}</div><div style={{ fontSize: 18, fontWeight: 800 }}>{n.report ? n.report.keys : '—'}</div></div>
              <div><div style={label}>{t('nodes.onlineNow')}</div><div style={{ fontSize: 18, fontWeight: 800, color: n.report?.online ? GREEN : 'var(--text-bright)' }}>{n.report ? n.report.online : '—'}</div></div>
              <div><div style={label}>{t('nodes.down')}</div><div style={{ fontSize: 18, fontWeight: 800 }}>{speed(n.report?.rxMbps)}</div></div>
              <div><div style={label}>{t('nodes.up')}</div><div style={{ fontSize: 18, fontWeight: 800 }}>{speed(n.report?.txMbps)}</div></div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 16, marginTop: 14 }}>
              <div><div style={label}>{t('nodes.address')}</div><div style={{ ...mono, fontSize: 13 }}>{[n.address, n.publicIp].filter(Boolean).join(' · ')}</div></div>
              <div><div style={label}>{t('nodes.lastSync')}</div><div style={{ fontSize: 13 }}>{when(n.lastSyncAt)}</div></div>
              <div><div style={label}>{t('nodes.added')}</div><div style={{ fontSize: 13 }}>{when(n.addedAt)}</div></div>
              <div><div style={label}>{t('nodes.id')}</div><div style={{ ...mono, fontSize: 13 }}>{n.id}</div></div>
            </div>
            <div style={{ marginTop: 14 }}>
              <div style={label}>{t('nodes.version')}</div>
              <div style={{ ...mono, fontSize: 13 }}>{n.version ?? '—'}</div>
              {n.lastOk && data?.version && n.version !== data.version && (
                <div style={{ marginTop: 6, fontSize: 12, fontWeight: 700, color: AMBER }}>
                  {n.version ? t('nodes.versionDiffers', { theirs: n.version, ours: data.version }) : t('nodes.versionUnknown')}
                </div>
              )}
            </div>
            {n.wg && (
              <div style={{ marginTop: 14 }}>
                <div style={label}>WireGuard</div>
                <div style={{ fontSize: 13 }}>{t('nodes.wgClients', { n: String(n.wg.applied) })}</div>
                {!n.wg.ok && <div style={{ marginTop: 6, fontSize: 12, fontWeight: 700, color: AMBER }}>{n.wg.error ?? t('nodes.wgFailed')}</div>}
              </div>
            )}
            <div style={{ marginTop: 14 }}>
              <div style={label}>{t('nodes.protocols')}</div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {(n.protocols ?? []).length === 0
                  ? <span style={{ fontSize: 13, color: 'var(--text-dim)' }}>{t('nodes.protocolsUnknown')}</span>
                  : (n.protocols ?? []).map(p => <span key={p} style={pill('var(--text-bright)', 'rgba(255,255,255,0.06)')}>{protocolName(p)}</span>)}
              </div>
            </div>
            {!n.lastOk && n.lastError && (
              <div style={{ marginTop: 12, fontSize: 12, color: '#ff6b75', ...mono, wordBreak: 'break-word' }}>{n.lastError}</div>
            )}
          </Fold>
        );
      })}
      {ask?.kind === 'remove' && ask.node && (
        <Ask
          title={`${t('nodes.remove')}: ${ask.node.label}`} text={t('nodes.removeConfirm', { name: ask.node.label })}
          confirmText={t('nodes.remove')} cancelText={t('modal.cancel')} danger
          onCancel={closeAsk} onConfirm={() => { const id = ask.node!.id; closeAsk(); remove(id); }}
        />
      )}
      {ask?.kind === 'block' && ask.node && (
        <Ask
          title={`${t('nodes.block')}: ${ask.node.label}`} text={t('nodes.blockConfirm', { name: ask.node.label })}
          confirmText={t('nodes.block')} cancelText={t('modal.cancel')} danger
          onCancel={closeAsk} onConfirm={() => { const n = ask.node!; closeAsk(); setBlocked(n, true); }}
        />
      )}
      {ask?.kind === 'promote' && (
        <Ask
          title={isReplaced ? t('nodes.takeBack') : t('nodes.promote')} text={isReplaced ? t('nodes.takeBackConfirm') : t('nodes.promoteConfirm')}
          confirmText={busy === 'promote' ? t('nodes.promoting') : isReplaced ? t('nodes.takeBack') : t('nodes.promote')} cancelText={t('modal.cancel')} danger
          disabled={busy === 'promote' || !takeover.trim()} error={askError}
          onCancel={() => { if (busy !== 'promote') closeAsk(); }} onConfirm={() => promote(true)}
        >
          <input
            type="password" autoComplete="off" autoFocus value={takeover}
            onChange={e => setTakeover(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && takeover.trim() && busy !== 'promote') promote(true); }}
            placeholder={t('nodes.promotePlaceholder')} style={inp} disabled={busy === 'promote'}
          />
          {busy === 'promote' && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 12, fontSize: 13, color: CYAN }}>
              <span style={{ width: 14, height: 14, borderRadius: '50%', border: `2px solid ${CYAN}`, borderTopColor: 'transparent', animation: 'nodes-spin 0.9s linear infinite', flexShrink: 0 }} />
              {t('nodes.working')}
              <style>{'@keyframes nodes-spin { to { transform: rotate(360deg); } }'}</style>
            </div>
          )}
        </Ask>
      )}
    </div>
  );
}
