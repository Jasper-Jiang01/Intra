import {
  OBSERVATION_REGIONS,
  type ObservationRegion,
  type PageRefSnapshot,
  type ObservedPageSnapshot,
} from '@intra/browser-engine';

export function observationOptions(
  { region = 'full', sinceFingerprint }: { region?: unknown; sinceFingerprint?: unknown },
  handoffTask: unknown,
): { region: ObservationRegion; sinceFingerprint?: string } {
  if (
    !OBSERVATION_REGIONS.some((r) => r === region) ||
    (sinceFingerprint !== undefined &&
      (typeof sinceFingerprint !== 'string' || !sinceFingerprint.trim() || sinceFingerprint.length > 256)) ||
    (handoffTask !== undefined && (region !== 'full' || sinceFingerprint !== undefined))
  ) {
    throw Object.assign(new Error('Invalid observation region, baseline or handoff combination.'),
      { code: 'INVALID_ARGUMENT' });
  }
  return { region: region as ObservationRegion, sinceFingerprint };
}

/** Diff only the latest grant-local, same-region baseline. No body or draft values are cached. */
export function observationDelta(
  before: PageRefSnapshot,
  after: PageRefSnapshot,
): Pick<ObservedPageSnapshot, 'delta' | 'refs'> {
  const previous = new Map(before.refs.map(entry => [entry.ref, entry]));
  const added: string[] = [];
  const changed: string[] = [];
  const refs = after.refs.filter(entry => {
    const old = previous.get(entry.ref);
    previous.delete(entry.ref);
    if (!old) added.push(entry.ref);
    // The first token segment identifies the DOM node. The second guards raw action
    // semantics and cannot be used to infer edits to hidden or truncated labels.
    else if (before.nodeTokens?.[entry.ref]?.split(':')[0] !== after.nodeTokens?.[entry.ref]?.split(':')[0] ||
             JSON.stringify(old) !== JSON.stringify(entry)) changed.push(entry.ref);
    else return false;
    return true;
  });
  return {
    refs,
    delta: {
      added, changed, removed: [...previous.keys()],
      ...(after.contentGranted ? { textChanged: before.textDigest !== after.textDigest } : {}),
    },
  };
}
