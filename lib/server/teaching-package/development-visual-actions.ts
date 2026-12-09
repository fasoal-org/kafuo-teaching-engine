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
 * - `recordsMeasuredSpeechDuration` gates the new duration field: the TTS batch and (GT-10)
 *   the scene paths (regeneration, insertion, audio repair) through `synthesizeSceneNarration`.
 * - `splitAtCueSelectable` gates split at cue. GTP fix-plan V1.1 E3 (plan §5 E3, which
 *   overturns lead decision Q7 for g5.v16): on that version the same screen places the
 *   model's capped mid-sentence anchors by splitting the narration before TTS
 *   (`placeAuthoredCues`); no g5.v16 scene leaves the screen with an `anchor`.
 * - V1.1 E1: a model-written `until` on a g5.v16 mark is removed by the same screen
 *   (runtime support only; no generation path writes it).
 * - The last step, for every version: a `wb_refer` or a `groupId` the write boundary would
 *   refuse is removed (`screenBoardContract`), so a model's slip never fails a scene.
 */
import { boardContractIssues, isActionType, type StageTeachingMode } from '@openmaic/dsl';

import { placeAuthoredCues } from '@/lib/choreography/authored-cues';
import {
  isDevelopmentVisualAction,
  projectActionsFor,
} from '@/lib/delivery/visual-action-compatibility';
import { createLogger } from '@/lib/logger';
import {
  isDevelopmentTeachingModel,
  LESSON_BUDGET_V16_TEACHING_MODEL,
} from '@/lib/server/teaching-package/book-coverage';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import {
  sacredSpeechCutRefusal,
  type SacredQuote,
  type SacredSceneLike,
} from '@/lib/server/teaching-package/sacred-text';

const log = createLogger('DevelopmentVisualActions');

/** The development versions that generate the DG4 additions: g5.v16 only (e-22). */
export const DEVELOPMENT_VISUAL_MODEL_VERSIONS: ReadonlySet<string> = new Set<string>([
  LESSON_BUDGET_V16_TEACHING_MODEL.version,
]);

type ModelLike = { key?: string; version?: string | null } | null | undefined;

export function allowsDevelopmentVisualActions(model: ModelLike): boolean {
  const version = model?.version;
  return typeof version === 'string' && DEVELOPMENT_VISUAL_MODEL_VERSIONS.has(version);
}

/** Whiteboard-Only uses the approved development lineage for qualification and review. */
export function assertWhiteboardModelForMode(
  mode: StageTeachingMode | null | undefined,
  model: ModelLike,
): void {
  if (mode !== 'whiteboard' || isDevelopmentTeachingModel(model)) return;
  throw new TeachingPackageError(
    'SCENE_RUNTIME_UNAVAILABLE',
    'Whiteboard-Only requires the g5.v16 Teaching Model',
  );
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
 * GTP DG4-L5/L6 (G-9): the lecture board fields only the development version generates.
 * They are not delivery-list entries: a learner read and the export drop every `wb_*`
 * Action already (d-12), so only generation screens them.
 */
export const BOARD_ADDITION_FIELDS: Readonly<Record<string, readonly string[]>> = {
  // DG4-L5 formation; DG4-L6 T4 regions; P6 RN-55 board drawing anchors. The expandable
  // board: `groupId` on the five drawing types that may carry it.
  wb_draw_text: ['formation', 'region', 'anchor', 'groupId'],
  wb_draw_latex: ['formation', 'region', 'anchor', 'groupId'],
  // DG4-L6 T1: element-bound connectors.
  wb_draw_line: ['from', 'to', 'relation', 'label', 'region', 'anchor', 'groupId'],
  wb_draw_shape: ['region', 'anchor', 'groupId'],
  wb_draw_table: ['region', 'anchor', 'groupId'],
  wb_delete: ['anchor'],
};

/**
 * DG4-L6 T3: the board verbs only the development version generates (dropped elsewhere).
 * The expandable board adds the teaching-target reference, `wb_refer`.
 * GTP final review fix 3: both board lists are mirrored in `@openmaic/generation`
 * (`screenNonDevelopmentActions`, applied at the parse); a parity test keeps them equal.
 */
export const BOARD_ADDITION_ACTIONS: ReadonlySet<string> = new Set(['wb_transform', 'wb_refer']);

/** One action without the board additions (`null`: not kept); the SAME object when none. */
function withoutBoardAdditions(action: unknown): unknown {
  if (typeof action !== 'object' || action === null) return action;
  const type = (action as { type?: unknown }).type as string;
  if (BOARD_ADDITION_ACTIONS.has(type)) return null;
  const fields = BOARD_ADDITION_FIELDS[type];
  if (!fields || !fields.some((field) => field in action)) return action;
  const next: Record<string, unknown> = { ...(action as Record<string, unknown>) };
  for (const field of fields) delete next[field];
  return next;
}

/** An action list without the board additions; the SAME array when nothing changes. */
function screenBoardAdditions(actions: readonly unknown[]): unknown[] {
  let changed = false;
  const out: unknown[] = [];
  for (const action of actions) {
    const next = withoutBoardAdditions(action);
    if (next !== action) changed = true;
    if (next !== null) out.push(next);
  }
  return changed ? out : (actions as unknown[]);
}

/** What the generation site knows about the lesson's sacred text (E-review B1). */
export interface DevelopmentScreenOptions {
  /**
   * The lesson's source quotes, as the narration strip of the same site reads them (`[]`
   * for a package without pins). Absent: no speech is cut at all (fail closed).
   */
  sacredQuotes?: readonly SacredQuote[];
}

const UNTIL_MARK_TYPES: ReadonlySet<string> = new Set(['annotate', 'reveal']);

/**
 * GTP fix-plan V1.1 E1 (lead ruling, 6 Dec): no prompt asks for `until`, so one the model
 * writes on a mark is removed here, silently, before validation: the mark is kept and
 * nothing is refused or marked (before E1 the field was ignored). The SAME array when no
 * mark carries one. Hand-authored `until` (editor saves) never passes this screen.
 */
function isUnendableUntilTarget(action: unknown): boolean {
  if (typeof action !== 'object' || action === null) return true;
  const record = action as { type?: unknown; conditional?: unknown };
  if (typeof record.type !== 'string') return true;
  if (record.type.startsWith('wb_')) return true;
  return record.type === 'activity' && record.conditional !== undefined;
}

/**
 * GTP V1.1 P6 (E1 authoring): validate model-authored `until` on `annotate` and `reveal`
 * against the exact legality rules enforced by `action-validation.ts`:
 * - non-empty string naming a strictly later action in the same scene;
 * - target is not a board action (`wb_*`) or conditional recheck activity;
 * - at least one `speech` action stands strictly between the mark and its target.
 * Legal `until` targets are preserved so generated lessons author selective annotation
 * removal and re-hide; illegal `until` targets are stripped safely without dropping the
 * mark. The SAME array when nothing changes.
 */
function screenModelUntil(actions: readonly unknown[]): unknown[] {
  let changed = false;
  const out = actions.map((action, at) => {
    if (typeof action !== 'object' || action === null || !('until' in action)) return action;
    const record = action as Record<string, unknown>;
    if (!UNTIL_MARK_TYPES.has(record.type as string)) return action;
    const until = record.until;
    let legal = false;
    if (typeof until === 'string' && until.trim() !== '') {
      const targetIndex = actions.findIndex(
        (candidate, index) =>
          index > at &&
          typeof candidate === 'object' &&
          candidate !== null &&
          (candidate as { id?: unknown }).id === until,
      );
      if (
        targetIndex > at &&
        !isUnendableUntilTarget(actions[targetIndex]) &&
        actions
          .slice(at + 1, targetIndex)
          .some(
            (candidate) =>
              typeof candidate === 'object' &&
              candidate !== null &&
              (candidate as { type?: unknown }).type === 'speech',
          )
      ) {
        legal = true;
      }
    }
    if (legal) return action;
    changed = true;
    const { until: _until, ...rest } = record;
    return rest;
  });
  return changed ? out : (actions as unknown[]);
}

/**
 * g5.v16: places authored cues (E3 + RN-55) and validates model-written `until` (E1); the
 * SAME object when neither changes anything. E-review B1 (owner rules: sacred text is
 * never cut, no audio of a quote is ever made): a speech the narration strip's own check
 * would change as a whole, or the speech right after one (carry-over), is never cut
 * (`sacredSpeechCutRefusal`); without the lesson's quotes, nothing is cut.
 */
function withAuthoredCuesPlaced<T extends { actions?: unknown }>(
  scene: T,
  options: DevelopmentScreenOptions,
): T {
  const quotes = options.sacredQuotes;
  const refused = quotes
    ? sacredSpeechCutRefusal(scene as unknown as SacredSceneLike, quotes)
    : () => true;
  const placed = placeAuthoredCues(scene.actions as Parameters<typeof placeAuthoredCues>[0], {
    refuseCut: (text, _offset, previous) => refused(text, previous),
  });
  const finalActions = screenModelUntil(placed.actions);
  const issue = authoredCuesIssue(placed);
  if (finalActions === scene.actions && !issue) return scene;
  const next = { ...scene, actions: finalActions } as T & { generationIssues?: SceneIssue[] };
  if (issue) {
    next.generationIssues = [
      ...(next.generationIssues ?? []).filter((entry) => entry.code !== AUTHORED_CUES_PLACED),
      issue,
    ];
  }
  return next;
}

type SceneIssue = { code: string; message: string };

/**
 * E-review minor: the advisory scene code recording what the E3 step did to a scene's
 * anchors (registered in `ADVISORY_SCENE_ISSUE_CODES`: a note, never a block or a
 * regeneration). Written only when an anchor was dropped (lead ruling, 6 Dec: a clean split
 * never flags a slide for review), so screening again (no anchors left) is a no-op.
 */
export const AUTHORED_CUES_PLACED = 'AUTHORED_CUES_PLACED';

/** The note for one scene's placement: counts and drop reasons only, never spoken text. */
function authoredCuesIssue(placed: ReturnType<typeof placeAuthoredCues>): SceneIssue | null {
  if (placed.dropped.length === 0) return null;
  const reasons = new Map<string, number>();
  for (const { reason } of placed.dropped) reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  const why = [...reasons].map(([reason, count]) => `${reason}: ${count}`).join(', ');
  return {
    code: AUTHORED_CUES_PLACED,
    message: `Authored cues (E3): ${placed.split} placed at a clip boundary, ${placed.dropped.length} dropped${why ? ` (${why})` : ''}. Advisory note, never a block.`,
  };
}

/** The one code the contract screen logs, with the action's type and never its content. */
export const BOARD_CONTRACT_SCREENED = 'BOARD_CONTRACT_SCREENED';

/**
 * Generation never stores what the write boundary refuses. The parser keeps a parameter it
 * does not know, and the generation gate calls the same validator as the store, so one
 * stray `groupId` a model writes on a speech would fail its whole scene. With the DSL's own
 * statement of the two rules (`boardContractIssues`, which `validateAction` rejects with):
 * a `wb_refer` that fails the rule is dropped; a `groupId` that fails it is deleted and its
 * action is kept. Nothing else is touched, and the SAME array is returned when nothing
 * fails.
 */
function screenBoardContract(actions: readonly unknown[]): unknown[] {
  let changed = false;
  const out: unknown[] = [];
  for (const action of actions) {
    const record = typeof action === 'object' && action !== null ? action : null;
    const issues = record ? boardContractIssues(record as Record<string, unknown>) : [];
    if (!record || issues.length === 0) {
      out.push(action);
      continue;
    }
    changed = true;
    const type = (record as { type?: unknown }).type;
    log.warn(`${BOARD_CONTRACT_SCREENED} type=${isActionType(type) ? type : 'unknown'}`);
    if (issues.some((issue) => issue.field === 'elementIds')) continue;
    const { groupId: _groupId, ...kept } = record as Record<string, unknown>;
    out.push(kept);
  }
  return changed ? out : (actions as unknown[]);
}

/** What a scene's Teaching Model version may keep (the steps before the contract screen). */
function screenedForVersion<T extends { actions: unknown[] }>(
  scene: T,
  model: ModelLike,
  options: DevelopmentScreenOptions,
): T {
  if (allowsDevelopmentVisualActions(model)) {
    return splitAtCueSelectable(model) ? withAuthoredCuesPlaced(scene, options) : scene;
  }
  const visual = scene.actions.some(isDevelopmentVisualAction)
    ? projectActionsFor(scene.actions, NO_CAPABILITIES)
    : scene.actions;
  const actions = screenBoardAdditions(visual);
  if (actions === scene.actions) return scene;
  return { ...scene, actions } as T;
}

/**
 * A generated scene as its version may keep it: for a version outside the set, every
 * DG4 addition is removed (the same projection a client without capabilities receives),
 * and so is every lecture board addition (G-9: `formation`, the connector fields, `region`,
 * `groupId`, and the `wb_transform` and `wb_refer` verbs). The last step, for every
 * version, is the contract screen (`screenBoardContract`). The SAME object when nothing
 * is removed, so today's scenes pass through untouched.
 */
export function screenDevelopmentVisualActions<T extends { actions?: unknown }>(
  scene: T,
  model: ModelLike,
  options: DevelopmentScreenOptions = {},
): T {
  if (!Array.isArray(scene.actions)) return scene;
  return screenBoardContractOf(
    screenedForVersion(scene as T & { actions: unknown[] }, model, options),
  );
}

/**
 * The contract screen alone (`screenBoardContract`), for a generation site whose scene
 * takes no other step of {@link screenDevelopmentVisualActions}: a regenerated quiz. The
 * SAME object when nothing fails.
 */
export function screenBoardContractOf<T extends { actions?: unknown }>(scene: T): T {
  if (!Array.isArray(scene.actions)) return scene;
  const actions = screenBoardContract(scene.actions);
  if (actions === scene.actions) return scene;
  return { ...scene, actions } as T;
}

/** In place, for a scene list a generation step owns (returns how many scenes changed). */
export function screenDevelopmentVisualActionsInPlace(
  scenes: Array<{ actions?: unknown; generationIssues?: unknown }>,
  model: ModelLike,
  options: DevelopmentScreenOptions = {},
): number {
  let changed = 0;
  for (const scene of scenes) {
    const screened = screenDevelopmentVisualActions(scene, model, options);
    if (screened !== scene) {
      scene.actions = screened.actions;
      // E-review minor: the AUTHORED_CUES_PLACED note travels with the actions.
      if (screened.generationIssues !== scene.generationIssues) {
        scene.generationIssues = screened.generationIssues;
      }
      changed += 1;
    }
  }
  return changed;
}
