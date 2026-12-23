// Planner V3 (22 Dec 2026), the correction editor: a paused plan's quizzes are judged by what
// the attempt retained, and a person can put a quiz right with the book items its objective
// was offered, and with nothing else. Every other attempt reads and edits exactly as before.
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ASSESSMENT_BINDING_INVALID,
  createMathPlannerAssessments,
  type AssessmentBindingRecord,
} from '@/lib/server/teaching-package/math-planner-assessment';
import { sealedDuties } from '@/lib/server/teaching-package/math-planner-evidence';
import { EMBEDDED_CHECK_WITHOUT_EPISODE } from '@/lib/server/teaching-package/math-planner-holds';
import {
  EXERCISE_GROUP_ROLE,
  LESSON_OPENER_INVALID,
  LESSON_SUMMARY_COUNT,
} from '@/lib/server/teaching-package/math-planner-plan';
import {
  applyCorrectionOperations,
  buildCorrectionView,
  diagnosisContextFromCheckpoint,
  isIgnorableIssue,
  parseCorrectionOperations,
  retainedAssessmentsOf,
  type CorrectionEditContext,
} from '@/lib/server/teaching-package/outline-correction';
import type { SceneOutline } from '@/lib/types/generation';
import type { GenerationCheckpointSourceRefs } from '@/lib/types/teaching-package';
import { mathLesson, teachingModel } from '../fixtures/math-planner-lesson';

const lesson = mathLesson();
const offeredTo = (objectiveRef: string) =>
  lesson.projection.input.assessmentRecords.find((entry) => entry.objectiveRef === objectiveRef)!
    .records;

/** A plan whose quizzes each name the first item their objective was offered. */
function boundPlan() {
  const assessments = createMathPlannerAssessments(lesson.projection.pools, null);
  const outlines = lesson.objectives.map(({ objectiveRef }, index) => ({
    id: `quiz-${index + 1}`,
    type: 'quiz',
    title: 'اختبار',
    description: '',
    order: index + 1,
    keyPoints: [`[${offeredTo(objectiveRef)[0]!.ref}] ${offeredTo(objectiveRef)[0]!.task}`],
    quizConfig: { questionCount: 1, difficulty: 'medium', questionTypes: ['single'] },
    sourceContentUnitIds: offeredTo(objectiveRef)[0]!.unitIds ?? [
      offeredTo(objectiveRef)[0]!.unitId,
    ],
  })) as unknown as SceneOutline[];
  const bound = assessments.bind(outlines);
  // As a run retains it: this lesson prints no check inside an example, and says so.
  const duties = sealedDuties({ embeddedHolds: [], taskFigures: [] });
  return { bound, record: { ...assessments.record(), ...duties } };
}

const editing = (assessments?: AssessmentBindingRecord): CorrectionEditContext => ({
  phase: 'outline',
  flow: lesson.flow,
  sourceRefs: {
    contentUnitIds: lesson.units.map(({ id }) => id),
    contentUnits: [],
    sourceImages: [],
  } as unknown as GenerationCheckpointSourceRefs,
  pendingOutlineIds: null,
  ...(assessments ? { assessments } : {}),
});

const board = (id: string, teachingRole: string, units: string[], extra: object = {}) =>
  ({
    id,
    type: 'whiteboard-episode',
    title: id,
    description: '',
    keyPoints: ['فكرة'],
    order: 1,
    teachingRole,
    sourceContentUnitIds: units,
    predecessorEpisodeIds: [],
    ...extra,
  }) as unknown as SceneOutline;
const OPENER = board('open', 'orientation', ['title'], {
  teachingSkills: {
    classification: 'instructional',
    primary: { skillId: 'understanding-by-design', version: 'v1' },
  },
});
const SUMMARY = board('summary', 'summary', ['rule-1']);

/** What the editor and the resume say of a plan with these entries between its two ends. */
const issuesOf = (
  outlines: SceneOutline[],
  assessments?: ReturnType<typeof retainedAssessmentsOf>,
) => judged([OPENER, ...outlines, SUMMARY], assessments);
const judged = (outlines: SceneOutline[], assessments?: ReturnType<typeof retainedAssessmentsOf>) =>
  diagnosisContextFromCheckpoint(
    { phase: 'outline', sourceRefs: editing().sourceRefs },
    lesson.flow,
    true,
    undefined,
    teachingModel,
    undefined,
    undefined,
    'MATH',
    assessments,
  ).quizBindingIssues?.(outlines);

const setPoints = (outlineId: string, value: unknown) =>
  parseCorrectionOperations([{ op: 'set', outlineId, field: 'keyPoints', value }]);

describe('what a correction judges the quizzes of an attempt by', () => {
  it('is nothing without the label, whatever else the attempt holds', () => {
    const { record } = boundPlan();
    expect(retainedAssessmentsOf({ mathPlannerAssessment: record } as never)).toBeUndefined();
    expect(issuesOf(boundPlan().bound)).toBeUndefined();
  });

  it('is an empty record for a labelled attempt that retained none: no quiz is free', () => {
    const retained = retainedAssessmentsOf({
      mathPlannerPromptVersion: 'whiteboard-math-lesson-planner-v3',
    } as never);
    expect(retained).toMatchObject({ bindings: [], offered: [] });
    const issues = issuesOf(boundPlan().bound, retained)!;
    // Each quiz, and the record itself, which says nothing of the checks the lesson prints.
    expect(new Set(issues.map((issue) => issue.outlineId))).toEqual(
      new Set(['quiz-1', 'quiz-2', 'quiz-3', undefined]),
    );
  });

  it('is nothing the attempt holds under a label this build does not know, and stops it', () => {
    const { bound, record } = boundPlan();
    const retained = retainedAssessmentsOf({
      mathPlannerPromptVersion: 'later-planner',
      mathPlannerAssessment: record,
    } as never);
    expect(retained).toMatchObject({ bindings: [], offered: [] });
    // Also a plan with no quiz at all, which would name no missing binding.
    for (const outlines of [bound, bound.slice(0, 0)]) {
      const issues = issuesOf(outlines, retained)!;
      expect(issues.map(({ message }) => message).join()).toContain('later-planner');
      expect(issues.some(isIgnorableIssue)).toBe(false);
    }
  });

  it('knows the engine’s own attempt by its record and never by its id', () => {
    const { bound, record } = boundPlan();
    const outlines = [...bound, { ...bound[0]!, id: 's-1-attempt', keyPoints: ['سؤال'] }];
    const judged = (inserted: Record<string, string> | null) =>
      issuesOf(
        outlines,
        retainedAssessmentsOf({
          mathPlannerPromptVersion: 'whiteboard-math-lesson-planner-v3',
          mathPlannerAssessment: record,
          ...(inserted
            ? { mathPlannerCounts: { origins: { planned: bound.map(({ id }) => id), inserted } } }
            : {}),
        } as never),
      )!.map(({ outlineId }) => outlineId);
    expect(judged({ 's-1-attempt': 'attempt' })).toEqual([]);
    expect(judged({ 's-1-attempt': 'person' })).toEqual(['s-1-attempt']);
    expect(judged(null)).toEqual(['s-1-attempt']);
  });

  it('names the flow position when that alone was changed', () => {
    const { bound, record } = boundPlan();
    const placed = bound.map((outline, index) => ({
      ...outline,
      teachingStage: { key: 'outcome_check_understanding', flowIndex: 2 * index + 2 },
    })) as SceneOutline[];
    // The episodes that teach each skill come first: only the quiz's own place is judged.
    const taught = lesson.units.map(({ id }, index) => ({
      id: `s-${index}`,
      type: 'whiteboard-episode',
      teachingRole: 'worked_example',
      title: 'شرح',
      description: '',
      keyPoints: [],
      order: 0,
      sourceContentUnitIds: [id],
      teachingStage: { key: 'k', flowIndex: 1 },
    })) as unknown as SceneOutline[];
    const withoutExercises = taught.filter(
      ({ sourceContentUnitIds }) => !sourceContentUnitIds!.join().startsWith('practice'),
    );
    expect(issuesOf([...withoutExercises, ...placed], record)).toEqual([]);
    placed[1] = { ...placed[1]!, teachingStage: { key: 'k', flowIndex: 6 } } as SceneOutline;
    expect(issuesOf([...withoutExercises, ...placed], record)).toEqual([
      expect.objectContaining({ outlineId: 'quiz-2', field: 'teachingStage', allowedValues: [4] }),
    ]);
  });

  it('accepts the plan as it was bound, and no plan whose quiz a person changed', () => {
    const { bound, record } = boundPlan();
    expect(issuesOf(bound, record)).toEqual([]);
    const changed = bound.map((outline) =>
      outline.id === 'quiz-2' ? { ...outline, keyPoints: ['سؤال آخر من خارج الكتاب'] } : outline,
    );
    const issues = issuesOf(changed, record)!;
    expect(issues.map((issue) => issue.outlineId)).toEqual(['quiz-2']);
    // The way out is offered, and "ignore" is not one.
    expect(issues[0]!.allowedValues?.length).toBeGreaterThan(0);
    expect(isIgnorableIssue(issues[0]!)).toBe(false);
  });

  // A person's edit of the plan as a whole, by the rules the first plan is held to
  // (`math-planner-plan.test.ts`).
  it.each<[string, object[], string]>([
    [
      'the opener without its Skills',
      [{ op: 'set', outlineId: 'open', field: 'teachingSkills', value: null }],
      LESSON_OPENER_INVALID,
    ],
    [
      'the opener as an explanation',
      [{ op: 'set', outlineId: 'open', field: 'contentRole', value: 'explanation' }],
      LESSON_OPENER_INVALID,
    ],
    [
      'the summary as an explanation',
      [{ op: 'set', outlineId: 'summary', field: 'contentRole', value: 'explanation' }],
      LESSON_SUMMARY_COUNT,
    ],
    ['no summary', [{ op: 'remove', outlineId: 'summary' }], LESSON_SUMMARY_COUNT],
    [
      'a second summary',
      [{ op: 'set', outlineId: 'idea', field: 'contentRole', value: 'summary' }],
      LESSON_SUMMARY_COUNT,
    ],
    [
      'a group that gets no attempt',
      [{ op: 'set', outlineId: 'group', field: 'contentRole', value: 'explanation' }],
      EXERCISE_GROUP_ROLE,
    ],
  ])('finds %s after a person’s edit', (_name, operations, code) => {
    const { bound, record } = boundPlan();
    const plan = [
      OPENER,
      board('idea', 'explanation', ['rule-1']),
      ...bound,
      board('group', 'worked_example', [record.groupedUnitIds![0]!]),
      SUMMARY,
    ];
    expect(judged(plan, record)).toEqual([]);
    const edited = applyCorrectionOperations(
      plan,
      parseCorrectionOperations(operations),
      editing(record),
    );
    expect(judged(edited, record)!.map((issue) => issue.code)).toEqual([code]);
    // The same plan of an attempt without the label is judged as it was.
    expect(judged(edited)).toBeUndefined();
  });

  it('names a printed check that lost the one episode which could hold it', () => {
    const { bound, record } = boundPlan();
    const embeddedHolds = [
      { unitId: 'example-2', taskId: 'example-2#check', text: '2) احسب 131-23' },
    ];
    const whole = { ...record, ...sealedDuties({ embeddedHolds, taskFigures: [] }) };
    expect(issuesOf(bound, whole)!.map(({ code }) => code)).toEqual([
      EMBEDDED_CHECK_WITHOUT_EPISODE,
    ]);
    // A record that lost its checks reads like a lesson that has none, and is not taken for it.
    for (const lost of [{ embeddedHolds: undefined }, { embeddedHolds: [] }]) {
      const issues = issuesOf(bound, { ...whole, ...lost })!;
      expect(issues.map(({ code }) => code)).toEqual([ASSESSMENT_BINDING_INVALID]);
      expect(issues.some(isIgnorableIssue)).toBe(false);
    }
  });
});

describe('what a person may put in a quiz', () => {
  it('is its accepted points again, or book items its objective was offered', () => {
    const { bound, record } = boundPlan();
    const accepted = bound[0]!.keyPoints!;
    const damaged = bound.map((outline) =>
      outline.id === 'quiz-1' ? { ...outline, keyPoints: ['x', 'y'] } : outline,
    );
    const restored = applyCorrectionOperations(
      damaged,
      setPoints('quiz-1', accepted),
      editing(record),
    );
    expect(issuesOf(restored, record)).toEqual([]);

    const offered = record.offered.filter(({ objectiveRef }) => objectiveRef === 'lo-1');
    const choosing = ({ ref, task }: { ref: string; task: string }) =>
      applyCorrectionOperations(
        damaged,
        setPoints('quiz-1', [`[${ref}] ${task}`]),
        editing(record),
      );
    // Owner, 22 Dec 2026: a correction never passes over the approved priority. A recall alone,
    // beside unsolved applications of its skill, is refused here as the resume refuses it.
    const recall = offered.find(({ priority }) => priority === 4)!;
    expect(issuesOf(choosing(recall), record)!.map(({ message }) => message)).toEqual([
      expect.stringContaining('lower_priority_chosen'),
    ]);

    const other = offered.filter(({ priority }) => priority === 1).at(-1)!;
    const chosen = choosing(other);
    expect(issuesOf(chosen, record)).toEqual([]);
    expect(chosen[0]).toMatchObject({ quizConfig: { questionCount: 1 } });
    // The run binds the chosen item again, from the lesson and not from the words.
    const resumed = createMathPlannerAssessments(lesson.projection.pools, record);
    const outlines = resumed.resume(chosen);
    expect(resumed.bindingOf('quiz-1')!.items.map(({ ref }) => ref)).toEqual([other.ref]);
    expect(outlines[0]!.keyPoints!.join()).not.toContain(other.ref);
    expect(resumed.diagnostics(outlines)).toEqual([]);
  });

  it('is two accepted points that read the same, but never one book item twice', () => {
    const { bound, record } = boundPlan();
    const alike = ['ميل المستقيم من نقطتين', 'ميل المستقيم من نقطتين'];
    const twice = {
      ...record,
      bindings: record.bindings.map((binding) =>
        binding.outlineId === 'quiz-1' ? { ...binding, points: alike } : binding,
      ),
    };
    const [restored] = applyCorrectionOperations(bound, setPoints('quiz-1', alike), editing(twice));
    expect(restored!.keyPoints).toEqual(alike);
    const { ref, task } = record.offered[0]!;
    expect(() =>
      applyCorrectionOperations(
        bound,
        setPoints('quiz-1', [`[${ref}] ${task}`, `[${ref}] ${task}`]),
        editing(record),
      ),
    ).toThrow(/keyPoints may only/);
  });

  it.each([
    ['free text', ['سؤال كتبه شخص']],
    ['an unknown reference', ['[q9-0123456789] شيء']],
    ['nothing', []],
    ['no list', 'x'],
  ])('is never %s', (_name, value) => {
    const { bound, record } = boundPlan();
    expect(() =>
      applyCorrectionOperations(bound, setPoints('quiz-1', value), editing(record)),
    ).toThrow(/keyPoints may only/);
  });

  it('is offered to the page for a V3 plan only, in the outline phase only', () => {
    const { bound, record } = boundPlan();
    const fieldsOf = (label: string | undefined, phase: 'outline' | 'scenes' = 'outline') =>
      buildCorrectionView(
        {
          id: 'tpa-1',
          status: 'awaiting_admin_correction',
          teachingModel,
          teachingSkillsContract: null,
          inputSnapshot: { mathPlannerPromptVersion: label, mathPlannerAssessment: record },
        } as never,
        {
          phase,
          state: 'awaiting',
          revision: 1,
          pausedAt: 0,
          updatedAt: 0,
          pendingOutlineIds: null,
          outlines: bound,
          diagnostics: [],
          repairs: [],
          sourceRefs: editing().sourceRefs,
          editLog: [],
        } as never,
        lesson.flow,
      ).editableFields;
    expect(fieldsOf('whiteboard-math-lesson-planner-v3')).toContain('keyPoints');
    expect(fieldsOf('whiteboard-math-lesson-planner-v3', 'scenes')).not.toContain('keyPoints');
    expect(fieldsOf('later-planner')).not.toContain('keyPoints');
    expect(fieldsOf(undefined)).not.toContain('keyPoints');
  });

  it('is not editable on an attempt without the label, as before', () => {
    const { bound } = boundPlan();
    expect(() =>
      applyCorrectionOperations(bound, setPoints('quiz-1', bound[0]!.keyPoints), editing()),
    ).toThrow(/is not editable/);
  });
});

describe('the background review of a paused plan', () => {
  afterEach(() => {
    vi.doUnmock('@/lib/persistence/teaching-package');
    vi.doUnmock('@/lib/persistence/generation-checkpoint');
    vi.resetModules();
  });

  /** Every message its model is sent, for a plan whose first quiz a person chose again. */
  async function requestsOf(label: string) {
    const { bound, record } = boundPlan();
    const other = record.offered.filter(({ priority }) => priority === 1).at(-1)!;
    const outlines = [
      { ...bound[0]!, keyPoints: [`[${other.ref}] ${other.task}`] },
      ...bound.slice(1),
      // Something for the reviewer to put right.
      { ...bound[0]!, id: 's-1', type: 'slide', sourceContentUnitIds: ['nowhere'] },
    ];
    vi.resetModules();
    vi.doMock('@/lib/persistence/teaching-package', async (original) => ({
      ...(await original<object>()),
      readAttempt: async () => ({
        id: 'tpa-1',
        status: 'awaiting_admin_correction',
        teachingModel,
        teachingSkillsContract: null,
        inputSnapshot: {
          subjectCode: 'MATH',
          teachingFlow: lesson.flow,
          mathPlannerPromptVersion: label,
          mathPlannerAssessment: record,
        },
      }),
    }));
    vi.doMock('@/lib/persistence/generation-checkpoint', async (original) => ({
      ...(await original<object>()),
      readCheckpoint: async () => ({
        phase: 'outline',
        state: 'awaiting',
        revision: 2,
        outlines,
        languageDirective: 'العربية',
        diagnostics: [],
        repairs: [],
        sourceRefs: { ...editing().sourceRefs, generationRun: 1 },
        editLog: [{ revision: 2, event: 'edited', at: Date.now(), planReview: 'started' }],
      }),
    }));
    const { runCheckpointPlanReview } =
      await import('@/lib/server/teaching-package/generation-correction');
    const sent: string[] = [];
    await runCheckpointPlanReview(
      {} as never,
      'tpa-1',
      { tenantId: 't' },
      {
        aiCall: async (system, user) => {
          sent.push(system, user);
          return '{"operations":[]}';
        },
      },
    );
    return { sent: sent.join('\n'), ref: other.ref };
  }

  it('never sends the model a reference a person chose', async () => {
    const { sent, ref } = await requestsOf('whiteboard-math-lesson-planner-v3');
    expect(sent).not.toBe('');
    expect(sent).not.toContain(ref);
  });

  it('asks no model about the plan of a Planner this build does not know', async () => {
    expect((await requestsOf('later-planner')).sent).toBe('');
  });
});
