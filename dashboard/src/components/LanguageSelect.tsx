'use client';
import { LANGS, useI18n, type Lang } from '@/lib/i18n';

/** Language chooser. A list, so it stays the same size however many languages there are. */
export function LanguageSelect({ style }: { style?: React.CSSProperties }) {
  const { lang, setLang, t } = useI18n();
  return (
    <select
      aria-label={t('common.language')}
      title={t('common.language')}
      value={lang}
      onChange={e => setLang(e.target.value as Lang)}
      style={{
        background: 'var(--surface)', color: 'var(--text-bright)',
        border: '1px solid var(--border-subtle)', borderRadius: 7,
        padding: '6px 8px', fontSize: 12, fontFamily: 'inherit', cursor: 'pointer', outline: 'none',
        ...style,
      }}
    >
      {LANGS.map(l => <option key={l.code} value={l.code}>{l.flag} {l.name}</option>)}
    </select>
  );
}
