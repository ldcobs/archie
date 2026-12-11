'use client';
import { useI18n } from '@/lib/i18n';
import { useServerRole } from '@/lib/use-server-role';

/** On a node, one line above every page: which node this is and what it may not do. */
export default function NodeBanner() {
  const { t } = useI18n();
  const data = useServerRole();
  if (data?.role === 'replaced') {
    return (
      <div role="status" style={{ position: 'sticky', top: 0, zIndex: 20, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', padding: '8px 32px', background: 'rgba(255,107,117,0.12)', borderBottom: '1px solid rgba(255,107,117,0.4)', backdropFilter: 'blur(6px)', fontSize: 12 }}>
        <span style={{ fontWeight: 800, letterSpacing: '0.12em', textTransform: 'uppercase', color: 'rgb(255,107,117)', whiteSpace: 'nowrap' }}>{t('nodes.replaced')}</span>
        <span style={{ color: 'var(--text-bright)' }}>{t('nodes.bannerReplaced', { by: data.replaced?.by || data.replaced?.label || '—' })}</span>
      </div>
    );
  }
  if (data?.role !== 'node') return null;
  const name = [data.number ? `${t('nodes.node')} ${data.number}` : t('nodes.node'), data.label].filter(Boolean).join(' · ');
  // Red: the main has gone quiet. Amber: the main took this node out of service.
  const tone = data.quiet ? '255,107,117' : data.blocked ? '255,186,69' : '95,211,141';
  const text = data.quiet
    ? t('nodes.bannerQuiet', { time: data.lastHeardAt ? new Date(data.lastHeardAt).toLocaleString() : '—' })
    : data.blocked ? t('nodes.bannerBlocked') : t('nodes.bannerText', { main: data.main || t('nodes.mainServer') });
  return (
    <div
      role="status"
      style={{
        position: 'sticky', top: 0, zIndex: 20, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap',
        padding: '8px 32px', background: `rgba(${tone},0.12)`, borderBottom: `1px solid rgba(${tone},0.4)`,
        backdropFilter: 'blur(6px)', fontSize: 12,
      }}
    >
      <span style={{ fontWeight: 800, letterSpacing: '0.12em', textTransform: 'uppercase', color: `rgb(${tone})`, whiteSpace: 'nowrap' }}>{name}</span>
      <span style={{ color: 'var(--text-bright)' }}>{text}</span>
    </div>
  );
}
