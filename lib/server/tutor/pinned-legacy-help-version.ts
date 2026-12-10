// This list applies only when Pi or legacy Help decides whether to keep its legacy behavior.
const PINNED_LEGACY_HELP_VERSIONS = new Set<string>([
  'g5.v1',
  'g5.v2',
  'g5.v3',
  'g5.v4',
  'g5.v5',
  'g5.v6',
  'g5.v7',
  'g5.v8',
  'g5.v9',
  'g5.v10',
  'g5.v11',
  'g5.v12',
  'g5.v13',
  'g5.v14',
  'g5.v15',
]);

export function isPinnedLegacyHelpVersion(version: string | null | undefined): boolean {
  return typeof version === 'string' && PINNED_LEGACY_HELP_VERSIONS.has(version);
}
