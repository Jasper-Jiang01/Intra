import { describe, expect, it } from 'vitest';
import { matchResearchTabs } from '../../apps/browser/src/shared/research-recovery.ts';

const sources = [{ url: 'https://example.org/a' }, { url: 'https://example.org/b' }];
const a = {
  id: 'tab_3', sanitizedUrl: sources[0]!.url, documentVersion: 'v1',
  isNewTab: false, isLoading: false,
};
const b = { ...a, id: 'tab_1', sanitizedUrl: sources[1]!.url };

describe('reopening research after the browser restarts', () => {
  it('uses current documents in source order regardless of recycled tab numbers', () => {
    const ready = matchResearchTabs(sources, [b, a]);
    expect(ready).toEqual([a, b]);
    expect(matchResearchTabs(sources, [a, b], ready!)).toEqual(ready);
  });

  it('refuses incomplete, loading or ambiguous source sets', () => {
    expect(matchResearchTabs(sources, [a])).toBeNull();
    expect(matchResearchTabs(sources, [a, { ...b, isLoading: true }])).toBeNull();
    expect(matchResearchTabs(sources, [a, b, { ...a, id: 'tab_9' }])).toBeNull();
    expect(matchResearchTabs([sources[0]!, sources[0]!], [a])).toBeNull();
  });

  it('invalidates confirmation when a page navigates or a tab is replaced before capture', () => {
    for (const change of [
      { documentVersion: 'v2' }, { id: 'tab_5' }, { sanitizedUrl: 'https://example.org/c' },
    ]) {
      expect(matchResearchTabs(sources, [{ ...a, ...change }, b], [a, b])).toBeNull();
    }
  });
});
