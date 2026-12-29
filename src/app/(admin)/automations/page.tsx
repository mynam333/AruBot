import { Suspense } from 'react';
import { AutomationsPage } from '@/features/admin/automations-page';

export default function Page() {
  return (
    <Suspense fallback={null}>
      <AutomationsPage />
    </Suspense>
  );
}
