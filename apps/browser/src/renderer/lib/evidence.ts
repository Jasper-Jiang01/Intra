// Bare labels are accepted for display of old records only. All lookups must
// pass the original ID, never a value derived from the formatted label.
const evidencePattern = /^(E\d+)(?:-([A-Za-z0-9_-]{16}))?$/;

export function isEvidenceId(value: string | undefined): value is string {
  return !!value && evidencePattern.test(value);
}

export function evidenceLabel(value?: string, historical = false): string {
  const match = value?.match(evidencePattern);
  if (!match) return '—';
  return historical && match[2] ? `${match[1]}·${match[2].slice(0, 5)}` : match[1]!;
}
