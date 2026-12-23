/**
 * A check printed inside an example's own unit. The numbers below are invented; the shape is
 * the one of a real lesson: example, then the check, in one unit, each with its own figure.
 *
 * A turn counts only when the whole question and its figure come first, nothing gives the
 * answer away before the stop, and the solution follows. Numbers alone never prove the task.
 */
import { describe, expect, it } from 'vitest';

import {
  checkedQuestions,
  nativeQuestionScope,
  episodeActions,
} from '@/lib/server/teaching-package/whiteboard-episode/questions';
import {
  EMBEDDED_CHECK_REPEATED,
  EMBEDDED_CHECK_WITHOUT_EPISODE,
  approvedAnswersOnly,
  compareEmbeddedHolds,
  embeddedCheckUnitsOf,
  embeddedHoldDiagnostics,
  embeddedHoldHost,
  embeddedHoldRecords,
  type EmbeddedHold,
} from '@/lib/server/teaching-package/math-planner-holds';
import type { SceneOutline } from '@/lib/types/generation';

const TASK = 'إذا كان m\\angle ABC = 124^\\circ, m\\angle 1 = 37^\\circ فأوجد m\\angle 3';
const CHECK = `تحقق من فهمك\n1) ${TASK}`;
const UNIT = [
  'مثال 1 استعمال مسلمة جمع الزوايا',
  'إذا كان m\\angle ABC = 150^\\circ, m\\angle 2 = 61^\\circ فأوجد m\\angle 1',
  '150 - 61 = 89',
  CHECK,
  'إذا كانت الزاويتان متتامتين فمجموعهما 90',
].join('\n');
const SHA = '9f3ac27e'.repeat(8);
const HOLD: EmbeddedHold = {
  unitId: 'u1',
  taskId: 'u1-check-1',
  text: CHECK,
  figures: [{ id: 'src-4', sha256: SHA }],
};
const media = (name: string) => `/api/classroom-media/stage/media/${name}`;

/** The algebra check of the review, which needs no figure. */
const SLOPE = 'تحقق من فهمك\n2) أوجد قيمة 6x + 17 إذا كان x = 8';
const ALGEBRA: EmbeddedHold = {
  unitId: 'u1',
  taskId: 'u1-check-1',
  text: SLOPE,
};
const ALGEBRA_UNIT = `مثال 2 قيمة عبارة\nأوجد قيمة 4x + 9 إذا كان x = 5\n4(5) + 9 = 29\n${SLOPE}`;

const episode = (id: string, teachingRole: string, units: string[] = ['u1']) =>
  ({
    id,
    type: 'whiteboard-episode',
    title: 'جمع قياسات الزوايا',
    description: '',
    keyPoints: ['x'],
    teachingRole,
    sourceContentUnitIds: units,
  }) as unknown as SceneOutline;

const step = (id: string, say: string, ops: unknown[] = []) => ({
  id,
  say,
  sentences: say ? [{ id: `${id}-s`, text: say }] : [],
  ops,
});
type Step = ReturnType<typeof step>;
const equation = (id: string, latex: string) => ({
  op: 'equation',
  id,
  latex,
  x: 80,
  y: 100,
});
const write = (id: string, text: string) => ({
  op: 'write',
  id,
  text,
  x: 80,
  y: 100,
});
const image = (id: string, name: string) => ({
  op: 'image',
  id,
  src: media(name),
  x: 600,
  y: 100,
  w: 300,
  h: 200,
});
const FIGURE = image('fig', 'src_4_9f3ac27e.png');

const EXAMPLE_STEPS = [
  step('ex-ask', 'عندنا المثال الأول، نبي قياس الزاوية واحد.', [write('w0', 'المثال 1')]),
  step('ex-solve', 'نطرح واحد وستين من مئة وخمسين.', [equation('e1', '150-61=89')]),
];
const ASK = step('ck-ask', 'جربوا الحين، كم قياس الزاوية ثلاثة؟', [write('w1', TASK), FIGURE]);
const SOLVE = step('ck-solve', 'نطرح سبعة وثلاثين من مئة وأربعة وعشرين.', [
  equation('e2', '124-37=87'),
  equation('e3', 'm\\angle 3 = 87^\\circ'),
]);
const program = (steps: Step[]) => ({
  episodeId: 'e1',
  lang: 'ar',
  title: 't',
  steps,
});
const PROGRAM = program([...EXAMPLE_STEPS, ASK, SOLVE]);

const pause = {
  type: 'pause',
  id: 'p',
  purpose: 'thinking',
  resume: 'learner',
};
const activity = (prompt: string, key: unknown, rest: object = {}) => ({
  type: 'activity',
  id: 'a',
  pattern: 'independent_application',
  evaluation: 'deterministic',
  inputType: 'numeric',
  prompt,
  key,
  authority: { source: 'calculation' },
  ...rest,
});
const numeric = (value: string) => ({ kind: 'numeric', value });

/** A finished scene whose stops stand after the named steps. */
function played(steps: Step[], stops: Record<string, unknown[]>) {
  return {
    outlineId: 'e1',
    content: { type: 'whiteboard-episode', program: program(steps) },
    actions: steps.flatMap(({ id, say }) => [
      ...(say ? [{ type: 'speech', id: `say-${id}`, text: say }] : []),
      ...(stops[id] ?? []),
    ]),
  };
}

/** The finished scene the board builds from what the writer returned. */
function sceneOf(outline: SceneOutline, outlines: SceneOutline[], checks: unknown, on = PROGRAM) {
  const units = [
    ...embeddedCheckUnitsOf(outline, outlines, [HOLD]),
    { id: 'u1', text: UNIT, subtype: 'STANDARD_EXAMPLE' },
  ];
  const scope = nativeQuestionScope(outline, undefined, units, 'MATH');
  const questions = checkedQuestions(on as never, checks, scope, false, 'math-board-32');
  const content = { type: 'whiteboard-episode', program: on };
  return {
    scope,
    scene: {
      outlineId: outline.id,
      content,
      actions: episodeActions('s1', { content, ...questions } as never),
    },
  };
}

const unitTextOf = (unit: string) => () => unit;
const outline = episode('e1', 'worked_example');
/** Status and problem of one finished scene, on its own host. */
const judged = (
  scene: unknown,
  hold = HOLD,
  unit = UNIT,
  guide?: Parameters<typeof embeddedHoldRecords>[5],
) => {
  const [record] = embeddedHoldRecords(
    [outline],
    [scene as never],
    [hold],
    unitTextOf(unit),
    undefined,
    guide,
  );
  return [record!.unproved ? 'unproved' : record!.status, record!.problem];
};
/** What is wrong with a turn, «unproved» when nothing proves it, or nothing at all. */
const faultIn = ({ problem, unproved }: ReturnType<typeof embeddedHoldRecords>[number]) =>
  problem ?? (unproved ? 'unproved' : undefined);
/** The same in one word, for one scene or none. */
const embeddedHoldStatus = (
  scene: unknown,
  hold: EmbeddedHold,
  unit: string,
  guide?: Parameters<typeof embeddedHoldRecords>[5],
) => (scene ? judged(scene, hold, unit, guide)[0] : 'not_held');
/** The guide's approved answer to {@link HOLD}. */
const APPROVED = [
  {
    contentUnitId: 'u1',
    label: '1',
    status: 'approved' as const,
    answer: { type: 'number' as const, value: 87, unit: '°' },
  },
];

describe('the episode that hosts an embedded check', () => {
  it('is the worked example the check is printed in, never a separate check episode', () => {
    const example = episode('a', 'worked_example');
    const later = episode('b', 'worked_example');
    const check = episode('c', 'check_understanding');
    expect(embeddedHoldHost([example, later], 'u1')?.id).toBe('a');
    expect(embeddedHoldHost([check, example], 'u1')?.id).toBe('a');
    expect(embeddedHoldHost([check], 'u1')).toBeUndefined();
    expect(embeddedHoldHost([episode('d', 'explanation')], 'u1')).toBeUndefined();
  });

  it('is the example’s own episode, not an earlier one that only cites the unit too', () => {
    const other = episode('a', 'worked_example', ['u0', 'u1']);
    expect(embeddedHoldHost([other, episode('b', 'worked_example')], 'u1')?.id).toBe('b');
    expect(embeddedHoldHost([other], 'u1')?.id).toBe('a');
  });

  it('gives the attempt to that one episode only', () => {
    const outlines = [episode('a', 'worked_example'), episode('b', 'check_understanding')];
    expect(embeddedCheckUnitsOf(outlines[0]!, outlines, [HOLD])).toEqual([
      { id: 'u1', text: CHECK, subtype: 'CHECK_UNDERSTANDING' },
    ]);
    expect(embeddedCheckUnitsOf(outlines[1]!, outlines, [HOLD])).toEqual([]);
  });

  it('stops a plan in which no episode can hold it', () => {
    expect(embeddedHoldDiagnostics([episode('a', 'worked_example')], [HOLD])).toEqual([]);
    for (const role of ['explanation', 'check_understanding'])
      expect(embeddedHoldDiagnostics([episode('a', role)], [HOLD])).toMatchObject([
        {
          code: EMBEDDED_CHECK_WITHOUT_EPISODE,
          outlineId: 'a',
          field: 'contentRole',
          allowedValues: ['worked_example'],
        },
      ]);
  });

  it('stops a plan that gives it a second episode', () => {
    const example = episode('a', 'worked_example');
    for (const role of ['check_understanding', 'worked_example'])
      expect(embeddedHoldDiagnostics([example, episode('b', role)], [HOLD])).toMatchObject([
        { code: EMBEDDED_CHECK_REPEATED, outlineId: 'b' },
      ]);
    // One that only cites the unit for what it teaches, or teaches another unit, repeats nothing.
    for (const plain of [
      episode('b', 'explanation'),
      episode('b', 'summary'),
      episode('b', 'worked_example', ['u2', 'u1']),
    ])
      expect(embeddedHoldDiagnostics([example, plain], [HOLD])).toEqual([]);
  });
});

describe('what the finished episode really holds', () => {
  const outlines = [outline];

  it('was not required natively before the check was offered, and is now', () => {
    const before = nativeQuestionScope(
      outline,
      undefined,
      [{ id: 'u1', text: UNIT, subtype: 'STANDARD_EXAMPLE' }],
      'MATH',
    );
    expect(before.required).toBe(false);
    const { scope } = sceneOf(outline, outlines, []);
    expect(scope).toMatchObject({ required: true, requireAnswer: true });
  });

  it('is graded when the board’s own numeric stop is on the check itself', () => {
    const { scene } = sceneOf(outline, outlines, [
      { afterStepId: 'ck-ask', seconds: 45, equationId: 'e2' },
    ]);
    expect(scene.actions.some(({ type }) => type === 'activity')).toBe(true);
    expect(judged(scene, HOLD, UNIT, APPROVED)).toEqual(['graded', undefined]);
    expect(embeddedHoldStatus(scene, HOLD, UNIT, APPROVED)).toBe('graded');
    // Without the approved answer only the board itself says that 124 - 37 is the question.
    expect(embeddedHoldStatus(scene, HOLD, UNIT)).toBe('stopped');
  });

  it('is graded when the learner thinks first and gives the number in the next step', () => {
    const number = step('ck-number', 'اكتبوا قياس الزاوية ثلاثة في الخانة.');
    const steps = [...EXAMPLE_STEPS, ASK, number, SOLVE];
    const stops = (prompt: string, value: string) => ({
      'ck-ask': [pause],
      'ck-number': [activity(prompt, numeric(value))],
    });
    const at = (prompt: string, value: string) =>
      judged(played(steps, stops(prompt, value)), HOLD, UNIT, APPROVED);
    expect(at('احسب 124-37', '87')).toEqual(['graded', undefined]);
    // The first turn was real whatever the second stop asks.
    expect(at('احسب 150-61', '89')).toEqual(['stopped', undefined]);
  });

  it('is not held when the only stop is on the example', () => {
    const { scene } = sceneOf(outline, outlines, [
      { afterStepId: 'ex-ask', seconds: 45, equationId: 'e1' },
    ]);
    expect(scene.actions.some((action) => action.type === 'activity')).toBe(true);
    const onlyExample = {
      ...scene,
      actions: scene.actions.filter(({ type }) => type !== 'pause'),
    };
    expect(judged(onlyExample)).toEqual(['not_held', 'missing_pause']);
  });

  it('is held by the stop the board places itself after the printed question', () => {
    const { scene } = sceneOf(outline, outlines, []);
    expect(judged(scene)).toEqual(['stopped', undefined]);
  });

  it('is not held by a fallback stop before the question, nor with no scene', () => {
    const start = { ...pause, id: 'wb-check-0-start' };
    const early = played(PROGRAM.steps, { 'ex-solve': [pause] });
    expect(judged({ ...early, actions: [start, ...early.actions] })).toEqual([
      'not_held',
      'missing_pause',
    ]);
    expect(judged(played(PROGRAM.steps, {}))).toEqual(['not_held', 'missing_pause']);
    expect(embeddedHoldStatus(undefined, HOLD, UNIT)).toBe('not_held');
    expect(embeddedHoldRecords([outline], [], [HOLD], unitTextOf(UNIT))).toEqual([
      {
        unitId: 'u1',
        taskId: 'u1-check-1',
        outlineId: 'e1',
        status: 'not_held',
        problem: 'missing_pause',
      },
    ]);
  });

  it('is a plain stop when the learner thinks after the check and nothing is graded', () => {
    expect(judged(played(PROGRAM.steps, { 'ck-ask': [pause] }))).toEqual(['stopped', undefined]);
  });

  it('counts no timed pause that goes on by itself as the learner’s attempt', () => {
    const timed = { ...pause, resume: 'auto', durationMs: 5000 };
    expect(judged(played(PROGRAM.steps, { 'ck-ask': [timed] }))).toEqual([
      'not_held',
      'missing_pause',
    ]);
  });
});

describe('the question that has to come first', () => {
  const asking = (ops: unknown[], say = 'جربوا الحين، كم قياس الزاوية ثلاثة؟') =>
    judged(
      played([...EXAMPLE_STEPS, step('ck-ask', say, ops), SOLVE], {
        'ck-ask': [pause],
      }),
    );

  it('is the whole check: its givens, what each belongs to and what is asked for', () => {
    expect(asking([write('w1', TASK), FIGURE])).toEqual(['stopped', undefined]);
    // Its two numbers with nothing said of them are not the question.
    expect(asking([write('w1', '124, 37'), FIGURE])).toEqual(['unproved', undefined]);
    for (const other of [
      TASK.replace('m\\angle 1 = 37^\\circ', ''),
      TASK.replace('m\\angle 1 = 37', 'm\\angle 2 = 37'),
      TASK.replace('أوجد m\\angle 3', 'أوجد m\\angle 4'),
    ])
      expect(asking([write('w1', other), FIGURE])).toEqual(['unproved', undefined]);
    // Another value in the place of its own is another question, certainly.
    expect(asking([write('w1', TASK.replace('124', '142')), FIGURE])).toEqual([
      'not_held',
      'wrong_task',
    ]);
  });

  describe('as a board writes it', () => {
    const abc = equation('g1', 'm\\angle ABC = 124^\\circ');
    const one = equation('g2', 'm\\angle 1 = 37^\\circ');

    it.each([
      ['under its title and number', [write('t', 'تحقق من فهمك'), write('q', `1) ${TASK}`)]],
      ['its data and its request apart', [abc, one, write('q', 'أوجد m\\angle 3')]],
      ['the request under «المطلوب»', [abc, one, write('q', 'المطلوب: m\\angle 3')]],
      ['the request as an open equation', [abc, one, equation('q', 'm\\angle 3 = ?')]],
    ])('is whole %s', (_name, ops) => {
      expect(asking([...ops, FIGURE])).toEqual(['stopped', undefined]);
    });

    it.each([
      ['a given is missing', [abc, write('q', 'المطلوب: m\\angle 3')]],
      [
        'a given is added',
        [abc, one, equation('g3', 'm\\angle 2 = 40^\\circ'), write('q', 'أوجد m\\angle 3')],
      ],
      ['another angle is asked for', [abc, one, equation('q', 'm\\angle 2 = ?')]],
    ])('is not proved when %s', (_name, ops) => {
      expect(asking([...ops, FIGURE], 'جربوا الحين.')).toEqual(['unproved', undefined]);
    });

    it('is certainly not there when nothing is asked of its givens', () => {
      expect(asking([abc, one, FIGURE], 'جربوا الحين.')).toEqual(['not_held', 'wrong_task']);
    });
  });

  // Lesson 212: the board breaks a long line between words to fit it, and the words after the
  // break were read as a clause somebody added.
  it('is the same question wherever the board breaks its lines, and no other one', () => {
    const LONG =
      'إذا كان m\\angle ABC = 131^\\circ، m\\angle 1 = 23^\\circ، فأوجد m\\angle 3. برّر خطوات حلّك.';
    const long = { ...HOLD, text: `تحقق من فهمك\n1) ${LONG}` };
    const shown = (text: string, hold = long) =>
      judged(
        played([...EXAMPLE_STEPS, { ...ASK, ops: [write('w1', text), FIGURE] }, LONG_SOLVE], {
          'ck-ask': [pause],
        }),
        hold,
        UNIT.replace(CHECK, hold.text),
      );
    const LONG_SOLVE = step('ck-solve', 'نطرح ثلاثة وعشرين من مئة وواحد وثلاثين.', [
      equation('e2', '131-23=108'),
      equation('e3', 'm\\angle 3 = 108^\\circ'),
    ]);
    const words = LONG.split(' ');
    for (let at = 1; at < words.length; at += 1)
      expect(shown(`${words.slice(0, at).join(' ')}\n${words.slice(at).join(' ')}`)).toEqual([
        'stopped',
        undefined,
      ]);
    // The book's own lines, and one of them broken again by the board.
    const lines = LONG.replace('، m\\angle 1', '\nm\\angle 1');
    const printed = { ...HOLD, text: `تحقق من فهمك\n1) ${lines}` };
    expect(shown(lines, printed)).toEqual(['stopped', undefined]);
    expect(shown(lines.replace('برّر ', 'برّر\n'), printed)).toEqual(['stopped', undefined]);
    // A break changes no word: a given missing or added is still another question.
    for (const other of [
      LONG.replace('، m\\angle 1 = 23^\\circ', ''),
      LONG.replace('فأوجد', 'وكان m\\angle 2 = 40^\\circ، فأوجد'),
    ])
      expect(shown(other.replace('برّر ', 'برّر\n'))).toEqual(['unproved', undefined]);
  });

  it('is on the board, not only said: the learner keeps its givens in view', () => {
    const said = 'إذا كان قياس الزاوية ABC يساوي 124 وقياس الزاوية 1 يساوي 37 فأوجد قياس الزاوية 3';
    expect(asking([FIGURE], said)[0]).toBe('unproved');
    // Its data in view and only its request said: the learner still has no question to look at.
    const data = [
      equation('g1', 'm\\angle ABC = 124^\\circ'),
      equation('g2', 'm\\angle 1 = 37^\\circ'),
    ];
    const request = 'أوجد m\\angle 3';
    expect(asking([...data, FIGURE], request)).toEqual(['unproved', undefined]);
    expect(asking([...data, write('q', request), FIGURE], 'جربوا الحين.')).toEqual([
      'stopped',
      undefined,
    ]);
  });

  it('may take two steps in a row', () => {
    const steps = [
      ...EXAMPLE_STEPS,
      step('ck-given', 'نقرأ المعطيات.', [
        write('w1', 'إذا كان m\\angle ABC = 124^\\circ, m\\angle 1 = 37^\\circ'),
        FIGURE,
      ]),
      step('ck-ask', 'والمطلوب قدامكم.', [write('w2', 'أوجد m\\angle 3')]),
      SOLVE,
    ];
    expect(judged(played(steps, { 'ck-ask': [pause] }))).toEqual(['stopped', undefined]);
    // A stop between them comes before the question is whole.
    expect(judged(played(steps, { 'ck-given': [pause] }))[0]).toBe('not_held');
  });

  it('is still in view at the stop', () => {
    const erased = (ops: unknown[]) =>
      judged(
        played([...EXAMPLE_STEPS, ASK, step('ck-think', 'فكروا على راحتكم.', ops), SOLVE], {
          'ck-think': [pause],
        }),
      );
    expect(erased([])).toEqual(['stopped', undefined]);
    expect(erased([{ op: 'erase', ids: ['w1'] }])).toEqual(['unproved', undefined]);
    expect(erased([{ op: 'erase', all: true }])).toEqual(['not_held', 'figure_not_shown']);
    expect(erased([{ op: 'erase', ids: ['fig'] }])).toEqual(['not_held', 'figure_not_shown']);
  });

  it('comes with its own figure, by its id and its bytes', () => {
    expect(asking([write('w1', TASK)])).toEqual(['not_held', 'figure_not_shown']);
    for (const name of ['src_3_9f3ac27e.png', 'src_4_00000000.png'])
      expect(asking([write('w1', TASK), image('fig', name)])).toEqual([
        'not_held',
        'figure_not_shown',
      ]);
    // One that cannot be read without a figure and has none proved is never handed on to be
    // held. If it were, nothing would be proved.
    const { figures: _figures, ...unproved } = HOLD;
    expect(judged(played(PROGRAM.steps, { 'ck-ask': [pause] }), unproved)).toEqual([
      'unproved',
      undefined,
    ]);
  });
});

describe('nothing gives the answer away before the stop', () => {
  const algebra = (steps: Step[], stops: Record<string, unknown[]>) =>
    judged(played(steps, stops), ALGEBRA, ALGEBRA_UNIT);
  const ask = step('ask', 'حاولوا في هذا السؤال.', [write('q', 'أوجد قيمة 6x + 17 إذا كان x = 8')]);
  const solve = step('solve', 'نعوض عن المتغير بثمانية.', [equation('s1', '6(8)+17=65')]);

  it('holds the check of the review when the solution comes after the stop', () => {
    expect(algebra([ask, solve], { ask: [pause] })).toEqual(['stopped', undefined]);
    expect(
      algebra([ask, solve], {
        ask: [activity('احسب 6 × 8 + 17', numeric('65'))],
      }),
    ).toEqual(['graded', undefined]);
  });

  it.each([
    ['written', step('told', 'شوفوا معي.', [equation('t', '= 65')])],
    ['said in digits', step('told', 'الجواب 65.')],
    ['said in words', step('told', 'الجواب خمسة وستين.')],
    ['in a table', step('told', 'شوفوا.', [{ op: 'table', id: 't', rows: [['x', '65']] }])],
  ])('is not held when the answer was %s before the stop', (_name, told) => {
    expect(algebra([ask, told, solve], { told: [pause] })).toEqual(['not_held', 'revealed_early']);
    // The same words after the stop are the solution.
    expect(algebra([ask, told, solve], { ask: [pause] })).toEqual(['stopped', undefined]);
  });

  it.each([
    ['a line of its working', step('told', 'شوفوا معي.', [equation('t', '48 + 17')])],
    ['its method in words', step('told', 'نعوض عن المتغير في العبارة.')],
  ])('is not proved when %s comes before the stop', (_name, told) => {
    expect(algebra([ask, told, solve], { told: [pause] })).toEqual(['unproved', undefined]);
    expect(algebra([ask, told, solve], { ask: [pause] })).toEqual(['stopped', undefined]);
  });

  it('is not held when the answer was told before the question itself', () => {
    const told = step('told', 'الجواب 65.', [equation('t', '6(8)+17=65')]);
    expect(algebra([told, ask, solve], { ask: [pause] })).toEqual(['not_held', 'revealed_early']);
    // The solution of the example before it gives nothing of the check away.
    const example = step('ex', 'نعوض، والجواب تسعة وعشرين.', [equation('t', '4(5)+9=29')]);
    expect(algebra([example, ask, solve], { ask: [pause] })).toEqual(['stopped', undefined]);
  });

  it('is not held by asking the same question again after its solution', () => {
    const again = step('again', 'نعيد السؤال.', [write('q2', 'أوجد قيمة 6x + 17 إذا كان x = 8')]);
    const end = step('end', 'وهذا هو الحل.', [equation('s2', '6(8)+17=65')]);
    expect(algebra([ask, solve, again, end], { again: [pause] })).toEqual([
      'not_held',
      'revealed_early',
    ]);
  });

  it('is not held when no solution follows', () => {
    expect(algebra([ask], { ask: [pause] })).toEqual(['not_held', 'solution_missing']);
    expect(algebra([ask, step('bye', 'نشوفكم على خير.')], { ask: [pause] })).toEqual([
      'not_held',
      'solution_missing',
    ]);
  });
});

describe('a graded stop asks this check, whatever its numbers', () => {
  const ask = step('ask', 'حاولوا في هذا السؤال.', [write('q', 'أوجد قيمة 6x + 17 إذا كان x = 8')]);
  const solve = step('solve', 'نعوض عن المتغير بثمانية.', [equation('s1', '6(8)+17=65')]);
  const on = (steps: Step[], stop: unknown, at = 'ask') =>
    judged(played(steps, { [at]: [stop] }), ALGEBRA, ALGEBRA_UNIT);

  it('is not proved by the check’s own numbers in another calculation', () => {
    const other = activity(
      'احسب 6 + 17 + 8',
      { kind: 'choice', values: ['A'] },
      {
        inputType: 'choice',
        options: [
          { label: '31', value: 'A' },
          { label: '65', value: 'B' },
        ],
      },
    );
    // With no step at all, as the review tried it, and after the whole question.
    const bare = {
      content: { program: program([]) },
      actions: [other],
      outlineId: 'e1',
    };
    expect(judged(bare, ALGEBRA, ALGEBRA_UNIT)).toEqual(['not_held', 'missing_pause']);
    expect(on([ask, solve], other)).toEqual(['not_held', 'wrong_task']);
    expect(on([ask, solve], activity('احسب 6 + 17 + 8', numeric('31')))).toEqual([
      'not_held',
      'wrong_task',
    ]);
  });

  it('is proved by the question itself, or by its own calculation', () => {
    for (const prompt of ['أوجد قيمة 6x + 17 إذا كان x = 8', 'احسب 6 × 8 + 17', 'احسب 17 + 6 × 8'])
      expect(on([ask, solve], activity(prompt, numeric('65')))).toEqual(['graded', undefined]);
  });

  it('is an ungraded turn when its step of the solution or its key cannot be verified', () => {
    const longer = step('solve', 'نضرب أولًا.', [
      equation('s0', '6 × 8 = 48'),
      equation('s1', '48 + 17 = 65'),
    ]);
    expect(on([ask, longer], activity('احسب 6 × 8', numeric('48')))).toEqual([
      'stopped',
      undefined,
    ]);
    expect(on([ask, solve], activity('احسب 6 × 8 + 17', numeric('66')))).toEqual([
      'stopped',
      undefined,
    ]);
    expect(
      on([ask, solve], activity('احسب 6 × 8 + 17', numeric('65'), { practice: 'ungraded' })),
    ).toEqual(['stopped', undefined]);
  });

  it('is graded on a guide answer only when that answer is approved', () => {
    const stop = activity('أوجد قيمة 6x + 17 إذا كان x = 8', numeric('65'), {
      authority: { source: 'guide_item', unitId: 'u1', number: 2 },
    });
    const withAnswer = (guideAnswer?: EmbeddedHold['guideAnswer']) =>
      judged(
        played([ask, solve], { ask: [stop] }),
        { ...ALGEBRA, ...(guideAnswer ? { guideAnswer } : {}) },
        ALGEBRA_UNIT,
      );
    expect(withAnswer('approved')).toEqual(['graded', undefined]);
    // A settled answer, or one nobody states the status of: a real turn, not a graded one.
    expect(withAnswer('unapproved')).toEqual(['stopped', undefined]);
    expect(withAnswer()).toEqual(['stopped', undefined]);
  });

  it('proves nothing from numbers the example prints too', () => {
    const shared = {
      ...HOLD,
      text: 'تحقق من فهمك\n1) إذا كان 150 و 61 فأوجد m\\angle 3',
    };
    const { scene } = sceneOf(
      outline,
      [outline],
      [{ afterStepId: 'ex-ask', seconds: 45, equationId: 'e1' }],
    );
    expect(embeddedHoldStatus(scene, shared, `150 - 61\n${shared.text}`)).toBe('unproved');
  });
});

describe('a stop is tied to the step it follows', () => {
  it('when the same sentence is said twice', () => {
    const twice = 'حاولوا.';
    const steps = [
      step('ex', twice, [write('w0', 'المثال 1')]),
      step('ck-ask', twice, [write('w1', TASK), FIGURE]),
      SOLVE,
    ];
    expect(judged(played(steps, { ex: [pause] }))).toEqual(['not_held', 'missing_pause']);
    expect(judged(played(steps, { 'ck-ask': [pause] }))).toEqual(['stopped', undefined]);
  });

  it('when a step draws in silence before the stop', () => {
    const silent = step('quiet', '', [equation('t', 'm\\angle 3 = 87^\\circ')]);
    const next = step('ck-think', 'فكروا على راحتكم.');
    expect(
      judged(
        played([...EXAMPLE_STEPS, ASK, silent, next, SOLVE], {
          'ck-think': [pause],
        }),
      ),
    ).toEqual(['not_held', 'revealed_early']);
  });
});

describe('the attempt in the wrong place', () => {
  const inside = (id: string) => ({
    ...played(PROGRAM.steps, { 'ck-ask': [pause] }),
    outlineId: id,
  });
  const recordsOf = (outlines: SceneOutline[], scenes: unknown[], unwritten?: Set<string>) =>
    embeddedHoldRecords(outlines, scenes as never, [HOLD], unitTextOf(UNIT), unwritten).map(
      ({ outlineId, status, problem }) => [outlineId, status, problem],
    );
  const example = episode('e1', 'worked_example');
  const separate = episode('e2', 'check_understanding');

  it('is a defect of its own when a separate episode repeats the check', () => {
    expect(recordsOf([example, separate], [inside('e1'), inside('e2')])).toEqual([
      ['e1', 'stopped', undefined],
      ['e2', 'not_held', 'duplicate'],
    ]);
    // An episode that asks something else repeats nothing.
    const other = {
      ...played(EXAMPLE_STEPS, { 'ex-ask': [pause] }),
      outlineId: 'e2',
    };
    expect(recordsOf([example, separate], [inside('e1'), other])).toEqual([
      ['e1', 'stopped', undefined],
    ]);
  });

  it('is not the check’s own when only a separate episode holds it', () => {
    const silent = { ...played(PROGRAM.steps, {}), outlineId: 'e1' };
    // Both are named: the host to be written again, and the episode that took its place.
    expect(recordsOf([example, separate], [silent, inside('e2')])).toEqual([
      ['e1', 'not_held', 'wrong_host'],
      ['e2', 'not_held', 'duplicate'],
    ]);
    // With no worked example for it, no episode is named: writing one again would not help.
    for (const scenes of [[inside('e2')], []])
      expect(recordsOf([separate], scenes)).toEqual([[null, 'not_held', 'wrong_host']]);
  });

  it('is left out only while its host is still to be written', () => {
    expect(recordsOf([example], [], new Set(['e1']))).toEqual([]);
    expect(recordsOf([example], [])).toEqual([['e1', 'not_held', 'missing_pause']]);
  });
});

describe('a check that prints words and values only', () => {
  const words: EmbeddedHold = {
    unitId: 'u1',
    taskId: 'u1-check-1',
    text: 'تحقق من فهمك\n2) اكتب معادلة المستقيم الذي ميله 4 ومقطعه 6.',
  };
  const unit = `مثال 2\nكتابة معادلة المستقيم\nنعوض بالميل والمقطع.\n${words.text}`;
  const ask = (text: string) => step('ask', text, [write('q', text)]);
  const solve = step('solve', 'نكتب المعادلة.', [equation('s', 'y = 4x + 6')]);
  const held = (text: string) => judged(played([ask(text), solve], { ask: [pause] }), words, unit);

  it('is held by the same rules', () => {
    expect(held('اكتب معادلة المستقيم الذي ميله 4 ومقطعه 6.')).toEqual(['stopped', undefined]);
    // The two values changed places: another line.
    expect(held('اكتب معادلة المستقيم الذي ميله 6 ومقطعه 4.')).toEqual(['not_held', 'wrong_task']);
    expect(held('اكتب معادلة المستقيم.')).toEqual(['not_held', 'missing_pause']);
  });
});

describe('the answers the board may grade a learner on', () => {
  const item = {
    contentUnitId: 'u1',
    label: '2',
    element: 'try_it' as const,
    number: 2,
    letter: null,
    display: '2',
    answer: { type: 'number' as const, value: 65 },
  };
  const guard = {
    planOf: (id: string) =>
      id === 'e1' ? { role: 'solution' as const, items: [item], beforeTry: [item] } : undefined,
  };
  const itemsWith = (status: 'approved' | 'settled') => {
    const only = approvedAnswersOnly(guard, [{ contentUnitId: 'u1', label: '2', status }]);
    const units = [{ id: 'u1', text: SLOPE, subtype: 'CHECK_UNDERSTANDING' }];
    return nativeQuestionScope(outline, only as never, units, 'MATH').items;
  };

  it('are the approved ones, as the native decision reads them', () => {
    expect(itemsWith('approved').length).toBeGreaterThan(0);
    expect(itemsWith('settled')).toEqual([]);
    const empty = approvedAnswersOnly(guard, []);
    expect(empty).toBeDefined();
    expect(empty!.planOf('none')).toBeUndefined();
    expect(approvedAnswersOnly(undefined, [])).toBeUndefined();
  });
});

describe('the holds an attempt retained, on a resume', () => {
  const moved = { ...HOLD, figures: [{ id: 'src-4', sha256: '0'.repeat(64) }] };

  it('are the same while the words and the figure are the same', () => {
    expect(compareEmbeddedHolds([HOLD], [structuredClone(HOLD)])).toEqual({
      lost: [],
      changed: [],
      added: [],
    });
    // The status of the guide's answer is no part of what the check is.
    expect(compareEmbeddedHolds([{ ...HOLD, guideAnswer: 'approved' }], [HOLD]).changed).toEqual(
      [],
    );
    expect(compareEmbeddedHolds(undefined, [])).toEqual({
      lost: [],
      changed: [],
      added: [],
    });
  });

  it('are named when they are gone, changed or new', () => {
    expect(compareEmbeddedHolds([HOLD], [])).toEqual({
      lost: [HOLD],
      changed: [],
      added: [],
    });
    expect(compareEmbeddedHolds([HOLD], [moved])).toEqual({
      lost: [],
      changed: [HOLD],
      added: [],
    });
    const reworded = { ...HOLD, text: CHECK.replace('124', '142') };
    expect(compareEmbeddedHolds([HOLD], [reworded]).changed).toEqual([HOLD]);
    const { figures: _figures, ...without } = HOLD;
    expect(compareEmbeddedHolds([HOLD], [without]).changed).toEqual([HOLD]);
    expect(compareEmbeddedHolds([], [HOLD]).added).toEqual([HOLD]);
  });
});

// ── The independent check of round 2 (findings 4 and 5) ─────────────────────────────

/** A check that prints words and values: «slope 4, intercept 6». */
const LINE: EmbeddedHold = {
  unitId: 'u1',
  taskId: 'u1-check-1',
  text: 'تحقق من فهمك\n2) اكتب معادلة المستقيم الذي ميله 4 ومقطعه 6.',
};
const LINE_UNIT = `مثال 2\nكتابة معادلة المستقيم\nنعوض بالميل والمقطع.\n${LINE.text}`;
const answerOf = (label: string, answer: object, status = 'approved') =>
  [{ contentUnitId: 'u1', label, status, answer }] as never;
/** The one record of a scene, with what it says of the solution. */
const recordOf = (
  scene: unknown,
  hold: EmbeddedHold,
  unit: string,
  guide?: Parameters<typeof embeddedHoldRecords>[5],
) => {
  const [record] = embeddedHoldRecords(
    [outline],
    [scene as never],
    [hold],
    unitTextOf(unit),
    undefined,
    guide,
  );
  return record!;
};

describe('everything the learner sees or hears before the stop', () => {
  const ask = step('ask', 'حاولوا في هذا السؤال.', [write('q', 'أوجد قيمة 6x + 17 إذا كان x = 8')]);
  const solve = step('solve', 'نشوف الحل.', [equation('s1', '6(8)+17=65')]);
  const example = step('ex', 'هذا هو المثال.', [equation('t', '4(5)+9=29')]);
  interface Shown {
    program?: string;
    scene?: string;
    titles?: Record<string, string>;
    steps?: Step[];
  }
  const problemOf = ({ program: title = 't', scene, titles = {}, steps }: Shown) => {
    const played_ = played(steps ?? [example, ask, solve], { ask: [pause] });
    return faultIn(
      recordOf(
        {
          ...played_,
          ...(scene ? { title: scene } : {}),
          content: {
            type: 'whiteboard-episode',
            program: {
              ...played_.content.program,
              title,
              steps: played_.content.program.steps.map((one) => ({
                ...one,
                title: titles[one.id] ?? 'خطوة',
              })),
            },
          },
        },
        ALGEBRA,
        ALGEBRA_UNIT,
      ),
    );
  };
  const askingWith = (op: object) => [example, { ...ask, ops: [...ask.ops, op] } as Step, solve];

  it.each<[string, Shown]>([
    ['the title of the board', { program: 'قيمة 6x + 17 عند x = 8 هي 65' }],
    ['the title of the scene', { scene: 'الجواب 65' }],
    ['the title of the asking step', { titles: { ask: 'الجواب 65' } }],
    ['the title of an earlier step', { titles: { ex: 'ناتج التحقق خمسة وستون' } }],
    ['the text of a picture', { steps: askingWith({ ...image('i', 'x.png'), alt: '6(8)+17=65' }) }],
    [
      'the marks of a widget',
      {
        steps: askingWith({
          op: 'widget',
          id: 'w',
          kind: 'k',
          params: { marks: [65] },
        }),
      },
    ],
  ])('gives it away by %s', (_name, shown) => {
    expect(problemOf(shown)).toBe('revealed_early');
  });

  // Nothing says what such a number is of, so nobody can be sure.
  it.each<[string, Shown]>([
    [
      'a number alone on the board before the question',
      {
        steps: [step('pre', 'هذا للسؤال اللي بعد.', [write('w', '65')]), example, ask, solve],
      },
    ],
    [
      'a step drawn in silence beside the stop',
      {
        steps: [example, ask, step('quiet', '', [equation('z', '65')]), solve],
      },
    ],
  ])('is not proved beside %s', (_name, shown) => {
    expect(problemOf(shown)).toBe('unproved');
  });

  it('gives nothing away by naming the topic, the example or the question', () => {
    const examples: Shown[] = [
      { program: 'قيمة عبارة جبرية', scene: 'المثال 2' },
      {
        titles: {
          ex: 'نعوض: 4(5) + 9 = 29',
          ask: 'قيمة 6x + 17 عند x = 8',
          solve: 'الحل',
        },
      },
      // The learner is sent the step that solves it, and its name, after the stop.
      { titles: { solve: 'قيمة العبارة هي 65' } },
      {
        steps: askingWith({ ...image('i', 'x.png'), alt: 'عبارة فيها 6 و 17' }),
      },
    ];
    for (const shown of examples) expect(problemOf(shown)).toBeUndefined();
  });

  describe('said in ordinary words', () => {
    const said = (words: string, hold: EmbeddedHold, unit: string, question: string) =>
      faultIn(
        recordOf(
          played(
            [
              step('ask', words, [write('q', question)]),
              step('solve', 'نشوف الحل.', [
                equation('s', hold === LINE ? 'y = 4x + 6' : '6(8)+17=65'),
              ]),
            ],
            { ask: [pause] },
          ),
          hold,
          unit,
        ),
      );
    const line = (words: string) =>
      said(words, LINE, LINE_UNIT, 'اكتب معادلة المستقيم الذي ميله 4 ومقطعه 6.');
    const value = (words: string) =>
      said(words, ALGEBRA, ALGEBRA_UNIT, 'أوجد قيمة 6x + 17 إذا كان x = 8');

    it.each([
      'حطوا أربعة قدام إكس وبعدين زيدوا ستة، وجربوا بأنفسكم.',
      'الأربعة تروح مع إكس والستة لحالها، يلا جربوا.',
      'المعادلة هي واي يساوي أربعة إكس زائد ستة.',
    ])('does not prove the turn once the line is told by «%s»', (words) => {
      expect(line(words)).toBe('unproved');
    });

    it.each([
      'أول خطوة تعطيكم ستة وثمانية يعني ثمانية وأربعين.',
      'حطوا ثمانية مكان إكس وبعدين زيدوا سبعة عشر.',
      'اضربوا الستة بثمانية أول شي.',
      'ثمانية وأربعين زائد سبعة عشر، كم؟',
    ])('does not prove the turn once the value is told by «%s»', (words) => {
      expect(value(words)).toBe('unproved');
    });

    it('is certain of a product said with what it comes to', () => {
      expect(value('جربوا، ستة في ثمانية ثمانية وأربعون.')).toBe('revealed_early');
    });

    // Reading the question aloud is no reveal, nor is what a teacher says around it.
    it.each([
      'مستقيم ميله أربعة ومقطعه ستة، اكتبوا معادلته.',
      'الميل يساوي أربعة والمقطع يساوي ستة. جربوا تكتبون المعادلة.',
      'معكم خمسة وأربعين ثانية، حاولوا فيه.',
    ])('reads the line aloud: «%s»', (words) => {
      expect(line(words)).toBeUndefined();
    });

    it.each([
      'أوجدوا قيمة ستة إكس زائد سبعة عشر إذا كان إكس يساوي ثمانية.',
      'السؤال رقم اثنين: عندكم ستة إكس زائد سبعة عشر، وإكس بثمانية.',
    ])('reads the expression aloud: «%s»', (words) => {
      expect(value(words)).toBeUndefined();
    });

    it('reads hundreds as one number', () => {
      const aloud =
        'إذا كان قياس الزاوية ABC يساوي مئة وأربعة وعشرين، وقياس الزاوية واحد يساوي سبعة وثلاثين، فكم قياس الزاوية ثلاثة؟';
      const at = (words: string) =>
        faultIn(
          recordOf(
            played([...EXAMPLE_STEPS, step('ck-ask', words, [write('w1', TASK), FIGURE]), SOLVE], {
              'ck-ask': [pause],
            }),
            HOLD,
            UNIT,
          ),
        );
      expect(at(aloud)).toBeUndefined();
      expect(at(`${aloud} مئة وأربعة وعشرين ناقص سبعة وثلاثين.`)).toBe('revealed_early');
      expect(at('بتطلع معكم سبعة وثمانين.')).toBe('revealed_early');
    });
  });

  it('is judged against a stop that really waits for the learner', () => {
    const at = (stop: object) =>
      faultIn(recordOf(played([example, ask, solve], { ask: [stop] }), ALGEBRA, ALGEBRA_UNIT));
    expect(at(pause)).toBeUndefined();
    for (const stop of [
      { type: 'pause', id: 'p', purpose: 'thinking' },
      { ...pause, resume: 'whatever', durationMs: 10 },
      { ...pause, purpose: 'transition' },
    ])
      expect(at(stop)).toBe('missing_pause');
  });
});

describe('a solution that works on this check', () => {
  const of = (
    hold: EmbeddedHold,
    unit: string,
    question: string,
    lines: string[],
    guide?: Parameters<typeof embeddedHoldRecords>[5],
    say = 'نشوف الحل.',
  ) => {
    const { status, problem, solution, unproved } = recordOf(
      played(
        [
          step('ask', 'حاولوا.', [write('q', question), FIGURE]),
          step(
            'solve',
            say,
            lines.map((text, index) => write(`s${index}`, text)),
          ),
        ],
        { ask: [pause] },
      ),
      hold,
      unit,
      guide,
    );
    return problem ?? (unproved ? 'unproved' : `${status}, ${solution}`);
  };
  const value = (...lines: string[]) =>
    of(ALGEBRA, ALGEBRA_UNIT, 'أوجد قيمة 6x + 17 إذا كان x = 8', lines);
  const line = (lines: string[], guide?: Parameters<typeof embeddedHoldRecords>[5], say?: string) =>
    of(LINE, LINE_UNIT, 'اكتب معادلة المستقيم الذي ميله 4 ومقطعه 6.', lines, guide, say);
  const SLOPE_ANSWER = answerOf('2', { type: 'text', value: 'y = 4x + 6' });

  it('reaches the value the check’s own words define', () => {
    expect(value('6(8) + 17 = 65')).toBe('stopped, verified');
    expect(value('6 × 8 = 48', '48 + 17 = 65')).toBe('stopped, verified');
    for (const lines of [
      ['6(8) + 17 = 60'],
      ['6 × 8 = 48'],
      ['8 + 1 = 9'],
      ['صفحة 17'],
      ['أوجد قيمة 6x + 17 إذا كان x = 8'],
      ['ننتقل إلى الدرس 6'],
      // The right number under wrong arithmetic is no solution.
      ['6 × 8 = 46', '46 + 17 = 65'],
    ])
      expect(value(...lines)).toBe('solution_missing');
    // The number alone, of a page: nobody can tell.
    expect(value('صفحة 65')).toBe('unproved');
  });

  it('reaches the approved answer when the guide has one', () => {
    expect(line(['y = 4x + 6'], SLOPE_ANSWER)).toBe('stopped, verified');
    expect(line(['y = mx + b', 'y = 4x + 6'], SLOPE_ANSWER)).toBe('stopped, verified');
    // Said aloud, or written with the book's Arabic letters.
    expect(line(['الميل 4'], SLOPE_ANSWER, 'المعادلة واي يساوي أربعة إكس زائد ستة.')).toBe(
      'stopped, verified',
    );
    expect(line(['ص = 4س + 6'], SLOPE_ANSWER)).toBe('stopped, verified');
    for (const lines of [['y = 6x + 4'], ['y = 4x + 6', 'y = 6x + 4'], ['ننتقل إلى الدرس 6']])
      expect(line(lines, SLOPE_ANSWER)).toBe('solution_missing');
    // The rule alone comes to nothing yet.
    expect(line(['y = mx + b'], SLOPE_ANSWER)).toBe('unproved');
    // A mistake shown first and then put right is teaching.
    expect(line(['y = 6x + 4', 'y = 4x + 6'], SLOPE_ANSWER)).toBe('stopped, verified');
  });

  it('is only worked on the check’s givens when no answer is known, and says so', () => {
    expect(line(['y = 4x + 6'])).toBe('stopped, unverified');
    // The limit: with no answer to compare, a wrong line on the same givens looks the same.
    expect(line(['y = 6x + 4'])).toBe('stopped, unverified');
    // An answer that is not approved is no answer.
    expect(
      line(['y = 6x + 4'], answerOf('2', { type: 'text', value: 'y = 4x + 6' }, 'settled')),
    ).toBe('stopped, unverified');
    for (const lines of [['ننتقل إلى الدرس 6'], ['6 + 4 = 11']])
      expect(line(lines)).toBe('solution_missing');
    // Neither works on its givens, and with no answer known neither is certainly wrong.
    for (const lines of [['y = 2x + 3'], ['الميل 4 والمقطع 6']])
      expect(line(lines)).toBe('unproved');
  });

  it('ends with its own turn: the next check of the lesson contradicts nothing', () => {
    const second = step('ask2', 'وهذا الثاني.', [write('q2', 'اكتب معادلة مستقيم آخر.')]);
    const steps = [
      step('ask', 'حاولوا.', [write('q', 'اكتب معادلة المستقيم الذي ميله 4 ومقطعه 6.')]),
      step('solve', 'نشوف الحل.', [write('s', 'y = 4x + 6')]),
      second,
      step('solve2', 'ونشوف حله.', [write('s2', 'y = 2x + 1')]),
    ];
    const at = (stops: Record<string, unknown[]>) =>
      recordOf(played(steps, stops), LINE, LINE_UNIT, SLOPE_ANSWER);
    expect(at({ ask: [pause], ask2: [pause] })).toMatchObject({
      status: 'stopped',
      solution: 'verified',
    });
  });

  it('is graded only when its answer is known', () => {
    const scene = sceneOf(
      outline,
      [outline],
      [{ afterStepId: 'ck-ask', seconds: 45, equationId: 'e2' }],
    ).scene;
    expect(recordOf(scene, HOLD, UNIT, APPROVED)).toMatchObject({
      status: 'graded',
      solution: 'verified',
    });
    // The same board, and nobody can say that 124 - 37 is what the picture asks for.
    expect(recordOf(scene, HOLD, UNIT)).toMatchObject({
      status: 'stopped',
      solution: 'unverified',
    });
    // An approved answer that the board contradicts, whatever its stop asks for.
    const other = answerOf('1', { type: 'number', value: 90, unit: '°' });
    expect(recordOf(scene, HOLD, UNIT, other).status).toBe('not_held');
    const plainStop = played(PROGRAM.steps, { 'ck-ask': [pause] });
    expect(recordOf(plainStop, HOLD, UNIT, other).problem).toBe('solution_missing');
    expect(recordOf(plainStop, HOLD, UNIT, APPROVED).solution).toBe('verified');
  });

  // The five lessons' own checks, on boards I wrote (the gate in round-2/A3): what broke first.
  it('reads the solutions the book’s own checks need', () => {
    const at = (words: string, lines: string[], answer: object | undefined, say?: string) =>
      of(
        { ...HOLD, text: `تحقق من فهمك\n(2 ${words}` },
        words,
        words,
        lines,
        answer && answerOf('2', answer),
        say,
      );
    // The bracket of the number is turned round, as the page prints it.
    const angles =
      'إذا كان m\\angle ABC = 131^\\circ، m\\angle 1 = 23^\\circ، فأوجد m\\angle 3. برّر خطوات حلّك.';
    expect(at(angles, ['131 - 23 = 108'], undefined)).toBe('stopped, unverified');
    expect(at(angles, ['m\\angle 3 = 108^\\circ'], { type: 'number', value: 108 })).toBe(
      'stopped, verified',
    );
    // The same line in another order, a fraction, and a run-on calculation.
    const line = 'اكتب معادلة المستقيم الذي ميله \\frac{1}{2} ومقطعه 8.';
    const half = { type: 'text', value: 'y = \\frac{1}{2}x + 8' };
    expect(at(line, ['y = 8 + 0.5x'], half)).toBe('stopped, verified');
    expect(at(line, ['y = 8x + \\frac{1}{2}'], half)).toBe('solution_missing');
    expect(value('6 × 8 = 48 + 17 = 65')).toBe('stopped, verified');
    // An order of names, and a sentence that gives an answer in words.
    const order = 'اكتب زوايا \\triangle ABC مرتبةً من الأصغر إلى الأكبر.';
    expect(at(order, ['\\angle C, \\angle A, \\angle B'], undefined)).toBe('stopped, unverified');
    const pair = 'صنّف الزاويتين \\angle 1 و \\angle 5.';
    const kind = { type: 'text', value: 'متبادلتان داخليًا' };
    expect(at(pair, ['\\angle 1 و \\angle 5 زاويتان متبادلتان داخليًا'], kind)).toBe(
      'stopped, verified',
    );
    // Said in other words, nobody can tell; said to be not so, it is not the answer.
    expect(at(pair, ['\\angle 1 و \\angle 5 على جهتين مختلفتين من القاطع'], kind)).toBe(
      'stopped, unverified',
    );
    expect(at(pair, ['\\angle 1 و \\angle 5 ليستا متبادلتان داخليًا'], kind)).toBe(
      'solution_missing',
    );
  });

  describe('reads a formula whole, whatever signs it has', () => {
    const at = (words: string, lines: string[], answer?: object) =>
      of(
        { ...ALGEBRA, text: `تحقق من فهمك\n2) ${words}` },
        words,
        words,
        lines,
        answer && answerOf('2', answer),
      );
    const POINT = 'اكتب بصيغة الميل ونقطة معادلة المستقيم الذي ميله 4، ويمر بالنقطة (-3, -6).';
    const DISTANCE = 'أوجد المسافة بين النقطتين (1, 2)، (4, 6).';
    const FIVE = { type: 'number', value: 5 };

    it.each<[string, string, string[], object?]>([
      ['a subscript', POINT, ['m = 4', 'x_1 = -3', 'y_1 = -6', 'y + 6 = 4(x + 3)']],
      ['two subscripts in one line', POINT, ['m_1 = m_2 = 4', 'y + 6 = 4(x + 3)']],
      ['a subscript in braces', POINT, ['x_{1} = -3', 'y - (-6) = 4(x - (-3))']],
      ['a root', DISTANCE, ['\\sqrt{25} = 5', 'd = \\sqrt{(4 - 1)^2 + (6 - 2)^2} = 5'], FIVE],
      ['a chain of roots', DISTANCE, ['d = \\sqrt{(4-1)^2+(6-2)^2} = \\sqrt{25} = 5'], FIVE],
      ['the sign of a root', DISTANCE, ['d = √((4-1)² + (6-2)²) = √25 = 5'], FIVE],
      [
        'an absolute value',
        'أوجد طول القطعة التي طرفاها عند 1 و 4 على خط الأعداد.',
        ['AB = |4 - 1| = |3| = 3'],
        { type: 'number', value: 3 },
      ],
      [
        'pi',
        'أوجد محيط دائرة نصف قطرها 5.',
        ['C = 2\\pi r', 'C = 2\\pi(5) = 10\\pi'],
        { type: 'text', value: '10\\pi' },
      ],
    ])('%s', (_name, words, lines, answer) => {
      if (answer) expect(at(words, lines, answer)).toBe('stopped, verified');
      expect(at(words, lines)).toBe('stopped, unverified');
    });

    it('and still finds the calculation that does not come out', () => {
      expect(at(DISTANCE, ['d = \\sqrt{(4-1)^2+(6-2)^2} = \\sqrt{25} = 6'], FIVE)).toBe(
        'solution_missing',
      );
      expect(at(POINT, ['x_1 = -3', '4 × 3 = 15', 'y + 6 = 4(x + 3)'])).toBe('solution_missing');
    });

    it.each([
      '8 سم = 5 سم + 3 سم',
      '5 سم - 3 = 2 سم',
      '16 = 2(ل + ع)',
      '10 = 2 ن',
      '2\\frac{1}{2} = 2.5',
      '2 1/2 = 2.5',
      '0.5 = 50%',
      '3:4 = 6:8',
      '1,000 = 10 × 100',
      '19 ÷ 5 = 3 والباقي 4',
      '2 ÷ 3 = 0.66',
      '\\sqrt[3]{8} = 2',
      '6 = 3!',
      '5^2 = 25',
      '5² = 25',
      'x = \\pm 5',
      '6 × 8 &= 48 \\\\ 48 + 17 &= 65',
    ])('and takes «%s» for no mistake', (line) => {
      expect(value(line, '6(8) + 17 = 65')).toBe('stopped, verified');
    });

    it.each(['5^2 = 10', '\\sqrt{25} = 6', '2\\frac{1}{2} = 3', '6 × 8 = 46 (بالضرب)'])(
      'and takes «%s» for one',
      (line) => {
        expect(value(line, '6(8) + 17 = 65')).toBe('solution_missing');
      },
    );

    it('and compares the amounts as they are written', () => {
      const area = 'أوجد مساحة مثلث قاعدته 5 وارتفاعه 7.';
      const half = { type: 'number', value: 17.5 };
      expect(at(area, ['A = (5 × 7) ÷ 2 = 17.5'], half)).toBe('stopped, verified');
      expect(at(area, ['A = 35/2'], half)).toBe('stopped, verified');
      expect(at(area, ['A = (5)(7) = 18'], half)).toBe('solution_missing');
      expect(at(area, ['35/2', 'A = 18'], half)).toBe('solution_missing');
      expect(at(area, ['A = 17.5', 'A = 18'], half)).toBe('solution_missing');
      // A value the check gives is not what it asks for: another one is another question.
      expect(value('6(8) + 17 = 65', 'ولو كانت x = 5؟')).toBe('stopped, verified');
    });

    it('gives nothing away by the names of a formula said before the stop', () => {
      const scene = (ink: string) =>
        judged(
          played(
            [
              step('ex', 'نتذكر الصيغة.', [write('f', ink)]),
              step('ask', 'حاولوا.', [write('q', POINT)]),
              step('solve', 'نشوف الحل.', [write('s', 'x_1 = -3'), write('t', 'y + 6 = 4(x + 3)')]),
            ],
            { ask: [pause] },
          ),
          { ...ALGEBRA, text: `تحقق من فهمك\n2) ${POINT}` },
          POINT,
        );
      expect(scene('y - y_1 = m(x - x_1)')).toEqual(['stopped', undefined]);
      expect(scene('y + 6 = 4(x + 3)')).toEqual(['unproved', undefined]);
    });
  });

  it('reaches an approved point, an inequality or two values', () => {
    const at = (words: string, value: string, ...lines: string[]) =>
      of(
        { ...ALGEBRA, text: `تحقق من فهمك\n2) ${words}` },
        words,
        words,
        lines,
        answerOf('2', { type: 'text', value }),
      );
    const middle = 'أوجد نقطة منتصف القطعة التي طرفاها (1, 2)، (5, 6).';
    expect(at(middle, '(3, 4)', 'M = ((1+5)/2, (2+6)/2) = (3, 4)')).toBe('stopped, verified');
    expect(at(middle, '(3, 4)', 'نقطة المنتصف هي (3, 4)')).toBe('stopped, verified');
    expect(at(middle, '(3, 4)', 'M = ((1+5)/2, (2+6)/2) = (4, 3)')).toBe('unproved');
    const range = 'حل المتباينة 2x + 3 > 13.';
    expect(at(range, 'x > 5', '2x > 10', 'x > 5')).toBe('stopped, verified');
    expect(at(range, 'x > 5', '2x > 10', 'x < 5')).toBe('solution_missing');
    const pair = 'حل النظام x + y = 7، x - y = 1.';
    expect(at(pair, 'x = 4، y = 3', '2x = 8', 'x = 4', 'y = 3')).toBe('stopped, verified');
    expect(at(pair, 'x = 4، y = 3', '2x = 8', 'x = 4')).toBe('unproved');
  });

  it('does not take a mistake that is shown as one for the solution', () => {
    expect(value('خطأ شائع: 6 × 8 + 17 = 150', '6(8) + 17 = 65')).toBe('stopped, verified');
    expect(value('6 × 8 + 17 = 150', '6(8) + 17 = 65')).toBe('solution_missing');
  });

  it('proves with the names of the check when it gives no number', () => {
    const proof: EmbeddedHold = {
      unitId: 'u1',
      taskId: 'u1-check-1',
      text: 'تحقق من فهمك\n3) إذا كان AB \\cong CD فأثبت أن AC \\cong BD.',
    };
    const at = (...lines: string[]) =>
      of(proof, proof.text, 'إذا كان AB \\cong CD فأثبت أن AC \\cong BD.', lines);
    expect(at('AB + BC = BC + CD')).toBe('stopped, unverified');
    // The statement itself is what had to be proved.
    expect(at('AC \\cong BD')).toBe('unproved');
    expect(at('ننتقل إلى الدرس 6')).toBe('solution_missing');
  });
});

// The Writer is told to wrap inline maths in \( and \) inside prose, and the board keeps the
// marks in the saved text. They are how the maths is drawn, never what it says.
describe('maths written between its marks', () => {
  /** Every formula of a text between one pair of marks: runs of notation in Arabic prose. */
  const wrapped = (text: string, [open, close]: readonly [string, string]) =>
    text.replace(
      /(?:\\[A-Za-z]+|[A-Za-z\d])(?:[^\u0600-\u06FF،؟\n]*[^\u0600-\u06FF،؟\s.,])?/gu,
      (formula) => `${open}${formula}${close}`,
    );
  const MARKS = [
    ['\\(', '\\)'],
    ['\\[', '\\]'],
    ['$', '$'],
    ['$$', '$$'],
  ] as const;
  const EXPRESSION = 'أوجد قيمة 6x + 17 إذا كان x = 8';
  /** The board breaks a long line between two words of the prose, never inside a formula. */
  const broken = (text: string) =>
    text.replace(' إذا كان ', ' إذا\nكان ').replace(' فأوجد ', '\nفأوجد ');
  const algebra = (question: string, solution = '6(8) + 17 = 65', say = 'حاولوا.') =>
    judged(
      played(
        [
          step('ask', say, [write('q', question)]),
          step('solve', 'نشوف الحل.', [write('s', solution)]),
        ],
        { ask: [pause] },
      ),
      ALGEBRA,
      ALGEBRA_UNIT,
    );
  const geometry = (question: string) =>
    judged(
      played(
        [...EXAMPLE_STEPS, step('ck-ask', 'حاولوا.', [write('w1', question), FIGURE]), SOLVE],
        { 'ck-ask': [pause] },
      ),
    );

  it('wraps what the test says it wraps', () => {
    expect(wrapped(EXPRESSION, MARKS[0])).toBe('أوجد قيمة \\(6x + 17\\) إذا كان \\(x = 8\\)');
    expect(wrapped(TASK, MARKS[0])).toBe(
      'إذا كان \\(m\\angle ABC = 124^\\circ, m\\angle 1 = 37^\\circ\\) فأوجد \\(m\\angle 3\\)',
    );
  });

  it.each(MARKS)('is the same question between %s and %s', (...marks) => {
    for (const shape of [(text: string) => text, broken]) {
      expect(algebra(shape(wrapped(EXPRESSION, marks)))).toEqual(['stopped', undefined]);
      expect(geometry(shape(wrapped(TASK, marks)))).toEqual(['stopped', undefined]);
    }
    // Under its title and number, the solution between marks too.
    expect(
      algebra(
        `تحقق من فهمك\n2) ${wrapped(EXPRESSION, marks)}.`,
        `الحل ${wrapped('6(8) + 17 = 65', marks)}`,
      ),
    ).toEqual(['stopped', undefined]);
  });

  it.each(MARKS)('hides no other task and no early answer between %s and %s', (...marks) => {
    for (const other of ['أوجد قيمة 6x + 18 إذا كان x = 8', 'أوجد قيمة 17x + 6 إذا كان x = 8'])
      expect(algebra(wrapped(other, marks))).toEqual(['not_held', 'wrong_task']);
    expect(geometry(wrapped(TASK.replace('أوجد m\\angle 3', 'أوجد m\\angle 4'), marks))).toEqual([
      'unproved',
      undefined,
    ]);
    const early = [
      step('ask', 'حاولوا.', [write('q', wrapped(EXPRESSION, marks))]),
      step('told', 'شوفوا.', [write('t', `نجد أن ${wrapped('6(8) + 17', marks)}`)]),
      step('solve', 'نشوف الحل.', [write('s', '6(8) + 17 = 65')]),
    ];
    expect(judged(played(early, { told: [pause] }), ALGEBRA, ALGEBRA_UNIT)).toEqual([
      'unproved',
      undefined,
    ]);
  });

  it.each(MARKS)('puts the question in pieces between %s and %s too', (open, close) => {
    const pieces = (...parts: string[]) =>
      judged(
        played(
          [
            ...EXAMPLE_STEPS,
            step('ck-ask', 'حاولوا.', [
              ...parts.map((part, index) => write(`p${index}`, `${open}${part}${close}`)),
              FIGURE,
            ]),
            SOLVE,
          ],
          { 'ck-ask': [pause] },
        ),
      );
    const [whole, part] = ['m\\angle ABC = 124^\\circ', 'm\\angle 1 = 37^\\circ'];
    expect(pieces(whole, part, 'm\\angle 3 = ?')).toEqual(['stopped', undefined]);
    expect(pieces(whole, 'm\\angle 3 = ?')).toEqual(['unproved', undefined]);
  });

  it('is taken off the printed check and the stop’s own prompt too', () => {
    const marks = MARKS[0];
    const book = {
      ...ALGEBRA,
      text: `تحقق من فهمك\n2) ${wrapped(EXPRESSION, marks)}`,
    };
    const unit = ALGEBRA_UNIT.replace(ALGEBRA.text, book.text);
    const stop = activity(`احسب ${wrapped('6 × 8 + 17', marks)}`, numeric('65'));
    const steps = [
      step('ask', 'حاولوا.', [write('q', EXPRESSION)]),
      step('solve', 'نشوف الحل.', [equation('s', '6(8)+17=65')]),
    ];
    expect(judged(played(steps, { ask: [stop] }), book, unit)).toEqual(['graded', undefined]);
  });

  it('reads a price in dollars as a price', () => {
    const priced = 'ثمن الكتاب $5 وثمن الدفتر $7. كم ثمن 3 كتب ودفترين؟';
    const shop: EmbeddedHold = {
      ...ALGEBRA,
      text: `تحقق من فهمك\n2) ${priced}`,
    };
    const at = (question: string) =>
      judged(
        played(
          [
            step('ask', 'حاولوا.', [write('q', question)]),
            step('solve', 'نشوف الحل.', [equation('s', '3(5) + 2(7) = 29')]),
          ],
          { ask: [pause] },
        ),
        shop,
        shop.text,
      );
    expect(at(priced)).toEqual(['stopped', undefined]);
    expect(at(priced.replace('3 كتب', '\\(3\\) كتب'))).toEqual(['stopped', undefined]);
    // Neither a price nor its currency is lost with the marks.
    expect(at(priced.replace('$5', '5'))).toEqual(['unproved', undefined]);
    expect(at(priced.replace('$7', '$8'))).toEqual(['not_held', 'wrong_task']);
  });
});

// ── The second independent check (N2 to N6): block only what is certain ─────────────────

describe('what blocks a board, and what does not', () => {
  interface Told {
    /** Written with the question, above it or under it. */
    above?: string[];
    below?: (string | object)[];
    say?: string;
    title?: string;
    program?: string;
    /** The step before the question. */
    before?: Step;
    solve?: (string | object)[];
    solveSay?: string;
    after?: Step[];
  }
  const inks = (prefix: string, ops: readonly (string | object)[]) =>
    ops.map((op, index) => (typeof op === 'string' ? write(`${prefix}${index}`, op) : op));
  /** One check on one board: its status and problem, or how its solution stands. */
  const board =
    (task: string, solution: string[], answer?: object, example = 'مثال 1\nمثال محلول.') =>
    ({
      above = [],
      below = [],
      say = 'جربوا بأنفسكم.',
      title,
      program: name = 'لوح',
      before,
      solve = solution,
      solveSay = 'نشوف الحل.',
      after = [],
    }: Told = {}) => {
      const hold = { ...HOLD, text: `تحقق من فهمك\n1) ${task}` };
      const asking = step('ask', say, [
        ...inks('a', above),
        write('q', `1) ${task}`),
        ...inks('b', below),
        FIGURE,
      ]);
      const steps = [
        ...(before ? [before] : []),
        title ? { ...asking, title } : asking,
        step('solve', solveSay, inks('s', solve)),
        ...after,
      ];
      const scene = played(steps as Step[], { ask: [pause] });
      const {
        status,
        problem,
        solution: found,
        unproved,
      } = recordOf(
        {
          ...scene,
          content: {
            ...scene.content,
            program: { ...scene.content.program, title: name },
          },
        },
        hold,
        `${example}\n${hold.text}`,
        answer && answerOf('1', answer),
      );
      return problem ?? (unproved ? 'unproved' : `${status}, ${found}`);
    };
  const number = (value: number, unit?: string) => ({
    type: 'number',
    value,
    ...(unit ? { unit } : {}),
  });
  const words = (value: string) => ({ type: 'text', value });
  const HELD = 'stopped, verified';
  const VALUE = board('أوجد قيمة 6x + 17 إذا كان x = 8.', ['6(8) + 17', '= 48 + 17', '= 65']);
  const LINE_ = board(
    'اكتب معادلة المستقيم الذي ميله 4 ومقطعه 6.',
    ['y = mx + b', 'y = 4x + 6'],
    words('y = 4x + 6'),
  );
  const ANGLES = board(
    'إذا كان m\\angle ABC = 131^\\circ، m\\angle 1 = 23^\\circ، فأوجد m\\angle 3.',
    ['m\\angle 1 + m\\angle 3 = m\\angle ABC', 'm\\angle 3 = 131 - 23 = 108'],
    number(108, '°'),
  );
  const SLOPE_ = board(
    'أوجد ميل المستقيم المار بالنقطتين (1, 2)، (3, 8).',
    ['m = \\frac{8-2}{3-1}', '= \\frac{6}{2}', '= 3'],
    number(3),
  );
  const RIGHT = board(
    'ما نوع الزاوية التي قياسها 90^\\circ؟',
    ['الزاوية قائمة'],
    words('قائمة'),
    'مثال 1\nما نوع الزاوية التي قياسها 120^\\circ؟\nمنفرجة',
  );
  const MEAN = board(
    'أوجد المتوسط الحسابي للقيم 2، 4، 6، 8.',
    ['\\frac{2+4+6+8}{4}', '= \\frac{20}{4}', '= 5'],
    number(5),
    'مثال 1\nأوجد المتوسط الحسابي للقيم 1، 3، 5.\n3',
  );
  const MORE = board('حل المتباينة x + 3 > 7.', ['x > 7 - 3', 'x > 4'], words('x > 4'));
  const AREA = board(
    'أوجد مساحة مستطيل طوله 5 سم وعرضه 3 سم.',
    ['A = 5 × 3', '= 15'],
    number(15, 'سم²'),
  );

  describe('beside the question', () => {
    it.each([
      'دوركم',
      'جرّب بنفسك',
      'فكّر',
      'الحل:',
      'خطوات الحل:',
      'الإجابة: ______',
      'المبرر:',
      'معكم دقيقتان',
      '⏱ 2 دقيقة',
      'تحقق من فهمك 1',
      'تحقق 1',
      'المعطيات والمطلوب',
      'أوجد الحل',
    ])('«%s» changes nothing', (frame) => {
      for (const told of [{ above: [frame] }, { below: [frame] }]) {
        expect(VALUE(told)).toBe(HELD);
        expect(LINE_(told)).toBe(HELD);
        expect(ANGLES(told)).toBe(HELD);
      }
    });

    it('nor does a part of it said again', () => {
      for (const again of ['m\\angle 3 = ؟', 'المطلوب: m\\angle 3', 'm\\angle ABC = 131^\\circ'])
        expect(ANGLES({ below: [again] })).toBe(HELD);
      for (const again of ['الميل = 4، المقطع = 6', 'المطلوب: المعادلة', 'y = ؟', 'y = ____'])
        expect(LINE_({ below: [again] })).toBe(HELD);
      expect(MEAN({ below: ['2، 4، 6، 8، ؟'] })).toBe(HELD);
      expect(MEAN({ below: ['المتوسط = ؟'] })).toBe(HELD);
    });

    it('another given, another request or a value used otherwise proves nothing', () => {
      for (const other of ['m\\angle 2 = 40^\\circ', 'أوجد m\\angle 2', 'المطلوب: m\\angle 1'])
        expect(ANGLES({ below: [other] })).toBe('unproved');
      for (const other of [
        'الميل = 6، المقطع = 4',
        'الميل 5',
        'أوجد المقطع السيني',
        'المستقيم يوازي المحور',
        'بدون استعمال القاعدة',
      ])
        expect(LINE_({ below: [other] })).toBe('unproved');
      expect(VALUE({ below: ['x = 9'] })).not.toBe(HELD);
    });

    it('and the answer or a step of it there is a reveal', () => {
      expect(RIGHT({ below: ['قائمة'] })).not.toBe(HELD);
      for (const step_ of ['131 - 23', 'm\\angle 1 + m\\angle 3 = m\\angle ABC', '108°'])
        expect(ANGLES({ below: [step_] })).not.toBe(HELD);
      expect(VALUE({ below: ['6(8)'] })).not.toBe(HELD);
      expect(VALUE({ below: ['65'] })).not.toBe(HELD);
    });
  });

  describe('said while the question is set', () => {
    it.each([
      'أوجدوا قيمة ستة إكس زائد سبعة عشر لما إكس ثمانية، وحطوا إجابتكم في الدفتر.',
      'نبدا من المعطيات المكتوبة قدامكم، وخذوا وقتكم.',
      'نزيد الصعوبة شوي: إكس صارت ثمانية.',
      'نضيف سؤال ثاني، وبعده بدلوا الدفاتر مع زميلكم.',
      'اجمعوا أفكاركم، واقسموا الصفحة نصين.',
      'حاولوا، والجواب نشوفه بعد شوي.',
      'الناتج نبيه عدد صحيح.',
      'السؤال رقم واحد: معكم ثلاث دقايق.',
    ])('«%s» tells nothing', (say) => {
      expect(VALUE({ say })).toBe(HELD);
    });

    it.each([
      'خذوا ثمانية مكان إكس واحسبوا.',
      'أول شي ثمانية ست مرات، وبعدين الباقي.',
      'نعوض عن المتغير.',
      'عوضوا إكس بثمانية.',
      'زيدوا سبعة عشر في الأخير.',
    ])('«%s» works on it, so nothing is proved', (say) => {
      expect(VALUE({ say })).toBe('unproved');
    });

    it.each(['اضربوا ستة في ثمانية.', 'ستة في ثمانية ثمانية وأربعون.', 'يطلع معكم خمسة وستين.'])(
      '«%s» gives it away',
      (say) => {
        expect(VALUE({ say })).toBe('revealed_early');
      },
    );

    it('tells the names of the check from what is done with them', () => {
      for (const say of [
        'الكبيرة مئة وواحد وثلاثين والأولى ثلاثة وعشرين. كم الزاوية ثلاثة؟',
        'انتبهوا: المطلوب الزاوية ثلاثة، مو الزاوية واحد.',
        'توقعوا: الزاوية ثلاثة أكبر من تسعين أو أصغر؟',
        'نضيف زاوية ثالثة الحين.',
      ])
        expect(ANGLES({ say })).toBe(HELD);
      for (const say of [
        'يعني الفرق بين مئة وواحد وثلاثين وثلاثة وعشرين.',
        'مئة وواحد وثلاثين إلا ثلاثة وعشرين.',
        'شيلوا الزاوية واحد من الكبيرة.',
        'الكبيرة تساوي مجموع الزاوية واحد والزاوية ثلاثة.',
        'الزاوية ثلاثة هي اللي تبقى من مئة وواحد وثلاثين بعد ثلاثة وعشرين.',
      ])
        expect(ANGLES({ say })).toBe('unproved');
      expect(ANGLES({ say: 'بتطلع معكم مئة وثمانية.' })).toBe('revealed_early');
      expect(MEAN({ say: 'المجموع عشرين.' })).toBe('unproved');
      expect(MEAN({ say: 'عندكم أربع قيم: 2 و4 و6 و8. أوجدوا المتوسط.' })).toBe(HELD);
    });
  });

  describe('an answer in words, or one the check prints as a number', () => {
    it('is told by saying or showing it', () => {
      for (const say of ['تسعين درجة، يعني قائمة.', 'الجواب قائمة.', 'زاوية قائمة. جربوا.'])
        expect(RIGHT({ say })).toBe('revealed_early');
      expect(RIGHT({ title: 'الزاوية القائمة' })).toBe('revealed_early');
      expect(RIGHT({ program: 'الزاوية القائمة' })).toBe('revealed_early');
      expect(
        RIGHT({
          below: [{ op: 'image', id: 'i', src: '/a.png', alt: 'زاوية قائمة' }],
        }),
      ).toBe('revealed_early');
      expect(
        RIGHT({
          before: step('pre', 'قبل السؤال.', [write('p', '90° زاوية قائمة')]),
        }),
      ).toBe('unproved');
      expect(MORE({ program: 'x > 4' })).toBe('revealed_early');
      expect(MORE({ say: 'الجواب إكس أكبر من أربعة.' })).toBe('revealed_early');
      // The value is a coordinate of the question too, and here it is the slope.
      expect(SLOPE_({ program: 'الميل 3' })).toBe('revealed_early');
      expect(MEAN({ title: 'المتوسط 5' })).toBe('revealed_early');
    });

    it('and not by asking for it, or by the same word for something else', () => {
      for (const say of ['حادة أم قائمة أم منفرجة؟', 'هذه قائمة بالأنواع.', 'وش نوعها؟'])
        expect(RIGHT({ say })).toBe(HELD);
      expect(RIGHT({ program: 'أنواع الزوايا' })).toBe(HELD);
      expect(MORE({ say: 'إكس زائد ثلاثة أكبر من سبعة. حلوها.' })).toBe(HELD);
      expect(SLOPE_({ program: 'الميل بين (1, 2) و (3, 8)' })).toBe(HELD);
      // The example comes to the same number, and that is its own.
      const same = board(
        'أوجد ميل المستقيم المار بالنقطتين (1, 2)، (3, 8).',
        ['m = \\frac{8-2}{3-1} = 3'],
        number(3),
        'مثال 1\nأوجد ميل المستقيم المار بالنقطتين (0, 1)، (2, 7).\nm = 3',
      );
      expect(same({ before: step('pre', 'هذا المثال.', [write('p', 'm = 3')]) })).toBe(HELD);
      // A title may name the example, whose own slope is 3.
      expect(same({ program: 'الميل 3' })).toBe(HELD);
    });
  });

  describe('the last thing the board gives to what is asked', () => {
    it('is read off a chain drawn line by line', () => {
      expect(VALUE()).toBe(HELD);
      for (const wrong of [
        ['6(8) + 17', '= 48 + 17', '= 66'],
        ['6(8) + 17', '= 46 + 17', '= 63'],
      ])
        expect(VALUE({ solve: wrong })).toBe('solution_missing');
      expect(VALUE({ solve: ['6(8) + 17', 'بسّط', '= 48 + 17', 'اجمع', '= 65'] })).toBe(HELD);
      expect(SLOPE_({ solve: ['m = \\frac{8-2}{3-1}', '= \\frac{6}{2}', '= 4'] })).toBe(
        'solution_missing',
      );
      expect(AREA({ solve: ['A = 5 × 3', '= 16'] })).toBe('solution_missing');
      expect(MEAN({ solve: ['\\frac{20}{4}', '= 4'] })).toBe('solution_missing');
      expect(ANGLES({ solve: ['m\\angle 3 = 131 - 23', '= 118'] })).toBe('solution_missing');
      expect(ANGLES({ solve: ['m\\angle 3 = 131 - 23', 'm\\angle 3 = 118'] })).toBe(
        'solution_missing',
      );
      // What is not worked out yet is no answer.
      expect(VALUE({ solve: ['6(8) + 17'] })).toBe('unproved');
      // Two roots are two answers, never one that does not come out.
      const roots = board('حل المعادلة x^2 = 9.', ['x = 3', 'x = -3'], words('x = 3، x = -3'));
      expect(roots()).toBe(HELD);
      expect(roots({ solve: ['x = 3'] })).toBe('unproved');
    });

    it('is the answer in any form', () => {
      for (const solve of [
        ['القيمة تساوي 65'],
        ['65'],
        [
          {
            op: 'table',
            id: 't',
            rows: [
              ['x', '6x', '6x + 17'],
              ['8', '48', '65'],
            ],
          },
        ],
        ['نعوض: \\(6(8) + 17 = 65\\) إذن القيمة \\(65\\).'],
      ])
        expect(VALUE({ solve })).toBe(HELD);
      expect(VALUE({ solve: ['6(8) + 17'], solveSay: 'يطلع خمسة وستين.' })).toBe(HELD);
      expect(VALUE({ solve: ['6(8) + 17'], solveSay: 'يطلع ستة وستين.' })).toBe('unproved');
      for (const solve of [['المساحة = 15 سم مربع'], ['A = 5 × 3 = 15 \\text{ cm}^2']])
        expect(AREA({ solve })).toBe(HELD);
      expect(AREA({ solve: ['المساحة = 16 سم مربع'] })).toBe('solution_missing');
      expect(ANGLES({ solve: ['إذن قياس الزاوية 3 هو 108 درجات'] })).toBe(HELD);
      expect(ANGLES({ solve: ['إذن قياس الزاوية 3 هو 118 درجة'] })).toBe('solution_missing');
      expect(MORE({ solve: ['4 < x'] })).toBe(HELD);
      expect(MORE({ solve: ['4 > x'] })).toBe('solution_missing');
    });

    it('stays right when something else follows', () => {
      for (const more of ['وفي المثال: y = 3x + 2', 'عند x = 1: y = 4(1) + 6 = 10'])
        expect(LINE_({ solve: ['y = 4x + 6', more] })).toBe(HELD);
      expect(LINE_({ solve: ['y = 4x + 6', 'إذن الصحيح y = 6x + 4'] })).toBe('solution_missing');
      const next = [
        step('next', 'مثال جديد.', [
          write('n0', 'مثال 2: ميله 4 ومقطعه 1'),
          write('n1', 'y = 4x + 1'),
        ]),
      ];
      expect(LINE_({ after: next })).toBe(HELD);
      // The next example solves nothing of this check.
      expect(LINE_({ solve: ['ننتقل'], after: next })).toBe('unproved');
      const same = board('حل المعادلة 2x + 3 = 11.', ['2x = 8', 'x = 4'], words('x = 4'));
      expect(same({ solve: ['x = 4', 'لو جربنا x = 5: 2(5) + 3 = 13، ما تتحقق'] })).toBe(HELD);
      expect(same({ solve: ['x = 4', 'x = 5'] })).toBe('solution_missing');
    });

    it('the constant of a theorem in the example gives nothing away', () => {
      const pair = board(
        'إذا كانت \\angle 1 و \\angle 2 متكاملتين وكان m\\angle 1 = 40^\\circ، فأوجد m\\angle 2.',
        ['40 + m\\angle 2 = 180', 'm\\angle 2 = 140'],
        number(140, '°'),
      );
      const example = step('ex', 'المجموع مئة وثمانين.', [
        write('p', 'm\\angle 3 + m\\angle 4 = 180'),
      ]);
      expect(pair({ before: example })).toBe(HELD);
      expect(pair({ say: 'المجموع لازم يكون مئة وثمانين والأولى أربعين.' })).toBe('unproved');
    });
  });
});

describe('a check with an episode of its own', () => {
  const PERCENT = '3) سعر معطف 240 ريالًا، وعليه خصم نسبته 15%. أوجد السعر بعد الخصم.';
  const PARTS =
    '2A) اكتب معادلة المستقيم الذي ميله 7 ومقطعه 4.\n2B) اكتب معادلة المستقيم الذي ميله 9 ومقطعه 6.';
  const own = (task: string, rest: Partial<EmbeddedHold> = {}): EmbeddedHold => ({
    unitId: 'u1',
    taskId: 'u1-check-1',
    own: true,
    text: `تحقق من فهمك\n${task}`,
    ...rest,
  });
  type Set = {
    say?: string;
    ink?: string[];
    pics?: string[];
    clear?: true;
    stop?: true | object;
  };
  const wipe = { op: 'erase', id: 'x', all: true };
  /** One episode of a board, each step with what it writes, shows and stops for. */
  const scene = (id: string, sets: Set[]) => {
    const steps = sets.map(({ say = 'نكمل مع بعض.', ink = [], pics = [], clear }, at) =>
      step(`${id}-${at}`, say, [
        ...(clear ? [wipe] : []),
        ...ink.map((text, index) => write(`${id}-${at}-w${index}`, text)),
        ...pics.map((name, index) => image(`${id}-${at}-p${index}`, name)),
      ]),
    );
    const stops = Object.fromEntries(
      sets.flatMap(({ stop }, at) =>
        stop ? [[`${id}-${at}`, [stop === true ? pause : stop]]] : [],
      ),
    );
    return { ...played(steps, stops), outlineId: id };
  };
  const ASKS = episode('ask', 'check_understanding');
  const SOLVES = episode('solve', 'worked_example');
  const approved = (label: string, answer: object) =>
    ({ contentUnitId: 'u1', label, status: 'approved', answer }) as never;
  const PRICE = [approved('3', { type: 'number', value: 204, unit: 'ريال' })];
  const readAll = (hold: EmbeddedHold, episodes: Set[][], guide: never[] = []) =>
    embeddedHoldRecords(
      episodes.length > 1 ? [ASKS, SOLVES] : [ASKS],
      episodes.map((sets, index) => scene(index === 0 ? 'ask' : 'solve', sets)),
      [hold],
      () => hold.text,
      new Set(),
      guide,
    );
  /** «proved», «unproved», or what is certainly wrong with it. */
  const read = (hold: EmbeddedHold, episodes: Set[][], guide: never[] = []) => {
    const [record] = readAll(hold, episodes, guide);
    if (record!.status === 'not_held') return record!.problem;
    return record!.unproved ? 'unproved' : 'proved';
  };
  const percent = (...episodes: Set[][]) => read(own(PERCENT), episodes, PRICE);
  const parts = (...episodes: Set[][]) => read(own(PARTS), episodes);

  const TOLD = PERCENT.slice(3);
  const ask: Set = { say: 'هذا سؤالكم.', ink: [TOLD], stop: true };
  const solve: Set = { ink: ['240 × 0.15 = 36', '240 - 36 = 204'] };

  describe('in the plan', () => {
    const plan = [ASKS, SOLVES];
    it('is asked for by the older rules and handed to the Writer by its own unit', () => {
      expect(embeddedHoldDiagnostics([episode('other', 'concept')], [own(PERCENT)])).toEqual([]);
      for (const outline of plan)
        expect(embeddedCheckUnitsOf(outline, plan, [own(PERCENT)])).toEqual([]);
      // One that an example prints has nobody else to ask for it.
      const embedded = { ...own(PERCENT), own: undefined };
      expect(embeddedHoldDiagnostics([episode('other', 'concept')], [embedded])).toHaveLength(1);
      expect(embeddedCheckUnitsOf(SOLVES, [SOLVES], [embedded])).toHaveLength(1);
    });

    it('is another duty than the same words inside an example, on a resume', () => {
      const now = own(PERCENT);
      expect(compareEmbeddedHolds([now], [now])).toEqual({
        lost: [],
        changed: [],
        added: [],
      });
      const before = { ...now, own: undefined };
      expect(compareEmbeddedHolds([before], [now]).changed).toEqual([before]);
      // An attempt that retained none of these has lost nothing.
      expect(compareEmbeddedHolds([], [now])).toEqual({
        lost: [],
        changed: [],
        added: [now],
      });
    });
  });

  describe('is one turn', () => {
    it('in the episode that asks it, solved there or in the next', () => {
      const record = {
        unitId: 'u1',
        taskId: 'u1-check-1',
        outlineId: 'ask',
        status: 'stopped',
      };
      for (const episodes of [[[ask, solve]], [[ask], [solve]]])
        expect(readAll(own(PERCENT), episodes, PRICE)).toEqual([
          { ...record, solution: 'verified' },
        ]);
      const graded = activity('أوجد السعر بعد الخصم.', numeric('204'));
      expect(percent([{ ...ask, stop: graded }, solve])).not.toBe('wrong_task');
    });

    it('of no episode when the plan has none, and of none yet while one is not written', () => {
      const hold = own(PERCENT);
      const all = (outlines: SceneOutline[], pending: string[] = []) =>
        embeddedHoldRecords(outlines, [], [hold], () => hold.text, new Set(pending));
      expect(all([])).toMatchObject([
        { outlineId: null, status: 'not_held', problem: 'wrong_host' },
      ]);
      expect(all([ASKS])).toMatchObject([{ outlineId: 'ask', problem: 'missing_pause' }]);
      for (const pending of ['ask', 'solve']) expect(all([ASKS, SOLVES], [pending])).toEqual([]);
    });

    it('and what cannot be proved of it is said, never as a problem', () => {
      const words: Set = {
        ink: ['السعر 240 ريالًا، والخصم 15%', 'كم يصير؟'],
        stop: true,
      };
      const [record] = readAll(own(PERCENT), [[words, solve]], PRICE);
      expect(record).toEqual({
        unitId: 'u1',
        taskId: 'u1-check-1',
        outlineId: 'ask',
        status: 'stopped',
        unproved: true,
        evidenceGap: 'wrong_task',
      });
      expect(record).not.toHaveProperty('problem');
      // Inside an example the same: one rule for both kinds.
      const embedded = { ...own(PERCENT), own: undefined };
      const [strict] = embeddedHoldRecords(
        [SOLVES],
        [scene('solve', [words, solve])],
        [embedded],
        () => embedded.text,
        new Set(),
        PRICE,
      );
      expect(strict).toMatchObject({
        status: 'stopped',
        unproved: true,
      });
    });
  });

  describe('is refused for what is certain', () => {
    it('no stop after the question', () => {
      expect(percent([{ ...ask, stop: undefined }, solve])).toBe('missing_pause');
      expect(percent([{ ...ask, stop: undefined }], [solve])).toBe('missing_pause');
      expect(
        percent([{ ink: ['جهزوا دفاتركم'], stop: true }, { ...ask, stop: undefined }, solve]),
      ).toBe('missing_pause');
    });

    it('only its solution, or the solution before the stop', () => {
      expect(percent([{ ...solve, stop: true }, { ink: ['أحسنتم'] }])).toBe('revealed_early');
      expect(percent([{ ink: [TOLD, ...solve.ink!], stop: true }, { ink: ['أحسنتم'] }])).toBe(
        'revealed_early',
      );
      expect(percent([{ ...ask, say: 'السعر بعد الخصم مئتين وأربعة. تأكدوا.' }, solve])).toBe(
        'revealed_early',
      );
      expect(
        percent([{ ...ask, stop: undefined }], [{ ...solve, stop: true }, { ink: ['تمام'] }]),
      ).toBe('revealed_early');
    });

    it('its parts worked out on one line before the stop', () => {
      const points = ['(1, 2)، (3, 8)', '(0, 5)، (2, 11)'];
      const task = points.map((of, at) => `1${'AB'[at]}) أوجد ميل المستقيم المار بالنقطتين ${of}.`);
      const worked = '(8 - 2) / (3 - 1) = 3 و (11 - 5) / (2 - 0) = 3';
      const three = { type: 'number', value: 3 };
      const guide = [approved('1A', three), approved('1B', three)];
      const shown = (ink: string[]): Set[] => [
        { ink: [...task, ...ink] },
        { ink: ['فكروا'], stop: true },
        { ink: [worked] },
      ];
      expect(read(own(task.join('\n')), [shown([worked])], guide)).toBe('revealed_early');
      expect(read(own(task.join('\n')), [shown([])], guide)).toBe('proved');
    });

    it('another question in its place, or one of its values changed', () => {
      const other = 'سعر حقيبة 320 ريالًا، وعليها خصم نسبته 25%. أوجد السعر بعد الخصم.';
      expect(percent([{ ink: [other], stop: true }, { ink: ['320 × 0.25 = 80'] }])).toBe(
        'wrong_task',
      );
      expect(percent([{ ink: [TOLD.replace('15', '35')], stop: true }, solve])).toBe('wrong_task');
    });
  });

  // What a rule in a hurry takes for the answer or a step of the solution.
  it.each<[string, string, Set[], never[]?]>([
    [
      'the way to solve it, in words',
      PERCENT,
      [{ ...ask, say: 'نوجد مقدار الخصم، وبعدين نطرحه من السعر.' }, solve],
      PRICE,
    ],
    [
      'five minutes for an answer of five',
      '5) حل المعادلة 2x + 7 = 17.',
      [
        {
          say: 'معكم خمس دقائق.',
          ink: ['حل المعادلة 2x + 7 = 17'],
          stop: true,
        },
        { ink: ['2x = 10', 'x = 5'] },
      ],
      [approved('5', { type: 'number', value: 5 })],
    ],
    [
      'the choices on the board',
      '5) حل المعادلة 2x + 7 = 17.',
      [{ ink: ['2x + 7 = 17', '12', '5', '24'], stop: true }, { ink: ['2x = 10', 'x = 5'] }],
      [approved('5', { type: 'number', value: 5 })],
    ],
    [
      'an example that comes to the same number',
      '5) حل المعادلة 2x + 7 = 17.',
      [
        { ink: ['2x + 3 = 13', 'x = 5'] },
        { clear: true, ink: ['2x + 7 = 17'], stop: true },
        { ink: ['x = 5'] },
      ],
      [approved('5', { type: 'number', value: 5 })],
    ],
    [
      'a given fraction, said',
      '6) تحتاج كعكة إلى \\frac{3}{4} كوب من السكر. كم كوبًا تحتاج 6 كعكات؟',
      [
        {
          say: 'كل كعكة تحتاج ثلاثة على أربعة كوب، وعندنا ست كعكات.',
          ink: ['\\frac{3}{4} كوب لكل كعكة، 6 كعكات. كم كوبًا؟'],
          stop: true,
        },
        { ink: ['6 × 0.75 = 4.5'] },
      ],
    ],
    [
      'its equations one under the other, spaced as the board likes',
      '6A) 3x + 2y = 12\n6B) x - 4y = 8\n6C) 5x = 15',
      [
        {
          ink: ['مثّل كل معادلة بيانيًّا:', '3x+2y=12', 'x-4y=8', '5x=15'],
          stop: true,
        },
        { ink: ['x = 3'] },
      ],
    ],
    [
      'a reminder with other numbers beside it',
      '1) أوجد ميل المستقيم المار بالنقطتين (1, 3)، (4, 9).',
      [
        {
          ink: ['للتذكير: (9 - 5) / (4 - 2) = 2', 'النقطتان (1, 3)، (4, 9)'],
          stop: true,
        },
        { ink: ['(9 - 3) / (4 - 1) = 2'] },
      ],
    ],
  ])('keeps a sound board: %s', (_name, task, sets, guide) => {
    expect(['proved', 'unproved']).toContain(read(own(task), [sets], guide));
  });

  it('may be asked by the stop itself, whole or in part', () => {
    const [first, second] = PARTS.split('\n') as [string, string];
    const answers: Set = { ink: ['y = 7x + 4', 'y = 9x + 6'] };
    const asks = (ink: string[], prompt: string): Set[] => [
      { ink, stop: activity(prompt, 'y = 9x + 6', { inputType: 'text' }) },
      answers,
    ];
    for (const sets of [asks(['جربوا هذا'], `${first} ${second}`), asks([first], second)])
      expect(['proved', 'unproved']).toContain(parts(sets));
    expect(parts(asks(['جربوا هذا'], 'اكتب معادلة المستقيم الذي ميله 3 ومقطعه 8.'))).toBe(
      'wrong_task',
    );
    expect(parts(asks([first], 'اكتب معادلة المستقيم الذي ميله 3 ومقطعه 8.'))).toBe('wrong_task');
  });

  it('may have an episode for each part, whatever their role', () => {
    const hold = own(PARTS);
    const [first, second] = PARTS.split('\n') as [string, string];
    const plan = [episode('one', 'worked_example'), episode('two', 'worked_example')];
    const scenes = [
      scene('one', [{ ink: [first], stop: true }, { ink: ['y = 7x + 4'] }]),
      scene('two', [{ ink: [second], stop: true }, { ink: ['y = 9x + 6'] }]),
    ];
    const readOf = (outlines: SceneOutline[], pending: string[] = []) =>
      embeddedHoldRecords(outlines, scenes, [hold], () => hold.text, new Set(pending));
    expect(readOf(plan)).toMatchObject([
      { outlineId: 'one', status: 'stopped', solution: 'unverified' },
    ]);
    expect(readOf(plan.slice(0, 1))).toMatchObject([{ problem: 'wrong_task' }]);
    expect(readOf(plan, ['two'])).toEqual([]);
  });

  it('gives nothing away by copying what its page prints after the task', () => {
    const hold = own('4A) تمثل قيم x الاستهلاك، وتمثل قيم y المبلغ.\n(4B 4y + 8x = 24');
    const page = [
      hold.text,
      'A curve has a peak at (0, 4) and a low at (2, -8). It is increasing for x < 0 and x > 2.',
      'x y -6 -8 2 4 5 8 5 9 9 24',
      'تذكّر أن 24 / 8 = 3',
    ].join('\n');
    const judged = (...ink: string[]) => {
      const sets: Set[] = [{ ink, stop: true }, { ink: ['y = (24 - 8x) / 4 = 6 - 2x'] }];
      const [record] = embeddedHoldRecords([ASKS], [scene('ask', sets)], [hold], () => page);
      return record!;
    };
    expect(judged(page).status).toBe('stopped');
    // A label the page turns round is no part of the equation, in other words either.
    expect(judged('x للاستهلاك و y للمبلغ', 'الفرع الثاني (4B 4y + 8x = 24').status).toBe(
      'stopped',
    );
    // What the board adds to it is read as before.
    expect(judged(page, 'y = (24 - 8x) / 4')).toMatchObject({
      problem: 'revealed_early',
    });
  });

  describe('is refused without a right solution', () => {
    const FIVE = [approved('5', { type: 'text', value: 'x = 5' })];
    const words = (value: string) => [approved('7', { type: 'text', value })];
    const EQUATION = '5) حل المعادلة 5x - 4 = 21.';
    const KIND = '7) هل المستقيمان y = 2x + 1 و y = 2x - 5 متوازيان أم متعامدان أم غير ذلك؟';
    const LINE = '7) اكتب معادلة المستقيم الذي ميله 3 ومقطعه 2.';
    const after = (task: string, guide: never[], ...rest: Set[]) =>
      read(own(task), [[{ ink: [task.slice(3)], stop: true }, ...rest]], guide);

    it.each<[string, string, never[], Set, Set]>([
      ['a last line', PERCENT, PRICE, { ink: ['240 × 0.15 = 36', '240 - 36', '= 206'] }, solve],
      ['another operation', PERCENT, PRICE, { ink: ['240 + 15 = 255'] }, solve],
      [
        'a value of the unknown',
        EQUATION,
        FIVE,
        { ink: ['5x = 25', 'x = 6'] },
        { ink: ['5x = 25', 'x = 5'] },
      ],
      ['an equation', LINE, words('y = 3x + 2'), { ink: ['y = 2x + 3'] }, { ink: ['y = 3x + 2'] }],
      [
        'a comparison',
        '7) حل المتباينة 3x - 2 ≤ 10.',
        words('x ≤ 4'),
        { ink: ['3x ≤ 12', 'x ≥ 4'] },
        { ink: ['3x ≤ 12', 'x ≤ 4'] },
      ],
      [
        'the form with other numbers',
        '7) أوجد محيط دائرة نصف قطرها 7 سم بدلالة π.',
        words('14π'),
        { ink: ['C = 2π(7)', '= 7π'] },
        { ink: ['C = 2π(7)', '= 14π'] },
      ],
      [
        'the answer denied',
        KIND,
        words('متوازيان'),
        { ink: ['المستقيمان ليسا متوازيين'] },
        { ink: ['المستقيمان ليسا متعامدين، فهما متوازيان'] },
      ],
      [
        'another choice of the question',
        KIND,
        words('متوازيان'),
        { ink: ['المستقيمان متعامدان'] },
        { ink: ['الميلان متساويان، إذن متوازيان'] },
      ],
    ])('that ends on something else: %s', (_name, task, guide, wrong, right) => {
      expect(after(task, guide, wrong)).toBe('solution_missing');
      expect(['proved', 'unproved']).toContain(after(task, guide, right));
    });

    it('and a given said again is not what it ends on', () => {
      const words: Set = {
        ink: ['معطف سعره 240 ريالًا وعليه خصم 15%، كم يصير السعر؟'],
        stop: true,
      };
      const solving: Set[] = [{ ink: ['السعر 240 ريالًا'] }, { ink: ['0.85 × 240 = 204'] }];
      expect(percent([words], solving)).toBe('unproved');
      expect(percent([words], [{ ink: ['السعر 240 ريالًا', '240 × 0.85'] }])).toBe('unproved');
    });

    it('only for what can be read', () => {
      // The answer in another unit, rounded, said, or beside a form nobody reads.
      const HOURS = '7) تقطع سيارة 150 كيلومترًا بسرعة 60. كم ساعة تحتاج؟';
      const hours = [approved('7', { type: 'number', value: 2.5, unit: 'ساعة' })];
      for (const ink of ['ساعتان ونصف ساعة', '150 ÷ 60 × 60 = 150 دقيقة', '\\\\widehat{t} = 3'])
        expect(after(HOURS, hours, { ink: [ink] })).toBe('unproved');
      expect(['proved', 'unproved']).toContain(
        after(HOURS, hours, {
          say: 'يعني ساعتين ونصف، اثنين فاصلة خمسة.',
          ink: ['150 ÷ 60 = 2.5'],
        }),
      );
      // No answer is approved: nothing says that it is wrong.
      expect(after(EQUATION, [], { ink: ['5x = 25', 'x = 6'] })).not.toBe('solution_missing');
    });

    it.each<[string, Set[]]>([
      ['no step at all', []],
      ['the way to the next part', [{ say: 'ننتقل للدرس التالي.', ink: ['الدرس القادم'] }]],
      [
        'praise',
        [
          {
            say: 'أحسنتم يا أبطال، ننتقل للجزء الثاني.',
            ink: ['الجزء الثاني'],
          },
        ],
      ],
      [
        'a solution announced and never given',
        [{ say: 'والحين نشوف الحل مع بعض.', ink: ['نصل إلى الحل خطوة خطوة.'] }],
      ],
    ])('that nothing follows: %s', (_name, rest) => {
      expect(after(EQUATION, [], ...rest)).toBe('solution_missing');
    });

    it.each<[string, Set[]]>([
      ['a reason in words', [{ say: 'ننتقل للحل.', ink: ['نجمع العدد نفسه على الطرفين ثم نقسم'] }]],
      ['an answer that is only an ordinal', [{ say: 'نشوف الحل.', ink: ['الثاني'] }]],
      ['a picture', [{ say: 'نشوف الحل.', pics: ['src_4_9f3ac27e.png'] }]],
      ['a number said', [{ say: 'الحل خمسة.', ink: ['أحسنتم'] }]],
    ])('but not when something may be it: %s', (_name, rest) => {
      expect(after(EQUATION, [], ...rest)).not.toBe('solution_missing');
    });

    it('unless another board of the unit may hold it', () => {
      const hold = own(EQUATION);
      const scenes = [scene('ask', [{ ink: [EQUATION.slice(3)], stop: true }])];
      const readOf = (role: string) =>
        embeddedHoldRecords(
          [ASKS, episode('later', role, ['u2', 'u1'])],
          scenes,
          [hold],
          () => hold.text,
        )[0];
      expect(readOf('explanation')).toMatchObject({
        status: 'stopped',
        unproved: true,
      });
      expect(readOf('summary')).toMatchObject({ problem: 'solution_missing' });
    });
  });

  describe('with parts', () => {
    const [first, second] = PARTS.split('\n') as [string, string];
    const A: Set[] = [{ ink: [first], stop: true }, { ink: ['y = 7x + 4'] }];
    const B: Set[] = [{ ink: [second], stop: true }, { ink: ['y = 9x + 6'] }];
    const embedded = (sets: Set[]) => {
      const hold = { ...own(PARTS), own: undefined };
      const unit = `مثال 2\nاكتب معادلة المستقيم الذي ميله 3 ومقطعه 5.\ny = 3x + 5\n${hold.text}`;
      const [record] = embeddedHoldRecords([SOLVES], [scene('solve', sets)], [hold], () => unit);
      return record!.status === 'not_held' ? record!.problem : 'proved';
    };

    it('may be asked whole or part by part, wherever it is printed', () => {
      const whole: Set[] = [
        { ink: [first, second], stop: true },
        { ink: ['y = 7x + 4', 'y = 9x + 6'] },
      ];
      for (const sets of [whole, [...A, ...B], [...B, ...A]]) {
        expect(parts(sets)).toBe('proved');
        expect(embedded(sets)).toBe('proved');
      }
      expect(parts(A, B)).toBe('proved');
    });

    it('is refused when nothing asks one of them, or one is solved unasked', () => {
      for (const sets of [A, B]) {
        expect(parts(sets)).toBe('wrong_task');
        expect(embedded(sets)).toBe('wrong_task');
      }
      const shown: Set[] = [...A, { ink: [second, 'y = 9x + 6'] }];
      expect(parts(shown)).toBe('missing_pause');
      expect(embedded(shown)).not.toBe('proved');
      // In front of the learner before their turn on it.
      const early: Set[] = [
        A[0]!,
        { ink: ['y = 7x + 4'] },
        { ink: [second] },
        { ink: ['y = 9x + 6'], stop: true },
        { ink: ['y = 9x + 6'] },
      ];
      expect(embedded(early)).toBe('revealed_early');
      expect(parts(early)).toBe('revealed_early');
    });

    it('may come to the same answer twice', () => {
      const task = '3A) حل المعادلة x + 4 = 9.\n3B) حل المعادلة 3x = 15.';
      const five = { type: 'number', value: 5 };
      const sets: Set[] = [
        { ink: ['3A) حل المعادلة x + 4 = 9.'], stop: true },
        { ink: ['x = 9 - 4', 'x = 5'] },
        { ink: ['3B) حل المعادلة 3x = 15.'], stop: true },
        { ink: ['x = 15 ÷ 3', 'x = 5'] },
      ];
      expect(read(own(task), [sets], [approved('3A', five), approved('3B', five)])).toBe('proved');
    });
  });

  describe('set on a picture', () => {
    const shaOf = (n: number) => `${n}bcdef12`.repeat(8);
    const nameOf = (n: number) => `src_${n}_${n}bcdef12.png`;
    const figures = [1, 2].map((n) => ({ id: `src-${n}`, sha256: shaOf(n) }));
    const two = own('1A) أوجد قيمة x في الشكل الأول.\n1B) أوجد قيمة y في الشكل الثاني.', {
      figures,
    });
    const onOne = own(
      '4) في الشكل المجاور، إذا كان \\triangle ABC \\cong \\triangle DEF، فأوجد قيمة x.',
      {
        figures: [figures[0]!],
      },
    );

    it('needs each of its pictures at a stop, not all of them at one', () => {
      const sets = (last: string[]): Set[] => [
        {
          ink: ['1A) أوجد قيمة x في الشكل الأول.'],
          pics: [nameOf(1)],
          stop: true,
        },
        { ink: ['x = 35'] },
        {
          clear: true,
          ink: ['1B) أوجد قيمة y في الشكل الثاني.'],
          pics: last,
          stop: true,
        },
        { ink: ['y = 60'] },
      ];
      expect(read(two, [sets([nameOf(2)])])).toBe('proved');
      expect(read(two, [sets([])])).toBe('figure_not_shown');
    });

    it('may have a part that needs no picture', () => {
      const task = own('1A) أوجد قيمة x في الشكل المجاور.\n1B) حل المعادلة 3y = 12.', {
        figures: [figures[0]!],
      });
      const sets = (pics: string[]): Set[] => [
        { ink: ['1A) أوجد قيمة x في الشكل المجاور.'], pics, stop: true },
        { ink: ['x = 35'] },
        { clear: true, ink: ['1B) حل المعادلة 3y = 12.'], stop: true },
        { ink: ['y = 12 ÷ 3 = 4'] },
      ];
      expect(read(task, [sets([nameOf(1)])])).toBe('proved');
      expect(read(task, [sets([])])).toBe('figure_not_shown');
    });

    it('may take its values from the picture, but not its triangles', () => {
      const asks = (text: string): Set[] => [
        { ink: [text], pics: [nameOf(1)], stop: true },
        { ink: ['3x - 1 = 20', 'x = 7'] },
      ];
      expect(read(onOne, [asks('أوجد x إذا كان طولا الضلعين 3x - 1 و 20')])).toBe('unproved');
      expect(
        read(onOne, [asks('إذا كان \\triangle KLM \\cong \\triangle PQR، فأوجد قيمة y.')]),
      ).toBe('wrong_task');
    });

    it('does not lose the part whose words the board never says', () => {
      const task = own(
        '1A) زوايا قياساتها أقل من m\\angle 1\n1B) زوايا قياساتها أكبر من m\\angle 8',
        {
          figures: [figures[0]!],
        },
      );
      const asked = (...ink: string[]): Set[] => [
        { ink, pics: [nameOf(1)], stop: true },
        { ink: ['\\angle 4, \\angle 5'] },
      ];
      const one = 'اكتب الزوايا التي قياساتها أقل من m\\angle 1';
      expect(read(task, [asked(one)])).toBe('wrong_task');
      expect(read(task, [asked(one, 'ثم الزوايا التي قياساتها أكبر من m\\angle 8')])).toBe(
        'unproved',
      );
    });
  });

  describe('and one an example prints is judged by the same rule', () => {
    const CARPET = '2) سجادة مستطيلة الشكل طولها 5 م وعرضها 3 م. أوجد محيطها.';
    const EXAMPLE = 'ملعب مستطيل الشكل طوله 50 م وعرضه 30 م. أوجد محيطه.';
    const hold: EmbeddedHold = { ...own(CARPET), own: undefined };
    const unit = `مثال 2\nمحيط ملعب\n${EXAMPLE}\n2(50 + 30) = 160 م\n${hold.text}`;
    const SIXTEEN = [approved('2', { type: 'number', value: 16, unit: 'م' })];
    const worked: Set = { say: 'نجمع ونضرب في اثنين.', ink: ['2(50 + 30) = 160 م'] };
    const right: Set = { say: 'نتأكد من الحل.', ink: ['2(5 + 3) = 16 م'] };
    const inside = (...sets: Set[]) => {
      const [record] = embeddedHoldRecords(
        [SOLVES],
        [scene('solve', sets)],
        [hold],
        () => unit,
        new Set(),
        SIXTEEN,
      );
      return record!.problem ?? (record!.unproved ? 'unproved' : 'proved');
    };
    const asks = (ink: string[], say = 'دوركم.'): Set => ({ say, ink, stop: true });

    it.each<[string, Set]>([
      ['in a sentence', asks(['أوجد محيط سجادة مستطيلة، طولها 5 م وعرضها 3 م.'])],
      ['as a list', asks(['طول السجادة 5 م', 'عرضها 3 م', 'كم محيطها؟'])],
      ['in short', asks(['5 م، 3 م', 'المحيط = ؟'])],
      ['aloud', asks(['5 م، 3 م'], 'سجادة طولها خمسة متر وعرضها ثلاثة، كم محيطها؟')],
    ])('in other words it is a turn nobody could prove, %s', (_name, ask) => {
      expect(inside(worked, ask, right)).toBe('unproved');
      // What is certain keeps it from the learner, however it is asked.
      expect(inside(worked, { ...ask, stop: undefined }, right)).toBe('missing_pause');
      expect(inside(worked, ask)).toBe('solution_missing');
      expect(inside(worked, ask, { ink: ['2(5 + 3) = 15 م'] })).toBe('solution_missing');
      expect(
        inside(worked, { ...ask, stop: undefined }, { ...right, stop: true }, { ink: ['تمام'] }),
      ).toBe('revealed_early');
    });

    it('is certain of its numbers with nothing asked, and of a stop on the example', () => {
      expect(inside(worked, asks(['الطول 5 م، العرض 3 م'], 'دوركم، جربوا.'), right)).toBe(
        'wrong_task',
      );
      expect(inside(worked, asks(['أوجد محيط سجادة طولها 9 م وعرضها 4 م.']), right)).toBe(
        'wrong_task',
      );
      const later: Set = { ink: ['محيط سجادة طولها 5 م وعرضها 3 م؟'] };
      expect(inside(asks([EXAMPLE]), worked, later, right)).toBe('missing_pause');
      // One of its numbers was heard by chance before.
      const five = { ...asks([EXAMPLE]), say: 'معكم خمس دقائق.' };
      expect(inside(five, worked, later, right)).toBe('missing_pause');
      expect(inside(asks([EXAMPLE]), worked)).not.toBe('unproved');
    });

    it('is certain of numbers that changed places, in any words', () => {
      const swapped = asks(['سجادة عرضها 5 م وطولها 3 م، كم محيطها؟']);
      expect(inside(worked, swapped, right)).toBe('wrong_task');
    });

    it('learns nothing from a number the example prints too', () => {
      // The learner stops on the example, whose length is the check's own: nothing asks the check.
      const shared = 'ملعب مستطيل الشكل طوله 5 م وعرضه 30 م. أوجد محيطه.';
      const [record] = embeddedHoldRecords(
        [SOLVES],
        [scene('solve', [asks([shared]), { ink: ['2(5 + 30) = 70 م'] }, right])],
        [hold],
        () => `مثال 2\n${shared}\n2(5 + 30) = 70 م\n${hold.text}`,
        new Set(),
        SIXTEEN,
      );
      expect(record).toMatchObject({ status: 'not_held', problem: 'missing_pause' });
    });

    it('is proved by the printed question, with room to write under it', () => {
      for (const beside of [[], ['الخطوة الأولى: ........'], ['........']])
        expect(inside(worked, asks([CARPET, ...beside]), right)).toBe('proved');
    });

    describe('the size of a shape, said aloud', () => {
      const AREA = '2) سجادة مستطيلة الشكل طولها 5 م وعرضها 3 م. أوجد مساحتها.';
      const area = { ink: ['5 × 3 = 15 م²'] };
      const fifteen = [approved('2', { type: 'number', value: 15 })];
      /** The check whole on the board, `say` before the stop, in either kind. */
      const told = (say: string, isArea: boolean, isOwn: boolean, ...ink: string[]) => {
        const task = isArea ? AREA : CARPET;
        const one: EmbeddedHold = { ...own(task), ...(isOwn ? {} : { own: undefined }) };
        const page = isOwn ? one.text : `مثال 2\n${EXAMPLE}\n2(50 + 30) = 160 م\n${one.text}`;
        const [record] = embeddedHoldRecords(
          [isOwn ? ASKS : SOLVES],
          [scene(isOwn ? 'ask' : 'solve', [asks([task, ...ink], say), isArea ? area : right])],
          [one],
          () => page,
          new Set(),
          isArea ? fifteen : SIXTEEN,
        );
        return record!.problem ?? (record!.unproved ? 'unproved' : 'proved');
      };

      it.each([true, false])('is no calculation (own episode: %s)', (isOwn) => {
        for (const say of [
          'سؤالكم، سجادة خمسة في ثلاثة، أبي محيطها.',
          'عندنا سجادة ثلاثة في خمسة متر.',
          'سجادة خمسة في ثلاثة، كم محيطها؟',
        ])
          expect(told(say, false, isOwn)).toBe('proved');
        // For the area it is half the way there: nobody can be sure what was meant.
        expect(told('سجادة خمسة في ثلاثة، أبي مساحتها.', true, isOwn)).toBe('unproved');
      });

      it.each([true, false])(
        'is one with its result or the word for it (own episode: %s)',
        (isOwn) => {
          for (const say of [
            'خمسة في ثلاثة خمسة عشر.',
            'خمسة في ثلاثة يساوي خمسة عشر.',
            'نضرب خمسة في ثلاثة.',
            'اضربوا خمسة في ثلاثة وشوفوا.',
          ])
            expect(told(say, true, isOwn)).toBe('revealed_early');
          // Written, it is what it always was.
          expect(told('دوركم.', true, isOwn, '5 × 3 = 15')).toBe('revealed_early');
        },
      );
    });

    it('hears the numbers as they are said in the Gulf', () => {
      const told = (say: string) => inside(worked, asks([CARPET], say), right);
      expect(told('المحيط ستطعش متر، تأكدوا.')).toBe('revealed_early');
      expect(told('المحيط ستة عشر متر، تأكدوا.')).toBe('revealed_early');
      expect(told('معكم خمسطعش دقيقة.')).toBe('proved');
    });
  });
});

// ── The review of round 3: disclosed by spacing, another operation, an earlier Scene ────────

describe('what the review of round 3 found', () => {
  const QUESTION = 'أوجد قيمة 6x + 17 إذا كان x = 8';
  const OWN: EmbeddedHold = { ...ALGEBRA, own: true };
  const KINDS = [
    [ALGEBRA, ALGEBRA_UNIT],
    [OWN, SLOPE],
  ] as const;
  const asks = (...ops: unknown[]) => step('ask', 'حاولوا في هذا السؤال.', ops);
  const ask = asks(write('q', QUESTION));
  const solve = step('solve', 'نشوف الحل.', [equation('s1', '6(8)+17=65')]);
  /** The status and the problem of one lesson, for the check of an example and for one apart. */
  const both = (scene: unknown) => KINDS.map(([hold, unit]) => judged(scene, hold, unit));
  const twice = (...record: unknown[]) => [record, record];

  describe('the answer told before the stop', () => {
    const told = (say: string, ...ops: unknown[]) =>
      both(played([ask, step('told', say, ops), solve], { told: [pause] }));

    it('R3-core hears the answer however it is spaced and marked, and no page or time for it', () => {
      for (const say of [
        'الجواب خمسة وستون.',
        'الجواب خمسة و ستون',
        'الناتج خمسة و ستّون بالضبط',
        'الجواب هو ٦٥',
      ])
        expect(told(say), say).toEqual(twice('not_held', 'revealed_early'));
      for (const say of [
        'افتحوا صفحة 65.',
        'عندكم 65 ثانية للتفكير.',
        '65 ثانية للتفكير.',
        'حلوا السؤال رقم 65.',
      ])
        expect(told(say), say).toEqual(twice('stopped', undefined));
    });

    it.each([
      'الجواب خمسةٌ وَ ستّونَ.',
      'الجواب خمسةو ستين.',
      'الجواب خمـسة\u00A0و\u00A0ستـين.',
      'الجواب \u200F65\u200F.',
      'جواب السؤال: 65.',
    ])('in any writing of it: «%s»', (say) => {
      expect(told(say)).toEqual(twice('not_held', 'revealed_early'));
    });

    it.each(['الحل 65.', 'الحل: ٦٥', 'الحل خمسة وستون.', 'الحل هو 65.', 'الحل هو الرقم 65.'])(
      'as the solution, with no other word for it: «%s»',
      (say) => {
        expect(told(say)).toEqual(twice('not_held', 'revealed_early'));
        expect(told('شوفوا.', write('t', say))).toEqual(twice('not_held', 'revealed_early'));
      },
    );

    it.each(['الحل في صفحة 65.', 'الحل بعد 65 ثانية.', 'نبدأ الحل.', 'الحل من خطوتين.'])(
      'and not by speaking of the solution: «%s»',
      (say) => {
        expect(told(say)).toEqual(twice('stopped', undefined));
      },
    );

    it('and never surely by a number of things the solution has', () => {
      const scene = played([ask, step('told', 'الحل 65 سطرًا.'), solve], { told: [pause] });
      expect(judged(scene, OWN, SLOPE)).toEqual(['unproved', undefined]);
    });

    it.each(['حل السؤال: 65.', 'تحقق: 65.'])(
      'and is never sure of a turn after its number said some other way: «%s»',
      (say) => {
        const scene = played([ask, step('told', say), solve], { told: [pause] });
        for (const [hold, unit] of KINDS)
          expect(judged(scene, hold, unit)).not.toEqual(['stopped', undefined]);
      },
    );

    it('on the board too, where a line breaks inside the number', () => {
      expect(told('شوفوا.', write('t', 'الجواب خمسة\nو ستون'))).toEqual(
        twice('not_held', 'revealed_early'),
      );
    });

    it('in what the stop itself asks', () => {
      const stop = activity(`${QUESTION}. الجواب 65`, numeric('65'));
      expect(both(played([ask, solve], { ask: [stop] }))).toEqual(
        twice('not_held', 'revealed_early'),
      );
    });

    it.each(['افتحوا صفحة رقم خمسة و ستين.', 'هذا الدرس 65.', 'معكم خمسة و ستون ثانية.'])(
      'and not by a number that only counts: «%s»',
      (say) => {
        expect(told(say)).toEqual(twice('stopped', undefined));
      },
    );
  });

  describe('another task on the same numbers', () => {
    const asked = (...ops: unknown[]) => both(played([asks(...ops), solve], { ask: [pause] }));

    it('R3-core refuses another operation, sign or calculation, and no sound rewording', () => {
      for (const other of [
        QUESTION.replace('+', '-'),
        QUESTION.replace('= 8', '= -8'),
        'احسب 6 + 17 + 8',
      ])
        expect(asked(write('q', other)), other).toEqual(twice('not_held', 'wrong_task'));
      for (const sound of [
        'أوجد قيمة 17 + 6x إذا كان x = 8',
        'أوجد قيمة 6x + 17 إذا كان x = ثمانية',
        'أوجد قيمة 6س + 17 إذا كانت س = 8',
        'إذا كان x = 8، فكم تساوي 6x + 17؟',
      ])
        for (const [status] of asked(write('q', sound))) expect(status, sound).not.toBe('not_held');
    });

    it('drawn in pieces, or with another letter', () => {
      expect(asked(equation('e', '6x - 17'), write('w', 'أوجد القيمة إذا كان x = 8'))).toEqual(
        twice('not_held', 'wrong_task'),
      );
      expect(asked(write('q', 'أوجد قيمة 6ن - 17 إذا كانت ن = 8'))).toEqual(
        twice('not_held', 'wrong_task'),
      );
      for (const [status] of asked(write('q', 'أوجد قيمة 6ن + 17 إذا كانت ن = 8')))
        expect(status).not.toBe('not_held');
    });

    it('asked by the stop under the right question', () => {
      for (const [prompt, value] of [
        [QUESTION.replace('+', '-'), '31'],
        [QUESTION.replace('= 8', '= -8'), '-31'],
        ['احسب 6 + 17 + 8', '31'],
      ] as const) {
        const scene = played([ask, solve], { ask: [activity(prompt, numeric(value))] });
        expect(both(scene), prompt).toEqual(twice('not_held', 'wrong_task'));
      }
    });

    it('but not by the calculation that answers a check without one', () => {
      const reworded = 'زاوية ABC قياسها 124 درجة وزاوية 1 قياسها 37 درجة. كم قياس زاوية 3؟';
      const scene = played([asks(write('w1', reworded), FIGURE), SOLVE], {
        ask: [activity('احسب 124-37', numeric('87'))],
      });
      expect(judged(scene, HOLD, UNIT, APPROVED)[0]).not.toBe('not_held');
    });

    it('in an equation, whose sign a board may set apart', () => {
      const hold: EmbeddedHold = { ...OWN, text: 'تحقق من فهمك\n2) حل المعادلة 2x = 8' };
      const at = (latex: string) =>
        judged(
          played(
            [
              asks(write('w', 'حل المعادلة'), equation('e', latex)),
              step('solve', 'نشوف الحل.', [equation('s', 'x = 4')]),
            ],
            { ask: [pause] },
          ),
          hold,
          hold.text,
        );
      expect(at('- 2x = 8')).toEqual(['not_held', 'wrong_task']);
      expect(at('2x = 8')[0]).not.toBe('not_held');
    });

    it('in a line of text, whose dash is a sign before mathematics and a bullet before words', () => {
      const at = (task: string, shown: string) => {
        const text = `تحقق من فهمك\n2) ${task}`;
        const steps = [
          asks(write('q', shown)),
          step('solve', 'نشوف الحل.', [equation('s', 'x = 4')]),
        ];
        return judged(played(steps, { ask: [pause] }), { ...OWN, text }, text);
      };
      const task = 'حل المعادلة 2x = 8';
      for (const shown of ['حل المعادلة\n- 2x = 8', 'حل المعادلة\n\\(- 2x = 8\\)'])
        expect(at(task, shown), shown).toEqual(['not_held', 'wrong_task']);
      for (const shown of [`- ${task}`, `• ${task}`, `– ${task}`])
        expect(at(task, shown)[0], shown).not.toBe('not_held');
      // The printed words themselves open with the formula.
      const opens = '2x = 8، أوجد x';
      expect(at(opens, `- ${opens}`)).toEqual(['not_held', 'wrong_task']);
      expect(at(opens, opens)[0]).not.toBe('not_held');
    });

    describe('that wants another quantity', () => {
      const MEAN = 'أوجد المتوسط للقيم 1، 2، 9';
      const text = `تحقق من فهمك\n2) ${MEAN}`;
      const kinds = [
        [{ ...ALGEBRA, text }, `مثال 2\nأوجد المتوسط للقيم 10، 20\n15\n${text}`],
        [{ ...OWN, text }, text],
      ] as const;
      const end = step('solve', 'نشوف الحل.', [equation('s', '\\frac{1+2+9}{3} = 4')]);
      const on = (shown: string, stop: unknown = pause) =>
        kinds.map(([hold, unit]) =>
          judged(played([asks(write('q', shown)), end], { ask: [stop] }), hold, unit),
        );

      it('on the board, or by the stop under the right question', () => {
        expect(on('أوجد الوسيط للقيم 1، 2، 9')).toEqual(twice('not_held', 'wrong_task'));
        for (const prompt of ['أوجد الوسيط للقيم 1، 2، 9', 'أوجد الوسيط'])
          expect(on(MEAN, activity(prompt, numeric('2'))), prompt).toEqual(
            twice('not_held', 'wrong_task'),
          );
        expect(asked(write('q', QUESTION.replace('قيمة', 'نصف قيمة')))).toEqual(
          twice('not_held', 'wrong_task'),
        );
      });

      // For the check with an episode of its own: one inside an example has to be proved.
      it('and not in other words, nor by a step towards it', () => {
        for (const shown of ['احسب متوسط القيم 1، 2، 9', 'كم معدل القيم 1، 2، 9؟'])
          expect(on(shown)[1]![1], shown).not.toBe('wrong_task');
        const sum = activity('أوجد مجموع القيم 1، 2، 9', numeric('12'));
        expect(on(MEAN, sum)[1]![1]).not.toBe('wrong_task');
      });

      it.each([
        ['أوجد حجم منشور مساحة قاعدته 12 وارتفاعه 5', 'أوجد مساحة القاعدة', '12 × 5 = 60'],
        ['أوجد المقطع الصادي للمستقيم 2x + 5y = 20', 'أوجد الميل', '20 ÷ 5 = 4'],
      ])('nor by what leads to it: «%s», «%s»', (question, prompt, solution) => {
        const own = { ...OWN, text: `تحقق من فهمك\n2) ${question}` };
        const steps = [
          asks(write('q', question)),
          step('solve', 'نشوف.', [equation('s', solution)]),
        ];
        const scene = played(steps, { ask: [activity(prompt, numeric('12'))] });
        expect(judged(scene, own, own.text)[1]).not.toBe('wrong_task');
      });
    });
  });

  describe('an earlier Scene', () => {
    const plan = [episode('e0', 'explanation', ['u0']), outline];
    const host = played([ask, solve], { ask: [pause] });
    const board = (...steps: Step[]) => ({ ...played(steps, {}), outlineId: 'e0' });
    const slide = (...lines: string[]) => ({
      outlineId: 'e0',
      content: {
        type: 'slide',
        canvas: {
          elements: [{ type: 'text', content: lines.map((line) => `<p>${line}</p>`).join('') }],
        },
      },
      actions: [],
    });
    const records = (...scenes: unknown[]) =>
      KINDS.map(([hold, unit]) =>
        embeddedHoldRecords(plan, scenes as never, [hold], unitTextOf(unit)).map(
          ({ outlineId, status, problem, revealedIn }) => [outlineId, status, problem, revealedIn],
        ),
      );
    const TOLD = [['e1', 'not_held', 'revealed_early', 'e0']];
    const SOUND = [['e1', 'stopped', undefined, undefined]];

    it('distinguishes a shared answer, an intermediate equation and a later Arabic disclosure', () => {
      const q = '4x + 7 = 31',
        task = 'حل المعادلة ' + q;
      const text = 'تحقق من فهمك\n2) ' + task;
      const turn = played(
        [
          asks(write('q', task)),
          step('solve', 'نشوف الحل.', [equation('one', '4x = 24'), equation('two', 'x = 6')]),
        ],
        { ask: [pause] },
      );
      const after = (...lines: string[]) =>
        embeddedHoldRecords(
          [episode('e0', 'worked_example', ['u0']), outline],
          [
            ...lines.map((line) => board(step('a', 'نشوف.', [write('prior', line)]))),
            turn,
          ] as never,
          [{ ...OWN, text }],
          unitTextOf(text + '\nلحل معادلة من خطوتين نبدأ بالجمع أو الطرح'),
          undefined,
          [
            {
              contentUnitId: 'u1',
              label: '2',
              status: 'approved',
              answer: { type: 'number', value: 6 },
            },
          ],
        )[0];
      expect(after('4x + 7 + 4 = 35\n4x = 24\nx = 6')?.status).toBe('stopped');
      expect(after('4x + 7 + 4 = 35\n4x + 7 = 31\n4x = 24\nx = 6')).toMatchObject({
        problem: 'revealed_early',
        intermediate: true,
      });
      expect(after(q, 'تذكير', 'الحل هو x = 6')).toMatchObject({ problem: 'revealed_early' });
    });
    it('R3-core reveals a check it answers or works, and none whose number it only has', () => {
      for (const earlier of [
        board(ask, step('a', 'الجواب 65.')),
        board(step('a', 'نشوف مثال.', [equation('w', '6(8)+17=65')])),
        slide(QUESTION, 'الجواب خمسة و ستون'),
      ])
        expect(records(earlier, host)).toEqual([TOLD, TOLD]);
      for (const earlier of [
        board(step('a', 'افتحوا صفحة 65.', [equation('w', '4(5)+9=29')])),
        board(ask, step('a', 'عندكم 65 ثانية، ونحله بعدين.')),
      ])
        expect(records(earlier, host)).toEqual([SOUND, SOUND]);
    });

    it('is not told by a slide that copies the page, only by what it adds', () => {
      const [question, tip] = ['حل المعادلة 8x = 24', 'تذكّر أن 24 / 8 = 3'];
      const text = `تحقق من فهمك\n2) ${question}`;
      const turn = played(
        [
          asks(write('q', question)),
          step('solve', 'نشوف الحل.', [equation('s', 'x = 24 / 8 = 3')]),
        ],
        { ask: [pause] },
      );
      for (const own of [true, undefined] as const) {
        const after = (...lines: string[]) =>
          embeddedHoldRecords(
            plan,
            [slide(...lines), turn] as never,
            [{ ...ALGEBRA, text, own }],
            unitTextOf(`${text}\n${tip}`),
          ).map(({ status, problem }) => [status, problem]);
        expect(after(question, tip)).toEqual([['stopped', undefined]]);
        // Beside an example that prints both its values, a line with them proves nothing.
        if (own)
          expect(after(question, tip, 'x = 24 / 8')).toEqual([['not_held', 'revealed_early']]);
      }
    });

    /** An earlier quiz of one question. `key` is an option's letter, or the answer itself. */
    const quiz = (question: string, labels: string[], key: string, analysis = '') => ({
      outlineId: 'e0',
      content: {
        type: 'quiz',
        questions: [
          {
            id: 'q1',
            type: labels.length > 0 ? 'single' : 'numeric',
            question,
            ...(labels.length > 0
              ? { options: labels.map((label, at) => ({ label, value: 'ABCD'[at] })) }
              : {}),
            answer: [key],
            analysis,
          },
        ],
      },
      actions: [],
    });

    it('is told by a quiz that asks it, in the keyed answer or the explanation', () => {
      for (const earlier of [
        quiz(QUESTION, ['31', '65'], 'B'),
        quiz(QUESTION, [], '65'),
        quiz(QUESTION, ['أكبر من 60', 'أقل من 60'], 'A', 'نعوض: 6(8) + 17 = 65'),
      ])
        expect(records(earlier, host)).toEqual([TOLD, TOLD]);
    });

    it('and not by a quiz on another task, or by an option that is not keyed', () => {
      for (const earlier of [
        quiz('أوجد قيمة 4x + 9 إذا كان x = 14', ['65', '29'], 'A', '4(14) + 9 = 65'),
        quiz(QUESTION, ['أكبر من 60', '65'], 'A'),
      ])
        expect(records(earlier, host)).toEqual([SOUND, SOUND]);
    });

    describe('however its lines are split over what it writes', () => {
      const text = 'تحقق من فهمك\n2) حل المعادلة 2x + 3 = 11';
      const tip = 'لحل معادلة من خطوتين نبدأ بالجمع أو الطرح';
      const kinds = [
        [{ ...ALGEBRA, text }, `مثال 2\nحل المعادلة 5x + 1 = 36\nx = 7\n${text}\n${tip}`],
        [{ ...OWN, text }, `${text}\n${tip}`],
      ] as const;
      const turn = played(
        [
          asks(write('q', 'حل المعادلة 2x + 3 = 11')),
          step('solve', 'نشوف الحل.', [equation('s1', '2x = 8'), equation('s2', 'x = 4')]),
        ],
        { ask: [pause] },
      );
      const four = answerOf('2', { type: 'number', value: 4 });
      const after = (...scenes: unknown[]) =>
        kinds.map(([hold, unit]) =>
          embeddedHoldRecords(
            plan,
            [...scenes, turn] as never,
            [hold],
            unitTextOf(unit),
            undefined,
            four,
          ).map(({ status, problem, revealedIn }) => [status, problem, revealedIn]),
        );
      const inOne = (written: string) => board(step('a', 'نشوف.', [write('w', written)]));
      const REVEALED = twice(['not_held', 'revealed_early', 'e0']);
      const HELD_AFTER = twice(['stopped', undefined, undefined]);

      it.each([
        '2x + 3 = 11\n2x = 8\nx = 4',
        'حل المعادلة\n2x + 3 = 11\n2x = 8\nx = 4',
        '2x + 3 = 11<br>2x = 8<br/>x = 4',
        '<ul><li>2x + 3 = 11</li><li>2x = 8</li><li>x = 4</li></ul>',
        '\\begin{aligned} 2x + 3 &= 11 \\\\ 2x &= 8 \\\\[4pt] x &= 4 \\end{aligned}',
        '٢س + ٣ = ١١\n٢س = ٨\nس = ٤',
        '2x + 3 = 11 → 2x = 8 → x = 4',
        '2x + 3 = 11 \\Rightarrow 2x = 8 \\Rightarrow x = 4',
        '2x + 3 = 11\n2x = 8 إذن x = 4',
      ])('it tells the answer: «%s»', (written) => {
        expect(after(inOne(written))).toEqual(REVEALED);
      });

      it('as it does in three things, on a slide, aloud and in the explanation of a quiz', () => {
        const [first, second, third] = ['2x + 3 = 11', '2x = 8', 'x = 4'];
        for (const earlier of [
          board(step('a', 'نشوف.', [write('1', first), write('2', second), write('3', third)])),
          slide(first, second, third),
          slide(`${first} → ${second} → ${third}`),
          board(step('a', `عندنا ${first}. نطرح 3 فيصير ${second} إذن ${third}`)),
          quiz(
            'أي خطوة أولًا؟',
            ['نطرح 3', 'نقسم على 2'],
            'A',
            `${first}<br>${second}<br>${third}`,
          ),
        ])
          expect(after(earlier)).toEqual(REVEALED);
      });

      it('and on the board of the turn itself, before its stop', () => {
        const host = (...told: string[]) => {
          const steps = [
            asks(write('q', 'حل المعادلة 2x + 3 = 11')),
            step(
              'told',
              'شوفوا.',
              told.map((line, at) => write(`t${at}`, line)),
            ),
            step('solve', 'نشوف الحل.', [equation('s1', '2x = 8'), equation('s2', 'x = 4')]),
          ];
          return kinds.map(([hold, unit]) =>
            judged(played(steps, { told: [pause] }), hold, unit, four),
          );
        };
        for (const told of [['2x = 8 → x = 4'], ['2x = 8 إذن x = 4'], ['2x = 8', 'x = 4']])
          expect(host(...told), told.join()).toEqual(twice('not_held', 'revealed_early'));
        for (const [, problem] of host('2x + 3 = 11')) expect(problem).toBeUndefined();
      });

      it('tracks a solved variable across gaps and in the released option only', () => {
        const start = inOne('2x + 3 = 11');
        expect(after(start, inOne('تذكير'), inOne('2x = 8\nx = 4'))).toEqual(REVEALED);
        expect(after(start, inOne('x = 4'))).toEqual(REVEALED);
        expect(after(inOne('2x + 3 = 11، 2x = 8، x = 4'))).toEqual(REVEALED);
        expect(after(quiz('حل المعادلة 2x + 3 = 11', ['x = 4', 'x = 3'], 'A'))).toEqual(REVEALED);
        expect(after(quiz('حل المعادلة 2x + 3 = 11', ['x = 4', 'x = 3'], 'B'))).toEqual(HELD_AFTER);
        expect(
          after(quiz('حل المعادلة 2x + 3 = 11', ['الحل الصحيح هو x = 4', 'x = 3'], 'A')),
        ).toEqual(REVEALED);
        const repeated = kinds[0][1].replace('x = 7', 'x = 4');
        expect(
          embeddedHoldRecords(
            plan,
            [start, inOne('x = 4'), turn] as never,
            [kinds[0][0]],
            unitTextOf(repeated),
            undefined,
            four,
          )[0]?.problem,
        ).toBe('revealed_early');
        expect(after(start, inOne('تمرين آخر'), inOne('x = 4'))).toEqual(HELD_AFTER);
      });

      it('and over two boards, by the one that solves it', () => {
        const open = { ...inOne('2x + 3 = 11'), outlineId: 'e00' };
        expect(after(open, inOne('2x = 8\nx = 4'))).toEqual(REVEALED);
        // The next board has an example of its own, which comes to the same.
        for (const other of ['5x = 20\nx = 4', 'مثال: 2x = 8\nx = 4', 'حل المعادلة 2x = 8\nx = 4'])
          expect(after(open, inOne(other)), other).toEqual(HELD_AFTER);
      });

      it('and not when it is left open, solves another, or is the page of the book', () => {
        for (const written of [
          '2x + 3 = 11',
          'حل المعادلة\n2x + 3 = 11\nحاولوا',
          // One line of choices.
          'حل المعادلة 2x + 3 = 11\nx = 3، x = 4، x = 5',
          '2x + 5 = 11\n2x = 6\nx = 3',
          `حل المعادلة 2x + 3 = 11\n${tip}`,
        ])
          expect(after(inOne(written)), written).toEqual(HELD_AFTER);
      });
    });

    it('is named by its own id where it has no plan id', () => {
      const bare = { ...board(ask, step('a', 'الجواب 65.')), outlineId: undefined, id: 's0' };
      expect(records(bare, host)).toEqual(twice(['e1', 'not_held', 'revealed_early', 's0']));
    });

    it('says nothing of a Scene that plays after the turn', () => {
      expect(records(host, board(ask, step('a', 'الجواب 65.')))).toEqual([SOUND, SOUND]);
    });

    it('leaves a fault of the turn itself first, which writing it again settles', () => {
      const silent = played([ask, solve], {});
      expect(records(board(ask, step('a', 'الجواب 65.')), silent)).toEqual(
        twice(['e1', 'not_held', 'missing_pause', undefined]),
      );
    });
  });
});
