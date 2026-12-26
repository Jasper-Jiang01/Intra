import { FileSearch, Plug } from 'lucide-react';
import { useState } from 'react';
import { useI18n } from '@/i18n/index.tsx';
import { Button } from './ui/button';
import { toast } from './ui/toaster';
import './start-actions.css';

export function StartActions({ frozen, pending, onConnect }: {
  frozen: boolean;
  pending: boolean;
  onConnect: () => void;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const trySample = async () => {
    setBusy(true);
    try {
      // The normal approval drawer opens when the host announces the request.
      const result = await window.intra.accessControl.triggerSimulatedRead('sample');
      if (!result.ok) toast.error(t('approval.demoFailed'));
    } catch {
      toast.error(t('approval.demoFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="start-actions">
      <Button data-action="try-sample" loading={busy} disabled={frozen || pending}
        variant="primary" icon={<FileSearch size={15} />} onClick={trySample}>
        {t('onboarding.try')}
      </Button>
      <Button data-action="connect-agent" disabled={busy} icon={<Plug size={15} />} onClick={onConnect}>
        {t('onboarding.connect')}
      </Button>
      <p>{t(frozen ? 'onboarding.frozen' : pending ? 'onboarding.pending' : 'onboarding.hint')}</p>
    </div>
  );
}
