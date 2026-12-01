import { I18nProvider } from '@/lib/i18n';

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <I18nProvider>
      <div style={{ minHeight: '100vh', background: 'var(--bg)' }}>
        {children}
      </div>
    </I18nProvider>
  );
}
