/**
 * GTP DG4 (WP3, WP4, WP6): which Teaching Model versions may *generate* the visual
 * teaching additions of `@openmaic/dsl` 0.11.7 (`annotate`, `reveal`, `target`, `anchor`,
 * measured speech durations, split at cue). Versions are the switch (no feature flag).
 *
 * The set holds g5.v16 only, the development version (DEC-09), which joined here in the
 * change that created it (owner batch e-22, GTP DG2 C0). Every pinned version
 * (g5.v1–g5.v15) and every ungoverned generation keeps today's output:
 *
 * - `screenDevelopmentVisualActions` runs at the generation sites (generate, regenerate,
 *   insert, agent runtime). The DSL now knows the new types, so a model that invents an
 *   `annotate` would no longer be dropped by the parser; this screen drops it (and any
 *   invented `target` / `anchor` field) again, exactly as before 0.11.7.
 * - `recordsMeasuredSpeechDuration` gates the TTS batch's new duration field.
 * - `splitAtCueSelectable` gates the split-at-cue option (code only, not wired).
 */
import {
  isDevelopmentVisualAction,
  projectActionsFor,
} from '@/lib/delivery/visual-action-compatibility';
import { LESSON_BUDGET_V16_TEACHING_MODEL } from '@/lib/server/teaching-package/book-coverage';

/** The development versions that generate the DG4 additions: g5.v16 only (e-22). */
export const DEVELOPMENT_VISUAL_MODEL_VERSIONS: ReadonlySet<string> = new Set<string>([
  LESSON_BUDGET_V16_TEACHING_MODEL.version,
]);

type ModelLike = { key?: string; version?: string | null } | null | undefined;

export function allowsDevelopmentVisualActions(model: ModelLike): boolean {
  const version = model?.version;
  return typeof version === 'string' && DEVELOPMENT_VISUAL_MODEL_VERSIONS.has(version);
}

/** WP6-T1: the TTS batch records `audioProvenance.measuredDurationMs` for this version. */
export function recordsMeasuredSpeechDuration(model: ModelLike): boolean {
  return allowsDevelopmentVisualActions(model);
}

/** WP6-T3: the split-at-cue generation option may be selected for this version. */
export function splitAtCueSelectable(model: ModelLike): boolean {
  return allowsDevelopmentVisualActions(model);
}

/**
 * WP6-T1: a provenance with the clip's measured duration (ms, rounded). The SAME object
 * when there is no provenance or no finite positive duration.
 */
export function withMeasuredDuration<T extends { measuredDurationMs?: number } | undefined>(
  provenance: T,
  durationSeconds: number | null | undefined,
): T {
  if (!provenance) return provenance;
  if (typeof durationSeconds !== 'number' || !Number.isFinite(durationSeconds)) return provenance;
  if (durationSeconds <= 0) return provenance;
  return { ...provenance, measuredDurationMs: Math.round(durationSeconds * 1000) };
}

const NO_CAPABILITIES: ReadonlySet<string> = new Set();

/**
 * A generated scene as its version may keep it: for a version outside the set, every
 * DG4 addition is removed (the same projection a client without capabilities receives).
 * The SAME object when nothing is removed, so today's scenes pass through untouched.
 */
export function screenDevelopmentVisualActions<T extends { actions?: unknown }>(
  scene: T,
  model: ModelLike,
): T {
  if (allowsDevelopmentVisualActions(model) || !Array.isArray(scene.actions)) return scene;
  if (!scene.actions.some(isDevelopmentVisualAction)) return scene;
  return {
    ...scene,
    actions: projectActionsFor(scene.actions as unknown[], NO_CAPABILITIES),
  } as T;
}

/** In place, for a scene list a generation step owns (returns how many scenes changed). */
export function screenDevelopmentVisualActionsInPlace(
  scenes: Array<{ actions?: unknown }>,
  model: ModelLike,
): number {
  let changed = 0;
  for (const scene of scenes) {
    const screened = screenDevelopmentVisualActions(scene, model);
    if (screened !== scene) {
      scene.actions = screened.actions;
      changed += 1;
    }
  }
  return changed;
}
