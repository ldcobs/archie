'use client';

import { Fragment, useEffect, useRef, useState } from 'react';
import { copyText } from '@/lib/clipboard';
import useSWR from 'swr';
import {
  IconShield, IconShieldLock, IconDeviceDesktop, IconWorld, IconDatabase, IconKey,
  IconUser, IconClock, IconLock, IconCheck, IconSun,
  IconChevronRight, IconChevronUp, IconChevronDown, IconTrash, IconAlertCircle, IconRefresh, IconUserPlus, IconCopy,
  IconSettings, IconServer, IconDevices,
  IconQrcode, IconExternalLink, IconGauge,
  IconCalendar, IconDatabaseImport, IconRosetteDiscountCheck,
  IconSend, IconUpload, IconX,
} from '@tabler/icons-react';
import { apiUrl } from '@/lib/api-path';
import { profileProtocols } from '@/lib/access-profiles';
import { clientSupportsAny } from '@/lib/client-matrix';
import type { InviteSummary } from '@/lib/invite-tokens';
import type { RedactedSmtpConfig } from '@/lib/smtp-config';
import { fetchJson } from '@/lib/fetch-json';
import { useI18n } from '@/lib/i18n';
import { useTheme } from '@/lib/theme-client';
import { LanguageSelect } from '@/components/LanguageSelect';
import { SettingsCard, Field, TextInput, TextArea, Select, Segmented, Toggle } from './tab-helpers';

type ProtectionMode = 'temp-ban' | 'permanent-deny';
type TabId = 'security' | 'invites' | 'preferences' | 'system';

interface SecurityThresholds {
  attemptThreshold: number;
  attemptWindowMinutes: number;
  tempBanDays: number;
  tempBanCountBeforeEscalation: number;
  repeatWindowDays: number;
  updated_at: string;
}

interface GroupSummary { name: string; count: number }

interface SessionPayload {
  authenticated: boolean;
  setupRequired: boolean;
  user: { username: string; displayName: string; role: string } | null;
}

interface MessageState {
  ok: boolean;
  title: string;
  text: string;
  type?: 'mode' | 'threshold' | 'backup';
}

type Translate = (key: string, vars?: Record<string, string>) => string;

const daysText = (t: Translate, n: number) => t(n === 1 ? 'settings.daysOne' : 'settings.daysMany', { n: String(n) });
const minutesText = (t: Translate, n: number) => t(n === 1 ? 'settings.minutesOne' : 'settings.minutesMany', { n: String(n) });
const timesText = (t: Translate, n: number) => t(n === 1 ? 'settings.flowTimesOne' : 'settings.flowTimesMany', { n: String(n) });

// Puts React nodes into the {name} placeholders of a translated sentence, so a sentence
// with emphasised parts stays one key and each language keeps its own word order.
function fillNodes(text: string, nodes: Record<string, React.ReactNode>) {
  return text.split(/(\{\w+\})/).map((part, i) => {
    const name = /^\{(\w+)\}$/.exec(part)?.[1];
    return <Fragment key={i}>{name !== undefined && name in nodes ? nodes[name] : part}</Fragment>;
  });
}

// ─── Slider ──────────────────────────────────────────────────────────────────

function PolicySlider({
  label, description, recommended, value, min, max, unit, onChange,
}: {
  label: string; description: string; recommended: string;
  value: number; min: number; max: number; unit?: string;
  onChange: (v: number) => void;
}) {
  const { t } = useI18n();
  const pct = Math.round(((value - min) / (max - min)) * 100);
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8, marginBottom: 8 }}>
        <div style={{ flex: '1 1 0', minWidth: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-bright)', lineHeight: 1.35, marginBottom: 3 }}>{label}</div>
          <div style={{ fontSize: 11, color: 'var(--text-dim)', lineHeight: 1.4 }}>{description}</div>
        </div>
        <div style={{ textAlign: 'right', flexShrink: 0 }}>
          <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--text-bright)', lineHeight: 1 }}>{value}</div>
          {unit && <div style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-dim)', lineHeight: 1.3, marginTop: 1 }}>{unit}</div>}
        </div>
      </div>
      <div style={{ position: 'relative', height: 20, display: 'flex', alignItems: 'center', marginBottom: 6 }}>
        <div style={{ position: 'absolute', inset: '0 0 0 0', height: 4, top: '50%', transform: 'translateY(-50%)', background: 'var(--border)', borderRadius: 2 }} />
        <div style={{ position: 'absolute', left: 0, height: 4, top: '50%', transform: 'translateY(-50%)', width: `${pct}%`, background: 'var(--accent)', borderRadius: 2, transition: 'width 0.1s' }} />
        <input
          type="range" min={min} max={max} value={value}
          onChange={e => onChange(Number(e.target.value))}
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', opacity: 0, cursor: 'pointer', margin: 0 }}
        />
        <div style={{
          position: 'absolute', left: `${pct}%`, width: 14, height: 14,
          background: 'var(--accent)', borderRadius: '50%', border: '2px solid var(--bg)',
          boxShadow: '0 1px 4px rgba(0,0,0,0.25)', transform: 'translateX(-50%)',
          pointerEvents: 'none', transition: 'left 0.1s',
        }} />
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 10.5, color: 'var(--text-faint)' }}>
        <span style={{ flexShrink: 0 }}>{min}</span>
        <span style={{ color: 'var(--text-dim)', textAlign: 'center' }}>{t('settings.recommendedValue', { value: recommended })}</span>
        <span style={{ flexShrink: 0 }}>{max}</span>
      </div>
    </div>
  );
}

// ─── Effective Policy Flow + modal ────────────────────────────────────────────

function FlowRow({ icon, children, tinted }: { icon: React.ReactNode; children: React.ReactNode; tinted?: boolean }) {
  return (
    <div style={{
      display: 'flex', gap: 12, padding: '12px 14px', borderRadius: 10,
      background: tinted ? 'color-mix(in srgb, var(--accent) 7%, transparent)' : 'color-mix(in srgb, var(--surface-hover) 70%, transparent)',
      border: '1px solid var(--border-subtle)',
    }}>
      <div style={{
        width: 46, height: 46, borderRadius: 11, flexShrink: 0, background: 'var(--surface)',
        border: '1px solid var(--border-subtle)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-dim)',
      }}>{icon}</div>
      <div style={{ fontSize: 13, color: 'var(--text-dim)', lineHeight: 1.55, alignSelf: 'center' }}>{children}</div>
    </div>
  );
}

function PolicyModal({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,0.55)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
      <div onClick={e => e.stopPropagation()} style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 16, width: '100%', maxWidth: 680, maxHeight: '85vh', overflowY: 'auto', boxShadow: '0 24px 64px rgba(0,0,0,0.35)' }}>
        <div style={{ padding: '24px 28px 20px', borderBottom: '1px solid var(--border-subtle)', display: 'flex', alignItems: 'flex-start', gap: 16 }}>
          <div style={{ width: 48, height: 48, borderRadius: 13, background: 'var(--green-dim)', border: '1px solid color-mix(in srgb, var(--green) 35%, transparent)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--green)', flexShrink: 0 }}>
            <IconShield size={26} stroke={1.7} />
          </div>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 18, fontWeight: 800, color: 'var(--text-bright)', marginBottom: 4 }}>{t('settings.howTitle')}</div>
            <div style={{ fontSize: 13, color: 'var(--text-dim)', lineHeight: 1.5 }}>{t('settings.howIntro')}</div>
          </div>
          <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-faint)', fontSize: 22, lineHeight: 1, padding: 4, flexShrink: 0 }}>×</button>
        </div>
        <div style={{ padding: '24px 28px', display: 'flex', flexDirection: 'column', gap: 24 }}>
          {([
            { Icon: IconUser, color: 'var(--accent)', title: t('settings.howStep1Title'), body: t('settings.howStep1Body') },
            { Icon: IconClock, color: 'var(--green)', title: t('settings.howStep2Title'), body: t('settings.howStep2Body') },
            { Icon: IconShield, color: 'var(--amber)', title: t('settings.howStep3Title'), body: t('settings.howStep3Body') },
            { Icon: IconLock, color: 'var(--red)', title: t('settings.howStep4Title'), body: t('settings.howStep4Body') },
          ]).map(({ Icon, color, title, body }) => (
            <div key={title} style={{ display: 'flex', gap: 16 }}>
              <div style={{ width: 40, height: 40, borderRadius: 10, background: `color-mix(in srgb, ${color} 12%, transparent)`, border: `1px solid color-mix(in srgb, ${color} 25%, transparent)`, display: 'flex', alignItems: 'center', justifyContent: 'center', color, flexShrink: 0 }}>
                <Icon size={22} stroke={1.6} />
              </div>
              <div>
                <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-bright)', marginBottom: 4 }}>{title}</div>
                <div style={{ fontSize: 13, color: 'var(--text-dim)', lineHeight: 1.6 }}>{body}</div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function EffectivePolicyFlow({ form, mode, onLearnMore }: { form: SecurityThresholds; mode: ProtectionMode; onLearnMore: () => void }) {
  const { t } = useI18n();
  const b = (v: React.ReactNode) => <strong style={{ color: 'var(--text-bright)' }}>{v}</strong>;
  const dim = (v: string) => <span style={{ color: 'var(--text-faint)' }}>{v}</span>;
  const arrow = (ch: string) => <div style={{ textAlign: 'center', color: 'var(--text-faint)', fontSize: 18, lineHeight: 1, marginBlock: 2 }}>{ch}</div>;
  const permanent = mode === 'permanent-deny';
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
        <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: 1.5, color: 'var(--accent)', textTransform: 'uppercase' }}>{t('settings.effectivePolicy')}</span>
        <span style={{ fontSize: 10.5, fontWeight: 700, color: permanent ? 'var(--red)' : 'var(--green)' }}>{permanent ? t('settings.modePermanentDeny') : t('settings.modeTempBan')}</span>
      </div>
      <div style={{ fontSize: 12, color: 'var(--text-dim)', lineHeight: 1.5, marginBottom: 14 }}>
        {permanent
          ? t('settings.flowPermanentDesc')
          : t('settings.flowTempDesc')}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <FlowRow icon={<IconUser size={24} stroke={1.6} />}>{fillNodes(t('settings.flowDetect'), { count: b(timesText(t, form.attemptThreshold)), window: b(minutesText(t, form.attemptWindowMinutes)) })}</FlowRow>
        {permanent ? (
          <>
            {arrow('↓')}
            <FlowRow icon={<IconLock size={24} stroke={1.6} />} tinted>{fillNodes(t('settings.flowPermAdd'), { list: b(t('settings.flowPermList')), note: dim(t('settings.flowSurvivesNote')) })}</FlowRow>
          </>
        ) : (
          <>
            {arrow('↓')}
            <FlowRow icon={<IconClock size={24} stroke={1.6} />}>{fillNodes(t('settings.flowBlockFor'), { days: b(daysText(t, form.tempBanDays)), note: dim(t('settings.flowTempNote')) })}</FlowRow>
            {arrow('↓')}
            <FlowRow icon={<IconShield size={24} stroke={1.6} />}>{fillNodes(t('settings.flowRepeat'), { count: b(timesText(t, form.tempBanCountBeforeEscalation)), window: b(daysText(t, form.repeatWindowDays)) })}</FlowRow>
            {arrow('═')}
            <FlowRow icon={<IconLock size={24} stroke={1.6} />}>{fillNodes(t('settings.flowEscalate'), { target: b(t('settings.flowPermDeny')), note: dim(t('settings.flowAddedNote')) })}</FlowRow>
          </>
        )}
      </div>
      <div style={{ marginTop: 16 }}>
        <button onClick={onLearnMore} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0, fontSize: 12.5, color: 'var(--accent)', fontFamily: 'inherit', fontWeight: 600 }}>{t('settings.learnMore')}</button>
      </div>
    </div>
  );
}

// ─── Banner ───────────────────────────────────────────────────────────────────

function Banner({ msg }: { msg: MessageState }) {
  return (
    <div style={{
      display: 'flex', alignItems: 'flex-start', gap: 14, padding: '14px 18px', marginBottom: 20, borderRadius: 10,
      background: msg.ok ? 'color-mix(in srgb, var(--green) 8%, var(--surface))' : 'color-mix(in srgb, var(--red) 8%, var(--surface))',
      border: `1px solid ${msg.ok ? 'color-mix(in srgb, var(--green) 30%, transparent)' : 'color-mix(in srgb, var(--red) 30%, transparent)'}`,
      borderLeft: `4px solid ${msg.ok ? 'var(--green)' : 'var(--red)'}`,
    }}>
      <div style={{ width: 44, height: 44, borderRadius: '50%', flexShrink: 0, background: msg.ok ? 'color-mix(in srgb, var(--green) 18%, transparent)' : 'color-mix(in srgb, var(--red) 18%, transparent)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: msg.ok ? 'var(--green)' : 'var(--red)' }}>
        {msg.ok ? <IconShield size={22} stroke={1.8} /> : <IconAlertCircle size={22} stroke={1.8} />}
      </div>
      <div style={{ flex: 1 }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: msg.ok ? 'var(--green)' : 'var(--red)', marginBottom: 2 }}>{msg.title}</div>
        <div style={{ fontSize: 12, color: 'var(--text-dim)', lineHeight: 1.5 }}>{msg.text}</div>
      </div>
      {msg.ok && (
        <div style={{ width: 30, height: 30, borderRadius: '50%', flexShrink: 0, background: 'color-mix(in srgb, var(--green) 15%, transparent)', border: '1px solid color-mix(in srgb, var(--green) 30%, transparent)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--green)' }}>
          <IconCheck size={16} stroke={2.2} />
        </div>
      )}
    </div>
  );
}

// ─── Invite option catalogs ───────────────────────────────────────────────────

// Entries with `key` are translated when rendered; the rest are product and platform names.
interface KeyedOpt { value: string; key: string }

const keyedOptions = (t: Translate, opts: KeyedOpt[]) => opts.map(o => ({ value: o.value, label: t(o.key) }));
const keyedLabel = (t: Translate, opts: KeyedOpt[], v: string) => {
  const opt = opts.find(o => o.value === v);
  return opt ? t(opt.key) : v;
};

const PROFILE_OPTS: KeyedOpt[] = [
  { value: 'standard',    key: 'settings.profileStandard' },
  { value: 'compatible',  key: 'ak.presetCompatible' },
  { value: 'universal',   key: 'ak.presetUniversal' },
  { value: 'performance', key: 'ak.presetPerformance' },
  { value: 'cdn-safe',    key: 'ak.presetCdnSafe' },
  { value: 'legacy',      key: 'ak.presetLegacy' },
];

const EXPIRY_DAYS = ['1', '7', '14', '30'];
// '0' means no limit.
const TRAFFIC_GB = ['0', '10', '50', '100', '250', '500'];

const DEVICE_OPTS: KeyedOpt[] = [
  { value: 'single',   key: 'settings.deviceSingle' },
  { value: 'multiple', key: 'settings.deviceMultiple' },
  { value: 'approval', key: 'settings.deviceApproval' },
];

const POSTURE_OPTS: KeyedOpt[] = [
  { value: 'strict',   key: 'settings.postureStrict' },
  { value: 'balanced', key: 'settings.postureBalanced' },
  { value: 'open',     key: 'ak.postureOpen' },
];

const POLICY_OPTS: KeyedOpt[] = [
  { value: 'temp-ban',       key: 'settings.policyTempBan' },
  { value: 'permanent-deny', key: 'settings.policyPermanentDeny' },
];

// The "let the customer choose" entry (empty value) is added where the list is rendered.
const CLIENT_OPTS = [
  { value: 'hiddify',     label: 'Hiddify' },
  { value: 'amnezia',     label: 'Amnezia VPN' },
  { value: 'v2rayng',     label: 'v2rayNG' },
  { value: 'v2rayn',      label: 'v2rayN' },
  { value: 'singbox',     label: 'SingBox' },
  { value: 'clashverge',  label: 'Clash Verge' },
  { value: 'streisand',   label: 'Streisand' },
  { value: 'shadowrocket', label: 'Shadowrocket' },
  { value: 'nekoray',     label: 'NekoRay / NekoBox' },
  { value: 'wireguard',   label: 'WireGuard' },
];

const TAB_OPTS = [
  { value: 'ios',     label: 'iPhone / iPad' },
  { value: 'android', label: 'Android' },
  { value: 'windows', label: 'Windows' },
  { value: 'mac',     label: 'macOS' },
  { value: 'linux',   label: 'Linux' },
];
const EXPIRED_OPTS: KeyedOpt[] = [
  { value: 'show',     key: 'settings.handlingShowExpired' },
  { value: 'redirect', key: 'settings.handlingRedirect' },
  { value: 'hide',     key: 'settings.handlingHide' },
];
const REVOKED_OPTS: KeyedOpt[] = [
  { value: 'revoked',  key: 'invite.revokedTitle' },
  { value: 'redirect', key: 'settings.handlingRedirect' },
  { value: 'hide',     key: 'settings.handlingHide' },
];

const INVITE_STATUS_META: Record<string, { key: string; color: string; bg: string }> = {
  accepted: { key: 'settings.inviteAccepted', color: 'var(--green)', bg: 'var(--green-dim)' },
  pending:  { key: 'settings.invitePending',  color: 'var(--accent)', bg: 'color-mix(in srgb, var(--accent) 14%, transparent)' },
  expired:  { key: 'settings.inviteExpired',  color: 'var(--amber)', bg: 'var(--amber-dim)' },
  revoked:  { key: 'settings.inviteRevoked',  color: 'var(--red)', bg: 'var(--red-dim)' },
};

function inviteLinkFor(token: string) {
  const base = process.env.NEXT_PUBLIC_PUBLIC_BASE_URL
    ?? (typeof window !== 'undefined' ? window.location.origin + '/v3' : '/v3');
  return `${base}/invite/${token}`;
}

function SentInvitesCard({ invites, refresh }: { invites: InviteSummary[]; refresh: () => void }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState('');

  const accepted = invites.filter(i => i.status === 'accepted').length;
  const pending  = invites.filter(i => i.status === 'pending').length;

  const toggle = (token: string) => setSelected(s => {
    const n = new Set(s);
    if (n.has(token)) n.delete(token); else n.add(token);
    return n;
  });

  async function deleteSelected() {
    if (selected.size === 0) return;
    setBusy(true);
    try {
      await Promise.all([...selected].map(token =>
        fetch(apiUrl(`/api/invite/${token}`), { method: 'DELETE' }).catch(() => {})));
      setSelected(new Set());
      refresh();
    } finally { setBusy(false); }
  }

  function copyLink(token: string) {
    copyText(inviteLinkFor(token)).then(() => {
      setCopied(token); setTimeout(() => setCopied(''), 1500);
    });
  }

  const th: React.CSSProperties = { textAlign: 'left', fontSize: 10.5, fontWeight: 700, color: 'var(--text-faint)', textTransform: 'uppercase', letterSpacing: '0.05em', padding: '0 10px 8px', whiteSpace: 'nowrap' };
  const td: React.CSSProperties = { fontSize: 12.5, color: 'var(--text-bright)', padding: '9px 10px', borderTop: '1px solid var(--border-subtle)', whiteSpace: 'nowrap' };

  return (
    <SettingsCard
      title={t('settings.sentInvites')}
      subtitle={t('settings.sentInvitesCount', { total: String(invites.length), accepted: String(accepted), pending: String(pending) })}
      action={
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {selected.size > 0 && (
            <button onClick={deleteSelected} disabled={busy} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, fontWeight: 600, color: 'var(--red)', background: 'var(--red-dim)', border: '1px solid color-mix(in srgb, var(--red) 30%, transparent)', borderRadius: 7, padding: '4px 10px', cursor: 'pointer' }}>
              <IconTrash size={13} /> {t('settings.deleteCount', { n: String(selected.size) })}
            </button>
          )}
          <button onClick={() => setOpen(o => !o)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-dim)', display: 'flex', padding: 3 }}>
            {open ? <IconChevronUp size={16} /> : <IconChevronDown size={16} />}
          </button>
        </div>
      }
    >
      {open && (
        invites.length === 0 ? (
          <div style={{ fontSize: 12.5, color: 'var(--text-faint)', padding: '8px 2px' }}>{t('settings.noInvites')}</div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: 540 }}>
              <thead>
                <tr>
                  <th style={{ ...th, width: 28 }} />
                  <th style={th}>{t('settings.colName')}</th>
                  <th style={th}>{t('settings.access')}</th>
                  <th style={th}>{t('settings.colSent')}</th>
                  <th style={th}>{t('common.status')}</th>
                  <th style={th}>{t('settings.colCreated')}</th>
                  <th style={{ ...th, textAlign: 'right' }}>{t('settings.link')}</th>
                </tr>
              </thead>
              <tbody>
                {invites.map(inv => {
                  const sm = INVITE_STATUS_META[inv.status] ?? INVITE_STATUS_META.pending;
                  return (
                    <tr key={inv.token}>
                      <td style={{ ...td, textAlign: 'center' }}>
                        <input type="checkbox" checked={selected.has(inv.token)} onChange={() => toggle(inv.token)} style={{ cursor: 'pointer' }} />
                      </td>
                      <td style={td}>
                        {inv.usedBy ?? inv.displayName ?? <span style={{ color: 'var(--text-faint)' }}>—</span>}
                        {inv.resend && <span style={{ marginLeft: 6, fontSize: 9.5, fontWeight: 700, color: 'var(--accent)', border: '1px solid color-mix(in srgb, var(--accent) 35%, transparent)', borderRadius: 4, padding: '1px 4px' }}>{t('settings.resendBadge')}</span>}
                      </td>
                      <td style={{ ...td, color: 'var(--text-dim)' }}>{keyedLabel(t, PROFILE_OPTS, inv.profile ?? 'standard')}</td>
                      <td style={{ ...td, color: 'var(--text-dim)' }}>
                        {inv.sentVia === 'email' ? (
                          inv.emailSent
                            ? <span style={{ color: 'var(--green)' }} title={t('settings.delivered')}>{t('settings.email')} ✓</span>
                            : inv.emailError
                              ? <span style={{ color: 'var(--red)' }} title={inv.emailError}>{t('settings.email')} ✗</span>
                              : t('settings.email')
                        ) : t('settings.link')}
                      </td>
                      <td style={td}>
                        <span style={{ fontSize: 11, fontWeight: 700, color: sm.color, background: sm.bg, borderRadius: 20, padding: '2px 9px' }}>{t(sm.key)}</span>
                      </td>
                      <td style={{ ...td, color: 'var(--text-dim)' }}>{new Date(inv.createdAt).toLocaleDateString()}</td>
                      <td style={{ ...td, textAlign: 'right' }}>
                        <button onClick={() => copyLink(inv.token)} title={t('settings.copyInviteLink')} style={{ background: 'none', border: 'none', cursor: 'pointer', color: copied === inv.token ? 'var(--green)' : 'var(--text-dim)', display: 'inline-flex', padding: 3 }}>
                          {copied === inv.token ? <IconCheck size={15} /> : <IconCopy size={15} />}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      )}
    </SettingsCard>
  );
}

function SmtpSettingsCard() {
  const { t } = useI18n();
  const { data, mutate } = useSWR<{ smtp: RedactedSmtpConfig }>(apiUrl('/api/settings/smtp'), fetchJson, { dedupingInterval: 5_000 });
  const smtp = data?.smtp;

  // Draft overlay: each field shows the operator's edit if present, otherwise the
  // last fetched value. Avoids seeding-via-effect (cascading renders). Password is
  // never returned, so it's a plain draft that starts empty.
  const [hostD, setHostD] = useState<string>();
  const [portD, setPortD] = useState<string>();
  const [secureD, setSecureD] = useState<boolean>();
  const [userD, setUserD] = useState<string>();
  const [fromD, setFromD] = useState<string>();
  const [pass, setPass] = useState('');
  const [testTo, setTestTo] = useState('');
  const [busy, setBusy] = useState<'save' | 'test' | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  const host = hostD ?? smtp?.host ?? '';
  const port = portD ?? (smtp ? String(smtp.port) : '587');
  const secure = secureD ?? smtp?.secure ?? false;
  const user = userD ?? smtp?.user ?? '';
  const from = fromD ?? smtp?.from ?? '';

  async function save() {
    setBusy('save'); setNote(null);
    try {
      await fetchJson(apiUrl('/api/settings/smtp'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ host, port: Number(port), secure, user, pass, from }),
      });
      // Clear drafts so fields re-derive from the refreshed config.
      setHostD(undefined); setPortD(undefined); setSecureD(undefined);
      setUserD(undefined); setFromD(undefined); setPass('');
      await mutate();
      setNote({ ok: true, text: t('settings.smtpSaved') });
    } catch (e) {
      setNote({ ok: false, text: e instanceof Error ? e.message : t('settings.saveFailed') });
    } finally { setBusy(null); }
  }

  async function test() {
    if (!testTo) { setNote({ ok: false, text: t('settings.smtpEnterRecipient') }); return; }
    setBusy('test'); setNote(null);
    try {
      const res = await fetch(apiUrl('/api/settings/smtp'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'test', to: testTo }),
      });
      const r = await res.json();
      setNote(r.ok ? { ok: true, text: t('settings.smtpTestSent', { to: testTo }) } : { ok: false, text: r.error ?? t('settings.smtpTestFailed') });
    } catch {
      setNote({ ok: false, text: t('settings.networkErrorNote') });
    } finally { setBusy(null); }
  }

  const statusText = smtp?.configured
    ? t(smtp.source === 'env' ? 'settings.smtpActiveEnv' : 'settings.smtpActive', { from: smtp.from })
    : t('settings.smtpNotConfigured');

  return (
    <SettingsCard
      title={t('settings.smtpTitle')}
      subtitle={statusText}
    >
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 14 }}>
        <Field label={t('settings.smtpHost')} hint={t('settings.smtpHostHint')}>
          <TextInput value={host} onChange={e => setHostD(e.target.value)} placeholder="smtp.example.com" />
        </Field>
        <Field label={t('gateways.port')}>
          <TextInput value={port} onChange={e => setPortD(e.target.value)} inputMode="numeric" placeholder="587" />
        </Field>
        <Field label={t('settings.encryption')} hint={t('settings.encryptionHint')}>
          <Toggle on={secure} onChange={setSecureD} onLabel="TLS (465)" offLabel="STARTTLS (587)" />
        </Field>
        <Field label={t('settings.fromAddress')} hint={t('settings.fromAddressHint')}>
          <TextInput value={from} onChange={e => setFromD(e.target.value)} placeholder="VPN <invites@example.com>" />
        </Field>
        <Field label={t('login.username')}>
          <TextInput value={user} onChange={e => setUserD(e.target.value)} placeholder="apikey / user" autoComplete="off" />
        </Field>
        <Field label={t('login.password')} hint={smtp?.hasPass ? t('settings.passwordSetHint') : t('settings.passwordNeededHint')}>
          <TextInput type="password" value={pass} onChange={e => setPass(e.target.value)} placeholder={smtp?.hasPass ? '••••••••' : ''} autoComplete="new-password" />
        </Field>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', marginTop: 16 }}>
        <button onClick={save} disabled={busy === 'save'} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '9px 16px', border: 'none', cursor: busy ? 'wait' : 'pointer', fontFamily: 'inherit', fontSize: 13, fontWeight: 600, borderRadius: 8, background: '#3361c9', color: '#fff', opacity: busy === 'save' ? 0.7 : 1 }}>
          {busy === 'save' ? t('settings.saving') : t('settings.saveSmtp')}
        </button>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flex: '1 1 240px', minWidth: 200 }}>
          <TextInput value={testTo} onChange={e => setTestTo(e.target.value)} placeholder="you@example.com" style={{ flex: 1 }} />
          <button onClick={test} disabled={busy === 'test' || !smtp?.configured} title={smtp?.configured ? '' : t('settings.smtpSaveFirst')} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '9px 16px', cursor: busy || !smtp?.configured ? 'not-allowed' : 'pointer', fontFamily: 'inherit', fontSize: 13, fontWeight: 600, borderRadius: 8, background: 'transparent', border: '1px solid var(--border)', color: 'var(--text-dim)', whiteSpace: 'nowrap', opacity: !smtp?.configured ? 0.5 : 1 }}>
            {busy === 'test' ? t('settings.sending') : t('settings.sendTest')}
          </button>
        </div>
      </div>

      {note && (
        <div style={{ marginTop: 12, fontSize: 12.5, fontWeight: 600, color: note.ok ? 'var(--green)' : 'var(--red)' }}>{note.text}</div>
      )}
    </SettingsCard>
  );
}

// ─── Location lookups ─────────────────────────────────────────────────────────

interface GeoSettingsView { enabled: boolean; hasKey: boolean; encrypted: boolean }

function GeoSettingsCard() {
  const { t } = useI18n();
  const { data, mutate } = useSWR<{ geo: GeoSettingsView }>(apiUrl('/api/settings/lookups'), fetchJson, { dedupingInterval: 5_000 });
  const geo = data?.geo;
  const [enabledD, setEnabledD] = useState<boolean>();
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const enabled = enabledD ?? geo?.enabled ?? true;

  async function save(body: { enabled?: boolean; apiKey?: string }, done: string) {
    setBusy(true); setNote(null);
    try {
      await fetchJson(apiUrl('/api/settings/lookups'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      setEnabledD(undefined); setKey('');
      await mutate();
      setNote({ ok: true, text: done });
    } catch (e) {
      setNote({ ok: false, text: e instanceof Error ? e.message : t('settings.saveFailed') });
    } finally { setBusy(false); }
  }

  const statusText = !geo ? t('ak.loading')
    : !geo.enabled ? t('settings.geoOff')
    : geo.encrypted ? t('settings.geoOnEncrypted')
    : t('settings.geoOnPlain');

  return (
    <SettingsCard title={t('settings.geoTitle')} subtitle={statusText}>
      <div style={{ fontSize: 12.5, color: 'var(--text-dim)', lineHeight: 1.55, marginBottom: 14, maxWidth: 760 }}>
        {t('settings.geoDesc')}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14 }}>
        <Field label={t('settings.geoLookups')}>
          <Toggle on={enabled} onChange={setEnabledD} onLabel={t('settings.on')} offLabel={t('settings.off')} />
        </Field>
        <Field label={t('settings.geoKeyLabel')} hint={geo?.hasKey ? t('settings.geoKeySetHint') : t('settings.geoKeyHint')}>
          <TextInput type="password" value={key} onChange={e => setKey(e.target.value)} placeholder={geo?.hasKey ? '••••••••' : ''} autoComplete="new-password" />
        </Field>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', marginTop: 16 }}>
        <button onClick={() => save({ enabled, ...(key ? { apiKey: key } : {}) }, t('settings.geoSaved'))} disabled={busy} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '9px 16px', border: 'none', cursor: busy ? 'wait' : 'pointer', fontFamily: 'inherit', fontSize: 13, fontWeight: 600, borderRadius: 8, background: '#3361c9', color: '#fff', opacity: busy ? 0.7 : 1 }}>
          {busy ? t('settings.saving') : t('settings.geoSave')}
        </button>
        {geo?.hasKey && (
          <button onClick={() => save({ apiKey: '' }, t('settings.geoKeyRemoved'))} disabled={busy} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '9px 16px', cursor: busy ? 'wait' : 'pointer', fontFamily: 'inherit', fontSize: 13, fontWeight: 600, borderRadius: 8, background: 'transparent', border: '1px solid var(--border)', color: 'var(--text-dim)' }}>
            {t('settings.geoRemoveKey')}
          </button>
        )}
      </div>
      {note && (
        <div style={{ marginTop: 12, fontSize: 12.5, fontWeight: 600, color: note.ok ? 'var(--green)' : 'var(--red)' }}>{note.text}</div>
      )}
    </SettingsCard>
  );
}

// ─── Main ─────────────────────────────────────────────────────────────────────

export default function SettingsPageClient() {
  const { t } = useI18n();
  const { theme, setTheme } = useTheme();
  const { data: session } = useSWR<SessionPayload>(apiUrl('/api/auth/session'), fetchJson, { dedupingInterval: 2_000 });
  const { data: modeData, mutate: mutateMode } = useSWR<{ mode: ProtectionMode }>(apiUrl('/api/security-mode'), fetchJson, { dedupingInterval: 2_000 });
  const { data: thresholds, mutate: mutateThresholds } = useSWR<SecurityThresholds>(apiUrl('/api/security-thresholds'), fetchJson, { dedupingInterval: 2_000 });
  const { data: groups } = useSWR<GroupSummary[]>(apiUrl('/api/groups'), fetchJson, { dedupingInterval: 5_000 });
  const { data: invitesData, mutate: mutateInvites } = useSWR<{ invites: InviteSummary[] }>(apiUrl('/api/invite'), fetchJson, { dedupingInterval: 3_000 });

  const [activeTab, setActiveTab] = useState<TabId>('security');
  const [modeSaving, setModeSaving] = useState(false);
  const [thresholdSaving, setThresholdSaving] = useState(false);
  const [message, setMessage] = useState<MessageState | null>(null);
  const [form, setForm] = useState<SecurityThresholds | null>(null);
  const [showPolicyModal, setShowPolicyModal] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Collapse multi-column layouts on narrow viewports
  const [isNarrow, setIsNarrow] = useState(false);
  useEffect(() => {
    const check = () => setIsNarrow(window.innerWidth < 960);
    check();
    window.addEventListener('resize', check);
    return () => window.removeEventListener('resize', check);
  }, []);

  // ── Invite builder state ───────────────────────────────────────────────────
  // Sent to the server as the invite's welcome text, so it is not tied to the console language.
  const DEFAULT_WELCOME = 'Welcome! Your secure VPN access is ready — follow the steps to connect.';
  const [inviteName, setInviteName] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteGroup, setInviteGroup] = useState('Ungrouped');
  const [newGroupMode, setNewGroupMode] = useState(false);
  const [inviteProfile, setInviteProfile] = useState('standard');
  const [inviteExpiry, setInviteExpiry] = useState('7');
  const [inviteTraffic, setInviteTraffic] = useState('10');
  const [inviteDevice, setInviteDevice] = useState('single');
  const [invitePosture, setInvitePosture] = useState('balanced');
  const [invitePolicy, setInvitePolicy] = useState('temp-ban');
  const [inviteBrand, setInviteBrand] = useState('');
  const [inviteLogo, setInviteLogo] = useState('');
  const [inviteSupport, setInviteSupport] = useState('');
  const [inviteWelcome, setInviteWelcome] = useState(DEFAULT_WELCOME);
  const [inviteClient, setInviteClient] = useState('');
  const [inviteLoading, setInviteLoading] = useState(false);
  const [inviteLink, setInviteLink] = useState('');
  const [inviteToken, setInviteToken] = useState('');
  const [inviteCopied, setInviteCopied] = useState(false);
  const [inviteError, setInviteError] = useState('');
  // Onboarding experience
  const [obQr, setObQr] = useState(true);
  const [obManual, setObManual] = useState(true);
  const [obDefaultTab, setObDefaultTab] = useState('ios');
  const [obExpired, setObExpired] = useState('show');
  const [obRevoked, setObRevoked] = useState('revoked');

  async function generateInvite(channel: 'link' | 'email' = 'link') {
    // Coerce to a clean string: this is also wired directly as a button onClick,
    // so `channel` can arrive as a click event — never put that in the body
    // (JSON.stringify on a synthetic event throws and the request never sends).
    const sentVia: 'link' | 'email' = channel === 'email' ? 'email' : 'link';
    setInviteLoading(true); setInviteError(''); setInviteLink(''); setInviteToken('');
    try {
      const res = await fetch(apiUrl('/api/invite'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          group: inviteGroup || 'Ungrouped',
          displayName: inviteName || undefined,
          email: inviteEmail || undefined,
          client: effectiveClient || undefined,
          profile: inviteProfile,
          posture: invitePosture,
          securityPolicy: invitePolicy,
          expiresInDays: Number(inviteExpiry),
          trafficLimitGB: Number(inviteTraffic) || undefined,
          devicePolicy: inviteDevice,
          brand: inviteBrand || undefined,
          logo: inviteLogo || undefined,
          supportContact: inviteSupport || undefined,
          welcomeMessage: inviteWelcome || undefined,
          sentVia,
        }),
      });
      const data = await res.json();
      if (!res.ok) { setInviteError(data.error ?? t('settings.error')); return; }
      const base = (process.env.NEXT_PUBLIC_PUBLIC_BASE_URL ?? window.location.origin + '/v3');
      setInviteToken(data.token.token);
      setInviteLink(`${base}/invite/${data.token.token}`);
      mutateInvites();
      // Surface the email delivery outcome when the operator sent by email.
      if (sentVia === 'email' && data.email) {
        if (data.email.sent) {
          setMessage({ ok: true, title: t('settings.inviteEmailed'), text: t('settings.inviteEmailedText', { email: inviteEmail }) });
        } else {
          setInviteError(data.email.error ?? t('settings.emailNotSent'));
        }
      }
    } catch {
      setInviteError(t('settings.networkError'));
    } finally {
      setInviteLoading(false);
    }
  }

  function copyInviteLink() {
    copyText(inviteLink).then(() => {
      setInviteCopied(true);
      setTimeout(() => setInviteCopied(false), 2000);
    });
  }

  function onLogoChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setInviteLogo(typeof reader.result === 'string' ? reader.result : '');
    reader.readAsDataURL(file);
  }

  function sendInviteEmail() {
    if (!inviteEmail) { setInviteError(t('settings.addEmailFirst')); return; }
    // Creates the invite and delivers it by email server-side (SMTP). The POST
    // returns the delivery outcome, surfaced in generateInvite().
    void generateInvite('email');
  }

  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { if (thresholds) setForm(thresholds); }, [thresholds]);

  // Only offer clients that can import the selected access profile. If the pinned
  // client is incompatible with the current profile, treat it as "let customer choose"
  // (derived, so no state-reset effect needed).
  const inviteProtocols = profileProtocols(inviteProfile);
  const compatibleClientOpts = [
    { value: '', label: t('settings.clientCustomerChoice') },
    ...CLIENT_OPTS.filter(o => clientSupportsAny(o.value, inviteProtocols)),
  ];
  const effectiveClient = inviteClient && clientSupportsAny(inviteClient, inviteProtocols) ? inviteClient : '';

  const mode = modeData?.mode ?? 'temp-ban';

  async function saveMode(nextMode: ProtectionMode) {
    setModeSaving(true); setMessage(null);
    try {
      await fetchJson(apiUrl('/api/security-mode'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: nextMode }) });
      await mutateMode();
      const label = nextMode === 'permanent-deny' ? t('settings.modePermanentDeny') : t('settings.modeTempBan');
      setMessage({ ok: true, type: 'mode', title: t('settings.policyUpdated'), text: t('settings.policyUpdatedText', { mode: label }) });
    } catch (err) {
      setMessage({ ok: false, title: t('settings.error'), text: String(err) });
    } finally {
      setModeSaving(false);
    }
  }

  async function saveThresholds() {
    if (!form) return;
    setThresholdSaving(true); setMessage(null);
    try {
      await fetchJson(apiUrl('/api/security-thresholds'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form) });
      await mutateThresholds();
      setMessage({ ok: true, type: 'threshold', title: t('settings.thresholdsSaved'), text: t('settings.thresholdsSavedText') });
    } catch (err) {
      setMessage({ ok: false, title: t('settings.error'), text: String(err) });
    } finally {
      setThresholdSaving(false);
    }
  }

  async function importBackup(file: File) {
    setMessage(null);
    try {
      const text = await file.text();
      const result = await fetchJson<{ ok: boolean; restored: string[] }>(apiUrl('/api/backup'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: text });
      setMessage({ ok: true, type: 'backup', title: t('settings.backupRestored'), text: t('settings.backupRestoredText', { files: result.restored.join(', ') || t('settings.backupNoFiles') }) });
    } catch (err) {
      setMessage({ ok: false, title: t('settings.error'), text: String(err) });
    }
  }

  // ── shared button helpers ──────────────────────────────────────────────────
  const BTN_BLUE = '#3361c9';
  const primaryBtn = (label: string, onClick: () => void, loading = false, icon?: React.ReactNode) => (
    <button disabled={loading} onClick={onClick} style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, padding: '9px 16px', border: 'none', cursor: loading ? 'wait' : 'pointer', fontFamily: 'inherit', fontSize: 13, fontWeight: 600, borderRadius: 8, whiteSpace: 'nowrap', background: BTN_BLUE, color: '#fff', opacity: loading ? 0.7 : 1 }}>{icon}{label}</button>
  );
  const ghostStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, padding: '9px 16px', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, fontWeight: 600, borderRadius: 8, whiteSpace: 'nowrap', background: 'transparent', border: '1px solid var(--border)', color: 'var(--text-dim)' };
  const ghostBtn = (label: string, onClick: () => void, icon?: React.ReactNode) => (
    <button onClick={onClick} style={ghostStyle}>{icon}{label}</button>
  );
  const openImport = () => fileInputRef.current?.click();

  const TABS: { id: TabId; label: string; Icon: React.ComponentType<{ size?: number; stroke?: number }> }[] = [
    { id: 'security',    label: t('settings.pageTitle'),      Icon: IconShieldLock },
    { id: 'invites',     label: t('settings.tabInvites'),     Icon: IconUserPlus   },
    { id: 'preferences', label: t('settings.tabPreferences'), Icon: IconSettings   },
    { id: 'system',      label: t('settings.tabSystem'),      Icon: IconServer     },
  ];

  // ── Derived: group dropdown options ────────────────────────────────────────
  const groupOptions = (() => {
    const names = (groups ?? []).map(g => g.name);
    if (!names.includes('Ungrouped')) names.unshift('Ungrouped');
    if (inviteGroup && !newGroupMode && !names.includes(inviteGroup)) names.push(inviteGroup);
    return names.map(n => ({ value: n, label: n }));
  })();
  const profileLabel = (v: string) => keyedLabel(t, PROFILE_OPTS, v);
  const deviceLabel = (v: string) => keyedLabel(t, DEVICE_OPTS, v);
  const expiryText = daysText(t, Number(inviteExpiry));
  const iconBtnStyle: React.CSSProperties = { flexShrink: 0, width: 36, display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: 8, border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-dim)', cursor: 'pointer' };

  // ── Invitee preview (right column of Invites tab) ──────────────────────────
  const brandName = inviteBrand || t('settings.previewBrand');
  const previewBlock = (
    <SettingsCard
      title={t('settings.preview')}
      subtitle={t('settings.previewSub')}
      action={inviteLink
        ? <a href={inviteLink} target="_blank" rel="noopener noreferrer" style={{ textDecoration: 'none' }}>{ghostBtn(t('settings.viewFullPage'), () => {}, <IconExternalLink size={14} />)}</a>
        : <span style={{ fontSize: 12, color: 'var(--text-faint)' }}>{t('settings.generateToPreview')}</span>}
    >
      <div style={{ border: '1px solid var(--border)', borderRadius: 12, background: 'var(--bg)', padding: 16, display: 'flex', gap: 16, alignItems: 'flex-start' }}>
        <div style={{ width: 96, height: 96, flexShrink: 0, borderRadius: 10, border: '1px solid var(--border)', background: '#0a0a0f', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
          {inviteToken
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={apiUrl(`/api/invite/qr/${inviteToken}`)} alt={t('settings.inviteQrAlt')} width={96} height={96} style={{ display: 'block' }} />
            : <IconQrcode size={40} style={{ color: 'rgba(255,255,255,0.12)' }} />}
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {inviteLogo && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={inviteLogo} alt="" style={{ width: 22, height: 22, borderRadius: 5, objectFit: 'cover' }} />
            )}
            <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-bright)' }}>{brandName}</div>
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-dim)', marginTop: 2, lineHeight: 1.45 }}>{inviteWelcome || t('settings.previewWelcome', { brand: brandName })}</div>
          <div style={{ display: 'flex', gap: 18, marginTop: 12, flexWrap: 'wrap' }}>
            {[
              { label: t('settings.validFor'), value: expiryText },
              { label: t('user.devices'),      value: deviceLabel(inviteDevice) },
              { label: t('settings.access'),   value: profileLabel(inviteProfile) },
            ].map(s => (
              <div key={s.label}>
                <div style={{ fontSize: 10.5, color: 'var(--text-faint)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>{s.label}</div>
                <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-bright)', marginTop: 2 }}>{s.value}</div>
              </div>
            ))}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 12, fontSize: 11.5 }}>
            <span style={{ color: inviteLink ? 'var(--accent)' : 'var(--text-faint)', wordBreak: 'break-all' }}>{inviteLink || 'archie.ee/invite/…'}</span>
          </div>
        </div>
      </div>
    </SettingsCard>
  );

  // ── Tab: Invites & Onboarding ──────────────────────────────────────────────
  const invitesTab = (
    <div style={{ display: 'grid', gridTemplateColumns: isNarrow ? '1fr' : '1.5fr 1fr', gap: 18, alignItems: 'start' }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>

        <SettingsCard title={t('settings.createInvite')} subtitle={t('settings.createInviteSub')}>
          <div style={{ display: 'grid', gridTemplateColumns: isNarrow ? '1fr' : '1fr 1fr 1fr', gap: 14 }}>
            <Field label={t('keys.fieldDisplayName')} hint={t('settings.shownToInvitee')}>
              <TextInput value={inviteName} onChange={e => setInviteName(e.target.value)} placeholder="Maria" />
            </Field>
            <Field label={t('settings.emailAddress')} hint={t('settings.emailAddressHint')}>
              <TextInput type="email" value={inviteEmail} onChange={e => setInviteEmail(e.target.value)} placeholder="maria@acme.com" />
            </Field>
            <Field label={t('keys.fieldGroup')} hint={t('settings.groupHint')}>
              {newGroupMode ? (
                <div style={{ display: 'flex', gap: 6 }}>
                  <TextInput autoFocus value={inviteGroup} onChange={e => setInviteGroup(e.target.value)} placeholder={t('keys.newGroupName')} style={{ flex: 1 }} />
                  <button title={t('settings.pickExistingGroup')} onClick={() => { setNewGroupMode(false); setInviteGroup('Ungrouped'); }} style={iconBtnStyle}><IconX size={15} /></button>
                </div>
              ) : (
                <Select
                  value={inviteGroup}
                  onChange={v => { if (v === '__new__') { setNewGroupMode(true); setInviteGroup(''); } else setInviteGroup(v); }}
                  options={[...groupOptions, { value: '__new__', label: t('settings.createNewGroup') }]}
                />
              )}
            </Field>

            <Field label={t('settings.accessProfile')} hint={t('settings.accessProfileHint')}>
              <Select value={inviteProfile} onChange={setInviteProfile} options={keyedOptions(t, PROFILE_OPTS)} />
            </Field>
            <Field label={t('settings.expiresIn')} hint={t('settings.expiresInHint')}>
              <Select value={inviteExpiry} onChange={setInviteExpiry} options={EXPIRY_DAYS.map(v => ({ value: v, label: daysText(t, Number(v)) }))} />
            </Field>
            <Field label={t('settings.trafficLimitOptional')} hint={t('settings.perDevice')}>
              <Select value={inviteTraffic} onChange={setInviteTraffic} options={TRAFFIC_GB.map(v => ({ value: v, label: v === '0' ? t('settings.noLimit') : t('settings.gb', { n: v }) }))} />
            </Field>

            <Field label={t('settings.devicePolicy')} hint={t('settings.devicePolicyHint')}>
              <Segmented value={inviteDevice} onChange={setInviteDevice} options={keyedOptions(t, DEVICE_OPTS)} />
            </Field>
            <Field label={t('settings.vpnClient')} hint={t('settings.vpnClientHint')}>
              <Select value={effectiveClient} onChange={setInviteClient} options={compatibleClientOpts} />
              <a href={apiUrl('/clients')} target="_blank" rel="noopener noreferrer" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginTop: 6, fontSize: 11, color: 'var(--accent)', textDecoration: 'none' }}>
                <IconExternalLink size={12} /> {t('settings.whichApps')}
              </a>
            </Field>
            <Field label={t('ak.posture')} hint={t('settings.securityPostureHint')}>
              <Select value={invitePosture} onChange={setInvitePosture} options={keyedOptions(t, POSTURE_OPTS)} />
            </Field>
            <Field label={t('invite.securityPolicy')} hint={t('settings.securityPolicyHint')}>
              <Select value={invitePolicy} onChange={setInvitePolicy} options={keyedOptions(t, POLICY_OPTS)} />
            </Field>
            <Field label={t('settings.customerBrand')} hint={t('settings.customerBrandHint')}>
              <TextInput value={inviteBrand} onChange={e => setInviteBrand(e.target.value)} placeholder="Acme Corp" />
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 }}>
                {inviteLogo ? (
                  <>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={inviteLogo} alt={t('settings.brandLogoAlt')} style={{ width: 26, height: 26, borderRadius: 5, objectFit: 'cover', border: '1px solid var(--border)' }} />
                    <button onClick={() => setInviteLogo('')} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-dim)', fontSize: 11.5, fontFamily: 'inherit', padding: 0 }}>{t('settings.removeLogo')}</button>
                  </>
                ) : (
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '5px 10px', borderRadius: 7, border: '1px solid var(--border)', cursor: 'pointer', fontSize: 11.5, fontWeight: 600, color: 'var(--text-dim)' }}>
                    <IconUpload size={13} /> {t('settings.uploadLogo')}
                    <input type="file" accept="image/*" style={{ display: 'none' }} onChange={onLogoChange} />
                  </label>
                )}
              </div>
            </Field>
            <Field label={t('settings.supportContact')} hint={t('settings.shownOnInvitePage')}>
              <TextInput value={inviteSupport} onChange={e => setInviteSupport(e.target.value)} placeholder="support@acme.com" />
            </Field>

            <Field label={t('settings.welcomeMessage')} hint={t('settings.welcomeHint', { count: String(inviteWelcome.length) })} span>
              <TextArea value={inviteWelcome} maxLength={120} rows={2} onChange={e => setInviteWelcome(e.target.value)} placeholder={DEFAULT_WELCOME} />
            </Field>
          </div>

          <div style={{ marginTop: 18, paddingTop: 16, borderTop: '1px solid var(--border-subtle)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 6 }}>
              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-bright)' }}>{t('settings.generatedLink')}</div>
              {inviteLink
                ? <div style={{ fontSize: 11.5, color: 'var(--green)' }}><span style={{ marginRight: 4 }}>●</span>{t('settings.linkReady', { days: expiryText })}</div>
                : <div style={{ fontSize: 11.5, color: 'var(--text-faint)' }}>{t('settings.linkReadyToShare')}</div>}
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
              <div style={{ flex: 1, minWidth: 0, padding: '9px 11px', background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 12, color: inviteLink ? 'var(--accent)' : 'var(--text-faint)', wordBreak: 'break-all' }}>
                {inviteLink || t('settings.generateToSee')}
              </div>
              <button onClick={copyInviteLink} disabled={!inviteLink} style={{ flexShrink: 0, padding: '0 12px', borderRadius: 8, border: '1px solid var(--border)', background: inviteCopied ? 'var(--green-dim)' : 'transparent', color: inviteCopied ? 'var(--green)' : 'var(--text-dim)', cursor: inviteLink ? 'pointer' : 'default', opacity: inviteLink ? 1 : 0.5 }}>
                {inviteCopied ? <IconCheck size={15} /> : <IconCopy size={15} />}
              </button>
            </div>
            {inviteError && <div style={{ marginTop: 10, fontSize: 12, color: 'var(--red)' }}><IconAlertCircle size={13} style={{ verticalAlign: 'middle', marginRight: 4 }} />{inviteError}</div>}
            <div style={{ display: 'flex', gap: 8, marginTop: 14, flexWrap: 'wrap' }}>
              {primaryBtn(inviteLoading ? t('ak.inviteGenerating') : t('settings.generateLink'), () => generateInvite('link'), inviteLoading, <IconUserPlus size={15} />)}
              {ghostBtn(t('settings.copyLink'), copyInviteLink, <IconCopy size={15} />)}
              {inviteLink && ghostBtn(t('settings.sendViaEmail'), sendInviteEmail, <IconSend size={15} />)}
              {inviteLink
                ? <a href={inviteLink} target="_blank" rel="noopener noreferrer" style={{ textDecoration: 'none' }}>{ghostBtn(t('settings.previewOnboarding'), () => {}, <IconExternalLink size={15} />)}</a>
                : ghostBtn(t('settings.previewOnboarding'), () => {}, <IconExternalLink size={15} />)}
            </div>
          </div>
        </SettingsCard>

        <SentInvitesCard invites={invitesData?.invites ?? []} refresh={mutateInvites} />

        <SmtpSettingsCard />

        <GeoSettingsCard />

        <SettingsCard title={t('settings.onboardingTitle')} subtitle={t('settings.onboardingSub')}>
          <div style={{ display: 'grid', gridTemplateColumns: isNarrow ? '1fr 1fr' : 'repeat(2, auto) 1fr 1fr 1fr', gap: 16, alignItems: 'start' }}>
            <div>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-bright)', marginBottom: 8 }}>{t('settings.qrCode')}</div>
              <Toggle on={obQr} onChange={setObQr} onLabel={t('settings.enabled')} offLabel={t('settings.disabled')} />
            </div>
            <div>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-bright)', marginBottom: 8 }}>{t('settings.showManual')}</div>
              <Toggle on={obManual} onChange={setObManual} onLabel={t('settings.shown')} offLabel={t('settings.hidden')} />
            </div>
            <Field label={t('settings.defaultTab')} hint={t('settings.defaultTabHint')}>
              <Select value={obDefaultTab} onChange={setObDefaultTab} options={TAB_OPTS} />
            </Field>
            <Field label={t('settings.expiredHandling')} hint={t('settings.whatInviteesSee')}>
              <Select value={obExpired} onChange={setObExpired} options={keyedOptions(t, EXPIRED_OPTS)} />
            </Field>
            <Field label={t('settings.revokedHandling')} hint={t('settings.whatInviteesSee')}>
              <Select value={obRevoked} onChange={setObRevoked} options={keyedOptions(t, REVOKED_OPTS)} />
            </Field>
          </div>
        </SettingsCard>

        <SettingsCard title={t('settings.summaryTitle')} subtitle={t('settings.summarySub')}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8 }}>
            {[
              { Icon: IconUser,     label: t('settings.userInGroup'), value: inviteGroup || 'Ungrouped' },
              { Icon: IconRosetteDiscountCheck, label: t('settings.accessProfile'), value: profileLabel(inviteProfile) },
              { Icon: IconShieldLock, label: t('ak.posture'), value: keyedLabel(t, POSTURE_OPTS, invitePosture) },
              { Icon: IconLock,     label: t('invite.securityPolicy'), value: keyedLabel(t, POLICY_OPTS, invitePolicy) },
              { Icon: IconDevices,  label: t('settings.devicePolicy'), value: deviceLabel(inviteDevice) },
              { Icon: IconCalendar, label: t('settings.expiresIn'),    value: expiryText },
              { Icon: IconGauge,    label: t('invite.trafficLimit'), value: inviteTraffic === '0' ? t('settings.noLimit') : t('settings.gbPerDevice', { n: inviteTraffic }) },
            ].map((s) => (
              <div key={s.label} style={{ display: 'flex', alignItems: 'center', gap: 9, padding: '10px 12px', borderRadius: 10, background: 'color-mix(in srgb, var(--surface-hover) 70%, transparent)', border: '1px solid var(--border-subtle)', minWidth: 0 }}>
                <div style={{ width: 34, height: 34, borderRadius: 9, flexShrink: 0, background: 'var(--surface)', border: '1px solid var(--border-subtle)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--accent)' }}>
                  <s.Icon size={17} stroke={1.7} />
                </div>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 10, color: 'var(--text-faint)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>{s.label}</div>
                  <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-bright)', lineHeight: 1.3, overflowWrap: 'anywhere' }}>{s.value}</div>
                </div>
              </div>
            ))}
          </div>
          <div style={{ marginTop: 12, fontSize: 11.5, color: 'var(--text-dim)', display: 'flex', alignItems: 'center', gap: 6 }}>
            <IconAlertCircle size={13} style={{ color: 'var(--text-faint)' }} />
            {t('settings.summaryNote')}
          </div>
        </SettingsCard>
      </div>

      <div>{previewBlock}</div>
    </div>
  );

  // ── Tab: Security Policy ───────────────────────────────────────────────────
  const securityTab = (
    <div style={{ display: 'grid', gridTemplateColumns: isNarrow ? '1fr' : '1.4fr 1fr', gap: 18, alignItems: 'start' }}>
      <SettingsCard
        title={t('invite.securityPolicy')}
        subtitle={t('settings.securitySub')}
        action={<span style={{ fontSize: 11, fontWeight: 700, padding: '3px 10px', borderRadius: 20, background: mode === 'permanent-deny' ? 'var(--red-dim)' : 'var(--green-dim)', border: `1px solid ${mode === 'permanent-deny' ? 'color-mix(in srgb, var(--red) 30%, transparent)' : 'color-mix(in srgb, var(--green) 30%, transparent)'}`, color: mode === 'permanent-deny' ? 'var(--red)' : 'var(--green)' }}>{mode === 'permanent-deny' ? t('settings.modePermanentDeny') : t('settings.modeTempBan')}</span>}
      >
        <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: 1.5, textTransform: 'uppercase', color: 'var(--text-dim)', marginBottom: 10 }}>{t('settings.protectionMode')}</div>
        <div style={{ display: 'flex', borderRadius: 9, overflow: 'hidden', border: '1px solid var(--border)', marginBottom: 20 }}>
          {([['temp-ban', t('settings.modeTempBan'), <IconShield key="s" size={17} stroke={1.8} />], ['permanent-deny', t('settings.modePermanentDeny'), <IconLock key="l" size={17} stroke={1.8} />]] as const).map(([target, label, icon]) => {
            const active = mode === target;
            const danger = target === 'permanent-deny';
            return (
              <button key={target} disabled={modeSaving} onClick={() => saveMode(target)} style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 7, padding: '10px 18px', border: 'none', cursor: modeSaving ? 'wait' : 'pointer', fontFamily: 'inherit', fontSize: 13, fontWeight: 600, background: active ? (danger ? '#cf4636' : '#1f9d57') : 'transparent', color: active ? '#fff' : 'var(--text-dim)' }}>{icon}{label}</button>
            );
          })}
        </div>

        {form && (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: isNarrow ? '1fr' : '1fr 1fr 1fr', gap: 18, marginBottom: 20 }}>
              <PolicySlider label={t('settings.loginThreshold')} description={t('settings.loginThresholdDesc')} recommended="5" value={form.attemptThreshold} min={1} max={20} unit={t('settings.unitAttempts')} onChange={v => setForm({ ...form, attemptThreshold: v })} />
              <PolicySlider label={t('settings.detectionWindow')} description={t('settings.detectionWindowDesc')} recommended={`10 ${t('settings.unitMin')}`} value={form.attemptWindowMinutes} min={1} max={60} unit={t('settings.unitMin')} onChange={v => setForm({ ...form, attemptWindowMinutes: v })} />
              <div style={{ opacity: mode === 'permanent-deny' ? 0.4 : 1, pointerEvents: mode === 'permanent-deny' ? 'none' : 'auto' }}>
                <PolicySlider label={t('settings.banDuration')} description={t('settings.banDurationDesc')} recommended={daysText(t, 7)} value={form.tempBanDays} min={1} max={30} unit={t('settings.unitDays')} onChange={v => setForm({ ...form, tempBanDays: v })} />
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: isNarrow ? '1fr' : '1fr 1fr', gap: 14, marginBottom: mode === 'permanent-deny' ? 8 : 20, opacity: mode === 'permanent-deny' ? 0.4 : 1, pointerEvents: mode === 'permanent-deny' ? 'none' : 'auto' }}>
              <Field label={t('settings.escalationRule')} hint={t('settings.escalationRuleHint')}>
                <Select value={String(form.tempBanCountBeforeEscalation)} onChange={v => setForm({ ...form, tempBanCountBeforeEscalation: Number(v) })} options={[1, 2, 3, 4, 5].map(n => ({ value: String(n), label: t(n === 1 ? 'settings.escalateAfterOne' : 'settings.escalateAfterMany', { n: String(n) }) }))} />
              </Field>
              <Field label={t('settings.repeatOffenderWindow')} hint={t('settings.repeatWindowHint')}>
                <Select value={String(form.repeatWindowDays)} onChange={v => setForm({ ...form, repeatWindowDays: Number(v) })} options={[7, 14, 30, 60, 90].map(n => ({ value: String(n), label: daysText(t, n) }))} />
              </Field>
            </div>
            {mode === 'permanent-deny' && (
              <div style={{ fontSize: 11.5, color: 'var(--text-faint)', marginBottom: 20, display: 'flex', alignItems: 'center', gap: 6 }}>
                <IconAlertCircle size={13} />{t('settings.permanentNote')}
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderTop: '1px solid var(--border-subtle)', paddingTop: 16, gap: 8 }}>
              <button onClick={() => { if (thresholds) setForm(thresholds); }} style={{ display: 'flex', alignItems: 'center', gap: 6, background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-dim)', fontSize: 12, fontWeight: 600 }}>
                <IconRefresh size={14} stroke={1.9} />{t('settings.resetToDefaults')}
              </button>
              {primaryBtn(thresholdSaving ? t('settings.saving') : t('settings.saveSecurityPolicy'), saveThresholds, thresholdSaving, <IconLock size={14} stroke={1.9} />)}
            </div>
          </>
        )}
      </SettingsCard>

      <SettingsCard pad={false}>
        <div style={{ padding: 18 }}>
          {form && <EffectivePolicyFlow form={form} mode={mode} onLearnMore={() => setShowPolicyModal(true)} />}
        </div>
      </SettingsCard>
    </div>
  );

  // ── Tab: Preferences ───────────────────────────────────────────────────────
  const preferencesTab = (
    <div style={{ display: 'grid', gridTemplateColumns: isNarrow ? '1fr' : '1fr 1fr', gap: 18, alignItems: 'start' }}>
      <SettingsCard title={t('settings.appearance')} subtitle={t('settings.appearanceSub')}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginBottom: 16 }}>
          <IconDeviceDesktop size={28} stroke={1.5} style={{ color: 'var(--accent)' }} />
          <div style={{ width: 38, height: 38, borderRadius: '50%', border: '1px solid var(--border)', background: 'var(--surface)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--amber)' }}>
            <IconSun size={17} stroke={1.7} />
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          {(['dark', 'light'] as const).map(code => (
            <button key={code} onClick={() => setTheme(code)} style={{ padding: '8px 22px', borderRadius: 8, cursor: 'pointer', fontFamily: 'inherit', fontSize: 12.5, fontWeight: 600, border: '1px solid var(--border)', background: theme === code ? 'var(--accent)' : 'transparent', color: theme === code ? '#fff' : 'var(--text-dim)' }}>{code === 'dark' ? t('settings.dark') : t('settings.light')}</button>
          ))}
        </div>
      </SettingsCard>

      <SettingsCard title={t('settings.language')} subtitle={t('settings.languageSub')}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginBottom: 16 }}>
          <IconWorld size={28} stroke={1.5} style={{ color: 'var(--accent)' }} />
        </div>
        <LanguageSelect />
      </SettingsCard>
    </div>
  );

  // ── Tab: System ────────────────────────────────────────────────────────────
  const sysCardStyle: React.CSSProperties = { border: '1px solid var(--border)', borderRadius: 14, background: 'var(--surface)', padding: 18, display: 'flex', flexDirection: 'column', height: '100%', boxSizing: 'border-box' };
  const sysDescStyle: React.CSSProperties = { fontSize: 12, color: 'var(--text-dim)', lineHeight: 1.55, flex: 1, marginBottom: 16 };
  const fullGhost: React.CSSProperties = { ...ghostStyle, width: '100%' };
  const systemTab = (
    <div style={{ display: 'grid', gridTemplateColumns: isNarrow ? '1fr' : '1fr 1fr 1fr', gap: 18, alignItems: 'stretch' }}>
      <div style={sysCardStyle}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 }}>
          <IconDatabase size={24} stroke={1.6} style={{ color: 'var(--accent)' }} />
          <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-bright)' }}>{t('settings.backups')}</div>
          <span style={{ marginLeft: 'auto', fontSize: 9.5, fontWeight: 800, padding: '2px 7px', borderRadius: 4, background: 'var(--surface-hover)', color: 'var(--text-dim)', border: '1px solid var(--border)' }}>{t('settings.adminBadge').toUpperCase()}</span>
        </div>
        <div style={sysDescStyle}>{t('settings.backupsCardDesc')}</div>
        <div style={{ display: 'flex', gap: 8 }}>
          <a href={apiUrl('/api/backup')} style={{ textDecoration: 'none', flex: 1 }}><span style={fullGhost}>{t('header.export')}</span></a>
          <button onClick={openImport} style={{ ...ghostStyle, flex: 1 }}>{t('header.import')}</button>
        </div>
        <input ref={fileInputRef} type="file" accept=".json" style={{ display: 'none' }} onChange={async e => { const file = e.target.files?.[0]; if (file) await importBackup(file); e.currentTarget.value = ''; }} />
      </div>

      <div style={sysCardStyle}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 }}>
          <IconKey size={24} stroke={1.6} style={{ color: 'var(--accent)' }} />
          <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-bright)' }}>{t('settings.accessKeys')}</div>
        </div>
        <div style={sysDescStyle}>{fillNodes(t('settings.signedInAs'), {
          name: <strong style={{ color: 'var(--text-bright)' }}>{session?.user?.displayName || session?.user?.username || '—'}</strong>,
          role: session?.user?.role ?? t('settings.roleUnknown'),
        })}</div>
        <a href={apiUrl('/keys')} style={{ textDecoration: 'none' }}><span style={fullGhost}>{t('settings.manageAccess')}<IconChevronRight size={14} /></span></a>
      </div>

      <div style={sysCardStyle}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 }}>
          <IconDatabaseImport size={24} stroke={1.6} style={{ color: 'var(--accent)' }} />
          <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-bright)' }}>{t('settings.restoreTitle')}</div>
        </div>
        <div style={sysDescStyle}>{t('settings.restoreDesc')}</div>
        <button onClick={openImport} style={fullGhost}><IconRefresh size={14} />{t('settings.restoreSystem')}</button>
      </div>
    </div>
  );

  // ── Page ───────────────────────────────────────────────────────────────────
  return (
    <div style={{ padding: isNarrow ? '16px 14px 28px' : '20px 24px 32px' }}>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 16, gap: 10, flexWrap: 'wrap' }}>
        <div>
          <h1 style={{ fontSize: 22, fontWeight: 800, color: 'var(--text-bright)', margin: 0, marginBottom: 5 }}>{t('sidebar.navSettings')}</h1>
          <p style={{ fontSize: 13, color: 'var(--text-dim)', margin: 0 }}>{t('settings.pageIntro')}</p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexShrink: 0 }}>
          {session?.user?.role && (
            <span style={{ fontSize: 11.5, fontWeight: 700, padding: '4px 12px', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text-dim)', background: 'var(--surface)', textTransform: 'capitalize' }}>{session.user.role}</span>
          )}
          <span style={{ fontSize: 11.5, fontWeight: 700, padding: '4px 12px', borderRadius: 6, background: mode === 'permanent-deny' ? 'var(--red-dim)' : 'var(--green-dim)', border: `1px solid ${mode === 'permanent-deny' ? 'color-mix(in srgb, var(--red) 35%, transparent)' : 'color-mix(in srgb, var(--green) 35%, transparent)'}`, color: mode === 'permanent-deny' ? 'var(--red)' : 'var(--green)' }}>{mode === 'permanent-deny' ? t('settings.modePermanentDeny') : t('security.tempBan')}</span>
        </div>
      </div>

      {/* Tab bar */}
      <div style={{ display: 'flex', gap: 4, borderBottom: '1px solid var(--border)', marginBottom: 22, overflowX: 'auto', scrollbarWidth: 'none' }}>
        {TABS.map(({ id, label, Icon }) => {
          const active = activeTab === id;
          return (
            <button key={id} onClick={() => setActiveTab(id)} style={{
              display: 'flex', alignItems: 'center', gap: 7, padding: '11px 16px', cursor: 'pointer',
              fontFamily: 'inherit', fontSize: 13.5, fontWeight: 600, whiteSpace: 'nowrap', flexShrink: 0,
              background: 'none', border: 'none', borderBottom: `2px solid ${active ? 'var(--accent)' : 'transparent'}`,
              color: active ? 'var(--text-bright)' : 'var(--text-dim)', marginBottom: -1,
            }}>
              <Icon size={17} stroke={1.7} />{label}
            </button>
          );
        })}
      </div>

      {message && <Banner msg={message} />}

      {activeTab === 'security' && securityTab}
      {activeTab === 'invites' && invitesTab}
      {activeTab === 'preferences' && preferencesTab}
      {activeTab === 'system' && systemTab}

      {showPolicyModal && <PolicyModal onClose={() => setShowPolicyModal(false)} />}
    </div>
  );
}
