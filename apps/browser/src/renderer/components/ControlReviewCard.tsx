import { useState } from 'react';
import { ListChecks } from 'lucide-react';
import type { AgentSessionState, ControlReview } from '@intra/runtime';
import type { BrowserTabInfo, ModelSettingsView } from '../../shared/ipc-types.ts';
import { useI18n } from '@/i18n/index.tsx';
import { Button } from './ui/button';

interface Props {
  tab: BrowserTabInfo;
  session: AgentSessionState;
  settings: ModelSettingsView | null;
  frozen: boolean;
  onConfigure: () => void;
}

export function ControlReviewCard({ tab, settings, session, frozen, onConfigure }: Props) {
  const { t } = useI18n();
  const [failure, setFailure] = useState<ControlReview>();
  const [busy, setBusy] = useState(false);
  const review = failure ?? session.controlReview;
  const current = review?.tabId === tab.id && review.documentVersion === tab.documentVersion ? review : undefined;
  const running = current?.stage === 'inspect' || current?.stage === 'verify' || current?.stage === 'recount';
  const configured = settings?.mode === 'byok' && Boolean(settings.modelId) &&
    (settings.hasApiKey || /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(settings.baseUrl));
  const needsKey = settings?.mode === 'byok' && !configured;
  const start = async () => {
    setBusy(true);
    setFailure(undefined);
    try {
      const result = await window.intra.agentSession.reviewControls(tab.id, tab.documentVersion);
      if (result.stage !== 'confirmed') setFailure(result);
    } catch {
      setFailure({ tabId: tab.id, documentVersion: tab.documentVersion, stage: 'blocked' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="browser-tasks control-review" data-review={current?.stage ?? 'idle'}
      aria-label={t('review.title')}>
      <div className="browser-task">
        <div className="browser-task-title">
          <ListChecks size={14} aria-hidden />
          <strong>{t('review.title')}</strong>
          {configured && <span title={settings.modelId}><bdi>{settings.modelId}</bdi></span>}
          {running ? (
            <Button size="xs" variant="ghost" onClick={() => void window.intra.agentSession.stop()}>
              {t('common.stop')}
            </Button>
          ) : configured ? (
            <Button size="xs" data-action="review-controls" onClick={() => void start()}
              disabled={busy || frozen || session.status === 'running' || session.takeoverActive || tab.isLoading}>
              {t('review.start')}
            </Button>
          ) : (
            <Button size="xs" variant="ghost" onClick={onConfigure}>{t('review.configure')}</Button>
          )}
        </div>
        <div className="control-review-summary" role="status">
          {current ? t(`review.${current.stage}`) : t(needsKey ? 'review.key' : 'review.hint')}
          {current?.stage === 'confirmed' && current.focus && (
            <> · {t(`review.${current.focus}`, { count: current.count ?? 0 })}</>
          )}
        </div>
      </div>
    </section>
  );
}
