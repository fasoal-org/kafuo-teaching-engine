/**
 * GTP DG5 T1 (hazard H-1): the academic gate of the in-slide `activity` and the authored
 * `pause` at generation, on the development Teaching Model only (g5.v16).
 *
 * The DSL knows both actions, so a model that invents one keeps it unless something
 * judges it. Every pinned version (g5.v1–g5.v15) and every ungoverned generation drops them
 * already (`screenDevelopmentVisualActions`); for them {@link activityGateFor} is `null` and
 * nothing here runs, so their output is byte-identical.
 *
 * Findings, per action (identity only: the action's index, its type and a code — never the
 * prompt, an option, a hint or a key):
 * - the structure rules (`activityStructureProblems` / `pauseStructureProblems`), so a
 *   judged prediction or a key on an `ack` activity never reaches the write gate;
 * - `academicActivityFindings` (on MATH with the Skill the version pins: v6 on g5.v16),
 *   with the key's authority from its BINDING only (GTP fix-plan V1.1 C2,
 *   `verifyActivityBinding`: the guide item the author names, cited or restated by the
 *   prompt, whose approved answer the key is; or the one calculation the prompt states; a
 *   key never verifies itself, and value matching alone never binds). A verified binding is
 *   written onto the activity in canonical form (`check`). GTP fix-plan V1.1 C1: a `graded`
 *   open answer bound to a guide proof / possible answer is graded. C1-refusal (C-R): a key
 *   or open answer with no authority joins the single bounded re-ask; still failing, it is
 *   kept acknowledged (key and generated explanation out) where that form passes — labelled
 *   ungraded practice, or a blocking ACTIVITY_AUTHORITY_MISSING issue for a required
 *   `independent_application` — else removed (a MATH step completion or guided discovery
 *   always leaves);
 * - the guide-answer guard's narration check over `activityGuardTexts` (D-7 truth values
 *   included), only when the outline has a guide plan; a verified true/false binding's
 *   restated book statement is the question and is not read (C1 lead ruling 5);
 * - the MATH pause rule (`mathPauseFinding`, one per scene with v6);
 * - a pause or activity on a non-slide scene (D-10): removed, never re-asked.
 *
 * The callers re-ask the narration ONCE with {@link ActivityGate.correction} (codes only),
 * then {@link ActivityGate.strip} what still fails: the activity or pause leaves, every
 * speech stays. Pure; never throws; no model call of its own.
 */
import { ACTIVITY_OPTION_TAGS, type Action } from '@openmaic/dsl';

import {
  ACK_ONLY_PATTERNS,
  academicActivityFindings,
  activityGuardTexts,
  activityStructureProblems,
  conditionalPlacementProblems,
  mathPauseFinding,
  pauseStructureProblems,
  recheckRestatesOriginal,
  ungradedActivity,
  type AcademicActivityCode,
} from '@/lib/interaction/activity';
import {
  asksSameTaskAs,
  bindableGuideItemsForOutline,
  dropUnstatedTaskSemantics,
  promptNamesItem,
  rationaleRevealsAnswer,
  resolveGuideBinding,
  statesGuideWrittenAnswer,
  verifyActivityBinding,
  type BindableGuideItem,
} from '@/lib/server/teaching-package/activity-key-authority';
import { normalizeGuideText } from '@/lib/server/teaching-package/guide-answer-compare';
import {
  isHeldCandidateSlide,
  type BoundaryActionInput,
} from '@/lib/server/teaching-package/attempt-boundary';
import { isDevelopmentTeachingModel } from '@/lib/server/teaching-package/book-coverage';
import { withoutBookStatement } from '@/lib/server/teaching-package/check-quiz-keys';
import type { GuideAnswerGuard } from '@/lib/server/teaching-package/guide-answer-guard';
import { parseGuideLabel } from '@/lib/server/teaching-package/guide-answers';
import { subjectTeachingSkillFor } from '@/lib/server/teaching-package/subject-teaching-skills';
import type { SceneOutline } from '@/lib/types/generation';

export type ActivityGateCode =
  | AcademicActivityCode
  /** A structure rule failed (an unknown pattern, a judged `ack` pattern, a bad key…). */
  | 'ACTIVITY_STRUCTURE_INVALID'
  /** D-10: a pause or an activity on a scene that is not a slide. */
  | 'ACTIVITY_NON_SLIDE_SCENE'
  /**
   * GTP fix-plan V1.1 C1-refusal (lead ruling 2): a required activity (`independent_application`)
   * authored as `ack`: a required assessment is never silently ungraded.
   */
  | 'ACTIVITY_REQUIRED_UNSCORED'
  /**
   * V11-02 (owner ruling C-R): a required assessment (`independent_application`) was dropped,
   * retyped to an optional pattern, or stripped during repair/regeneration/insertion.
   */
  | 'ACTIVITY_REQUIRED_DROPPED'
  /**
   * GTP fix-plan V1.1 D1: an authored recheck (`conditional`) not directly after the clean,
   * non-conditional activity it names (misplaced, chained, or its original fails the gate):
   * it could never play, so it leaves.
   */
  | 'ACTIVITY_CONDITIONAL_INVALID';

export interface ActivityGateFinding {
  code: ActivityGateCode;
  /** The action's index in the checked list (identity only; -1 when a required activity was omitted). */
  index: number;
  type: 'pause' | 'activity';
}

/**
 * V11-02 / C-R: one required assessment obligation (`independent_application`) carried by a
 * scene before repair, regeneration, insertion, or governed edits. Must survive with its
 * required pattern, trusted authority, response form, and release class — never silently
 * dropped or retyped to an optional activity.
 */
export interface RequiredAssessmentObligation {
  pattern: 'independent_application';
  inputType?: string;
  /** Canonical task/source binding identity when known (e.g. `guide_item:u-1:1:A`, `calculation`). */
  taskIdentity?: string;
  sourceContentUnitIds?: string[];
  learningObjectives?: string[];
  /** Normalized substantive topic/objective words from the required task prompt/source. */
  objectiveWords?: string[];
}

export interface ActivityGate {
  /** Every finding on the pauses and activities of one narration. */
  check(actions: readonly Action[]): ActivityGateFinding[];
  /** True when a re-ask can help (anything but the non-slide removal). */
  reaskable(findings: readonly ActivityGateFinding[]): boolean;
  /** The one re-ask's correction: codes and fixed instructions only. */
  correction(findings: readonly ActivityGateFinding[], actions?: readonly Action[]): string;
  /** The narration without the failing pauses/activities (the SAME array when none fail). */
  strip(actions: readonly Action[], findings: readonly ActivityGateFinding[]): Action[];
  /**
   * D1-review (backend F4 Minor 4): whether `check` will drop a wrong option's rationale
   * that gives the answer away (read BEFORE `check`, which drops it in place; advisory
   * ACTIVITY_OPTION_RATIONALE_DROPPED, never a re-ask or a removal).
   */
  rationaleLeaks(actions: readonly Action[]): boolean;
  /** GT-05a / V11-02: the slide's own bindable guide items for objective/identity matching. */
  readonly bindableItems?: readonly BindableGuideItem[];
}

type ModelLike = { key?: string | null; version?: string | null } | null | undefined;

const INTERACTIVE = new Set(['pause', 'activity']);

const FIX_OF: Record<ActivityGateCode, string> = {
  ACTIVITY_KEY_UNVERIFIED:
    'a checked activity needs a key of its input type written in a form the evaluator reads, or use ack',
  ACTIVITY_KEY_UNAUTHORITATIVE:
    'a checked key must be the approved answer of a book item on this slide, named in its authority and cited or restated by the prompt, or the value of the one calculation the prompt states; otherwise use ack',
  ACTIVITY_GRADED_UNAUTHORITATIVE:
    'an open written answer is graded only when its authority names a book item whose teacher guide gives a proof or a possible answer, cited or restated by the prompt; otherwise use ack',
  ACTIVITY_ANSWER_LEAK:
    'the prompt, the options other than the answer and the hint/help must never state the answer',
  ACTIVITY_MATH_STEP_KEY_UNVERIFIED:
    'a MATH step completion needs a checked key from an approved answer, or leave the activity out',
  ACTIVITY_MATH_DEC12_PENDING: 'leave this MATH activity or pause out',
  ACTIVITY_MATH_GUIDED_PRACTICE_DEFERRED:
    'guided practice is not used on MATH: a guided discovery needs a checked key from an approved answer, or leave it out',
  ACTIVITY_MATH_PAUSE_LIMIT: 'a MATH slide has at most one pause',
  ACTIVITY_GUIDE_ANSWER_LEAK:
    "the activity comes BEFORE the learner's try: its prompt, options and hints never state, compute or hint the checked answer",
  ACTIVITY_STRUCTURE_INVALID:
    'the action must follow its shape (a prediction, a self-explanation and a reflection are ack, never judged)',
  ACTIVITY_NON_SLIDE_SCENE: 'a pause or an activity belongs on a slide only',
  ACTIVITY_REQUIRED_UNSCORED:
    'an independent application is checked: give it a key that is the approved answer of the book item it names in its authority, or a graded open answer bound to a teacher-guide proof or possible answer',
  ACTIVITY_REQUIRED_DROPPED:
    'keep every required independent_application assessment with a trusted authority binding for the same learning objective; never drop it or retype it to an optional pattern',
  ACTIVITY_CONDITIONAL_INVALID:
    'a recheck ("conditional") comes directly after the checked activity it names, which must itself pass; never a recheck of a recheck',
};

/**
 * GT-05: the codes of a key with no authoritative evidence. GTP fix-plan V1.1 C1-refusal
 * (owner ruling C-R): they join the EXISTING single bounded re-ask (the writer can name the
 * item it asks in `authority`); still failing after it, the activity is kept unscored
 * (acknowledged) when that is all that fails — labelled ungraded practice when optional, a
 * blocking ACTIVITY_AUTHORITY_MISSING scene issue when required — else it leaves.
 */
const AUTHORITY_CODES: ReadonlySet<ActivityGateCode> = new Set([
  'ACTIVITY_KEY_UNAUTHORITATIVE',
  'ACTIVITY_GRADED_UNAUTHORITATIVE',
  'ACTIVITY_REQUIRED_UNSCORED',
]);
/**
 * C1-refusal (C-R): a REQUIRED activity is the lesson's independent application (pattern
 * `independent_application`): kept unscored without authority, it blocks validation. Every
 * other pattern is optional practice.
 */
const REQUIRED_PATTERNS: ReadonlySet<string> = new Set(['independent_application']);

function mathSkillOf(model: ModelLike, subject: string | null | undefined): 'v6' | undefined {
  const ref = subjectTeachingSkillFor(subject, model?.version ?? null);
  return ref?.skillId === 'mathematics-academic-teaching' && ref.version === 'v6'
    ? 'v6'
    : undefined;
}

/** Whether an action is a REQUIRED assessment (`independent_application`), valid or not. */
export function isRequiredAssessmentActivity(action: {
  type?: unknown;
  pattern?: unknown;
}): boolean {
  return action.type === 'activity' && REQUIRED_PATTERNS.has(String(action.pattern));
}

/** The MATH rules that say an activity may not stay without a verified key (never practice). */
const KEY_REQUIRED_CODES: ReadonlySet<string> = new Set([
  'ACTIVITY_MATH_STEP_KEY_UNVERIFIED',
  'ACTIVITY_MATH_GUIDED_PRACTICE_DEFERRED',
  'ACTIVITY_MATH_DEC12_PENDING',
]);

/**
 * Owner ruling C-R, for a writer other than generation (the editor save path): the form an
 * OPTIONAL activity without trusted answer authority is kept in. The SAME labelling as
 * `strip` (acknowledged, key / binding / generated explanation out, `practice: 'ungraded'`;
 * an ack-only pattern is acknowledged without the practice label). `null` when it may not
 * stay in that form: a required activity (never converted), a shape that is still invalid,
 * or a MATH pattern that needs a verified key. Only the rules about a missing key are read
 * here (never the leak or pause rules: they are not authority rules). Pure.
 */
export function optionalPracticeFormOf(
  model: ModelLike,
  subject: string | null | undefined,
  activity: Extract<Action, { type: 'activity' }>,
): Extract<Action, { type: 'activity' }> | null {
  if (REQUIRED_PATTERNS.has(String(activity.pattern))) return null;
  const ungraded = ungradedActivity(activity);
  if (activityStructureProblems(ungraded as unknown as Record<string, unknown>).length > 0) {
    return null;
  }
  const mathSkill = mathSkillOf(model, subject);
  const keyRequired = academicActivityFindings(ungraded, {
    subject,
    ...(mathSkill ? { mathSkill } : {}),
    keyAuthority: null,
  }).some((finding) => KEY_REQUIRED_CODES.has(finding.code));
  if (keyRequired) return null;
  if (ACK_ONLY_PATTERNS.has(String(activity.pattern))) return ungraded;
  return { ...ungraded, practice: 'ungraded' } as Extract<Action, { type: 'activity' }>;
}

/**
 * The gate for one scene's narration, or `null` (nothing to judge) for every version other
 * than the development one.
 */
export function activityGateFor(
  model: ModelLike,
  subject: string | null | undefined,
  guard: GuideAnswerGuard | null | undefined,
  outline: SceneOutline,
): ActivityGate | null {
  if (!isDevelopmentTeachingModel(model)) return null;
  const mathSkill = mathSkillOf(model, subject);
  const slide = outline.type === 'slide';
  const plan = guard ? guard.planOf(outline.id) : undefined;
  const guarded = guard && plan ? guard : null;
  // GTP fix-plan V1.1 C2 / GT-05a: the items an activity of this slide may be bound to
  // (shared builder with grade-time `learner-activity.ts` so scope matches 1:1).
  const bindable: BindableGuideItem[] = bindableGuideItemsForOutline(guard, outline.id);
  /** The academic and guide-leak codes of one structurally valid activity. */
  const activityCodes = (activity: Extract<Action, { type: 'activity' }>): ActivityGateCode[] => {
    const verified = verifyActivityBinding(activity, bindable);
    const codes: ActivityGateCode[] = academicActivityFindings(activity, {
      subject,
      ...(mathSkill ? { mathSkill } : {}),
      keyAuthority: verified?.authority ?? null,
    }).map((finding) => finding.code);
    // C1 lead ruling 5: a VERIFIED true/false binding restates the book's own statement,
    // which is the question, not a leak («كل عدد صحيح …»); the guard reads the rest.
    const guardRead =
      activity.inputType === 'true_false' && verified?.item
        ? {
            ...activity,
            prompt: withoutBookStatement(
              activity.prompt ?? '',
              verified.item.questionText,
              verified.item.number,
            ),
          }
        : activity;
    if (guarded && guarded.checkNarration(outline, activityGuardTexts(guardRead)).length > 0) {
      codes.push('ACTIVITY_GUIDE_ANSWER_LEAK');
    } else if (
      // C-review m9: an open answer's hint and help (delivered before the attempt, a held
      // scene's proof included) never state its bound guide model answer.
      activity.evaluation === 'graded' &&
      verified?.item &&
      [activity.help?.hint, activity.help?.help].some((text) =>
        statesGuideWrittenAnswer(text, verified.item!),
      )
    ) {
      codes.push('ACTIVITY_GUIDE_ANSWER_LEAK');
    }
    return codes;
  };
  /**
   * D1-review (backend F4 Minor 4): whether a choice activity's WRONG option carries a
   * rationale that gives the answer away ({@link rationaleRevealsAnswer}); with `drop`,
   * removes those rationales in place. The correct options come from the choice key.
   */
  const leakyRationales = (
    record: Record<string, unknown>,
    item: BindableGuideItem | null,
    drop: boolean,
  ): boolean => {
    const key = record.key as { kind?: unknown; values?: unknown } | undefined;
    if (!Array.isArray(record.options) || key?.kind !== 'choice' || !Array.isArray(key.values)) {
      return false;
    }
    const values = key.values as unknown[];
    const options = record.options as unknown[];
    const correct = options.flatMap((option, index) => {
      const o = option as { label?: unknown; value?: unknown } | null;
      return o && values.includes(o.value)
        ? [{ label: String(o.label ?? ''), value: String(o.value ?? ''), index }]
        : [];
    });
    if (correct.length === 0) return false;
    const prompt = typeof record.prompt === 'string' ? record.prompt : '';
    let found = false;
    for (const option of options) {
      if (!option || typeof option !== 'object') continue;
      const o = option as Record<string, unknown>;
      if (values.includes(o.value) || typeof o.rationale !== 'string') continue;
      if (!rationaleRevealsAnswer(o.rationale, correct, prompt, item)) continue;
      found = true;
      if (drop) delete o.rationale;
    }
    return found;
  };
  return {
    bindableItems: bindable,
    rationaleLeaks(actions) {
      if (!slide) return false;
      return actions.some((action) => {
        if (action.type !== 'activity') return false;
        const record = action as unknown as Record<string, unknown>;
        if (activityStructureProblems(record).length > 0) return false;
        const verified = verifyActivityBinding(
          action as Extract<Action, { type: 'activity' }>,
          bindable,
        );
        return leakyRationales(record, verified?.item ?? null, false);
      });
    },
    check(actions) {
      const out: ActivityGateFinding[] = [];
      let pausesBefore = 0;
      const heldCandidate =
        slide &&
        isHeldCandidateSlide({
          id: outline.id,
          type: 'slide',
          title: outline.title,
          content: { type: 'slide', contentRole: outline.contentRole },
          actions: actions as unknown as BoundaryActionInput[],
        });
      actions.forEach((action, index) => {
        if (!INTERACTIVE.has(action.type)) return;
        const type = action.type as 'pause' | 'activity';
        const push = (code: ActivityGateCode) => {
          if (!out.some((entry) => entry.index === index && entry.code === code)) {
            out.push({ code, index, type });
          }
        };
        if (!slide) {
          push('ACTIVITY_NON_SLIDE_SCENE');
          return;
        }
        const record = action as unknown as Record<string, unknown>;
        if (type === 'pause') {
          if (pauseStructureProblems(record).length > 0) push('ACTIVITY_STRUCTURE_INVALID');
          const math = mathPauseFinding(subject, { mathSkill, pausesBefore });
          if (math) push(math.code);
          pausesBefore += 1;
          return;
        }
        // GTP fix-plan V1.1 D1: the writer marks a recheck `conditional: { when }` without an
        // id (ids are minted by the parser); it names the activity right before it (in
        // place, idempotent; nothing before it: it stays unnamed and fails the structure).
        const conditional = record.conditional as Record<string, unknown> | undefined;
        const before =
          index > 0 ? (actions[index - 1] as unknown as Record<string, unknown>) : null;
        if (
          conditional &&
          typeof conditional === 'object' &&
          conditional.after === undefined &&
          before?.type === 'activity' &&
          typeof before.id === 'string'
        ) {
          conditional.after = before.id;
        }
        const structure = activityStructureProblems(record);
        if (structure.length > 0) {
          // D1-review Minor 2: a recheck's own shape failing (unnamed because speech or
          // nothing comes before it, `ack`, an unknown trigger) is conditional-invalid: the
          // optional recheck leaves, no re-ask. Any other structure problem is unchanged.
          const conditionalOnly = structure.filter((p) => p.path.startsWith('/conditional'));
          if (conditionalOnly.length > 0) push('ACTIVITY_CONDITIONAL_INVALID');
          if (conditionalOnly.length < structure.length) push('ACTIVITY_STRUCTURE_INVALID');
          return;
        }
        // GTP fix-plan V1.1 D1: an authored recheck sits directly after the activity it
        // names, and that activity passes the gate clean (one kept unscored is never graded
        // incorrect, one removed is gone): otherwise the recheck could never play.
        // D1-review Minor 3: never in a scene the delivery may hold (a held scene withholds
        // its activities before the release, so the recheck could not follow its original).
        if (
          record.conditional !== undefined &&
          (conditionalPlacementProblems(actions, index).length > 0 ||
            out.some((entry) => entry.index === index - 1) ||
            heldCandidate ||
            // D1-review Minor 6: a recheck that gives its original's answer away.
            recheckRestatesOriginal(
              action as Extract<Action, { type: 'activity' }>,
              actions[index - 1] as Extract<Action, { type: 'activity' }>,
            ))
        ) {
          push('ACTIVITY_CONDITIONAL_INVALID');
        }
        // D3-review m4: a recognition tag only on a choice option, with a known value (in
        // place, idempotent; the activity stays; the run records ACTIVITY_OPTION_TAG_DROPPED).
        misplacedActivityTags(record, true);
        // C2: an activity whose binding verifies carries the canonical binding the grader
        // reads, written here so EVERY exit keeps it (a caller keeps a narration with no
        // finding as it is). In place and idempotent: the stored form verifies again.
        const verified = verifyActivityBinding(
          action as Extract<Action, { type: 'activity' }>,
          bindable,
        );
        if (verified && JSON.stringify(record.authority) !== JSON.stringify(verified.binding)) {
          record.authority = verified.binding;
        }
        // C4: a form or rounding the binding's source does not state is never kept.
        dropUnstatedTaskSemantics(action as Extract<Action, { type: 'activity' }>, verified);
        // D1-review (backend F4 Minor 4): a wrong option's rationale that names the correct
        // option or states the bound guide model answer is dropped (in place, idempotent;
        // the activity stays; the run records ACTIVITY_OPTION_RATIONALE_DROPPED).
        leakyRationales(record, verified?.item ?? null, true);
        for (const code of activityCodes(action as Extract<Action, { type: 'activity' }>)) {
          push(code);
        }
        // C1-refusal (lead ruling 2): a required activity authored `ack` has no authority.
        if (record.evaluation === 'ack' && REQUIRED_PATTERNS.has(String(record.pattern))) {
          push('ACTIVITY_REQUIRED_UNSCORED');
        } else if (
          // C-review m6: an optional ASSESSMENT pattern authored `ack` from the start is
          // ungraded practice, labelled like one `strip` converted (in place, idempotent;
          // never an ack-only pattern: a prediction is not practice).
          record.evaluation === 'ack' &&
          !ACK_ONLY_PATTERNS.has(String(record.pattern)) &&
          record.practice === undefined
        ) {
          record.practice = 'ungraded';
        }
      });
      return out;
    },
    reaskable(findings) {
      // C1-refusal (C-R): the authority codes (and the MATH key rules failing beside them
      // for the same missing evidence) are re-asked too, in the same single re-ask.
      // GTP fix-plan V1.1 D1: a misplaced optional recheck alone costs no re-ask (it leaves).
      return findings.some(
        (finding) =>
          finding.code !== 'ACTIVITY_NON_SLIDE_SCENE' &&
          finding.code !== 'ACTIVITY_CONDITIONAL_INVALID',
      );
    },
    correction(findings, actions) {
      const codes = [...new Set(findings.map((finding) => finding.code))];
      const touchesRequired =
        codes.includes('ACTIVITY_REQUIRED_UNSCORED') ||
        codes.includes('ACTIVITY_REQUIRED_DROPPED') ||
        (actions !== undefined &&
          findings.some((finding) => {
            const action = actions[finding.index] as
              | { type?: string; pattern?: unknown }
              | undefined;
            return action?.type === 'activity' && REQUIRED_PATTERNS.has(String(action.pattern));
          }));
      const header = touchesRequired
        ? 'CORRECTION (in-slide activities and pauses; preserve every required independent_application assessment with a trusted authority binding for the same objective — never drop or retype it to an optional pattern; fix optional activities or leave optional ones out, keep the speech):'
        : 'CORRECTION (in-slide activities and pauses; fix or leave them out, keep the speech):';
      return [header, ...codes.map((code) => `- ${code}: ${FIX_OF[code]}.`)].join('\n');
    },
    strip(actions, findings) {
      if (findings.length === 0) return actions as Action[];
      const codesAt = new Map<number, ActivityGateCode[]>();
      for (const finding of findings) {
        codesAt.set(finding.index, [...(codesAt.get(finding.index) ?? []), finding.code]);
      }
      const out: Action[] = [];
      actions.forEach((action, index) => {
        const codes = codesAt.get(index);
        if (!codes || !INTERACTIVE.has(action.type)) {
          out.push(action);
          return;
        }
        // GT-05: an activity failing ONLY for a missing authority is kept unscored
        // (acknowledged, key and generated explanation out) when that form passes the
        // gate; a MATH step completion or guided discovery never does (X3 / d-9 (c)).
        if (action.type === 'activity' && codes.every((code) => AUTHORITY_CODES.has(code))) {
          // C-review M2 (owner C-R ruling): a REQUIRED activity is never converted to ack:
          // it keeps its evaluation and key, marked unvalidated (never graded, never
          // delivered with its key), and its blocking ACTIVITY_AUTHORITY_MISSING issue stays.
          if (REQUIRED_PATTERNS.has(String((action as { pattern?: unknown }).pattern))) {
            out.push({ ...action, unvalidated: true } as Action);
            return;
          }
          const ungraded = ungradedActivity(action as Extract<Action, { type: 'activity' }>);
          if (
            activityStructureProblems(ungraded as unknown as Record<string, unknown>).length ===
              0 &&
            activityCodes(ungraded).length === 0
          ) {
            // C1-refusal (lead ruling 3): an optional activity that became ungraded practice
            // carries the marker the learner panel labels («تدريب — غير محسوب»).
            out.push({ ...ungraded, practice: 'ungraded' } as Action);
          }
        }
      });
      return out;
    },
  };
}

/**
 * GT-05: the findings of the pauses/activities that `strip` REMOVES (the
 * ACTIVITY_GATE_STRIPPED scene issue). An activity failing only for missing key authority
 * is kept, not removed, so it is not among them (C1-refusal C-R, C-review M2): an OPTIONAL
 * one is kept as labelled ungraded practice (ACTIVITY_UNGRADED_PRACTICE recorded, never
 * blocking); a REQUIRED one is kept `unvalidated` with its evaluation and key, and blocks
 * through its own ACTIVITY_AUTHORITY_MISSING issue ({@link authorityMissingFindings}).
 */
export function removalFindings(findings: readonly ActivityGateFinding[]): ActivityGateFinding[] {
  const removed = new Set(
    findings.filter((finding) => !AUTHORITY_CODES.has(finding.code)).map((f) => f.index),
  );
  return findings.filter((finding) => removed.has(finding.index));
}

/**
 * C1-refusal (C-R): the activities `strip` keeps unscored (failing only for missing
 * authority), split by whether the activity is required.
 */
function unscoredFindings(
  actions: readonly Action[],
  findings: readonly ActivityGateFinding[],
  required: boolean,
): ActivityGateFinding[] {
  const kept = new Set(removalFindings(findings).map((finding) => finding.index));
  return findings.filter((finding) => {
    if (kept.has(finding.index) || !AUTHORITY_CODES.has(finding.code)) return false;
    const action = actions[finding.index] as { type?: string; pattern?: unknown } | undefined;
    if (action?.type !== 'activity') return false;
    return REQUIRED_PATTERNS.has(String(action.pattern)) === required;
  });
}

/** C1-refusal: the OPTIONAL activities `strip` keeps as labelled ungraded practice. */
export function ungradedPracticeFindings(
  actions: readonly Action[],
  findings: readonly ActivityGateFinding[],
): ActivityGateFinding[] {
  return unscoredFindings(actions, findings, false);
}

/** C1-refusal: the REQUIRED activities `strip` would keep unscored (blocking). */
export function authorityMissingFindings(
  actions: readonly Action[],
  findings: readonly ActivityGateFinding[],
): ActivityGateFinding[] {
  return unscoredFindings(actions, findings, true);
}

/** C1-refusal: the code of the blocking issue {@link activityAuthorityMissingIssue} writes. */
export const ACTIVITY_AUTHORITY_MISSING_CODE = 'ACTIVITY_AUTHORITY_MISSING';

/** C1-refusal / V11-02: the reviewer's blocking scene issue for a required activity kept unscored or dropped. */
export function activityAuthorityMissingIssue(
  findings: readonly ActivityGateFinding[],
  obligations?: readonly RequiredAssessmentObligation[],
): {
  code: 'ACTIVITY_AUTHORITY_MISSING';
  message: string;
  requiredObligations?: RequiredAssessmentObligation[];
} {
  return {
    code: 'ACTIVITY_AUTHORITY_MISSING',
    message: `a required in-slide activity (independent application) has no trusted answer authority (${activityGateCodes(findings).join(', ')}); it is kept unscored and must be bound to a book item or replaced before the lesson is validated`,
    ...(obligations && obligations.length > 0
      ? { requiredObligations: obligations.map((item) => ({ ...item })) }
      : {}),
  };
}

/** C1-refusal: the code recorded for an optional activity kept as ungraded practice. */
export const ACTIVITY_UNGRADED_PRACTICE = 'ACTIVITY_UNGRADED_PRACTICE';

/**
 * GTP fix-plan V1.1 D3-review m4: the advisory code recorded when the gate dropped a
 * recognition `tag` D3 never reads (on a non-choice activity, on the activity itself rather
 * than an option, or with an unknown value). A recorded code only: nothing is removed or
 * re-asked.
 */
export const ACTIVITY_OPTION_TAG_DROPPED = 'ACTIVITY_OPTION_TAG_DROPPED';

/**
 * GTP fix-plan V1.1 D1-review (backend F4 review Minor 4): the advisory code recorded when the
 * gate dropped a wrong option's rationale that named the correct option or stated the bound
 * guide model answer. A recorded code only: the activity stays, nothing is re-asked.
 */
export const ACTIVITY_OPTION_RATIONALE_DROPPED = 'ACTIVITY_OPTION_RATIONALE_DROPPED';

/**
 * D3-review m4: whether an activity carries a misplaced tag; with `drop`, removes it in place.
 * Kept: a known tag (`ACTIVITY_OPTION_TAGS`) on an option of a `choice` activity.
 */
function misplacedActivityTags(record: Record<string, unknown>, drop: boolean): boolean {
  let found = false;
  if ('tag' in record) {
    found = true;
    if (drop) delete record.tag;
  }
  if (Array.isArray(record.options)) {
    const choice = record.inputType === 'choice';
    for (const option of record.options as unknown[]) {
      if (!option || typeof option !== 'object' || !('tag' in option)) continue;
      const tag = (option as Record<string, unknown>).tag;
      if (choice && (ACTIVITY_OPTION_TAGS as readonly unknown[]).includes(tag)) continue;
      found = true;
      if (drop) delete (option as Record<string, unknown>).tag;
    }
  }
  return found;
}

/** D3-review m4: whether the gate's check will drop a tag from these actions. */
export function hasMisplacedActivityTags(actions: readonly Action[]): boolean {
  return actions.some(
    (action) =>
      action.type === 'activity' &&
      misplacedActivityTags(action as unknown as Record<string, unknown>, false),
  );
}

/** The distinct codes of a set of findings (what the issue hooks record). */
export function activityGateCodes(findings: readonly ActivityGateFinding[]): string[] {
  return [...new Set(findings.map((finding) => finding.code))];
}

/** The reviewer's scene issue for a narration whose pauses/activities were removed. */
export function activityGateIssue(findings: readonly ActivityGateFinding[]): {
  code: 'ACTIVITY_GATE_STRIPPED';
  message: string;
} {
  return {
    code: 'ACTIVITY_GATE_STRIPPED',
    message: `an in-slide activity or pause failed the academic gate (${activityGateCodes(findings).join(', ')}) and was removed; the speech was kept`,
  };
}

/**
 * GTP fix-plan V1.1 F4-review M1: the ADVISORY scene issue of a narration whose only removal
 * was an authored recheck that could never play (ACTIVITY_CONDITIONAL_INVALID alone: an
 * optional recheck, misplaced, chained, on a held candidate or restating its original). A
 * note for the reviewer (`isAdvisorySceneIssue`): never a block, never a fix-loop G1.
 */
export const ACTIVITY_RECHECK_DROPPED = 'ACTIVITY_RECHECK_DROPPED';

/**
 * F4-review M1: whether every removal is a dropped recheck (no other removal). An authority
 * code beside it never removes anything (`removalFindings`), so it does not make the removal
 * mixed: the recheck still leaves for ACTIVITY_CONDITIONAL_INVALID alone.
 */
export function isRecheckOnlyRemoval(removed: readonly ActivityGateFinding[]): boolean {
  return (
    removed.length > 0 &&
    removed.every(
      (finding) =>
        finding.code === 'ACTIVITY_CONDITIONAL_INVALID' || AUTHORITY_CODES.has(finding.code),
    )
  );
}

/** F4-review M1: the advisory note of a recheck-only removal. */
export function activityRecheckDroppedIssue(): {
  code: typeof ACTIVITY_RECHECK_DROPPED;
  message: string;
} {
  return {
    code: ACTIVITY_RECHECK_DROPPED,
    message:
      'an optional recheck could never play (ACTIVITY_CONDITIONAL_INVALID) and was removed; the speech and the other activities were kept',
  };
}

/**
 * F4-review M1: the scene issue of what `strip` removed: a recheck-only removal is the
 * advisory {@link activityRecheckDroppedIssue}; any other (mixed) removal keeps the blocking
 * {@link activityGateIssue}.
 */
export function activityRemovalIssue(removed: readonly ActivityGateFinding[]): {
  code: 'ACTIVITY_GATE_STRIPPED' | typeof ACTIVITY_RECHECK_DROPPED;
  message: string;
} {
  return isRecheckOnlyRemoval(removed) ? activityRecheckDroppedIssue() : activityGateIssue(removed);
}

/**
 * GTP fix-plan V1.1 D3-review-2: the narration-trim path's gate. A trimmed narration with a
 * removal or a required activity left unscored is refused (`actions: null`: the original
 * gated narration stays, nothing is recorded). A kept trim returns its stripped actions (the
 * SAME array when nothing fails) and the run codes to record: ACTIVITY_UNGRADED_PRACTICE for
 * an optional activity kept unscored, ACTIVITY_OPTION_TAG_DROPPED for a dropped misplaced
 * tag. `null` gate → the SAME actions, no code.
 */
export function gateTrimmedNarration(
  gate: ActivityGate | null,
  actions: Action[],
  options: { requiredObligations?: readonly RequiredAssessmentObligation[] } = {},
): { actions: Action[] | null; codes: string[] } {
  if (!gate) return { actions, codes: [] };
  const tagsDropped = hasMisplacedActivityTags(actions);
  const rationalesDropped = gate.rationaleLeaks(actions);
  const findings = gate.check(actions);
  const stripped = findings.length > 0 ? gate.strip(actions, findings) : actions;
  const missingAuthority = authorityMissingFindings(actions, findings);
  const missingRequired = unsatisfiedRequiredObligationFindings(
    options.requiredObligations ?? [],
    stripped,
    missingAuthority,
    gate.bindableItems,
  );
  if (
    removalFindings(findings).length > 0 ||
    missingAuthority.length > 0 ||
    missingRequired.length > 0
  ) {
    return { actions: null, codes: [] };
  }
  const codes: string[] = [];
  if (ungradedPracticeFindings(actions, findings).length > 0) {
    codes.push(ACTIVITY_UNGRADED_PRACTICE);
  }
  if (tagsDropped) codes.push(ACTIVITY_OPTION_TAG_DROPPED);
  if (rationalesDropped) codes.push(ACTIVITY_OPTION_RATIONALE_DROPPED);
  return { actions: stripped, codes };
}

const OBJECTIVE_STOPWORDS = new Set(
  [
    'the',
    'and',
    'for',
    'with',
    'from',
    'that',
    'this',
    'what',
    'find',
    'solve',
    'compute',
    'calculate',
    'evaluate',
    'question',
    'answer',
    'value',
    'result',
    'احسب',
    'أوجد',
    'اوجد',
    'ناتج',
    'قيمة',
    'السؤال',
    'سؤال',
    'تمرين',
    'تدرّب',
    'تدرب',
    'الاجابة',
    'الإجابة',
    'الجواب',
    'الذي',
    'التي',
    'هذا',
    'هذه',
    'على',
    'الى',
    'إلى',
    'لماذا',
    'كيف',
    'ماذا',
    'كم',
  ].map((word) => normalizeGuideText(word)),
);

function objectiveWordsOf(text: string): string[] {
  const words = normalizeGuideText(text)
    .split(/\s+/u)
    .map((word) => (word.startsWith('ال') && word.length >= 5 ? word.slice(2) : word))
    .filter((word) => word.length >= 3 && !/^\d+$/u.test(word) && !OBJECTIVE_STOPWORDS.has(word));
  return [...new Set(words)];
}

function actionObjectiveRefsOf(action: Action, matchedItem?: BindableGuideItem): Set<string> {
  const refs = new Set<string>();
  const record = action as unknown as Record<string, unknown>;
  for (const key of ['objectiveRef', 'learningObjectiveRef'] as const) {
    const val = record[key];
    if (typeof val === 'string' && val.trim()) refs.add(val.trim());
  }
  if (Array.isArray(record.learningObjectives)) {
    const normalized = normalizeLearningObjectives(
      record.learningObjectives as readonly LearningObjectiveLike[],
    );
    for (const ref of normalized.refs) refs.add(ref);
  }
  if (matchedItem) {
    const itemRecord = matchedItem as unknown as Record<string, unknown>;
    for (const key of ['objectiveRef', 'learningObjectiveRef'] as const) {
      const val = itemRecord[key];
      if (typeof val === 'string' && val.trim()) refs.add(val.trim());
    }
  }
  return refs;
}

function sameObjectiveEvidence(
  obligation: RequiredAssessmentObligation,
  candWords: ReadonlySet<string>,
  candObjectiveRefs: ReadonlySet<string>,
): boolean {
  const obRefs = obligation.learningObjectives ?? [];
  if (obRefs.length > 0 && candObjectiveRefs.size > 0) {
    return obRefs.some((ref) => candObjectiveRefs.has(ref));
  }
  const obWords = obligation.objectiveWords ?? [];
  if (obWords.length === 0) return false;
  const overlap = obWords.filter((word) => candWords.has(word)).length;
  return overlap >= Math.min(2, obWords.length);
}

/** Exported for the editor save / review path (`assessment-authority.ts`): the one format. */
export function guideTaskIdentityOf(
  item: Pick<BindableGuideItem, 'contentUnitId' | 'number' | 'letter'>,
): string {
  return `guide_item:${item.contentUnitId}:${item.number ?? ''}:${item.letter ?? ''}`;
}

/**
 * L3 correction B1: a guide task identity's number and letter — the stored form
 * (`guide_item:<unit>:<number>:<letter>`, unit known) or the label form
 * (`guide_item_label:<LABEL>`, unit unknown). Null when it is neither or names no number.
 */
function guideIdentityLabel(
  taskIdentity: string | undefined,
): { unitId: string | null; number: number; letter: string } | null {
  if (!taskIdentity) return null;
  if (taskIdentity.startsWith('guide_item_label:')) {
    const label = parseGuideLabel(taskIdentity.slice('guide_item_label:'.length));
    return label.number === null
      ? null
      : { unitId: null, number: label.number, letter: (label.letter ?? '').toUpperCase() };
  }
  if (!taskIdentity.startsWith('guide_item:')) return null;
  const body = taskIdentity.slice('guide_item:'.length);
  const letterAt = body.lastIndexOf(':');
  const numberAt = body.lastIndexOf(':', letterAt - 1);
  if (letterAt < 0 || numberAt < 0) return null;
  const number = Number(body.slice(numberAt + 1, letterAt));
  if (body.slice(numberAt + 1, letterAt) === '' || !Number.isInteger(number)) return null;
  return {
    unitId: body.slice(0, numberAt),
    number,
    letter: body.slice(letterAt + 1).toUpperCase(),
  };
}

/**
 * L3 correction B1: the two identities name the SAME book item — the same unit when both
 * know it, the same number and the same letter. Another item of the unit is never the same.
 */
function sameGuideItemLabel(a: string | undefined, b: string | undefined): boolean {
  if (a !== undefined && a === b) return true;
  const left = guideIdentityLabel(a);
  const right = guideIdentityLabel(b);
  if (!left || !right) return false;
  if (left.unitId !== null && right.unitId !== null && left.unitId !== right.unitId) return false;
  return left.number === right.number && left.letter === right.letter;
}

/** L3 correction B1: the ONE slide item a guide task identity names, or null. */
function guideItemOfIdentity(
  taskIdentity: string | undefined,
  bindable: readonly BindableGuideItem[] | undefined,
): BindableGuideItem | null {
  const label = guideIdentityLabel(taskIdentity);
  if (!label || !bindable) return null;
  const matches = bindable.filter(
    (item) =>
      (label.unitId === null || String(item.contentUnitId) === label.unitId) &&
      item.number === label.number &&
      (item.letter ?? '').toUpperCase() === label.letter,
  );
  const distinct = new Set(matches.map((item) => guideTaskIdentityOf(item)));
  return distinct.size === 1 ? matches[0]! : null;
}

function guideUnitIdFromIdentity(taskIdentity: string | undefined): string | null {
  if (!taskIdentity || !taskIdentity.startsWith('guide_item:')) return null;
  const parts = taskIdentity.split(':');
  return parts[1] ? parts[1] : null;
}

/** Exported for `assessment-authority.ts` (a bank obligation's identity). Unchanged. */
export function resolveActionTaskInfo(
  action: Action,
  bindable?: readonly BindableGuideItem[],
): {
  taskIdentity?: string;
  unitId?: string;
  matchedItem?: BindableGuideItem;
} {
  const record = action as unknown as Record<string, unknown>;
  const raw = record.authority;
  const prompt = typeof record.prompt === 'string' ? record.prompt : '';
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const auth = raw as Record<string, unknown>;
    if (auth.source === 'guide_item') {
      const matched = bindable ? resolveGuideBinding(auth, bindable) : null;
      if (matched) {
        return {
          taskIdentity: guideTaskIdentityOf(matched),
          unitId: String(matched.contentUnitId),
          matchedItem: matched,
        };
      }
      if (typeof auth.unitId === 'string' && typeof auth.number === 'number') {
        const letter = typeof auth.letter === 'string' ? auth.letter : '';
        return {
          taskIdentity: `guide_item:${auth.unitId}:${auth.number}:${letter}`,
          unitId: auth.unitId,
        };
      }
      if (typeof auth.item === 'string' && auth.item.trim()) {
        return { taskIdentity: `guide_item_label:${auth.item.trim().toUpperCase()}` };
      }
    }
    if (auth.source === 'bank' && typeof auth.questionId === 'number') {
      return {
        taskIdentity: `bank:${auth.questionId}:${typeof auth.rowVersion === 'number' ? auth.rowVersion : ''}`,
      };
    }
    if (auth.source === 'calculation') {
      return { taskIdentity: 'calculation' };
    }
  }
  // Unbound initial activity: infer its intended book item when the prompt cites or restates
  // one of this slide's bindable guide items so an unrelated calculation cannot replace it.
  if (bindable && bindable.length > 0 && prompt) {
    const named = bindable.filter((item) => promptNamesItem(prompt, item));
    if (named.length === 1) {
      const matched = named[0]!;
      return {
        taskIdentity: guideTaskIdentityOf(matched),
        unitId: String(matched.contentUnitId),
        matchedItem: matched,
      };
    }
  }
  return {};
}

type LearningObjectiveLike =
  | string
  | {
      objectiveRef?: string;
      snapshot?: { statement?: string; label?: string; context?: string };
    };

function normalizeLearningObjectives(entries: readonly LearningObjectiveLike[] | undefined): {
  refs: string[];
  statements: string[];
} {
  const refs: string[] = [];
  const statements: string[] = [];
  for (const entry of entries ?? []) {
    if (typeof entry === 'string') {
      if (entry.trim()) {
        refs.push(entry.trim());
        statements.push(entry.trim());
      }
      continue;
    }
    if (entry && typeof entry === 'object') {
      if (typeof entry.objectiveRef === 'string' && entry.objectiveRef.trim()) {
        refs.push(entry.objectiveRef.trim());
      }
      if (typeof entry.snapshot?.statement === 'string' && entry.snapshot.statement.trim()) {
        statements.push(entry.snapshot.statement.trim());
      }
      if (typeof entry.snapshot?.label === 'string' && entry.snapshot.label.trim()) {
        statements.push(entry.snapshot.label.trim());
      }
    }
  }
  return { refs: [...new Set(refs)], statements: [...new Set(statements)] };
}

/**
 * V11-02 / C-R: extract every required assessment obligation (`independent_application`)
 * carried by `actions`, capturing its pattern, response form, task/source identity, and
 * objective lineage.
 */
export function requiredAssessmentObligationsOf(
  actions: readonly Action[] | undefined | null,
  outline?: {
    sourceContentUnitIds?: readonly string[];
    learningObjectives?: readonly LearningObjectiveLike[];
  },
  bindable?: readonly BindableGuideItem[],
): RequiredAssessmentObligation[] {
  if (!actions || actions.length === 0) return [];
  const obligations: RequiredAssessmentObligation[] = [];
  const { refs: objectives } = normalizeLearningObjectives(outline?.learningObjectives);
  for (const action of actions) {
    if (action.type !== 'activity') continue;
    const record = action as unknown as Record<string, unknown>;
    if (!REQUIRED_PATTERNS.has(String(record.pattern))) continue;
    const task = resolveActionTaskInfo(action, bindable);
    const units = [
      ...new Set([
        ...(outline?.sourceContentUnitIds ?? []).map(String),
        ...(task.unitId ? [task.unitId] : []),
      ]),
    ];
    const prompt = typeof record.prompt === 'string' ? record.prompt : '';
    const actionRefs = actionObjectiveRefsOf(action, task.matchedItem);
    const mergedObjectives = [...new Set([...objectives, ...actionRefs])];
    const objectiveWords = objectiveWordsOf(
      [prompt, task.matchedItem?.questionText ?? ''].join(' '),
    );
    obligations.push({
      pattern: 'independent_application',
      ...(typeof record.inputType === 'string' ? { inputType: record.inputType } : {}),
      ...(task.taskIdentity ? { taskIdentity: task.taskIdentity } : {}),
      ...(units.length > 0 ? { sourceContentUnitIds: units } : {}),
      ...(mergedObjectives.length > 0 ? { learningObjectives: mergedObjectives } : {}),
      ...(objectiveWords.length > 0 ? { objectiveWords } : {}),
    });
  }
  return obligations;
}

/**
 * V11-02 / C-R: restore unresolved required assessment obligations from a persisted scene
 * (both surviving `independent_application` activities AND any persisted
 * `ACTIVITY_AUTHORITY_MISSING` issue, including legacy scenes whose issue carries no
 * `requiredObligations` metadata and no surviving activity).
 */
export function persistedRequiredObligationsOf(
  scene: {
    actions?: readonly Action[];
    sourceContentUnitIds?: readonly string[];
    learningObjectives?: readonly LearningObjectiveLike[];
    generationIssues?: ReadonlyArray<{
      code: string;
      requiredObligations?: readonly RequiredAssessmentObligation[];
    }>;
  },
  outline?: {
    sourceContentUnitIds?: readonly string[];
    learningObjectives?: readonly LearningObjectiveLike[];
  },
  bindable?: readonly BindableGuideItem[],
): RequiredAssessmentObligation[] {
  const effectiveOutline = {
    sourceContentUnitIds: outline?.sourceContentUnitIds ?? scene.sourceContentUnitIds,
    learningObjectives: outline?.learningObjectives ?? scene.learningObjectives,
  };
  const fromActions = requiredAssessmentObligationsOf(scene.actions, effectiveOutline, bindable);
  const persisted: RequiredAssessmentObligation[] = [];
  let hasLegacyMissingIssue = false;
  for (const issue of scene.generationIssues ?? []) {
    if (issue.code !== ACTIVITY_AUTHORITY_MISSING_CODE) continue;
    if (Array.isArray(issue.requiredObligations) && issue.requiredObligations.length > 0) {
      for (const entry of issue.requiredObligations) {
        if (entry && entry.pattern === 'independent_application') {
          persisted.push({ ...entry });
        }
      }
    } else {
      hasLegacyMissingIssue = true;
    }
  }
  if (persisted.length > 0) {
    return mergeRequiredObligations(persisted, fromActions);
  }
  if (hasLegacyMissingIssue && fromActions.length === 0) {
    const units = (effectiveOutline.sourceContentUnitIds ?? []).map(String);
    const { refs: objectives } = normalizeLearningObjectives(effectiveOutline.learningObjectives);
    return [
      {
        pattern: 'independent_application',
        ...(units.length > 0 ? { sourceContentUnitIds: units } : {}),
        ...(objectives.length > 0 ? { learningObjectives: objectives } : {}),
      },
    ];
  }
  return fromActions;
}

/** Whether an action is a valid, scored, surviving required assessment (not unvalidated/ack). */
function isValidSurvivingRequiredAssessment(action: Action): boolean {
  if (action.type !== 'activity') return false;
  const record = action as unknown as Record<string, unknown>;
  return (
    REQUIRED_PATTERNS.has(String(record.pattern)) &&
    record.evaluation !== 'ack' &&
    record.practice !== 'ungraded' &&
    record.unvalidated !== true
  );
}

/** Merge external (pre-image/prior-round) and current required assessment obligations. */
function mergeRequiredObligations(
  external: readonly RequiredAssessmentObligation[] | undefined,
  current: readonly RequiredAssessmentObligation[],
): RequiredAssessmentObligation[] {
  const ext = external ?? [];
  if (ext.length === 0) return [...current];
  if (current.length === 0) return [...ext];
  // Preserve external obligations first (they carry the authoritative pre-image / persisted
  // objective identity), and append any additional current obligations beyond ext.length.
  const merged = [...ext];
  for (let i = ext.length; i < current.length; i += 1) {
    merged.push(current[i]!);
  }
  return merged;
}

/**
 * V11-02 / C-R: whether a candidate activity satisfies one required assessment obligation's
 * learning objective and task/source identity (never matching unrelated tasks by count alone).
 * Exported for the editor save path (`assessment-authority.ts`), which matches the same way.
 */
export function obligationSatisfiedBy(
  obligation: RequiredAssessmentObligation,
  candidate: Action,
  bindable?: readonly BindableGuideItem[],
  allowUnvalidated = false,
): boolean {
  if (candidate.type !== 'activity') return false;
  const record = candidate as unknown as Record<string, unknown>;
  if (!REQUIRED_PATTERNS.has(String(record.pattern))) return false;
  if (!allowUnvalidated && !isValidSurvivingRequiredAssessment(candidate)) return false;

  const candTask = resolveActionTaskInfo(candidate, bindable);
  const candPrompt = typeof record.prompt === 'string' ? record.prompt : '';
  const candWords = new Set(
    objectiveWordsOf([candPrompt, candTask.matchedItem?.questionText ?? ''].join(' ')),
  );
  const candObjectiveRefs = actionObjectiveRefsOf(candidate, candTask.matchedItem);
  const obligationUnits = new Set((obligation.sourceContentUnitIds ?? []).map(String));
  const obUnitFromId = guideUnitIdFromIdentity(obligation.taskIdentity);
  if (obUnitFromId) obligationUnits.add(obUnitFromId);

  // Shared source unit is a scope check: a task bound to a different unit never satisfies.
  if (candTask.unitId && obligationUnits.size > 0 && !obligationUnits.has(candTask.unitId)) {
    return false;
  }

  const objectiveMatches = sameObjectiveEvidence(obligation, candWords, candObjectiveRefs);

  if (obligation.taskIdentity) {
    if (
      obligation.taskIdentity !== 'calculation' &&
      candTask.taskIdentity === obligation.taskIdentity
    ) {
      return true;
    }
    // L3 correction B1 (GT-05; independent L3 audit, agent C): a required assessment of a
    // BOOK ITEM against ANOTHER book item. It is the same item (a label that never resolved
    // to a unit is compared by its number and letter), or — owner C-R, the trusted
    // alternative — an item that asks the same task: the objective evidence below AND the
    // two book questions word for word the same apart from their values (`asksSameTaskAs`).
    // Topic words shared by neighbours of one unit are never enough: they made «find the
    // perimeter» count as «find the side length».
    if (
      obligation.taskIdentity.startsWith('guide_item') &&
      candTask.taskIdentity?.startsWith('guide_item')
    ) {
      if (sameGuideItemLabel(obligation.taskIdentity, candTask.taskIdentity)) return true;
      const intended = guideItemOfIdentity(obligation.taskIdentity, bindable);
      return (
        objectiveMatches &&
        intended !== null &&
        candTask.matchedItem !== undefined &&
        asksSameTaskAs(intended, candTask.matchedItem)
      );
    }
    // Guide/bank obligation: a different verified task (even on the same source unit) MUST
    // prove learning-objective equivalence via explicit objective reference or task concept
    // evidence — shared source unit alone is only a scope check, never equivalence.
    if (
      obligation.taskIdentity.startsWith('guide_item') ||
      obligation.taskIdentity.startsWith('bank:')
    ) {
      if (candTask.unitId && obligationUnits.has(candTask.unitId)) return objectiveMatches;
      if (candTask.taskIdentity?.startsWith('bank:')) return objectiveMatches;
      if (candTask.taskIdentity === 'calculation') return objectiveMatches;
      return false;
    }
    if (obligation.taskIdentity === 'calculation') {
      if (candTask.unitId && obligationUnits.has(candTask.unitId)) return objectiveMatches;
      if (candTask.taskIdentity === 'calculation') {
        const obWords = obligation.objectiveWords ?? [];
        if (obWords.length === 0) return true;
        return objectiveMatches;
      }
      return false;
    }
  }

  // Obligation without an explicit taskIdentity (e.g. legacy persisted ACTIVITY_AUTHORITY_MISSING):
  if ((obligation.objectiveWords ?? []).length > 0) {
    return objectiveMatches;
  }
  if (candTask.unitId && obligationUnits.size > 0) {
    return obligationUnits.has(candTask.unitId);
  }
  // If the slide carries bindable guide items for the obligation's units, an unrelated
  // calculation without matching objective evidence cannot substitute for a book-bound unit task.
  if (
    candTask.taskIdentity === 'calculation' &&
    obligationUnits.size > 0 &&
    bindable &&
    bindable.some((item) => obligationUnits.has(String(item.contentUnitId)))
  ) {
    return false;
  }
  return true;
}

/**
 * V11-02 / C-R: return every required assessment obligation not satisfied 1-to-1 by a valid
 * surviving `independent_application` in `finalActions` (or an already-recorded unvalidated
 * required activity in `existingMissing`).
 */
export function unsatisfiedRequiredObligations(
  obligations: readonly RequiredAssessmentObligation[],
  finalActions: readonly Action[],
  existingMissing: readonly ActivityGateFinding[] = [],
  bindable?: readonly BindableGuideItem[],
): RequiredAssessmentObligation[] {
  if (obligations.length === 0) return [];
  const usedIndices = new Set<number>();
  const unvalidatedSet = new Set(
    existingMissing.filter((finding) => finding.index >= 0).map((finding) => finding.index),
  );
  const unsatisfied: RequiredAssessmentObligation[] = [];
  for (const obligation of obligations) {
    let matchedIndex = -1;
    // Prefer a valid surviving required activity matching this obligation.
    for (let i = 0; i < finalActions.length; i += 1) {
      if (usedIndices.has(i)) continue;
      if (obligationSatisfiedBy(obligation, finalActions[i]!, bindable, false)) {
        matchedIndex = i;
        break;
      }
    }
    // Otherwise check if an unvalidated required activity already counted in `existingMissing`
    // covers this obligation (so we don't emit a duplicate ACTIVITY_REQUIRED_DROPPED).
    if (matchedIndex < 0 && unvalidatedSet.size > 0) {
      for (let i = 0; i < finalActions.length; i += 1) {
        if (usedIndices.has(i)) continue;
        const record = finalActions[i] as unknown as Record<string, unknown>;
        if (
          record.type === 'activity' &&
          record.unvalidated === true &&
          obligationSatisfiedBy(obligation, finalActions[i]!, bindable, true)
        ) {
          matchedIndex = i;
          break;
        }
      }
    }
    if (matchedIndex >= 0) {
      usedIndices.add(matchedIndex);
    } else {
      unsatisfied.push(obligation);
    }
  }
  return unsatisfied;
}

/**
 * V11-02 / C-R: returns one `ACTIVITY_REQUIRED_DROPPED` finding for each required assessment
 * obligation not satisfied by either a valid surviving `independent_application` in
 * `finalActions` OR an already-recorded unvalidated required activity in `existingMissing`.
 * Catches deletions, retyping to optional patterns, `ack` downgrades, unrelated replacements,
 * and mixed-failure strips.
 */
export function unsatisfiedRequiredObligationFindings(
  obligations: readonly RequiredAssessmentObligation[],
  finalActions: readonly Action[],
  existingMissing: readonly ActivityGateFinding[] = [],
  bindable?: readonly BindableGuideItem[],
): ActivityGateFinding[] {
  const unsatisfied = unsatisfiedRequiredObligations(
    obligations,
    finalActions,
    existingMissing,
    bindable,
  );
  return unsatisfied.map(() => ({
    code: 'ACTIVITY_REQUIRED_DROPPED' as const,
    index: -1,
    type: 'activity' as const,
  }));
}

/**
 * A narration with no re-ask (a follow-up narration of an already gated scene): the
 * failing pauses/activities leave at once. `null` gate → the SAME actions, no findings.
 */
export function stripActivityGate(
  gate: ActivityGate | null,
  actions: Action[],
  options: { requiredObligations?: readonly RequiredAssessmentObligation[] } = {},
): {
  actions: Action[];
  findings: ActivityGateFinding[];
  /** C1-refusal: the required activities kept unscored or dropped (a blocking scene issue). */
  authorityMissing: ActivityGateFinding[];
  /** C1-refusal: the optional activities kept as labelled ungraded practice. */
  ungradedPractice: ActivityGateFinding[];
  /** D3-review m4: a misplaced recognition tag was dropped (ACTIVITY_OPTION_TAG_DROPPED). */
  tagsDropped: boolean;
  /** D1-review (F4 Minor 4): a leaking rationale was dropped (ACTIVITY_OPTION_RATIONALE_DROPPED). */
  rationalesDropped: boolean;
} {
  if (!gate) {
    return {
      actions,
      findings: [],
      authorityMissing: [],
      ungradedPractice: [],
      tagsDropped: false,
      rationalesDropped: false,
    };
  }
  const requiredObligations = mergeRequiredObligations(
    options.requiredObligations,
    requiredAssessmentObligationsOf(actions, undefined, gate.bindableItems),
  );
  const tagsDropped = hasMisplacedActivityTags(actions);
  const rationalesDropped = gate.rationaleLeaks(actions);
  const findings = gate.check(actions);
  const stripped = gate.strip(actions, findings);
  const unscoredMissing = unscoredFindings(actions, findings, true);
  const droppedMissing = unsatisfiedRequiredObligationFindings(
    requiredObligations,
    stripped,
    unscoredMissing,
    gate.bindableItems,
  );
  return {
    actions: stripped,
    findings,
    authorityMissing: [...unscoredMissing, ...droppedMissing],
    ungradedPractice: unscoredFindings(actions, findings, false),
    tagsDropped,
    rationalesDropped,
  };
}

/**
 * GTP fix-plan V1.1 F4-review m1: one judged narration. `check` changes the narration IN
 * PLACE (it drops a misplaced tag and a leaking wrong-option rationale, writes the canonical
 * binding, labels an optional assessment authored `ack` as ungraded practice), so what it
 * dropped or labelled is read around it here, once, and travels with its findings.
 */
export interface ActivityGateRound {
  findings: ActivityGateFinding[];
  /** The advisory codes of what `check` dropped (tag, rationale), in that order. */
  advisories: string[];
  /**
   * An optional assessment authored `ack` that `check` labelled ungraded practice and `strip`
   * keeps (C-review m6): ACTIVITY_UNGRADED_PRACTICE, like one `strip` converts.
   */
  authoredPractice: boolean;
}

function gateRound(gate: ActivityGate, actions: Action[]): ActivityGateRound {
  const advisories: string[] = [];
  // D3-review m4: a dropped misplaced tag is an advisory code (no re-ask, nothing removed).
  if (hasMisplacedActivityTags(actions)) advisories.push(ACTIVITY_OPTION_TAG_DROPPED);
  // D1-review (F4 Minor 4): so is a dropped leaking option rationale.
  if (gate.rationaleLeaks(actions)) advisories.push(ACTIVITY_OPTION_RATIONALE_DROPPED);
  const unlabelled = actions.flatMap((action, index) => {
    const record = action as unknown as Record<string, unknown>;
    return action.type === 'activity' &&
      record.evaluation === 'ack' &&
      record.practice === undefined
      ? [index]
      : [];
  });
  const findings = gate.check(actions);
  const removed = new Set(removalFindings(findings).map((finding) => finding.index));
  const authoredPractice = unlabelled.some(
    (index) =>
      !removed.has(index) &&
      (actions[index] as unknown as Record<string, unknown>).practice === 'ungraded',
  );
  return { findings, advisories, authoredPractice };
}

/**
 * F4-review m1: the call sites' synchronous probe. Judges the narration ONCE (in place, as
 * `check` always did) and returns that round for {@link settleActivityGate}, or `null` when
 * there is nothing to record or remove (the caller keeps its actions with no extra await,
 * so the run's pooled narrations keep their interleaving). `null` gate → `null`.
 */
export function probeActivityGate(
  gate: ActivityGate | null,
  actions: Action[],
  options: { requiredObligations?: readonly RequiredAssessmentObligation[] } = {},
): ActivityGateRound | null {
  if (!gate) return null;
  const round = gateRound(gate, actions);
  const missingRequired = unsatisfiedRequiredObligationFindings(
    options.requiredObligations ?? [],
    actions,
    [],
    gate.bindableItems,
  );
  return round.findings.length === 0 &&
    round.advisories.length === 0 &&
    !round.authoredPractice &&
    missingRequired.length === 0
    ? null
    : round;
}

/**
 * The gate's one round at a call site: check; when a re-ask can help, record the codes and
 * narrate ONCE more with the correction, then check again; strip whatever still fails.
 * `null` gate → the SAME actions, no call. F4-review m1: `options.first` is the round
 * {@link probeActivityGate} already judged on these SAME `actions` (never judged twice).
 * V11-02 / C-R: snapshots required assessment obligations (`independent_application`) by
 * learning objective and task/source identity from both `options.requiredObligations` and
 * the initial narration; if repair, retyping, unrelated replacement, or stripping fails to
 * satisfy an obligation, `onAuthorityMissing` is invoked with the findings and unresolved
 * obligations so the scene remains blocking (`ACTIVITY_AUTHORITY_MISSING`) across saves
 * and repeated regenerations.
 */
export async function settleActivityGate(
  gate: ActivityGate | null,
  actions: Action[],
  reask: (correction: string) => Promise<Action[]>,
  hooks: {
    onCodes?: (codes: readonly string[]) => void | Promise<void>;
    onStripped?: (findings: readonly ActivityGateFinding[]) => void;
    /** C1-refusal / V11-02: required activities kept unscored or dropped (blocking issue). */
    onAuthorityMissing?: (
      findings: readonly ActivityGateFinding[],
      unresolvedObligations?: readonly RequiredAssessmentObligation[],
    ) => void;
  } = {},
  options: {
    first?: ActivityGateRound;
    /**
     * F4-review m2: `false` on the guide-leak re-narration (the scene's re-ask is spent):
     * no gate re-ask, what fails resolves at once (a required activity kept unvalidated, an
     * optional one labelled practice, anything else removed).
     */
    reask?: boolean;
    /**
     * V11-02 / C-R: required assessment obligations from a pre-image scene (regeneration)
     * or earlier narration (guide-leak re-narration) that must survive.
     */
    requiredObligations?: readonly RequiredAssessmentObligation[];
  } = {},
): Promise<Action[]> {
  if (!gate) return actions;
  let current = actions;
  const requiredObligations = mergeRequiredObligations(
    options.requiredObligations,
    requiredAssessmentObligationsOf(current, undefined, gate.bindableItems),
  );
  let round = options.first ?? gateRound(gate, current);
  for (const code of round.advisories) await hooks.onCodes?.([code]);

  const initialUnsatisfied =
    round.findings.length === 0
      ? unsatisfiedRequiredObligations(requiredObligations, current, [], gate.bindableItems)
      : [];
  const initialDropped: ActivityGateFinding[] = initialUnsatisfied.map(() => ({
    code: 'ACTIVITY_REQUIRED_DROPPED',
    index: -1,
    type: 'activity',
  }));
  const initialFindings = round.findings.length > 0 ? round.findings : initialDropped;

  if (initialFindings.length === 0) {
    if (round.authoredPractice) await hooks.onCodes?.([ACTIVITY_UNGRADED_PRACTICE]);
    return current;
  }

  await hooks.onCodes?.(activityGateCodes(initialFindings));
  if (options.reask !== false && gate.reaskable(initialFindings)) {
    current = await reask(gate.correction(initialFindings, current));
    round = gateRound(gate, current);
    for (const code of round.advisories) await hooks.onCodes?.([code]);
    if (round.findings.length === 0) {
      if (round.authoredPractice) await hooks.onCodes?.([ACTIVITY_UNGRADED_PRACTICE]);
      const unsatisfiedAfterReask = unsatisfiedRequiredObligations(
        requiredObligations,
        current,
        [],
        gate.bindableItems,
      );
      if (unsatisfiedAfterReask.length > 0) {
        const droppedAfterReask: ActivityGateFinding[] = unsatisfiedAfterReask.map(() => ({
          code: 'ACTIVITY_REQUIRED_DROPPED',
          index: -1,
          type: 'activity',
        }));
        await hooks.onCodes?.(activityGateCodes(droppedAfterReask));
        hooks.onAuthorityMissing?.(droppedAfterReask, unsatisfiedAfterReask);
      }
      return current;
    }
    await hooks.onCodes?.(activityGateCodes(round.findings));
  }
  const { findings } = round;
  // GT-05: what is removed is a scene issue. C1-refusal (C-R) / V11-02: an optional activity
  // kept unscored is labelled ungraded practice (recorded code, not blocking); a required one
  // kept unscored, dropped, retyped, replaced with an unrelated task, or stripped on a mixed
  // failure stays blocking (`ACTIVITY_AUTHORITY_MISSING`).
  const removed = removalFindings(findings);
  if (removed.length > 0) hooks.onStripped?.(removed);
  if (unscoredFindings(current, findings, false).length > 0 || round.authoredPractice) {
    await hooks.onCodes?.([ACTIVITY_UNGRADED_PRACTICE]);
  }
  const stripped = gate.strip(current, findings);
  const missingUnscored = unscoredFindings(current, findings, true);
  const unsatisfiedDropped = unsatisfiedRequiredObligations(
    requiredObligations,
    stripped,
    missingUnscored,
    gate.bindableItems,
  );
  const missingDropped: ActivityGateFinding[] = unsatisfiedDropped.map(() => ({
    code: 'ACTIVITY_REQUIRED_DROPPED',
    index: -1,
    type: 'activity',
  }));
  const missing = [...missingUnscored, ...missingDropped];
  if (missing.length > 0) {
    const unresolvedAll = unsatisfiedRequiredObligations(
      requiredObligations,
      stripped,
      [],
      gate.bindableItems,
    );
    hooks.onAuthorityMissing?.(
      missing,
      unresolvedAll.length > 0 ? unresolvedAll : requiredObligations,
    );
  }
  return stripped;
}
