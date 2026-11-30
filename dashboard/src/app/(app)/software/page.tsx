import { Suspense } from 'react';
import SoftwarePageClient from './SoftwarePageClient';

export const dynamic = 'force-dynamic';

export default function SoftwarePage() {
  return (
    <Suspense fallback={<div style={{ padding: 32, color: 'var(--text-faint)', fontSize: 13 }}>Loading…</div>}>
      <SoftwarePageClient />
    </Suspense>
  );
}
