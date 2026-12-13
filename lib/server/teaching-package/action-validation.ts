/**
 * Shared canonical Action validation (Module 3/4 W3 — TAE-RQ-022/023/024/004/
 * 034/027, plan §7.3/§9). One validator, invoked at two points for two
 * different reasons:
 *
 * ```text
 * generation gate  → an invalid governed artifact never becomes the current output
 * submit gate      → independent re-proof against the persisted current Stage
 * ```
 *
 * The module introduces no new structural logic: it is a caller of the DSL's
 * `isActionType` / `validateAction` (invoke-don't-reimplement, the pattern
 * `scene-inspection.ts` established for the W12 validators), plus the
 * deterministic reference checks classified in plan §9.2. Three callers need
 * the same findings — the generation gate, the submit gate, and (later) W5's
 * reviewer attribution — so no second copy of this logic may be created.
 *
 * Reference categories — exactly four are validated, each resolvable against
 * PERSISTED document state:
 * - `spotlight.elementId` → the Scene's own `content.canvas.elements`
 *   (`processActions` already repairs this at generation time to the first
 *   element; the gate catches what repair could not fix)
 * - `laser.elementId` → same elements — NOT repaired by `processActions`,
 *   unguarded before W3
 * - `play_video.elementId` → a canvas element with `type === 'video'`, across
 *   ALL slide Scenes — mirroring `resolveActionVideoMedia`
 *   (lib/action/engine.ts), which is what playback actually resolves
 * - `discussion.agentId` → the persisted roster (`stage.generatedAgentConfigs`
 *   — full configs — or `stage.agentIds`, the compact default-agent form of
 *   the same roster; `processActions` already assigns a random student when
 *   invalid)
 *
 * Three categories are DELIBERATELY excluded. Each exclusion has code
 * evidence; do not "fix" them:
 * - `speech.audioId` — an absent or unresolved audioId is a degradation, not
 *   an invalidity: `SpeechAction.audioId` documents legacy read fallbacks, and
 *   `normalizeNarrationReferences` normalizes at persistence time. Refusing it
 *   would block packages the execution contract deliberately tolerates.
 * - `wb_delete.elementId` / `wb_edit_code.elementId` — whiteboard elements are
 *   created by earlier `wb_draw_*` Actions during playback and never persist
 *   in the document, so a document-state validator has nothing to resolve
 *   against; `elementId` on `wb_draw_*` is optional and the engine tolerates a
 *   missing target, so even a same-Scene sequence check would refuse packages
 *   the contract accepts.
 * - `widget_*.target` — a CSS selector posted into an opaque iframe by
 *   `sendWidgetMessage`, resolved inside widget-authored HTML that Teaching
 *   Engine does not own (TAE-RQ-037, Interactive Components retain these
 *   semantics).
 *
 * Scene references are not a category: Actions are Scene-owned and never
 * reference another Scene. Recorded here so the category is not left
 * unexamined.
 *
 * Diagnostics (TAE-RQ-027): findings carry identity ONLY — sceneId, action id,
 * action type, field path, reference category. They never carry `text`,
 * `content`, `code`, `latex`, `topic`, `state`, source prose, signed URLs, or
 * provider secrets.
 */
import { isActionType, validateAction, type Action } from '@openmaic/dsl';

import { isWellFormedAnchor } from '@/lib/choreography/speech-anchor';
import { isConditionalActivity } from '@/lib/delivery/interactive-compatibility';
import { targetProblem } from '@/lib/choreography/visual-targets';
import {
  activityStructureProblems,
  conditionalPlacementProblems,
  pauseStructureProblems,
} from '@/lib/interaction/activity';
import type { AppScene, Stage } from '@/lib/types/stage';

/** The three refusal codes (plan §7.3 / §9.3). */
export type ActionValidationCode =
  | 'ACTION_STRUCTURE_INVALID'
  | 'ACTION_TYPE_UNKNOWN'
  | 'ACTION_REFERENCE_INVALID';

/** Reference categories actually validated (§9.2; `speech` for a GTP DG4 anchor). */
export type ActionReferenceCategory = 'element' | 'media' | 'agent' | 'speech';

/** One finding. Identity only — see the diagnostics contract above. */
export interface ActionValidationFinding {
  sceneId: string;
  /** The action's `id`, when the action carries one. */
  actionId?: string;
  /** The action's `type` verbatim — including an unknown one (TAE-RQ-034). */
  actionType?: string;
  code: ActionValidationCode;
  /** Field path, DSL-validator style (e.g. `/elementId`). */
  path?: string;
  /** Reference category, for ACTION_REFERENCE_INVALID only. */
  category?: ActionReferenceCategory;
  message: string;
}

export interface ValidateSceneActionStructureOptions {
  /** The persisted Stage — the roster `discussion.agentId` resolves against. */
  stage?: Pick<Stage, 'generatedAgentConfigs' | 'agentIds'> | null;
  /**
   * Skip the unknown-type refusal while keeping structure and reference
   * checks. §9.3 uses it only where unknown types may remain (clone-only
   * legacy successors); the two W3 gates never set it.
   */
  allowUnknownTypes?: boolean;
}

interface CanvasElementLike {
  id: string;
  type: string;
}

/** The element ids of one Scene's slide canvas, in canvas order. */
function canvasElements(scene: AppScene): CanvasElementLike[] {
  if (scene.content.type !== 'slide') return [];
  return scene.content.canvas.elements as unknown as CanvasElementLike[];
}

/**
 * Validate the canonical structure and deterministic references of every
 * Action of every Scene, in array order. Pure, synchronous, no I/O.
 */
export function validateSceneActionStructure(
  scenes: readonly AppScene[],
  options: ValidateSceneActionStructureOptions = {},
): ActionValidationFinding[] {
  const findings: ActionValidationFinding[] = [];

  // play_video resolves across ALL slide Scenes (resolveActionVideoMedia).
  const videoElementIds = new Set<string>();
  for (const scene of scenes) {
    for (const element of canvasElements(scene)) {
      if (element.type === 'video') videoElementIds.add(element.id);
    }
  }
  const agentIds = new Set<string>([
    ...(options.stage?.generatedAgentConfigs?.map((agent) => agent.id) ?? []),
    ...(options.stage?.agentIds ?? []),
  ]);

  for (const scene of scenes) {
    const ownElementIds = new Set(canvasElements(scene).map((element) => element.id));
    const actions = (scene.actions ?? []) as readonly Action[];
    for (const [actionIndex, action] of actions.entries()) {
      const identity = {
        sceneId: scene.id,
        ...(typeof action.id === 'string' && action.id !== '' ? { actionId: action.id } : {}),
        actionType: typeof action.type === 'string' ? action.type : undefined,
      };

      // 1. Identity — a non-empty string id.
      if (typeof action.id !== 'string' || action.id === '') {
        findings.push({
          ...identity,
          actionId: undefined,
          code: 'ACTION_STRUCTURE_INVALID',
          path: '/id',
          message: `the Action on scene ${JSON.stringify(scene.id)} has an empty or missing id`,
        });
        continue;
      }

      // 2. Canonical type (TAE-RQ-004/034).
      if (!isActionType(action.type)) {
        if (options.allowUnknownTypes) continue;
        findings.push({
          ...identity,
          code: 'ACTION_TYPE_UNKNOWN',
          message:
            `scene ${JSON.stringify(scene.id)} carries Action ${JSON.stringify(action.id)} of unknown type ` +
            `${JSON.stringify(action.type)}: it must be removed or explicitly replaced with one or more canonical ` +
            `current Teaching Engine Actions in this successor`,
        });
        continue;
      }

      // 3. Variant structure — the DSL's own validator, per finding.
      const structural = validateAction(action as unknown as Parameters<typeof validateAction>[0]);
      if (!structural.valid) {
        for (const issue of structural.errors) {
          findings.push({
            ...identity,
            code: 'ACTION_STRUCTURE_INVALID',
            path: issue.path || undefined,
            message: `Action ${JSON.stringify(action.id)} on scene ${JSON.stringify(scene.id)} is structurally invalid (${issue.message})`,
          });
        }
        continue;
      }

      // 4. The four deterministic references (§9.2) — the three exclusions
      //    (speech.audioId, wb_* element targets, widget_*.target) are
      //    deliberately absent; see the module doc comment.
      const record = action as unknown as Record<string, unknown>;
      const elementRef = (type: string): void => {
        const elementId = record.elementId;
        if (typeof elementId !== 'string' || ownElementIds.has(elementId)) return;
        findings.push({
          ...identity,
          code: 'ACTION_REFERENCE_INVALID',
          path: '/elementId',
          category: 'element',
          message: `${type} on scene ${JSON.stringify(scene.id)} references element ${JSON.stringify(elementId)}, which is not in the scene's canvas`,
        });
      };
      if (action.type === 'spotlight' || action.type === 'laser') elementRef(action.type);
      if (action.type === 'play_video') {
        const elementId = record.elementId;
        if (typeof elementId === 'string' && !videoElementIds.has(elementId)) {
          findings.push({
            ...identity,
            code: 'ACTION_REFERENCE_INVALID',
            path: '/elementId',
            category: 'media',
            message: `play_video on scene ${JSON.stringify(scene.id)} references ${JSON.stringify(elementId)}, which is not a video element of any slide scene`,
          });
        }
      }
      if (action.type === 'discussion') {
        const agentId = record.agentId;
        if (typeof agentId === 'string' && !agentIds.has(agentId)) {
          findings.push({
            ...identity,
            code: 'ACTION_REFERENCE_INVALID',
            path: '/agentId',
            category: 'agent',
            message: `discussion on scene ${JSON.stringify(scene.id)} references agent ${JSON.stringify(agentId)}, which is not in the stage roster`,
          });
        }
      }

      // 5. GTP DG4 additions — checked only on actions that carry them, so every
      //    existing action is judged exactly as before.
      findings.push(
        ...visualAdditionFindings(scene, action, record, identity, ownElementIds, actions),
      );

      // 6. GTP DG5-WP1/WP4: `pause` and `activity` structure (identity-only messages).
      //    Reached only by those two types, so every existing action is unchanged.
      const interactive =
        action.type === 'pause'
          ? pauseStructureProblems(record)
          : action.type === 'activity'
            ? [
                ...activityStructureProblems(record),
                // GTP fix-plan V1.1 D1: a recheck sits right after the activity it names.
                ...conditionalPlacementProblems(actions, actionIndex),
              ]
            : [];
      for (const problem of interactive) {
        findings.push({
          ...identity,
          code: 'ACTION_STRUCTURE_INVALID',
          path: problem.path,
          message: `${action.type} on scene ${JSON.stringify(scene.id)}: ${problem.message}`,
        });
      }
    }
  }
  return findings;
}

const ANNOTATE_MARKS = new Set(['underline', 'circle', 'box', 'label']);
const ANCHORED_TYPES = new Set([
  'spotlight',
  'laser',
  'annotate',
  'reveal',
  'wb_draw_text',
  'wb_draw_shape',
  'wb_draw_latex',
  'wb_draw_table',
  'wb_draw_line',
  'wb_transform',
  'wb_delete',
]);

/**
 * GTP fix-plan V1.1 E-review M1: the board verbs live play lands in a batch with their
 * step's speech (`LECTURE_DRAWINGS` in `lib/playback/engine.ts`: every `wb_draw_*` and
 * `wb_transform`); an `until` may not name one.
 * F4-review m1: nor ANY `wb_*` action (a learner read removes every one,
 * `lib/whiteboard/lecture-board-delivery.ts`, so the mark would never end there), nor an
 * authored conditional recheck (skipped unless the decision asks for it, and removed for a
 * client that does not declare `activity_conditional_v1`).
 */
function isUnendableUntilTarget(action: Action): boolean {
  return action.type.startsWith('wb_') || isConditionalActivity(action);
}

/**
 * GTP DG4-WP3 T1/T4, WP4, WP6 T2: `target` (spotlight, laser, annotate), `annotate`,
 * `reveal` and `anchor`. A target that does not resolve inside its own element is a
 * finding (T4): it is never moved to another element or match, which is what a silently
 * retargeted target-bearing action would otherwise do. Identity only in messages — never
 * the target text or a label.
 */
function visualAdditionFindings(
  scene: AppScene,
  action: Action,
  record: Record<string, unknown>,
  identity: Pick<ActionValidationFinding, 'sceneId' | 'actionId' | 'actionType'>,
  ownElementIds: ReadonlySet<string>,
  actions: readonly Action[],
): ActionValidationFinding[] {
  const out: ActionValidationFinding[] = [];
  const where = `${action.type} on scene ${JSON.stringify(scene.id)}`;
  const elementOf = (id: unknown) =>
    typeof id === 'string'
      ? (canvasElements(scene) as unknown as Array<Record<string, unknown>>).find(
          (element) => element.id === id,
        )
      : undefined;

  if (action.type === 'annotate') {
    if (typeof record.elementId === 'string' && !ownElementIds.has(record.elementId)) {
      out.push({
        ...identity,
        code: 'ACTION_REFERENCE_INVALID',
        path: '/elementId',
        category: 'element',
        message: `${where} references an element that is not in the scene's canvas`,
      });
    }
    if (!ANNOTATE_MARKS.has(record.mark as string)) {
      out.push({
        ...identity,
        code: 'ACTION_STRUCTURE_INVALID',
        path: '/mark',
        message: `${where} has an unknown mark`,
      });
    }
    const label = record.label;
    if (
      (label !== undefined && typeof label !== 'string') ||
      (record.mark === 'label' && (typeof label !== 'string' || label.trim() === ''))
    ) {
      out.push({
        ...identity,
        code: 'ACTION_STRUCTURE_INVALID',
        path: '/label',
        message: `${where} needs a non-empty label for a label mark`,
      });
    }
  }

  if (action.type === 'reveal') {
    const ids = record.elementIds;
    if (!Array.isArray(ids) || ids.length === 0) {
      out.push({
        ...identity,
        code: 'ACTION_STRUCTURE_INVALID',
        path: '/elementIds',
        message: `${where} names no element`,
      });
    } else {
      ids.forEach((id, index) => {
        if (typeof id === 'string' && ownElementIds.has(id)) return;
        out.push({
          ...identity,
          code: 'ACTION_REFERENCE_INVALID',
          path: `/elementIds/${index}`,
          category: 'element',
          message: `${where} reveals an element that is not in the scene's canvas`,
        });
      });
    }
  }

  if (
    record.target !== undefined &&
    (action.type === 'spotlight' || action.type === 'laser' || action.type === 'annotate')
  ) {
    const element = elementOf(record.elementId);
    // A missing element is already reported by the element reference check.
    const problem = element ? targetProblem(record.target, element) : null;
    if (problem) {
      out.push({
        ...identity,
        code:
          problem === 'TARGET_MALFORMED' ? 'ACTION_STRUCTURE_INVALID' : 'ACTION_REFERENCE_INVALID',
        path: '/target',
        ...(problem === 'TARGET_MALFORMED' ? {} : { category: 'element' as const }),
        message: `${where} has a target that does not resolve in its element (${problem})`,
      });
    }
  }

  if (record.anchor !== undefined && ANCHORED_TYPES.has(action.type)) {
    const anchor = record.anchor;
    if (!isWellFormedAnchor(anchor)) {
      out.push({
        ...identity,
        code: 'ACTION_STRUCTURE_INVALID',
        path: '/anchor',
        message: `${where} has a malformed anchor`,
      });
    } else {
      const speech = actions.find(
        (candidate) => candidate.type === 'speech' && candidate.id === anchor.speechActionId,
      );
      if (!speech || speech.type !== 'speech' || anchor.textOffset > speech.text.length) {
        out.push({
          ...identity,
          code: 'ACTION_REFERENCE_INVALID',
          path: '/anchor',
          category: 'speech',
          message: `${where} anchors to a speech position that is not in the scene`,
        });
      }
    }
  }

  // GTP fix-plan V1.1 E1: `until` names a later action of the same scene (the mark ends,
  // or the reveal re-hides, when that action starts).
  if (record.until !== undefined && (action.type === 'annotate' || action.type === 'reveal')) {
    const until = record.until;
    if (typeof until !== 'string' || until === '') {
      out.push({
        ...identity,
        code: 'ACTION_STRUCTURE_INVALID',
        path: '/until',
        message: `${where} has a malformed until`,
      });
    } else {
      const at = actions.indexOf(action);
      const target = actions.findIndex((candidate, index) => index > at && candidate.id === until);
      if (target < 0) {
        out.push({
          ...identity,
          code: 'ACTION_REFERENCE_INVALID',
          path: '/until',
          message: `${where} has an until that names no later action of the scene`,
        });
      } else if (isUnendableUntilTarget(actions[target]!)) {
        // E-review M1: live play batches a step's drawings after its first (the cursor
        // jumps past them), so a mark would never end there while a restore ends it.
        // F4-review m1: a learner read drops every board action, and a recheck may never play.
        out.push({
          ...identity,
          code: 'ACTION_REFERENCE_INVALID',
          path: '/until',
          message: `${where} has an until that names a board action or a conditional recheck, where play may never reach it`,
        });
      } else if (!actions.slice(at + 1, target).some((candidate) => candidate.type === 'speech')) {
        // E-review Minor 1: no speech between the mark and its target is a 0 ms mark.
        out.push({
          ...identity,
          code: 'ACTION_REFERENCE_INVALID',
          path: '/until',
          message: `${where} has an until with no speech before it, so the mark would never show`,
        });
      }
    }
  }
  return out;
}
