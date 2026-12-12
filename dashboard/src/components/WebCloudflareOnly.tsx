'use client';

import { useState } from 'react';
import useSWR from 'swr';
import { apiUrl } from '@/lib/api-path';
import { fetchJson } from '@/lib/fetch-json';
import { useI18n } from '@/lib/i18n';

interface WebCfPayload {
  enabled: boolean;
  updated_at: string;
  status: { enabled: boolean; applied_at: string; error?: string } | null;
  viaCloudflare: boolean;
}

const mono = (size: number, weight: number, color: string) => ({
  fontFamily: 'var(--font-mono, ui-monospace, monospace)',
  fontSize: size,
  fontWeight: weight,
  color,
});

// Security page: let only Cloudflare reach the web port. Shown only on servers
// where the host side is installed (Cloudflare installs).
export default function WebCloudflareOnly() {
  const { t } = useI18n();
  const url = apiUrl('/api/web-cf-only');
  const { data, mutate } = useSWR<WebCfPayload>(url, (u: string) => fetchJson<WebCfPayload>(u), {
    refreshInterval: 10000,
  });
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  if (!data || !data.status) return null;
  const { enabled, status, viaCloudflare, updated_at } = data;
  const applied = status.enabled === enabled && status.applied_at >= updated_at;

  const save = async (value: boolean) => {
    setError('');
    if (value && !viaCloudflare) { setError(t('webcf.notVia')); return; }
    if (!value && !window.confirm(t('webcf.confirmOff'))) return;
    setSaving(true);
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: value }),
      });
      const body = await response.json();
      if (!response.ok) { setError(body?.error ?? t('webcf.saveFailed')); return; }
      await mutate(body as WebCfPayload, false);
    } catch {
      setError(t('webcf.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const statusLine = status.error ? `${t('webcf.hostError')} ${status.error}`
    : applied
      ? (enabled ? t('webcf.appliedOn') : t('webcf.appliedOff'))
      : t('webcf.waiting');
  const statusColor = status.error || (applied && !enabled) ? 'var(--warn, #e5a94b)'
    : applied ? 'var(--ok, #4cc38a)' : 'var(--text-dim)';

  return (
    <section style={{ borderRadius: 12, border: '1px solid var(--border-subtle)', background: 'var(--surface)', marginTop: 12 }}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        style={{
          display: 'flex', alignItems: 'center', gap: 12, width: '100%', textAlign: 'left',
          padding: '12px 16px', border: 'none', background: 'transparent', cursor: 'pointer',
          borderBottom: open ? '1px solid var(--border-subtle)' : 'none',
        }}
      >
        <span style={{ ...mono(11, 800, 'var(--text-bright)'), letterSpacing: '0.14em', textTransform: 'uppercase', whiteSpace: 'nowrap' }}>
          {t('webcf.title')}
        </span>
        <span
          style={{
            ...mono(12, 700, statusColor),
            flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
          }}
        >
          {statusLine}
        </span>
        <span aria-hidden style={{ ...mono(12, 800, 'var(--text-dim)') }}>{open ? '▲' : '▼'}</span>
      </button>
      {open ? (
        <div style={{ padding: 16, display: 'grid', gap: 14 }}>
          <div style={{ ...mono(12, 600, 'var(--text-dim)') }}>{t('webcf.subtitle')}</div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: saving ? 'default' : 'pointer', ...mono(13, 700, 'var(--text-bright)') }}>
            <input
              type="checkbox"
              checked={enabled}
              disabled={saving}
              onChange={(e) => save(e.target.checked)}
            />
            {t('webcf.enable')}
          </label>
          {!viaCloudflare ? (
            <div style={{ ...mono(12, 600, 'var(--warn, #e5a94b)') }}>{t('webcf.notVia')}</div>
          ) : null}
          <span style={{ ...mono(12, 700, error ? 'var(--danger, #ef6b5e)' : statusColor) }}>
            {error || statusLine}
          </span>
        </div>
      ) : null}
    </section>
  );
}
