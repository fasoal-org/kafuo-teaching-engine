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
  bindableGuideItem,
  dropUnstatedTaskSemantics,
  rationaleRevealsAnswer,
  statesGuideWrittenAnswer,
  verifyActivityBinding,
  type BindableGuideItem,
} from '@/lib/server/teaching-package/activity-key-authority';
import {
  isHeldCandidateSlide,
  type BoundaryActionInput,
} from '@/lib/server/teaching-package/attempt-boundary';
import { isDevelopmentTeachingModel } from '@/lib/server/teaching-package/book-coverage';
import { withoutBookStatement } from '@/lib/server/teaching-package/check-quiz-keys';
import type { GuideAnswerGuard } from '@/lib/server/teaching-package/guide-answer-guard';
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
   * GTP fix-plan V1.1 D1: an authored recheck (`conditional`) not directly after the clean,
   * non-conditional activity it names (misplaced, chained, or its original fails the gate):
   * it could never play, so it leaves.
   */
  | 'ACTIVITY_CONDITIONAL_INVALID';

export interface ActivityGateFinding {
  code: ActivityGateCode;
  /** The action's index in the checked list (identity only). */
  index: number;
  type: 'pause' | 'activity';
}

export interface ActivityGate {
  /** Every finding on the pauses and activities of one narration. */
  check(actions: readonly Action[]): ActivityGateFinding[];
  /** True when a re-ask can help (anything but the non-slide removal). */
  reaskable(findings: readonly ActivityGateFinding[]): boolean;
  /** The one re-ask's correction: codes and fixed instructions only. */
  correction(findings: readonly ActivityGateFinding[]): string;
  /** The narration without the failing pauses/activities (the SAME array when none fail). */
  strip(actions: readonly Action[], findings: readonly ActivityGateFinding[]): Action[];
  /**
   * D1-review (backend F4 Minor 4): whether `check` will drop a wrong option's rationale
   * that gives the answer away (read BEFORE `check`, which drops it in place; advisory
   * ACTIVITY_OPTION_RATIONALE_DROPPED, never a re-ask or a removal).
   */
  rationaleLeaks(actions: readonly Action[]): boolean;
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
  // GTP fix-plan V1.1 C2: the items an activity of this slide may be bound to (its keyed
  // items, the check items it asks before their try, its reference items), each with its
  // own book question text. Value matching alone never binds (GT-05 residual).
  const bindable: BindableGuideItem[] = plan
    ? [...(plan.items ?? []), ...(plan.beforeTry ?? []), ...(plan.modelAnswers ?? [])]
        .filter((item) => typeof item?.contentUnitId === 'string')
        .map((item) =>
          bindableGuideItem(
            item,
            guard?.itemQuestionText?.(item) ?? '',
            guard?.itemQuestionIsOwn?.(item) ?? true,
          ),
        )
    : [];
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
    correction(findings) {
      const codes = [...new Set(findings.map((finding) => finding.code))];
      return [
        'CORRECTION (in-slide activities and pauses; fix or leave them out, keep the speech):',
        ...codes.map((code) => `- ${code}: ${FIX_OF[code]}.`),
      ].join('\n');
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

/** C1-refusal: the reviewer's blocking scene issue for a required activity kept unscored. */
export function activityAuthorityMissingIssue(findings: readonly ActivityGateFinding[]): {
  code: 'ACTIVITY_AUTHORITY_MISSING';
  message: string;
} {
  return {
    code: 'ACTIVITY_AUTHORITY_MISSING',
    message: `a required in-slide activity (independent application) has no trusted answer authority (${activityGateCodes(findings).join(', ')}); it is kept unscored and must be bound to a book item or replaced before the lesson is validated`,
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
): { actions: Action[] | null; codes: string[] } {
  if (!gate) return { actions, codes: [] };
  const tagsDropped = hasMisplacedActivityTags(actions);
  const rationalesDropped = gate.rationaleLeaks(actions);
  const findings = gate.check(actions);
  if (
    removalFindings(findings).length > 0 ||
    authorityMissingFindings(actions, findings).length > 0
  ) {
    return { actions: null, codes: [] };
  }
  const codes: string[] = [];
  if (ungradedPracticeFindings(actions, findings).length > 0) {
    codes.push(ACTIVITY_UNGRADED_PRACTICE);
  }
  if (tagsDropped) codes.push(ACTIVITY_OPTION_TAG_DROPPED);
  if (rationalesDropped) codes.push(ACTIVITY_OPTION_RATIONALE_DROPPED);
  return { actions: findings.length > 0 ? gate.strip(actions, findings) : actions, codes };
}

/**
 * A narration with no re-ask (a follow-up narration of an already gated scene): the
 * failing pauses/activities leave at once. `null` gate → the SAME actions, no findings.
 */
export function stripActivityGate(
  gate: ActivityGate | null,
  actions: Action[],
): {
  actions: Action[];
  findings: ActivityGateFinding[];
  /** C1-refusal: the required activities kept unscored (a blocking scene issue). */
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
  const tagsDropped = hasMisplacedActivityTags(actions);
  const rationalesDropped = gate.rationaleLeaks(actions);
  const findings = gate.check(actions);
  return {
    actions: gate.strip(actions, findings),
    findings,
    authorityMissing: unscoredFindings(actions, findings, true),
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
): ActivityGateRound | null {
  if (!gate) return null;
  const round = gateRound(gate, actions);
  return round.findings.length === 0 && round.advisories.length === 0 && !round.authoredPractice
    ? null
    : round;
}

/**
 * The gate's one round at a call site: check; when a re-ask can help, record the codes and
 * narrate ONCE more with the correction, then check again; strip whatever still fails.
 * `null` gate → the SAME actions, no call. F4-review m1: `options.first` is the round
 * {@link probeActivityGate} already judged on these SAME `actions` (never judged twice).
 */
export async function settleActivityGate(
  gate: ActivityGate | null,
  actions: Action[],
  reask: (correction: string) => Promise<Action[]>,
  hooks: {
    onCodes?: (codes: readonly string[]) => void | Promise<void>;
    onStripped?: (findings: readonly ActivityGateFinding[]) => void;
    /** C1-refusal: required activities kept unscored (the caller's blocking scene issue). */
    onAuthorityMissing?: (findings: readonly ActivityGateFinding[]) => void;
  } = {},
  options: {
    first?: ActivityGateRound;
    /**
     * F4-review m2: `false` on the guide-leak re-narration (the scene's re-ask is spent):
     * no gate re-ask, what fails resolves at once (a required activity kept unvalidated, an
     * optional one labelled practice, anything else removed).
     */
    reask?: boolean;
  } = {},
): Promise<Action[]> {
  if (!gate) return actions;
  let current = actions;
  let round = options.first ?? gateRound(gate, current);
  for (const code of round.advisories) await hooks.onCodes?.([code]);
  if (round.findings.length === 0) {
    if (round.authoredPractice) await hooks.onCodes?.([ACTIVITY_UNGRADED_PRACTICE]);
    return current;
  }
  await hooks.onCodes?.(activityGateCodes(round.findings));
  if (options.reask !== false && gate.reaskable(round.findings)) {
    current = await reask(gate.correction(round.findings));
    round = gateRound(gate, current);
    for (const code of round.advisories) await hooks.onCodes?.([code]);
    if (round.findings.length === 0) {
      if (round.authoredPractice) await hooks.onCodes?.([ACTIVITY_UNGRADED_PRACTICE]);
      return current;
    }
    await hooks.onCodes?.(activityGateCodes(round.findings));
  }
  const { findings } = round;
  // GT-05: what is removed is a scene issue. C1-refusal (C-R): an optional activity kept
  // unscored is labelled ungraded practice (a recorded code, not blocking); a required one
  // kept unscored is a blocking ACTIVITY_AUTHORITY_MISSING issue.
  const removed = removalFindings(findings);
  if (removed.length > 0) hooks.onStripped?.(removed);
  if (unscoredFindings(current, findings, false).length > 0 || round.authoredPractice) {
    await hooks.onCodes?.([ACTIVITY_UNGRADED_PRACTICE]);
  }
  const missing = unscoredFindings(current, findings, true);
  if (missing.length > 0) hooks.onAuthorityMissing?.(missing);
  return gate.strip(current, findings);
}
