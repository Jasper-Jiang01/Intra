import type { PairedClientRecord } from '@intra/runtime';
import type { BrowserTabInfo } from '../../shared/ipc-types.ts';
import { Select } from '@/components/ui/select';
import { useI18n } from '@/i18n/index.tsx';

interface Props {
  tabs: BrowserTabInfo[];
  clients: PairedClientRecord[];
  disabled?: boolean;
  clientId?: string;
  value?: string;
  onChange: (id: string) => void;
}

export function TabAssignmentSelect({ tabs, clients, clientId, disabled, value, onChange }: Props) {
  const { t } = useI18n();
  const taken = new Set(clients.filter((c) => c.clientId !== clientId).map((c) => c.assignedTabId));
  const options = tabs
    .filter((tab) => !tab.isNewTab && !tab.crashed && /^https?:\/\//i.test(tab.sanitizedUrl) && !taken.has(tab.id))
    .map((tab) => ({
      value: tab.id,
      label: [tab.id, new URL(tab.sanitizedUrl).host, tab.title].filter(Boolean).join(' · '),
    }));
  return (
    <Select
      className="tab-assignment"
      label={t('access.tabLabel')}
      value={value ?? ''}
      disabled={disabled}
      onChange={onChange}
      options={[
        { value: '', label: t('access.unassigned'),
          description: t(options.length ? 'access.chooseTab' : 'access.noTabs') },
        ...options,
        ...(value && !options.some((o) => o.value === value)
          ? [{ value, label: t('access.unavailable') }] : []),
      ]}
    />
  );
}
