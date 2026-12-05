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
 *   with the key's authority from trusted material only (GT-05, `activity-key-authority`:
 *   the scene's guide-plan answers or a supported calculation; a key never verifies
 *   itself). A key with no authority, and a `graded` activity, are never re-asked (no
 *   extra call): kept acknowledged (key and generated explanation out) where that form
 *   passes, else removed — a MATH step completion or guided discovery always leaves;
 * - the guide-answer guard's narration check over `activityGuardTexts` (D-7 truth values
 *   included), only when the outline has a guide plan;
 * - the MATH pause rule (`mathPauseFinding`, one per scene with v6);
 * - a pause or activity on a non-slide scene (D-10): removed, never re-asked.
 *
 * The callers re-ask the narration ONCE with {@link ActivityGate.correction} (codes only),
 * then {@link ActivityGate.strip} what still fails: the activity or pause leaves, every
 * speech stays. Pure; never throws; no model call of its own.
 */
import type { Action } from '@openmaic/dsl';

import {
  academicActivityFindings,
  activityGuardTexts,
  activityStructureProblems,
  mathPauseFinding,
  pauseStructureProblems,
  ungradedActivity,
  type AcademicActivityCode,
} from '@/lib/interaction/activity';
import { activityKeyAuthority } from '@/lib/server/teaching-package/activity-key-authority';
import { isDevelopmentTeachingModel } from '@/lib/server/teaching-package/book-coverage';
import type { GuideAnswerGuard } from '@/lib/server/teaching-package/guide-answer-guard';
import { subjectTeachingSkillFor } from '@/lib/server/teaching-package/subject-teaching-skills';
import type { SceneOutline } from '@/lib/types/generation';

export type ActivityGateCode =
  | AcademicActivityCode
  /** A structure rule failed (an unknown pattern, a judged `ack` pattern, a bad key…). */
  | 'ACTIVITY_STRUCTURE_INVALID'
  /** D-10: a pause or an activity on a scene that is not a slide. */
  | 'ACTIVITY_NON_SLIDE_SCENE';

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
}

type ModelLike = { key?: string | null; version?: string | null } | null | undefined;

const INTERACTIVE = new Set(['pause', 'activity']);

const FIX_OF: Record<ActivityGateCode, string> = {
  ACTIVITY_KEY_UNVERIFIED:
    'a checked activity needs a key of its input type written in a form the evaluator reads, or use ack',
  ACTIVITY_KEY_UNAUTHORITATIVE:
    'a checked key must be the approved answer of a book item on this slide or the value of the one calculation the prompt states; otherwise use ack',
  ACTIVITY_GRADED_UNAUTHORITATIVE: 'an open written answer is ack, never graded',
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
};

/**
 * GT-05: the codes of a key with no authoritative evidence. A re-ask cannot supply the
 * evidence (the writer has no more trusted material than before), so they never ask the
 * model again (no extra paid call): the activity is kept unscored (acknowledged) when that
 * is all that fails, else it leaves.
 */
const AUTHORITY_CODES: ReadonlySet<ActivityGateCode> = new Set([
  'ACTIVITY_KEY_UNAUTHORITATIVE',
  'ACTIVITY_GRADED_UNAUTHORITATIVE',
]);
/** The MATH key rules that, beside an authority code, fail for the same missing evidence. */
const MATH_KEY_CODES: ReadonlySet<ActivityGateCode> = new Set([
  'ACTIVITY_MATH_STEP_KEY_UNVERIFIED',
  'ACTIVITY_MATH_GUIDED_PRACTICE_DEFERRED',
]);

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
  // GT-05: the trusted material a key can be checked against (the scene's keyed items).
  const guideItems = plan?.items ?? [];
  /** The academic and guide-leak codes of one structurally valid activity. */
  const activityCodes = (activity: Extract<Action, { type: 'activity' }>): ActivityGateCode[] => {
    const codes: ActivityGateCode[] = academicActivityFindings(activity, {
      subject,
      ...(mathSkill ? { mathSkill } : {}),
      keyAuthority: activityKeyAuthority(activity, { guideItems }),
    }).map((finding) => finding.code);
    if (guarded && guarded.checkNarration(outline, activityGuardTexts(activity)).length > 0) {
      codes.push('ACTIVITY_GUIDE_ANSWER_LEAK');
    }
    return codes;
  };
  return {
    check(actions) {
      const out: ActivityGateFinding[] = [];
      let pausesBefore = 0;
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
        if (activityStructureProblems(record).length > 0) {
          push('ACTIVITY_STRUCTURE_INVALID');
          return;
        }
        for (const code of activityCodes(action as Extract<Action, { type: 'activity' }>)) {
          push(code);
        }
      });
      return out;
    },
    reaskable(findings) {
      const unauthoritative = new Set(
        findings.filter((finding) => AUTHORITY_CODES.has(finding.code)).map((f) => f.index),
      );
      return findings.some(
        (finding) =>
          finding.code !== 'ACTIVITY_NON_SLIDE_SCENE' &&
          !AUTHORITY_CODES.has(finding.code) &&
          // GT-05: a MATH key rule failing only for the missing evidence is not re-asked.
          !(MATH_KEY_CODES.has(finding.code) && unauthoritative.has(finding.index)),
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
          const ungraded = ungradedActivity(action as Extract<Action, { type: 'activity' }>);
          if (
            activityStructureProblems(ungraded as unknown as Record<string, unknown>).length ===
              0 &&
            activityCodes(ungraded).length === 0
          ) {
            out.push(ungraded as Action);
          }
        }
      });
      return out;
    },
  };
}

/** GT-05: whether every finding only left an activity unscored (none removed it). */
function onlyUngraded(findings: readonly ActivityGateFinding[]): boolean {
  const byIndex = new Map<number, ActivityGateCode[]>();
  for (const finding of findings) {
    byIndex.set(finding.index, [...(byIndex.get(finding.index) ?? []), finding.code]);
  }
  return (
    findings.length > 0 &&
    [...byIndex.values()].every((codes) => codes.every((code) => AUTHORITY_CODES.has(code)))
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
  if (onlyUngraded(findings)) {
    // GT-05: nothing left the slide; the activity is kept unscored.
    return {
      code: 'ACTIVITY_GATE_STRIPPED',
      message: `an in-slide activity key has no authoritative evidence (${activityGateCodes(findings).join(', ')}); the activity is kept unscored (acknowledged), its key and generated explanation removed; the speech was kept`,
    };
  }
  return {
    code: 'ACTIVITY_GATE_STRIPPED',
    message: `an in-slide activity or pause failed the academic gate (${activityGateCodes(findings).join(', ')}) and was removed (an activity failing only for missing key authority is kept unscored); the speech was kept`,
  };
}

/**
 * A narration with no re-ask (a follow-up narration of an already gated scene): the
 * failing pauses/activities leave at once. `null` gate → the SAME actions, no findings.
 */
export function stripActivityGate(
  gate: ActivityGate | null,
  actions: Action[],
): { actions: Action[]; findings: ActivityGateFinding[] } {
  if (!gate) return { actions, findings: [] };
  const findings = gate.check(actions);
  return { actions: gate.strip(actions, findings), findings };
}

/**
 * The gate's one round at a call site: check; when a re-ask can help, record the codes and
 * narrate ONCE more with the correction, then check again; strip whatever still fails.
 * `null` gate → the SAME actions, no call.
 */
export async function settleActivityGate(
  gate: ActivityGate | null,
  actions: Action[],
  reask: (correction: string) => Promise<Action[]>,
  hooks: {
    onCodes?: (codes: readonly string[]) => void | Promise<void>;
    onStripped?: (findings: readonly ActivityGateFinding[]) => void;
  } = {},
): Promise<Action[]> {
  if (!gate) return actions;
  let current = actions;
  let findings = gate.check(current);
  if (findings.length === 0) return current;
  await hooks.onCodes?.(activityGateCodes(findings));
  if (gate.reaskable(findings)) {
    current = await reask(gate.correction(findings));
    findings = gate.check(current);
    if (findings.length === 0) return current;
    await hooks.onCodes?.(activityGateCodes(findings));
  }
  hooks.onStripped?.(findings);
  return gate.strip(current, findings);
}
