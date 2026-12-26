import type { ReactNode } from 'react';
import { useI18n } from '@/i18n/index.tsx';
import { Button } from './button';

export interface PermissionDecision {
  allow: boolean;
  scope?: string;
}

export interface PermissionPreviewItem {
  id: string;
  label: string;
  meta?: string;
}

export interface PermissionRequestProps {
  agent: {
    name: string;
    model?: string;
  };
  action: string;
  target: string;
  toolIcon?: ReactNode;
  risk?: 'safe' | 'risky';
  reason?: string;
  previewTitle?: string;
  preview?: PermissionPreviewItem[];
  scopes?: string[];
  decision: PermissionDecision | null;
  onDecisionChange: (next: PermissionDecision | null) => void;
}

export function PermissionRequest({
  agent,
  action,
  target,
  toolIcon,
  risk = 'safe',
  reason,
  previewTitle,
  preview = [],
  scopes = ['once'],
  decision,
  onDecisionChange,
}: PermissionRequestProps) {
  const { locale } = useI18n();
  const isEn = locale === 'en';
  const activeScope = scopes[0] ?? 'once';

  return (
    <div className={['intra-perm', `is-${risk}`].join(' ')}>
      <div className="intra-perm__head">
        <span className="intra-perm__icon" aria-hidden="true">
          {toolIcon}
        </span>
        <div className="intra-perm__headline">
          <strong>{agent.name}</strong> {action} <span>{target}</span>
        </div>
        {agent.model ? <code className="intra-perm__model">{agent.model}</code> : null}
      </div>

      {reason ? <div className="intra-perm__reason">{reason}</div> : null}

      {preview.length > 0 ? (
        <div className="intra-perm__preview">
          {previewTitle ? <div className="intra-perm__preview-title">{previewTitle}</div> : null}
          <ul>
            {preview.map((item) => (
              <li key={item.id}>
                <span className="intra-perm__preview-label">{item.label}</span>
                {item.meta ? <span className="intra-perm__preview-meta">{item.meta}</span> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="intra-perm__foot">
        {decision ? (
          <span className={['intra-perm__verdict', decision.allow ? 'is-allow' : 'is-deny'].join(' ')}>
            {decision.allow ? (isEn ? 'Allowed once' : '已允许一次') : (isEn ? 'Denied' : '已拒绝')}
          </span>
        ) : (
          <>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => onDecisionChange({ allow: false, scope: activeScope })}
            >
              {isEn ? 'Deny' : '拒绝'}
            </Button>
            <Button
              size="sm"
              variant="primary"
              onClick={() => onDecisionChange({ allow: true, scope: activeScope })}
            >
              {isEn ? 'Allow once' : '仅允许一次'}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
