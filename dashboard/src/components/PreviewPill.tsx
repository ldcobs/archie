'use client';

import { useI18n } from '@/lib/i18n';

// Marks a feature that works but is still being tested on every install type.
export default function PreviewPill({ small = false, style }: { small?: boolean; style?: React.CSSProperties }) {
  const { t } = useI18n();
  return (
    <span
      title={t('common.previewHelp')}
      style={{
        display: 'inline-block',
        flexShrink: 0,
        fontSize: small ? 9 : 11.5,
        fontWeight: 600,
        lineHeight: 1.3,
        letterSpacing: 0,
        color: 'var(--accent)',
        background: 'var(--accent-dim)',
        border: '1px solid var(--accent)',
        borderRadius: 4,
        padding: small ? '1px 5px' : '2px 9px',
        whiteSpace: 'nowrap',
        ...style,
      }}
    >{t('common.preview')}</span>
  );
}
