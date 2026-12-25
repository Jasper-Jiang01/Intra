import type { BrowserTabInfo } from './ipc-types.ts';

type LiveDocument = Pick<BrowserTabInfo, 'id' | 'sanitizedUrl' | 'isNewTab' | 'isLoading' | 'documentVersion'>;

/** Restart can recycle tab IDs. Match the complete set in source order, never a partial set. */
export function matchResearchTabs<T extends LiveDocument>(
  sources: readonly { url: string }[],
  tabs: readonly T[],
  confirmed?: readonly Pick<LiveDocument, 'id' | 'documentVersion'>[],
): T[] | null {
  if (!sources.length || (confirmed && confirmed.length !== sources.length)) return null;
  const result: T[] = [];
  const used = new Set<string>();
  for (const [index, source] of sources.entries()) {
    const candidates = tabs.filter((tab) => !tab.isNewTab && tab.sanitizedUrl === source.url);
    const tab = candidates[0];
    if (!tab || candidates.length !== 1 || tab.isLoading || used.has(tab.id)) return null;
    const expected = confirmed?.[index];
    if (confirmed && (expected?.id !== tab.id || expected.documentVersion !== tab.documentVersion)) {
      return null;
    }
    used.add(tab.id);
    result.push(tab);
  }
  return result;
}
