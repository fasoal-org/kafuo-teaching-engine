/**
 * GTP final closure (fix pass, P7 findings A5c / A7 / C2–C5): assessment authority through
 * EDITING and REVIEW, on the development Teaching Model only (g5.v16).
 *
 * The required-assessment, key-authority and ungoverned-output rules ran only inside
 * generation, regeneration and insertion. An editor save (`PUT /documents/…`) and the
 * Submit / Approve gate read grant, lock, revision, sacred text and the ALREADY STORED
 * `generationIssues` only, so a save could delete a required assessment, retype or unscore
 * it, re-key it, add a checked activity with no authority, or simply drop a blocking mark,
 * and the draft still entered review. This module derives those facts on the server:
 *
 * - {@link enforceSceneAuthority} (`save`): what one written scene must be stored as, given
 *   the scene that was stored BEFORE the write (the anchor) and the slide's own bindable
 *   guide items (the grader's scope, `sceneBindableGuideItemsOf`). The persistence route runs
 *   it inside the write transaction (`assessment-authority-fence.ts`).
 * - {@link enforceSceneAuthority} (`check`): the same derivation on a persisted scene, in
 *   memory, for Submit and Approve (`lifecycle.ts`): nothing is written.
 *
 * The rules (owner ruling C-R, V11-02):
 * - a server-owned blocking mark (every code that is neither advisory nor managed by the
 *   editor itself) is kept exactly as stored: a save neither removes nor adds one;
 * - a scored activity is valid only when its key verifies against its binding with THE
 *   verifier of the generation gate and the grader (`verifyActivityBinding`);
 * - an OPTIONAL activity without that authority is kept as labelled ungraded practice (the
 *   generation path's labelling); where that form may not stay it is kept unvalidated and
 *   blocks (`ACTIVITY_KEY_UNAUTHORITATIVE`);
 * - a REQUIRED assessment (`independent_application`) is an obligation of its slide. It is
 *   read from the STORED scene (its activities and the obligations the server persisted on
 *   `ACTIVITY_AUTHORITY_MISSING`), never from the incoming body, and stays visible as
 *   `ACTIVITY_AUTHORITY_MISSING` until the original is restored or a verified required
 *   activity covers the same task / objective ({@link answersObligation}, never byte
 *   equality).
 *
 * Round 2 (independent review):
 * - an obligation that names a BOOK ITEM is met only by a valid required activity whose
 *   binding verifies against that same item; the objective refs an activity record declares
 *   about itself are client bytes and are never read here (the generation gate's own
 *   `obligationSatisfiedBy` is unchanged);
 * - that activity may sit on another slide of the draft ({@link createCoveragePool}); each
 *   activity covers one other slide's obligation per write / check;
 * - a stored `bank` binding is the grader's to verify against the pinned bank row: it is not
 *   judged here unless an editor save adds or changes it.
 *
 * Round 3 (second independent review):
 * - an obligation is kept by WHAT IT COVERS, never by a count: every stored valid required
 *   activity is an obligation of its own, beside the open ones the server persisted
 *   ({@link anchoredRequiredObligations}, `settleObligations`);
 * - only the ungoverned-output mark holds its slide ({@link PINNED_MARK_CODES}), and it
 *   follows a copy of the slide's content ({@link sameSlideContent}); every other blocking
 *   mark leaves with its slide, as before this pass.
 *
 * Every pinned version (g5.v1–g5.v15) never reaches this module. Pure; no model call.
 */
import type { Action } from '@openmaic/dsl';

import { NARRATION_DELETED_IMAGE_ISSUE_CODE } from '@/lib/edit/dangling-element-actions';
import { ACK_ONLY_PATTERNS } from '@/lib/interaction/activity';
import {
  ACTIVITY_AUTHORITY_MISSING_CODE,
  activityAuthorityMissingIssue,
  guideTaskIdentityOf,
  isRequiredAssessmentActivity,
  obligationSatisfiedBy,
  optionalPracticeFormOf,
  requiredAssessmentObligationsOf,
  resolveActionTaskInfo,
  type ActivityGateFinding,
  type RequiredAssessmentObligation,
} from '@/lib/server/teaching-package/activity-generation-gate';
import {
  resolveGuideBinding,
  verifyActivityBinding,
  type BindableBankQuestion,
  type BindableGuideItem,
} from '@/lib/server/teaching-package/activity-key-authority';
import { isAdvisorySceneIssue } from '@/lib/server/teaching-package/definition-verbatim-guard';
import type { SceneGenerationIssue } from '@/lib/types/stage';

/**
 * The blocking mark of an OPTIONAL scored activity with no trusted answer authority that
 * could not be kept as labelled practice (a save), or that reached a persisted draft through
 * a writer the save path does not cover (Submit / Approve). Derived, never trusted from a
 * client.
 */
export const ACTIVITY_KEY_UNAUTHORITATIVE_ISSUE_CODE = 'ACTIVITY_KEY_UNAUTHORITATIVE';

/** The marks this module derives on every pass (a stored copy is an input, never the answer). */
const DERIVED_ISSUE_CODES: ReadonlySet<string> = new Set([
  ACTIVITY_AUTHORITY_MISSING_CODE,
  ACTIVITY_KEY_UNAUTHORITATIVE_ISSUE_CODE,
]);

/**
 * The blocking marks the EDITOR itself raises and dismisses (a manual image delete,
 * `slide-edit-session.ts` / the rail's dismiss): they keep working exactly as today.
 */
const EDITOR_OWNED_ISSUE_CODES: ReadonlySet<string> = new Set([NARRATION_DELETED_IMAGE_ISSUE_CODE]);

/**
 * Whether a scene issue belongs to the server: a blocking mark only a server path may set or
 * clear (generation, regeneration, audio repair, the workbench mark…). Advisory notes and
 * the editor's own mark stay the client's.
 */
export function isServerOwnedSceneIssue(issue: { code: string }): boolean {
  return !isAdvisorySceneIssue(issue) && !EDITOR_OWNED_ISSUE_CODES.has(issue.code);
}

type ModelLike = { key?: string | null; version?: string | null } | null | undefined;

type LearningObjectiveLike =
  | string
  | { objectiveRef?: string; snapshot?: { statement?: string; label?: string; context?: string } };

/** The fields of a stored scene this module reads or writes (everything else passes through). */
export interface AuthorityScene {
  id: string;
  outlineId?: string;
  sourceContentUnitIds?: readonly string[];
  learningObjectives?: readonly LearningObjectiveLike[];
  actions?: readonly Action[];
  generationIssues?: readonly SceneGenerationIssue[];
}

/** What the derivation needs to know about one slide besides the scene itself. */
export interface SceneAuthorityInputs {
  teachingModel: ModelLike;
  subjectCode: string | null;
  /** The slide's own bindable guide items (the grader's scope); read only when needed. */
  bindable: () => readonly BindableGuideItem[];
  /** The plan entry's lineage, when the slide has one (else the scene's own is used). */
  outline?: {
    sourceContentUnitIds?: readonly string[];
    learningObjectives?: readonly LearningObjectiveLike[];
  };
  /**
   * L3 correction B2 (GT-05c / V11-02): the trusted pinned bank rows READ for this pass —
   * the grader's own evidence (`bankActivityEvidence`: approved, current, same tenant).
   * `undefined`: no evidence was read, and a stored bank binding is not judged (a save that
   * left it alone, as before). Read (even when empty): a stored REQUIRED bank-bound activity
   * is valid only while it verifies against its row, and a bank obligation whose row is not
   * among them may be answered by a trusted alternative (owner C-R).
   */
  bankItems?: readonly BindableBankQuestion[];
}

export type AuthorityMode = 'save' | 'check';

/**
 * Value equality that ignores object key order: a scene read back from its `jsonb` column
 * has its keys reordered, and a save that changes nothing must rewrite nothing.
 */
export function sameJson(left: unknown, right: unknown): boolean {
  const sorted = (input: unknown): unknown => {
    if (Array.isArray(input))
      return input.map((item) => (item === undefined ? null : sorted(item)));
    if (input === null || typeof input !== 'object') return input;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(input as Record<string, unknown>).sort()) {
      const item = (input as Record<string, unknown>)[key];
      if (item !== undefined) out[key] = sorted(item);
    }
    return out;
  };
  return JSON.stringify(sorted(left)) === JSON.stringify(sorted(right));
}

type ActivityAction = Extract<Action, { type: 'activity' }>;

const isActivity = (action: Action): action is ActivityAction => action.type === 'activity';

/** Whether a scene needs the guide items at all (an activity, or a persisted obligation). */
export function sceneCarriesAssessment(scene: AuthorityScene | null | undefined): boolean {
  if (!scene) return false;
  return (
    (scene.actions ?? []).some((action) => action.type === 'activity') ||
    (scene.generationIssues ?? []).some((issue) => DERIVED_ISSUE_CODES.has(issue.code))
  );
}

/**
 * The staff workbench mark (`WORKBENCH_UNGOVERNED_ISSUE_CODE` in `package-review.ts`,
 * `UNGOVERNED_WORKBENCH_ISSUE.code` in agent-runtime `generation-tools.ts`), restated so this
 * pure module loads neither; a test keeps the three equal.
 */
export const UNGOVERNED_OUTPUT_ISSUE_CODE = 'WORKBENCH_UNGOVERNED_OUTPUT';

/**
 * Round 3 (review finding 3): the PINNED class — the stored marks that hold their slide in
 * the draft. Only the authority mark this pass is about, which nothing can re-derive from
 * the slide's content: the ungoverned-output mark. A slide whose only blocking marks are of
 * another class (failed audio, missing narration, a kept placeholder, a failed regeneration,
 * a dropped intent…) is removed exactly as before this pass: deleting the broken slide is a
 * remedy for those. (`ACTIVITY_KEY_UNAUTHORITATIVE` leaves with the activity it is derived
 * from; `ACTIVITY_AUTHORITY_MISSING` is the obligation rule's, `anchoredRequiredObligations`.)
 */
export const PINNED_MARK_CODES: ReadonlySet<string> = new Set([UNGOVERNED_OUTPUT_ISSUE_CODE]);

/** The stored marks of the pinned class on one slide, as stored. */
export function pinnedMarksOf(scene: AuthorityScene | null | undefined): SceneGenerationIssue[] {
  return (scene?.generationIssues ?? []).filter((issue) => PINNED_MARK_CODES.has(issue.code));
}

export function pinnedMarkCodesOf(scene: AuthorityScene | null | undefined): string[] {
  return [...new Set(pinnedMarksOf(scene).map((issue) => issue.code))];
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/** What the editor's Duplicate drops from a copied narration step (`lib/edit/slide-defaults.ts`). */
const COPY_DROPPED_ACTION_KEYS = ['audioId', 'audioUrl', 'audioProvenance'];

/**
 * Round 3 (review finding 2): whether two slides hold THE SAME CONTENT — what the slide
 * shows, says and asks: its `type`, its `content` (the canvas with every element, in order)
 * and its `actions` (the narration with every activity, in order), compared by value.
 *
 * Not compared, because the editor's Duplicate re-seeds or changes them: the slide's `id`,
 * `title` (the copy suffix), `order`, `outlineId`, timestamps, lineage and
 * `generationIssues`; the canvas `id` and `content.schemaVersion`; an action's `audioId`,
 * `audioUrl` and `audioProvenance`. The ids of elements, element groups and actions are
 * compared by POSITION (the n-th element, the n-th action), wherever one is cited
 * (`elementId`, a reveal's `elementIds`, `until`…), so a copy with fresh ids — or with the
 * source's ids left in a reference Duplicate does not remap — is still the same content.
 * Any other difference (one word of narration, one element, one key) is other content.
 * A slide with no element and no action is the same content as nothing.
 */
export function sameSlideContent(left: unknown, right: unknown): boolean {
  const parts = (value: unknown) => {
    const scene = asRecord(value);
    if (!scene) return null;
    const content = asRecord(scene.content);
    const canvas = asRecord(content?.canvas);
    return {
      scene,
      content,
      canvas,
      elements: (Array.isArray(canvas?.elements) ? canvas!.elements : []) as unknown[],
      actions: (Array.isArray(scene.actions) ? scene.actions : []) as unknown[],
    };
  };
  const a = parts(left);
  const b = parts(right);
  if (!a || !b) return false;
  if (a.elements.length + a.actions.length === 0) return false;
  // One name per id, by position; a slide's own ids first, then the other's (a copy may
  // still cite its source's ids).
  const names = new Map<string, string>();
  const name = (id: unknown, as: string) => {
    if (typeof id === 'string' && id !== '' && !names.has(id)) names.set(id, as);
  };
  for (const slide of [a, b]) {
    name(slide.canvas?.id, '#canvas');
    const groups = new Map<string, number>();
    slide.elements.forEach((element, at) => {
      const record = asRecord(element);
      name(record?.id, `#element:${at}`);
      if (typeof record?.groupId === 'string' && !groups.has(record.groupId)) {
        groups.set(record.groupId, groups.size);
      }
    });
    for (const [groupId, at] of groups) name(groupId, `#group:${at}`);
    slide.actions.forEach((action, at) => name(asRecord(action)?.id, `#action:${at}`));
  }
  const named = (value: unknown): unknown => {
    if (typeof value === 'string') return names.get(value) ?? value;
    if (Array.isArray(value)) return value.map(named);
    const record = asRecord(value);
    if (!record) return value;
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(record)) out[key] = named(item);
    return out;
  };
  const keyOf = (slide: NonNullable<ReturnType<typeof parts>>) => {
    const { schemaVersion: _version, ...content } = slide.content ?? {};
    return named({
      type: slide.scene.type,
      content: slide.content ? content : (slide.scene.content ?? null),
      actions: slide.actions.map((action) => {
        const record = asRecord(action);
        if (!record) return action;
        const copy = { ...record };
        for (const key of COPY_DROPPED_ACTION_KEYS) delete copy[key];
        return copy;
      }),
    });
  };
  return sameJson(keyOf(a), keyOf(b));
}

/** Whether a stored scene carries an open required-assessment mark (re-derived on its saves). */
export function carriesOpenObligationMark(scene: AuthorityScene | null | undefined): boolean {
  return (scene?.generationIssues ?? []).some(
    (issue) => issue.code === ACTIVITY_AUTHORITY_MISSING_CODE,
  );
}

function isScored(activity: ActivityAction): boolean {
  return activity.evaluation === 'deterministic' || activity.evaluation === 'graded';
}

/**
 * The binding a scored activity verifies with, or `false`. The stored binding is read as the
 * grader reads it (`requireBinding`), so a save never accepts what grading would refuse. On
 * a save only, an activity with no stored binding the GATE would have bound itself (the one
 * calculation its prompt states, a true/false statement) is bound the same way: the caller
 * stores the canonical binding, as the gate's `check` does.
 */
function verifiedBinding(
  activity: ActivityAction,
  bindable: readonly BindableGuideItem[],
  mode: AuthorityMode,
): { authority?: unknown } | false {
  if (verifyActivityBinding(activity, bindable, { requireBinding: true })) return {};
  if (mode !== 'save') return false;
  const inferred = verifyActivityBinding(activity, bindable);
  if (!inferred) return false;
  // The stored form must verify for the grader too (it does for a canonical binding).
  const bound = { ...activity, authority: inferred.binding } as ActivityAction;
  return verifyActivityBinding(bound, bindable, { requireBinding: true })
    ? { authority: inferred.binding }
    : false;
}

function without<T extends object>(value: T, key: string): T {
  if (!(key in value)) return value;
  const { [key as keyof T]: _dropped, ...rest } = value;
  return rest as T;
}

function isBankBound(activity: ActivityAction): boolean {
  const authority = (activity as { authority?: unknown }).authority;
  return (
    !!authority &&
    typeof authority === 'object' &&
    !Array.isArray(authority) &&
    (authority as { source?: unknown }).source === 'bank'
  );
}

/**
 * Review finding 8: whether a bank-bound scored activity is the STORED one, untouched. Its
 * key is verified against the pinned bank row by the grader (which loads that evidence and
 * fails closed); no bank evidence exists at this seam, so a stored binding is not judged on
 * Submit / Approve (`check`) or on a save that left it exactly as stored. A new, re-id'd or
 * changed one arriving through a save is judged like any other (and cannot verify).
 */
function isStoredBankBinding(
  activity: ActivityAction,
  mode: AuthorityMode,
  storedActions: readonly Action[] | undefined,
): boolean {
  if (!isBankBound(activity)) return false;
  if (mode === 'check') return true;
  return (storedActions ?? []).some(
    (entry) => isActivity(entry) && entry.id === activity.id && sameJson(entry, activity),
  );
}

interface JudgedActions {
  /** The actions to STORE (`save`: relabelled; `check`: the same array, untouched). */
  actions: readonly Action[];
  /** The same actions with every invalid scored / required activity flagged (matching only). */
  judged: Action[];
  changed: boolean;
  /** Optional scored activities with no authority that could not be kept as practice. */
  unauthoritativeOptional: number;
}

/**
 * Judges the activities of one narration. `save` returns the form to store: a verified
 * activity loses a stale `unvalidated` flag and gains the canonical binding it lacked; an
 * optional one without authority becomes labelled practice; a required one without authority
 * (or unscored) is kept `unvalidated` with its evaluation and key, as the gate's `strip`
 * keeps it. `check` changes nothing and only reports.
 */
export function judgeSceneActivities(
  actions: readonly Action[] | undefined,
  inputs: SceneAuthorityInputs,
  mode: AuthorityMode,
  /** `save`: the activities stored before the write (which bank bindings are untouched). */
  storedActions?: readonly Action[],
): JudgedActions {
  const source = actions ?? [];
  if (!source.some(isActivity)) {
    return { actions: source, judged: [...source], changed: false, unauthoritativeOptional: 0 };
  }
  const bindable = inputs.bindable();
  const stored: Action[] = [];
  const judged: Action[] = [];
  let changed = false;
  let unauthoritativeOptional = 0;
  for (const action of source) {
    if (!isActivity(action)) {
      stored.push(action);
      judged.push(action);
      continue;
    }
    const record = action as unknown as Record<string, unknown>;
    const required = isRequiredAssessmentActivity(record);
    const flagged = record.unvalidated === true;
    let next: Action = action;
    let shadow: Action = action;
    if (isScored(action) && isStoredBankBinding(action, mode, storedActions)) {
      // Not judged here, and never rewritten. A flag the server stored on it still counts.
      if (flagged && !required) unauthoritativeOptional += 1;
      // L3 correction B2: a REQUIRED one is a valid assessment only while the evidence that
      // grades it verifies it (the same call as the grader), wherever that evidence was read.
      // A reference to a bank question alone proves nothing: a missing, stale, revoked or
      // mismatched row leaves its obligation open. It stays required, scored and stored as
      // it is.
      const unverified =
        required &&
        inputs.bankItems !== undefined &&
        !verifyActivityBinding(action, bindable, {
          requireBinding: true,
          bankItems: inputs.bankItems,
        });
      stored.push(action);
      judged.push(unverified ? ({ ...action, unvalidated: true } as Action) : action);
      continue;
    }
    if (isScored(action)) {
      const verified = verifiedBinding(action, bindable, mode);
      if (verified) {
        if (mode === 'save') {
          // The flag is the server's: a verified activity never keeps it.
          let fixed = without(action as ActivityAction & { unvalidated?: unknown }, 'unvalidated');
          if (verified.authority !== undefined) {
            fixed = { ...fixed, authority: verified.authority } as typeof fixed;
          }
          next = fixed as Action;
          shadow = next;
        } else if (flagged && !required) {
          // Persisted `unvalidated`: the grader never grades it, so it is not valid here.
          unauthoritativeOptional += 1;
        }
      } else if (required) {
        shadow = { ...action, unvalidated: true } as Action;
        if (mode === 'save') next = shadow;
      } else {
        const practice =
          mode === 'save'
            ? optionalPracticeFormOf(inputs.teachingModel, inputs.subjectCode, action)
            : null;
        if (practice) {
          next = without(practice as ActivityAction & { unvalidated?: unknown }, 'unvalidated');
          shadow = next;
        } else {
          unauthoritativeOptional += 1;
          shadow = { ...action, unvalidated: true } as Action;
          if (mode === 'save') next = shadow;
        }
      }
    } else if (required) {
      // An unscored required assessment (`ack`) is never a valid one (ACTIVITY_REQUIRED_UNSCORED).
      shadow = { ...action, unvalidated: true } as Action;
      if (mode === 'save') next = shadow;
    } else if (
      mode === 'save' &&
      record.evaluation === 'ack' &&
      !ACK_ONLY_PATTERNS.has(String(record.pattern)) &&
      record.practice === undefined
    ) {
      // C-review m6, as the gate labels it: an optional assessment authored `ack` is practice.
      next = { ...action, practice: 'ungraded' } as Action;
      shadow = next;
    }
    if (next !== action && !sameJson(next, action)) changed = true;
    else next = action;
    stored.push(next);
    judged.push(shadow);
  }
  return {
    actions: changed ? stored : source,
    judged,
    changed,
    unauthoritativeOptional,
  };
}

/** The objective refs an activity record declares about itself: client bytes on these paths. */
const DECLARED_OBJECTIVE_KEYS = ['objectiveRef', 'learningObjectiveRef', 'learningObjectives'];

function withoutDeclaredObjectives(action: Action): Action {
  const record = action as unknown as Record<string, unknown>;
  if (!DECLARED_OBJECTIVE_KEYS.some((key) => key in record)) return action;
  const copy = { ...record };
  for (const key of DECLARED_OBJECTIVE_KEYS) delete copy[key];
  return copy as unknown as Action;
}

/** The guide item a scored activity's STORED binding verifies against (the grader's read). */
function verifiedGuideItem(
  action: Action,
  bindable: readonly BindableGuideItem[],
): BindableGuideItem | null {
  if (!isActivity(action) || !isScored(action)) return null;
  return verifyActivityBinding(action, bindable, { requireBinding: true })?.item ?? null;
}

const GUIDE_IDENTITY = 'guide_item:';
const GUIDE_LABEL_IDENTITY = 'guide_item_label:';
const BANK_IDENTITY = 'bank:';

/** Whether the row a bank obligation pins (`bank:<questionId>:<rowVersion>`) was read. */
function bankRowIsAmong(identity: string, bankItems: readonly BindableBankQuestion[]): boolean {
  return bankItems.some(
    (entry) => `${BANK_IDENTITY}${entry.questionId}:${entry.rowVersion}` === identity,
  );
}

/**
 * L3 correction B2: the pinned bank questions a scene's REQUIRED assessments rest on — its
 * required scored bank-bound activities and the bank obligations the server persisted on
 * `ACTIVITY_AUTHORITY_MISSING`. The caller reads the evidence of exactly these
 * ({@link SceneAuthorityInputs.bankItems}).
 */
export function requiredBankBindingsOf(
  scene: AuthorityScene | null | undefined,
): Array<{ questionId: number; rowVersion: number }> {
  const found = new Map<string, { questionId: number; rowVersion: number }>();
  const add = (questionId: unknown, rowVersion: unknown) => {
    if (!Number.isSafeInteger(questionId) || !Number.isSafeInteger(rowVersion)) return;
    found.set(`${questionId}:${rowVersion}`, {
      questionId: questionId as number,
      rowVersion: rowVersion as number,
    });
  };
  for (const action of scene?.actions ?? []) {
    if (!isActivity(action) || !isScored(action) || !isBankBound(action)) continue;
    if (!isRequiredAssessmentActivity(action as unknown as Record<string, unknown>)) continue;
    const authority = (action as { authority?: Record<string, unknown> }).authority;
    add(authority?.questionId, authority?.rowVersion);
  }
  for (const issue of scene?.generationIssues ?? []) {
    if (issue.code !== ACTIVITY_AUTHORITY_MISSING_CODE) continue;
    for (const obligation of issue.requiredObligations ?? []) {
      const identity = obligation?.taskIdentity ?? '';
      if (!identity.startsWith(BANK_IDENTITY)) continue;
      const [questionId, rowVersion] = identity.slice(BANK_IDENTITY.length).split(':');
      if (!/^\d+$/u.test(questionId ?? '') || !/^\d+$/u.test(rowVersion ?? '')) continue;
      add(Number(questionId), Number(rowVersion));
    }
  }
  return [...found.values()];
}

/** Whether an obligation is a pinned bank question's (see {@link requiredBankBindingsOf}). */
export function namesBankQuestion(obligation: RequiredAssessmentObligation): boolean {
  return (obligation.taskIdentity ?? '').startsWith(BANK_IDENTITY);
}

/**
 * Review finding 2: whether `candidate` answers `obligation` on the EDITING and REVIEW paths.
 *
 * - An obligation that names a book item (`guide_item:<unit>:<number>:<letter>`, or the
 *   label of one that did not resolve) is answered only by a valid required activity whose
 *   binding VERIFIES against that same item. Not by another item of the unit, not by a bank
 *   question, not by a calculation, whatever objective they share.
 * - A bank obligation is answered only by the same pinned bank question.
 * - Every other obligation (a calculation, a persisted one with no task identity) is matched
 *   as the generation gate matches it, except that the objective refs the candidate's own
 *   record declares are not read: only the plan's and the book item's are.
 *
 * `allowUnvalidated` is the PAIRING of a reshaped original with the obligation it stood
 * for (so it is not counted as a second one); it never satisfies anything.
 */
function answersObligation(
  obligation: RequiredAssessmentObligation,
  candidate: Action,
  bindable: readonly BindableGuideItem[],
  allowUnvalidated = false,
  /** L3 correction B2: the bank rows read for this pass ({@link SceneAuthorityInputs.bankItems}). */
  bankItems?: readonly BindableBankQuestion[],
): boolean {
  const identity = obligation.taskIdentity ?? '';
  const declared = withoutDeclaredObjectives(candidate);
  if (!allowUnvalidated) {
    if (identity.startsWith(GUIDE_IDENTITY) || identity.startsWith(GUIDE_LABEL_IDENTITY)) {
      if (!isValidRequired(candidate)) return false;
      const item = verifiedGuideItem(candidate, bindable);
      if (!item) return false;
      return identity.startsWith(GUIDE_IDENTITY)
        ? guideTaskIdentityOf(item) === identity
        : resolveGuideBinding(
            { source: 'guide_item', item: identity.slice(GUIDE_LABEL_IDENTITY.length) },
            [item],
          ) !== null;
    }
    if (identity.startsWith(BANK_IDENTITY)) {
      if (
        isValidRequired(candidate) &&
        resolveActionTaskInfo(candidate, bindable).taskIdentity === identity
      ) {
        return true;
      }
      // L3 correction B2 (owner C-R): while the pinned question has its approved, current
      // row, only that question answers the obligation (as before). Once the evidence was
      // read and the row is not there, the original can never be valid again, so a trusted
      // assessment of the same learning objective may replace it — the generation gate's own
      // rule below (a valid required activity, objective evidence, the slide's units).
      if (bankItems === undefined || bankRowIsAmong(identity, bankItems)) return false;
    }
  }
  return obligationSatisfiedBy(obligation, declared, bindable, allowUnvalidated);
}

/**
 * Round 3 (review finding 1): whether an obligation is KEYED — it names what it covers
 * exactly (a book item, the label of one, a pinned bank question). A slide holds one
 * obligation per key, and only a verified activity for that same key meets it. The others
 * (a calculation, an obligation with no task identity) have no key: each stored one is one
 * obligation, met one-to-one.
 */
function isKeyedObligation(obligation: RequiredAssessmentObligation): boolean {
  const identity = obligation.taskIdentity ?? '';
  return (
    identity.startsWith(GUIDE_IDENTITY) ||
    identity.startsWith(GUIDE_LABEL_IDENTITY) ||
    identity.startsWith(BANK_IDENTITY)
  );
}

/** The server's own field on `ACTIVITY_AUTHORITY_MISSING`: see {@link settleObligations}. */
const ATTEMPTED_REPLACEMENTS_FIELD = 'attemptedReplacementIds';

function attemptedReplacementsOf(issue: SceneGenerationIssue): string[] {
  const listed = (issue as unknown as Record<string, unknown>)[ATTEMPTED_REPLACEMENTS_FIELD];
  return Array.isArray(listed) ? listed.filter((id): id is string => typeof id === 'string') : [];
}

/**
 * The ids of the stored activities the server recorded as ATTEMPTED REPLACEMENTS on the
 * slide's open `ACTIVITY_AUTHORITY_MISSING` mark: they answer nothing, anchor nothing and
 * cover no other slide ({@link settleObligations}).
 */
function attemptedReplacementIdsOf(scene: AuthorityScene | null | undefined): Set<string> {
  const ids = new Set<string>();
  for (const issue of scene?.generationIssues ?? []) {
    if (issue.code !== ACTIVITY_AUTHORITY_MISSING_CODE) continue;
    for (const id of attemptedReplacementsOf(issue)) ids.add(id);
  }
  return ids;
}

/**
 * A maximum one-to-one assignment of `candidates` to the `obligations` they answer
 * (`holder[o]` is a candidate index, or -1). An activity whose OWN obligation is exactly an
 * anchored one stays its holder; the rest are assigned most-specific obligation first (a
 * keyed one, then one with objective words, then one any calculation answers), so the
 * result never depends on the order of the narration or on how many activities it has.
 */
function assignHolders(
  obligations: readonly RequiredAssessmentObligation[],
  candidates: readonly Action[],
  own: readonly (RequiredAssessmentObligation | undefined)[],
  bindable: readonly BindableGuideItem[],
  bankItems?: readonly BindableBankQuestion[],
): number[] {
  const holder = obligations.map(() => -1);
  const heldBy = candidates.map(() => -1);
  candidates.forEach((_candidate, at) => {
    const mine = own[at];
    if (!mine) return;
    const exact = obligations.findIndex(
      (obligation, index) => holder[index] < 0 && sameJson(obligation, mine),
    );
    if (exact < 0) return;
    holder[exact] = at;
    heldBy[at] = exact;
  });
  const fixed = new Set(heldBy.filter((index) => index >= 0));
  const edges = obligations.map((obligation, index) =>
    fixed.has(index)
      ? []
      : candidates.flatMap((candidate, at) =>
          !fixed.has(heldBy[at]!) &&
          answersObligation(obligation, candidate, bindable, false, bankItems)
            ? [at]
            : [],
        ),
  );
  const assign = (index: number, seen: Set<number>): boolean => {
    for (const at of edges[index]!) {
      if (seen.has(at)) continue;
      seen.add(at);
      if (heldBy[at]! < 0 || assign(heldBy[at]!, seen)) {
        holder[index] = at;
        heldBy[at] = index;
        return true;
      }
    }
    return false;
  };
  const specificity = (obligation: RequiredAssessmentObligation) =>
    isKeyedObligation(obligation) ? 0 : (obligation.objectiveWords ?? []).length > 0 ? 1 : 2;
  obligations
    .map((obligation, index) => ({ index, rank: specificity(obligation) }))
    .filter(({ index }) => !fixed.has(index))
    .sort((left, right) => left.rank - right.rank || left.index - right.index)
    .forEach(({ index }) => assign(index, new Set()));
  return holder;
}

function lineageOf(scene: AuthorityScene, inputs: SceneAuthorityInputs) {
  return {
    sourceContentUnitIds: inputs.outline?.sourceContentUnitIds ?? scene.sourceContentUnitIds,
    learningObjectives: inputs.outline?.learningObjectives ?? scene.learningObjectives,
  };
}

/**
 * The required-assessment obligations a STORED scene anchors. Round 3 (review finding 1):
 * each is kept by WHAT IT COVERS, never by a count.
 *
 * - Every stored VALID required activity is an obligation of its own (the book item it
 *   verifies against, the bank question, its calculation): deleting it must be seen,
 *   whatever else the slide holds. One per key for a keyed one ({@link isKeyedObligation}).
 *   The one exception is an activity the server itself recorded as an attempted
 *   replacement on the slide's open mark ({@link settleObligations}).
 * - Every unresolved obligation the server persisted on `ACTIVITY_AUTHORITY_MISSING` is
 *   one too. A KEYED one that a stored valid activity verifies for is that activity's
 *   obligation (a mark left behind by another writer), not a second one; an unkeyed one
 *   stays open until a save answers it. The INVALID required activities beside a persisted
 *   list are that list's own entries.
 * - A mark with no persisted list (written before V11-02): every stored required activity,
 *   or one obligation of the slide when none survives (`persistedRequiredObligationsOf`).
 * - No mark: every stored required activity, valid or not.
 * Never read from an incoming body.
 */
export function anchoredRequiredObligations(
  stored: AuthorityScene | null | undefined,
  inputs: SceneAuthorityInputs,
): RequiredAssessmentObligation[] {
  if (!stored) return [];
  const actions = stored.actions ?? [];
  const isRequired = (action: Action) =>
    isRequiredAssessmentActivity(action as unknown as Record<string, unknown>);
  const marks = (stored.generationIssues ?? []).filter(
    (issue) => issue.code === ACTIVITY_AUTHORITY_MISSING_CODE,
  );
  if (!actions.some(isRequired) && marks.length === 0) return [];
  const bindable = inputs.bindable();
  const lineage = lineageOf(stored, inputs);
  const persisted = marks.flatMap((issue) =>
    (issue.requiredObligations ?? []).filter(
      (entry) => entry?.pattern === 'independent_application',
    ),
  ) as RequiredAssessmentObligation[];
  if (marks.length > 0 && persisted.length === 0 && !actions.some(isRequired)) {
    const units = (lineage.sourceContentUnitIds ?? []).map(String);
    const objectives = objectiveRefsOf(lineage.learningObjectives);
    return [
      {
        pattern: 'independent_application',
        ...(units.length > 0 ? { sourceContentUnitIds: units } : {}),
        ...(objectives.length > 0 ? { learningObjectives: objectives } : {}),
      },
    ];
  }
  const listed = persisted.length > 0;
  const attempted = listed ? attemptedReplacementIdsOf(stored) : new Set<string>();
  const { judged } = judgeSceneActivities(actions, inputs, 'check');
  const own: RequiredAssessmentObligation[] = [];
  const keys = new Set<string>();
  const holders: Action[] = [];
  actions.forEach((action, at) => {
    if (!isRequired(action)) return;
    const valid = isValidRequired(judged[at]!);
    if (listed && !valid) return;
    const id = (action as { id?: unknown }).id;
    if (typeof id === 'string' && attempted.has(id) && idIsUnique(actions, id)) return;
    const [obligation] = requiredAssessmentObligationsOf([action], lineage, bindable);
    if (!obligation) return;
    if (valid) holders.push(judged[at]!);
    if (isKeyedObligation(obligation)) {
      if (keys.has(obligation.taskIdentity!)) return;
      keys.add(obligation.taskIdentity!);
    }
    own.push(obligation);
  });
  const open = persisted.filter(
    (obligation) =>
      !isKeyedObligation(obligation) ||
      !holders.some((holder) =>
        answersObligation(obligation, holder, bindable, false, inputs.bankItems),
      ),
  );
  return [...own, ...open.map((entry) => ({ ...entry }))];
}

function objectiveRefsOf(entries: readonly LearningObjectiveLike[] | undefined): string[] {
  const refs: string[] = [];
  for (const entry of entries ?? []) {
    if (typeof entry === 'string') {
      if (entry.trim()) refs.push(entry.trim());
    } else if (entry && typeof entry.objectiveRef === 'string' && entry.objectiveRef.trim()) {
      refs.push(entry.objectiveRef.trim());
    }
  }
  return [...new Set(refs)];
}

/** A scored, validated required assessment (the shadow flags decide). */
function isValidRequired(action: Action): boolean {
  const record = action as unknown as Record<string, unknown>;
  return (
    isRequiredAssessmentActivity(record) &&
    record.evaluation !== 'ack' &&
    record.practice !== 'ungraded' &&
    record.unvalidated !== true
  );
}

interface SettledObligations {
  /** The obligations still unresolved on this slide (what the mark lists). */
  unsatisfied: RequiredAssessmentObligation[];
  /** The ids the mark records as attempted replacements (empty when nothing is open). */
  attempted: string[];
}

/**
 * Round 3 (review finding 1): what the written narration leaves open of the ANCHORED
 * obligations ({@link anchoredRequiredObligations}). No obligation is ever dropped by a
 * count: an anchored one is resolved only by a valid required activity that answers it
 * ({@link answersObligation}), one activity per obligation ({@link assignHolders}).
 *
 * - A valid required activity that holds no anchored obligation is new. Stored, it is an
 *   obligation of its own from the next write on — unless the slide is left with an open
 *   obligation by this very write and the activity is unkeyed (a calculation typed where
 *   the book's assessment was): the server then records its id on the mark as an ATTEMPTED
 *   REPLACEMENT. Such an activity answers nothing, anchors nothing and covers no other
 *   slide, so restoring the original clears the slide; it becomes an obligation of its own
 *   only if it is still there once nothing is open. The record is the server's (derived on
 *   every write and check); an activity that holds an anchored obligation is never on it.
 * - An INVALID required activity (re-keyed, unscored, unbound) is paired with an open
 *   anchored obligation — the one it names first, else any still open — so a reshaped
 *   original is not counted as a second obligation. Pairing resolves nothing. One beyond
 *   the open obligations is new and is its own, open, obligation.
 */
function settleObligations(
  anchored: readonly RequiredAssessmentObligation[],
  judged: readonly Action[],
  inputs: SceneAuthorityInputs,
  /** The scene whose lineage the obligations are read with (the stored one when it exists). */
  scope: AuthorityScene,
  coveredElsewhere?: (obligation: RequiredAssessmentObligation) => boolean,
): SettledObligations {
  const required = judged.filter((action) =>
    isRequiredAssessmentActivity(action as unknown as Record<string, unknown>),
  );
  if (anchored.length === 0 && required.length === 0) return { unsatisfied: [], attempted: [] };
  const bindable = inputs.bindable();
  const lineage = lineageOf(scope, inputs);
  const ownOf = (action: Action) => requiredAssessmentObligationsOf([action], lineage, bindable)[0];
  const valid = required.filter(isValidRequired);
  const invalid = required.filter((action) => !isValidRequired(action));
  const own = valid.map(ownOf);
  const holder = assignHolders(anchored, valid, own, bindable, inputs.bankItems);
  const open = anchored.flatMap((_obligation, index) => (holder[index]! < 0 ? [index] : []));
  const paired = new Set<number>();
  const unpaired: Action[] = [];
  for (const action of invalid) {
    const named = open.find(
      (index) => !paired.has(index) && answersObligation(anchored[index]!, action, bindable, true),
    );
    if (named !== undefined) paired.add(named);
    else unpaired.push(action);
  }
  const extras: Action[] = [];
  for (const action of unpaired) {
    const any = open.find((index) => !paired.has(index));
    if (any !== undefined) paired.add(any);
    else extras.push(action);
  }
  const unsatisfied = [
    ...open.map((index) => anchored[index]!),
    ...requiredAssessmentObligationsOf(extras, lineage, bindable),
  ].filter((obligation) => !coveredElsewhere?.(obligation));
  const held = new Set(holder.filter((at) => at >= 0));
  const attempted =
    unsatisfied.length === 0
      ? []
      : valid.flatMap((action, at) => {
          const id = (action as { id?: unknown }).id;
          const mine = own[at];
          return !held.has(at) &&
            mine &&
            !isKeyedObligation(mine) &&
            // The record names an activity by id: never one whose id another action shares.
            idIsUnique(judged, id)
            ? [id as string]
            : [];
        });
  return { unsatisfied, attempted };
}

/** Whether `id` is a string exactly one action of the narration carries. */
function idIsUnique(actions: readonly Action[], id: unknown): boolean {
  return (
    typeof id === 'string' &&
    id !== '' &&
    actions.filter((action) => (action as { id?: unknown }).id === id).length === 1
  );
}

function authorityMissingIssue(
  settled: SettledObligations,
  storedIssues: readonly SceneGenerationIssue[],
): SceneGenerationIssue {
  // The stored mark is kept as it is while it says the same (a save that changes nothing
  // rewrites nothing).
  const same = storedIssues.find(
    (issue) =>
      issue.code === ACTIVITY_AUTHORITY_MISSING_CODE &&
      sameJson(issue.requiredObligations ?? [], settled.unsatisfied) &&
      sameJson(attemptedReplacementsOf(issue), settled.attempted),
  );
  if (same) return same;
  const findings: ActivityGateFinding[] = settled.unsatisfied.map(() => ({
    code: 'ACTIVITY_REQUIRED_DROPPED',
    index: -1,
    type: 'activity',
  }));
  const issue = activityAuthorityMissingIssue(
    findings,
    settled.unsatisfied,
  ) as SceneGenerationIssue;
  return settled.attempted.length > 0
    ? ({ ...issue, [ATTEMPTED_REPLACEMENTS_FIELD]: settled.attempted } as SceneGenerationIssue)
    : issue;
}

function unauthoritativeOptionalIssue(
  count: number,
  storedIssues: readonly SceneGenerationIssue[],
): SceneGenerationIssue {
  const message = `${count} in-slide activit${count === 1 ? 'y is' : 'ies are'} checked without a trusted answer authority; bind each key to a book item of this slide (or to the calculation its prompt states), make it ungraded practice, or regenerate the slide`;
  return (
    storedIssues.find(
      (issue) =>
        issue.code === ACTIVITY_KEY_UNAUTHORITATIVE_ISSUE_CODE && issue.message === message,
    ) ?? { code: ACTIVITY_KEY_UNAUTHORITATIVE_ISSUE_CODE, message }
  );
}

/**
 * The scene's issues after a write: the STORED server-owned marks (in their stored order,
 * the derived ones replaced by what was just derived), the client's own notes as it sent
 * them, then any newly derived mark. A client can neither remove nor add a server-owned one.
 */
function mergedIssues(
  stored: readonly SceneGenerationIssue[],
  written: readonly SceneGenerationIssue[],
  derived: readonly SceneGenerationIssue[],
  isNew: boolean,
): SceneGenerationIssue[] {
  if (isNew) {
    // A scene the store never held (a copied or hand-made slide) has no stored marks to
    // carry: what it was sent with stays (a mark only ever blocks), the derived ones are
    // the server's.
    return [...written.filter((issue) => !DERIVED_ISSUE_CODES.has(issue.code)), ...derived];
  }
  const out: SceneGenerationIssue[] = [];
  const clientPool = written.filter((issue) => !isServerOwnedSceneIssue(issue));
  const derivedLeft = [...derived];
  for (const issue of stored) {
    if (DERIVED_ISSUE_CODES.has(issue.code)) {
      const index = derivedLeft.findIndex((entry) => entry.code === issue.code);
      if (index >= 0) out.push(...derivedLeft.splice(index, 1));
      continue;
    }
    if (isServerOwnedSceneIssue(issue)) {
      out.push(issue);
      continue;
    }
    const index = clientPool.findIndex((entry) => entry.code === issue.code);
    if (index >= 0) out.push(...clientPool.splice(index, 1));
  }
  return [...out, ...clientPool, ...derivedLeft];
}

export interface SceneAuthorityResult<T extends AuthorityScene> {
  /** `save`: the scene to store; `check`: the persisted scene with its live derived marks. */
  scene: T;
  /** Whether `scene` differs from what was written (a `save` then rewrites the row). */
  changed: boolean;
  /** The required obligations still unresolved on this slide. */
  unsatisfied: RequiredAssessmentObligation[];
}

/**
 * The derivation for ONE scene.
 *
 * `save`: `stored` is the scene before the write (`null` for a new scene) and `written` what
 * the client sent. The result is what must be stored: its activities judged
 * ({@link judgeSceneActivities}), its server-owned marks carried from `stored`, its required
 * obligations checked against `stored`'s anchor, and (an existing scene only) its scope
 * lineage (`outlineId`, `sourceContentUnitIds`) kept as stored, so a save cannot widen the
 * items its own activities may be bound to.
 *
 * `check` (Submit / Approve): pass the persisted scene as both. Its stored marks are kept
 * (a stored `ACTIVITY_AUTHORITY_MISSING` that is now satisfied is dropped) and what the
 * persisted content derives is added. Nothing in the scene's content changes.
 */
export function enforceSceneAuthority<T extends AuthorityScene>(
  stored: T | null,
  written: T,
  inputs: SceneAuthorityInputs,
  mode: AuthorityMode,
  /**
   * Review finding 4: claims a verified required activity of ANOTHER slide for an obligation
   * this slide no longer answers itself ({@link CoveragePool.claim}); absent: own slide only.
   */
  coveredElsewhere?: (obligation: RequiredAssessmentObligation) => boolean,
): SceneAuthorityResult<T> {
  const judgement = judgeSceneActivities(written.actions, inputs, mode, stored?.actions);
  const anchored = anchoredRequiredObligations(stored, inputs);
  const settledObligations = settleObligations(
    anchored,
    judgement.judged,
    inputs,
    stored ?? written,
    coveredElsewhere,
  );
  const { unsatisfied } = settledObligations;
  const storedIssues = stored?.generationIssues ?? [];
  const writtenIssues = written.generationIssues ?? [];
  const derived: SceneGenerationIssue[] = [];
  if (unsatisfied.length > 0) {
    derived.push(authorityMissingIssue(settledObligations, storedIssues));
  }
  if (judgement.unauthoritativeOptional > 0) {
    derived.push(unauthoritativeOptionalIssue(judgement.unauthoritativeOptional, storedIssues));
  }
  const issues = mergedIssues(storedIssues, writtenIssues, derived, stored === null);
  return {
    ...settled(written, mode === 'save' ? stored : null, issues, judgement),
    unsatisfied,
  };
}

/**
 * Round 4 (third review, finding 1): the `ACTIVITY_AUTHORITY_MISSING` mark a REGENERATED
 * narration leaves, derived as a save derives it — the pre-image's anchored obligations
 * ({@link anchoredRequiredObligations}) settled against the final narration by what each
 * one covers, never by a count or by list order. The gate has already judged and re-asked;
 * nothing in `finalActions` changes here.
 *
 * Nothing open by this rule: the gate's own mark stays as it is (never weakened). Something
 * open: the mark lists exactly those obligations (the gate's message kept when it wrote one).
 */
export function regeneratedAuthorityMark<M extends { code: string; message: string }>(
  pre: AuthorityScene,
  finalActions: readonly Action[],
  inputs: SceneAuthorityInputs,
  gateMark: M | undefined,
): M | SceneGenerationIssue | undefined {
  const anchored = anchoredRequiredObligations(pre, inputs);
  const { judged } = judgeSceneActivities(finalActions, inputs, 'check');
  const settledObligations = settleObligations(anchored, judged, inputs, pre);
  if (settledObligations.unsatisfied.length === 0) return gateMark;
  const derived = authorityMissingIssue(settledObligations, []);
  return gateMark ? { ...derived, message: gateMark.message } : derived;
}

/** The scene to store: the written one with only what the server decides replaced. */
function settled<T extends AuthorityScene>(
  written: T,
  /** The stored scene whose scope lineage is kept (a save of an existing scene), else `null`. */
  lineageOwner: T | null,
  issues: readonly SceneGenerationIssue[],
  judgement: Pick<JudgedActions, 'actions' | 'changed'> | null,
): { scene: T; changed: boolean } {
  let scene: Record<string, unknown> = written as unknown as Record<string, unknown>;
  let changed = false;
  const set = (key: string, value: unknown) => {
    if (!changed) scene = { ...scene };
    changed = true;
    if (value === undefined) delete scene[key];
    else scene[key] = value;
  };
  if (judgement?.changed) set('actions', judgement.actions);
  if (!sameJson(issues, written.generationIssues ?? [])) {
    set('generationIssues', issues.length > 0 ? issues : undefined);
  }
  if (lineageOwner) {
    const before = lineageOwner as unknown as Record<string, unknown>;
    for (const key of ['outlineId', 'sourceContentUnitIds'] as const) {
      if (!sameJson(scene[key], before[key])) set(key, before[key]);
    }
  }
  return { scene: scene as unknown as T, changed };
}

const activitiesOf = (scene: AuthorityScene): Action[] => (scene.actions ?? []).filter(isActivity);

/** Whether a save left every in-slide activity of the stored scene exactly as it was. */
export function sameActivities(stored: AuthorityScene, written: AuthorityScene): boolean {
  return sameJson(activitiesOf(stored), activitiesOf(written));
}

/**
 * A save that did not touch the slide's activities ({@link sameActivities}: a rename, a
 * narration or canvas edit): nothing about its assessments can have changed, so nothing is
 * judged and no guide is read. The stored server-owned marks (the derived ones as they are
 * stored) and the scope lineage are kept; the editor's own notes are taken as sent.
 */
export function keepSceneAuthority<T extends AuthorityScene>(
  stored: T,
  written: T,
): { scene: T; changed: boolean } {
  const storedIssues = stored.generationIssues ?? [];
  const issues = mergedIssues(
    storedIssues,
    written.generationIssues ?? [],
    storedIssues.filter((issue) => DERIVED_ISSUE_CODES.has(issue.code)),
    false,
  );
  return settled(written, stored, issues, null);
}

/** Whether an obligation names a book item exactly (the only kind another slide may cover). */
export function namesGuideItem(obligation: RequiredAssessmentObligation): boolean {
  return (obligation.taskIdentity ?? '').startsWith(GUIDE_IDENTITY);
}

/** One slide's judged activities, as the cover of another slide's obligation. */
export interface CoverageSlide {
  sceneId: string;
  judged: readonly Action[];
  bindable: readonly BindableGuideItem[];
}

/**
 * A stored slide as a cover: its activities as they are judged, WITHOUT the ones the server
 * recorded as attempted replacements on the slide's open mark (round 3: they anchor nothing
 * on their own slide, so they may not carry another slide's obligation either).
 */
export function coverageSlideOf(
  sceneId: string,
  scene: AuthorityScene,
  inputs: SceneAuthorityInputs,
): CoverageSlide {
  const attempted = attemptedReplacementIdsOf(scene);
  const { judged } = judgeSceneActivities(scene.actions, inputs, 'check');
  return {
    sceneId,
    judged:
      attempted.size === 0
        ? judged
        : judged.filter((action) => !attempted.has(String((action as { id?: unknown }).id))),
    bindable: inputs.bindable(),
  };
}

export interface CoveragePool {
  /**
   * Claims a valid required activity of a slide other than `ownerSceneId` that answers
   * `obligation` ({@link answersObligation}); `false` when none is left. `guideItemOnly`
   * (a slide that STAYS): only an obligation that names a book item may be covered from
   * another slide. A slide that is being REMOVED may hand over any of its obligations.
   */
  claim(
    obligation: RequiredAssessmentObligation,
    ownerSceneId: string,
    guideItemOnly: boolean,
  ): boolean;
}

/**
 * Review findings 4 and 7: the verified required activities of the draft's slides, each
 * usable ONCE per pool (one write, or one Submit / Approve check) as the cover of another
 * slide's obligation — so one activity never stands for two slides in the same pass.
 */
export function createCoveragePool(slides: readonly CoverageSlide[]): CoveragePool {
  const used = new Set<string>();
  return {
    claim(obligation, ownerSceneId, guideItemOnly) {
      if (guideItemOnly && !namesGuideItem(obligation)) return false;
      for (const slide of slides) {
        if (slide.sceneId === ownerSceneId) continue;
        for (let index = 0; index < slide.judged.length; index += 1) {
          const key = `${slide.sceneId}\u0000${index}`;
          if (used.has(key)) continue;
          if (answersObligation(obligation, slide.judged[index]!, slide.bindable)) {
            used.add(key);
            return true;
          }
        }
      }
      return false;
    },
  };
}
