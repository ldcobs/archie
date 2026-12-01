import { I18nProvider } from '@/lib/i18n';
import { InvitePageClient } from './InvitePageClient';

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <I18nProvider><InvitePageClient token={token} /></I18nProvider>;
}
