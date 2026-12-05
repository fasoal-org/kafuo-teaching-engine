/**
 * GTP DG2 (owner DEC-09): the development Teaching Model versions. Only these versions get
 * the DG2 teaching-performance prompt changes (C1–C5 of the prep doc
 * `docs/frds/kafuo-global-teaching-performance-dg2-te-j-prep-2026-12-04.md`); every pinned
 * version (g5.v1–g5.v15) and every caller without a version renders today's bytes.
 *
 * The version is the only switch (no flag, no setting). The Teaching Engine's
 * `isDevelopmentTeachingModel` (`lib/server/teaching-package/book-coverage.ts`) holds the
 * same set; a test keeps them equal.
 */
export const DEVELOPMENT_MODEL_VERSIONS: ReadonlySet<string> = new Set(['g5.v16']);

/** Whether a Teaching Model version is a development version (g5.v16 today). */
export function isDevelopmentModelVersion(version: string | null | undefined): boolean {
  return typeof version === 'string' && DEVELOPMENT_MODEL_VERSIONS.has(version);
}
