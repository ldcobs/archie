'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { useUpdateNotice } from '@/lib/use-update-notice';

/** On the Dashboard page, one line when a newer release has been published. */
export default function UpdateBanner() {
  const { t } = useI18n();
  const pathname = usePathname();
  const update = useUpdateNotice();
  if (!update || pathname !== '/') return null;
  return (
    <div
      role="status"
      style={{
        display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', padding: '8px 32px', fontSize: 12,
        background: 'var(--amber-dim)', borderBottom: '1px solid var(--amber)',
      }}
    >
      <span style={{ fontWeight: 800, letterSpacing: '0.12em', textTransform: 'uppercase', color: 'var(--amber)', whiteSpace: 'nowrap' }}>{t('sidebar.update')}</span>
      <span style={{ color: 'var(--text-bright)' }}>{t('update.bannerText', { latest: update.latest ?? '', installed: update.installed })}</span>
      <Link href="/software" style={{ color: 'var(--accent)', fontWeight: 600 }}>{t('update.bannerLink')}</Link>
    </div>
  );
}
