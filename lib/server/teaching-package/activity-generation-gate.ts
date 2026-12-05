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
 * - `academicActivityFindings` (on MATH with the Skill the version pins: v6 on g5.v16);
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
  type AcademicActivityCode,
} from '@/lib/interaction/activity';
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
    'a deterministic activity needs a key the evaluator reads and that accepts its own answer, or use ack',
  ACTIVITY_ANSWER_LEAK:
    'the prompt, the options other than the answer and the hint/help must never state the answer',
  ACTIVITY_MATH_STEP_KEY_UNVERIFIED:
    'a MATH step completion needs a verified deterministic key, or leave the activity out',
  ACTIVITY_MATH_DEC12_PENDING: 'leave this MATH activity or pause out',
  ACTIVITY_MATH_GUIDED_PRACTICE_DEFERRED:
    'guided practice is not used on MATH: a guided discovery needs a verified deterministic key, or leave it out',
  ACTIVITY_MATH_PAUSE_LIMIT: 'a MATH slide has at most one pause',
  ACTIVITY_GUIDE_ANSWER_LEAK:
    "the activity comes BEFORE the learner's try: its prompt, options and hints never state, compute or hint the checked answer",
  ACTIVITY_STRUCTURE_INVALID:
    'the action must follow its shape (a prediction, a self-explanation and a reflection are ack, never judged)',
  ACTIVITY_NON_SLIDE_SCENE: 'a pause or an activity belongs on a slide only',
};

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
  const guarded = guard && guard.planOf(outline.id) ? guard : null;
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
        const activity = action as Extract<Action, { type: 'activity' }>;
        for (const finding of academicActivityFindings(activity, {
          subject,
          ...(mathSkill ? { mathSkill } : {}),
        })) {
          push(finding.code);
        }
        if (guarded && guarded.checkNarration(outline, activityGuardTexts(activity)).length > 0) {
          push('ACTIVITY_GUIDE_ANSWER_LEAK');
        }
      });
      return out;
    },
    reaskable(findings) {
      return findings.some((finding) => finding.code !== 'ACTIVITY_NON_SLIDE_SCENE');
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
      const failing = new Set(findings.map((finding) => finding.index));
      return actions.filter(
        (action, index) => !(failing.has(index) && INTERACTIVE.has(action.type)),
      );
    },
  };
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
