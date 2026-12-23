// Planner V3 (22 Dec 2026): the lesson length, counted by who wrote each outline, and what of
// its quizzes was really delivered. The engine's practice attempts never count toward the
// 15-20 target and never lower it, and an id that looks like one proves nothing.
import { describe, expect, it } from 'vitest';
import type { SceneOutline } from '@/lib/types/generation';
import {
  AUTHORED_OUTLINE_TARGET,
  deliveredCounts,
  isEngineAttempt,
  planCounts,
  trackInsertions,
  unresolvedGates,
  type InsertionSource,
  type PlanOrigins,
} from '@/lib/server/teaching-package/math-planner-counts';

const objectives = [
  { ref: 'lo-1', assessmentPosition: 2 },
  { ref: 'lo-2', assessmentPosition: 4 },
];
const outline = (id: string, type = 'whiteboard-episode', flowIndex = 1, more: object = {}) =>
  ({
    id,
    type,
    title: `title of ${id}`,
    order: 0,
    teachingStage: { key: 'k', flowIndex },
    ...more,
  }) as SceneOutline;

const answered = (outlines: readonly SceneOutline[]): PlanOrigins => ({
  planned: outlines.map(({ id }) => id),
  inserted: {},
});

/** `authored` outlines, two of them the quizzes, and the engine's attempts before some. */
function plan(authored: number, attempts = 0) {
  const boards = Array.from({ length: authored - 2 }, (_, index) => outline(`board-${index + 1}`));
  const answer = [...boards, outline('quiz-1', 'quiz', 2), outline('quiz-2', 'quiz', 4)];
  const withAttempts = [...answer];
  for (let n = 1; n <= attempts; n += 1)
    withAttempts.splice(
      withAttempts.indexOf(boards[n]!),
      0,
      outline(`board-${n + 1}-attempt`, 'quiz'),
    );
  const planned = answered(answer);
  return {
    answer,
    withAttempts,
    planned,
    origins: trackInsertions(answer, withAttempts, 'attempt', planned),
  };
}

const cases = [14, 15, 20, 21].flatMap((authored) =>
  [0, 1, 2].map((attempts) => [authored, attempts] as const),
);

describe('the authored count', () => {
  it('keeps the approved target', () => {
    expect(AUTHORED_OUTLINE_TARGET).toEqual({ min: 15, max: 20 });
  });

  it.each(cases)('%i authored outlines stay %i-attempt independent', (authored, attempts) => {
    const { answer, withAttempts, planned, origins } = plan(authored, attempts);
    const counts = planCounts(withAttempts, origins, objectives);
    expect(withAttempts).toHaveLength(authored + attempts);
    expect(counts).toMatchObject({
      parsed: authored,
      accepted: authored,
      repeatedIds: [],
      authored,
      insertedAttempts: attempts,
      addedAfterPlanning: 0,
      renamedAfterPlanning: 0,
      removedAfterPlanning: 0,
      suffixCollisions: [],
      missingAssessments: [],
      advisory: authored < 15 ? 'below' : authored > 20 ? 'above' : 'within',
    });
    // The verdict before the attempts are inserted is the verdict after.
    expect(planCounts(answer, planned, objectives).advisory).toBe(counts.advisory);
  });

  it('shows a repair that crosses the bound as an addition, not as the Planner’s plan', () => {
    const { answer, planned } = plan(20);
    const repaired = [...answer, outline('repair-1')];
    const origins = trackInsertions(answer, repaired, 'coverage_repair', planned);
    expect(planCounts(repaired, origins, objectives)).toMatchObject({
      parsed: 20,
      authored: 21,
      addedAfterPlanning: 1,
      added: { coverage_repair: 1, refinement: 0, person: 0, unknown: 0 },
      advisory: 'above',
    });
  });

  it('counts an outline that was replaced on both sides', () => {
    const { answer, planned } = plan(15);
    const replaced = [outline('split-1'), outline('split-2'), ...answer.slice(1)];
    const origins = trackInsertions(answer, replaced, 'refinement', planned);
    expect(planCounts(replaced, origins, objectives)).toMatchObject({
      authored: 16,
      addedAfterPlanning: 2,
      added: { refinement: 2 },
      renamedAfterPlanning: 0,
      removedAfterPlanning: 1,
    });
  });

  it('names the objective whose quiz is not in the plan', () => {
    const { answer, planned } = plan(15);
    const without = answer.filter(({ id }) => id !== 'quiz-2');
    expect(planCounts(without, planned, objectives).missingAssessments).toEqual(['lo-2']);
  });

  it('keeps the raw total of an answer that repeats an id', () => {
    const { answer } = plan(15);
    const planned = {
      planned: [...answer.map(({ id }) => id), 'board-1', 'board-1'],
      inserted: {},
    };
    expect(planCounts(answer, planned, objectives)).toMatchObject({
      parsed: 17,
      accepted: 15,
      repeatedIds: ['board-1'],
      authored: 15,
      removedAfterPlanning: 0,
    });
    // A plan in hand with one id twice is not a shorter plan.
    expect(planCounts([...answer, answer[0]!], planned, objectives)).toMatchObject({
      authored: 16,
      duplicateIds: ['board-1'],
    });
  });
});

describe('where an outline came from', () => {
  const step = (
    before: readonly SceneOutline[],
    after: readonly SceneOutline[],
    source: InsertionSource,
    origins: PlanOrigins,
  ) => {
    const next = trackInsertions(before, after, source, origins);
    return { next, counts: planCounts(after, next, objectives) };
  };

  it('keeps every source apart through one lesson', () => {
    const { answer, withAttempts, origins } = plan(15, 1);
    const repaired = [...withAttempts, outline('repair-1')];
    const refined = [...repaired, outline('refined-1')];
    const staffed = [...refined, outline('staff-1'), outline('staff-2')];
    const one = step(withAttempts, repaired, 'coverage_repair', origins).next;
    const two = step(repaired, refined, 'refinement', one).next;
    const { next, counts } = step(refined, staffed, 'person', two);
    expect(counts).toMatchObject({
      parsed: 15,
      authored: 19,
      insertedAttempts: 1,
      addedAfterPlanning: 4,
      added: { coverage_repair: 1, refinement: 1, person: 2, unknown: 0 },
    });
    expect(next.planned).toEqual(answer.map(({ id }) => id));
    // What a resume stores and reads again counts the same.
    const restored = JSON.parse(JSON.stringify(counts)) as typeof counts;
    expect(planCounts(staffed, restored.origins, objectives)).toEqual(counts);
  });

  it('shows an outline no step recorded', () => {
    const { answer, planned } = plan(15);
    expect(planCounts([...answer, outline('stray')], planned, objectives)).toMatchObject({
      addedAfterPlanning: 1,
      added: { unknown: 1 },
    });
  });

  it('does not count an episode repaired under its own id', () => {
    const { answer, planned } = plan(15);
    const repaired = answer.map((entry) =>
      entry.id === 'board-3' ? ({ ...entry, title: 'rewritten' } as SceneOutline) : entry,
    );
    const { next, counts } = step(answer, repaired, 'coverage_repair', planned);
    expect(counts).toMatchObject({ authored: 15, addedAfterPlanning: 0, removedAfterPlanning: 0 });
    expect(next).toEqual(planned);
  });

  it('follows a renamed episode, and calls nothing uncertain a rename', () => {
    const { answer, planned } = plan(15);
    const renamed = answer.map((entry, index) =>
      entry.id === 'board-3' ? ({ ...entry, id: 'slope', order: index } as SceneOutline) : entry,
    );
    const { next, counts } = step(answer, renamed, 'person', planned);
    expect(counts).toMatchObject({
      authored: 15,
      addedAfterPlanning: 0,
      renamedAfterPlanning: 1,
      removedAfterPlanning: 0,
    });
    // Renamed again, it is still the one the Planner wrote.
    const again = renamed.map((entry) =>
      entry.id === 'slope' ? { ...entry, id: 'grade' } : entry,
    );
    expect(step(renamed, again, 'person', next).next.renamed).toEqual({ grade: 'board-3' });

    // Two removed outlines read the same: which of them moved is not known.
    const twin = { title: 'same' };
    const twins = [outline('a', undefined, 1, twin), outline('b', undefined, 1, twin)];
    const after = [outline('c', undefined, 1, twin)];
    expect(step(twins, after, 'person', answered(twins)).counts).toMatchObject({
      addedAfterPlanning: 1,
      renamedAfterPlanning: 0,
      removedAfterPlanning: 2,
    });
  });

  it('gives an id back to the step that brings it in again', () => {
    const { answer, planned } = plan(15);
    const without = answer.slice(1);
    const gone = trackInsertions(answer, without, 'person', planned);
    const back = [outline('board-1', undefined, 1, { title: 'another' }), ...without];
    expect(step(without, back, 'person', gone).counts).toMatchObject({
      authored: 15,
      added: { person: 1 },
      removedAfterPlanning: 1,
    });
  });
});

describe('an authored quiz that looks like an engine attempt', () => {
  it('stays authored, answers its objective and is named', () => {
    const { withAttempts, origins } = plan(15, 1);
    const edited = withAttempts.map((entry) =>
      entry.id === 'quiz-1' ? ({ ...entry, id: 'board-9-attempt' } as SceneOutline) : entry,
    );
    const after = trackInsertions(withAttempts, edited, 'person', origins);
    expect(planCounts(edited, after, objectives)).toMatchObject({
      authored: 15,
      insertedAttempts: 1,
      suffixCollisions: ['board-9-attempt'],
      missingAssessments: [],
      advisory: 'within',
    });
    expect(isEngineAttempt('board-9-attempt', after)).toBe(false);
    expect(isEngineAttempt('board-2-attempt', after)).toBe(true);
  });

  it('is still authored when it takes the id of a real attempt', () => {
    const { withAttempts, origins } = plan(15, 1);
    const taken = withAttempts
      .filter(({ id }) => id !== 'board-2-attempt')
      .map((entry) =>
        entry.id === 'quiz-1' ? ({ ...entry, id: 'board-2-attempt' } as SceneOutline) : entry,
      );
    const after = trackInsertions(withAttempts, taken, 'person', origins);
    expect(planCounts(taken, after, objectives)).toMatchObject({
      authored: 15,
      insertedAttempts: 0,
      suffixCollisions: ['board-2-attempt'],
      missingAssessments: [],
    });
  });

  it('does not pass from the Planner’s own answer either', () => {
    const answer = [...plan(15).answer, outline('board-1-attempt', 'quiz')];
    expect(planCounts(answer, answered(answer), objectives)).toMatchObject({
      authored: 16,
      insertedAttempts: 0,
      suffixCollisions: ['board-1-attempt'],
    });
  });
});

describe('the delivered count', () => {
  /** A question says which item it asks: `null` is something the quiz was not bound to. */
  type Question = { asks: string | null };
  const bound: Record<string, string[]> = { 'quiz-1': ['r1', 'r2'], 'quiz-2': ['r3'] };
  const scene = (outlineId: string, asks?: readonly (string | null)[]) => ({
    outlineId,
    content: asks ? { questions: asks.map((item): Question => ({ asks: item })) } : {},
  });
  const deliver = (
    quizzes: Record<string, readonly (string | null)[] | undefined>,
    change: Partial<Parameters<typeof deliveredCounts>[0]> = {},
  ) => {
    const { withAttempts, origins } = plan(15, 2);
    return deliveredCounts({
      outlines: withAttempts,
      scenes: withAttempts.flatMap(({ id, type }) =>
        id in quizzes
          ? quizzes[id]
            ? [scene(id, quizzes[id])]
            : []
          : [scene(id, type === 'quiz' ? [null] : undefined)],
      ),
      origins,
      objectives,
      bindingOf: (id) =>
        bound[id] ? ({ items: bound[id].map((ref) => ({ ref })) } as never) : undefined,
      identityOf: (id, questions) => {
        const asked = (questions as Question[]).map(({ asks }) => asks);
        const refs = asked.filter((ref): ref is string => !!ref && bound[id]!.includes(ref));
        return { refs, unmatched: asked.length - refs.length };
      },
      ...change,
    });
  };
  const whole = { 'quiz-1': ['r1', 'r2'], 'quiz-2': ['r3'] };

  it('keeps a dropped quiz apart from the plan that held it', () => {
    const { withAttempts, origins } = plan(15, 2);
    const delivered = deliver({ ...whole, 'quiz-2': undefined });
    expect(planCounts(withAttempts, origins, objectives).authored).toBe(15);
    expect(delivered).toMatchObject({ scenes: 16, authored: 14, attempts: 2 });
    expect(delivered.assessments).toMatchObject([
      { status: 'delivered', planned: 2, delivered: 2, missing: [] },
      { status: 'dropped', planned: 1, delivered: 0, missing: ['r3'] },
    ]);
  });

  it('keeps the warning of a protected 21-outline plan that lost a quiz', () => {
    const { answer, planned } = plan(21);
    const scenes = answer.filter(({ id }) => id !== 'quiz-2').map(({ id }) => scene(id));
    expect(planCounts(answer, planned, objectives).advisory).toBe('above');
    expect(deliver({}, { outlines: answer, scenes, origins: planned }).authored).toBe(20);
  });

  it.each([
    ['the whole quiz', ['r1', 'r2'], 'delivered', 2, []],
    ['its questions in another order', ['r2', 'r1'], 'reordered', 2, []],
    ['a question short', ['r1'], 'shortened', 1, ['r2']],
    ['another question with the same count', ['r1', null], 'substituted', 1, ['r2']],
    ['one item asked twice', ['r1', 'r1'], 'substituted', 1, ['r2']],
    ['one question too many', ['r1', 'r2', null], 'excess', 2, []],
    ['one item asked again', ['r1', 'r2', 'r2'], 'excess', 2, []],
    ['only strangers', [null, null], 'substituted', 0, ['r1', 'r2']],
    ['no question at all', [], 'dropped', 0, ['r1', 'r2']],
  ] as const)('reads %s from the final questions', (_name, asks, status, count, missing) => {
    const { assessments, identityToReview } = deliver({ ...whole, 'quiz-1': asks });
    expect(assessments[0]).toEqual({
      objectiveRef: 'lo-1',
      outlineId: 'quiz-1',
      planned: 2,
      delivered: count,
      questions: asks.length,
      missing,
      status,
    });
    const review = status === 'substituted' || status === 'excess';
    expect(identityToReview).toEqual(review ? ['quiz-1'] : []);
  });

  it('is counted again after a regeneration under the same id and count', () => {
    expect(deliver(whole).assessments[0]!.status).toBe('delivered');
    expect(deliver({ ...whole, 'quiz-1': ['r2', null] }).assessments[0]!.status).toBe(
      'substituted',
    );
  });

  it('names the application skill a lost question leaves untested', () => {
    const items = [
      { ref: 'r1', priority: 1, skillUnitId: 'example-1' },
      { ref: 'r2', priority: 1, skillUnitId: 'example-2' },
      { ref: 'r4', priority: 3, skillUnitId: 'rule-1' },
    ];
    const untested = (asks: readonly string[]) =>
      deliver(
        { ...whole, 'quiz-1': asks },
        {
          bindingOf: () => ({ items }) as never,
          identityOf: () => ({ refs: asks, unmatched: 0 }),
        },
      ).assessments[0]!.untestedSkillUnitIds;
    expect(untested(['r1'])).toEqual(['example-2']);
    expect(untested([])).toEqual(['example-1', 'example-2']);
    // A lost fact is no lost application, and a whole quiz loses nothing.
    expect(untested(['r1', 'r2'])).toBeUndefined();
    expect(untested(['r1', 'r2', 'r4'])).toBeUndefined();
  });

  it('separates a quiz with no binding from an objective with no quiz', () => {
    const { withAttempts } = plan(15, 2);
    const delivered = deliver(whole, {
      outlines: withAttempts.filter(({ id }) => id !== 'quiz-2'),
      bindingOf: () => undefined,
      identityToReview: ['quiz-1', 'quiz-1'],
    });
    expect(delivered.assessments.map(({ status }) => status)).toEqual(['unbound', 'missing']);
    expect(delivered.identityToReview).toEqual(['quiz-1']);
  });

  it('never takes an engine attempt for the objective’s quiz', () => {
    const { answer, planned } = plan(15);
    const without = answer.filter(({ id }) => id !== 'quiz-1');
    const withAttempt = [outline('board-1-attempt', 'quiz', 2), ...without];
    const origins = trackInsertions(without, withAttempt, 'attempt', planned);
    expect(planCounts(withAttempt, origins, objectives).missingAssessments).toEqual(['lo-1']);
    expect(deliver(whole, { outlines: withAttempt, origins }).assessments[0]).toMatchObject({
      outlineId: null,
      status: 'missing',
    });
  });
});

describe('an episode that waits for a quiz', () => {
  const gated = [
    outline('quiz-1', 'quiz', 2),
    outline('quiz-2', 'quiz', 4),
    outline('board-1'),
    outline('gated', undefined, 5, {
      prerequisiteQuizOutlineIds: ['quiz-1', 'quiz-2', 'board-1', 'gone'],
    }),
  ];
  const notInPlan = [
    { outlineId: 'gated', quizId: 'board-1', reason: 'not_in_plan' },
    { outlineId: 'gated', quizId: 'gone', reason: 'not_in_plan' },
  ];

  it('is named for every quiz the plan or the lesson does not have', () => {
    expect(unresolvedGates(gated, null)).toEqual(notInPlan);
    expect(unresolvedGates(gated, ['quiz-1', 'quiz-2'])).toEqual(notInPlan);
    expect(unresolvedGates(gated, new Set(['quiz-1']))).toEqual([
      { outlineId: 'gated', quizId: 'quiz-2', reason: 'not_delivered' },
      ...notInPlan,
    ]);
  });

  it('is named for a quiz that comes after it', () => {
    const played = ['quiz-1', 'gated', 'quiz-2'];
    const gates = unresolvedGates(
      gated,
      ['quiz-1', 'quiz-2'],
      (quizId, episodeId) => played.indexOf(quizId) < played.indexOf(episodeId),
    );
    expect(gates).toEqual([
      { outlineId: 'gated', quizId: 'quiz-2', reason: 'not_before' },
      ...notInPlan,
    ]);
  });
});
