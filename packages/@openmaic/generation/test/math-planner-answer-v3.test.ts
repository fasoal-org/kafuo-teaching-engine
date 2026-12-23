// The answer of the mathematics Planner V3 pair (22 Dec 2026): judged as the model wrote it,
// against the output contract of its System message, before any id, default or repair.
import { describe, expect, test, vi } from 'vitest';
import {
  MATH_PLANNER_FIELD_DROPPED,
  OUTLINE_ANSWER_MALFORMED,
  OUTLINE_ANSWER_UNPARSABLE,
  generateSceneOutlinesFromRequirements,
  holdsMathPlannerReference,
  redactMathPlannerReferences,
  type OutlineGenerationOptions,
  type SceneOutline,
} from '@openmaic/generation';
import { v3Answer, v3Figures, v3Input, v3Options } from './fixtures/math-planner-v3.js';

type Entry = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Answer = { courseTitle?: unknown; outlines: Entry[] } & Record<string, unknown>;

const MINTED = 'q1-0a1b2c3d4e';
/** The part of it that names its item. */
const DIGITS = '0a1b2c3d4e';
/** Ordinary text that shares something with a reference and is none. */
const LOOK_ALIKES = [
  'q1 - 5 = 3',
  'q1 - 1234567890',
  'q1_5 + q2_7 = 12',
  'Xq1-0a1b2c3d4',
  'q1 و q2-1',
  'س\u200cص \u200fq1\u200f',
  'في عام 2026 وعام ١٤٤٨',
  'المنتج Q1-0A1B2C',
  // Ten digits, and ten of the same alphabet, that nobody issued.
  'العدد 1234567890',
  'الرمز 0a1b2c3d4f',
  '0, 1, 2, 3, 4 ثم a + b = c',
  'q_1 - 0.1',
  '\\(\\frac{1}{2}\\,x \\neq \\text{q1}\\)',
];
const input = v3Input();
input.assessmentRecords[0]!.records[0]!.ref = MINTED;
const [FIRST, SECOND] = input.assessmentRecords.map((pool) => pool.records[0]!.ref) as [
  string,
  string,
];
const valid = (): Answer => JSON.parse(v3Answer(input));
/** 0 opener, 1 idea, 2 check, 3 quiz, 4 idea, 5 check, 6 summary, 7 group, 8 quiz. */
const [OPENER, EPISODE, QUIZ] = [0, 1, 3];

async function read(answer: unknown, options: Partial<OutlineGenerationOptions> = {}) {
  const base = v3Options(input);
  const filled = vi.fn(base.assignPlanFields!);
  const aiCall = vi.fn(async () => (typeof answer === 'string' ? answer : JSON.stringify(answer)));
  const lines: string[] = [];
  const note = (...parts: unknown[]) => void lines.push(parts.map(String).join(' '));
  const result = await generateSceneOutlinesFromRequirements(
    { requirement: 'unused' },
    'unused',
    v3Figures,
    aiCall,
    {
      ...base,
      collectCorrectableIssues: true,
      rejectMalformedAnswer: true,
      assignPlanFields: filled,
      logger: { debug: note, info: note, warn: note, error: note },
      ...options,
    },
  );
  expect(aiCall).toHaveBeenCalledTimes(1);
  return { result, filled, log: lines.join('\n') };
}

const changed = (change: (answer: Answer) => void): Answer => {
  const answer = valid();
  change(answer);
  return answer;
};
const at = (index: number, change: (entry: Entry) => void) => (answer: Answer) =>
  change(answer.outlines[index]!);

describe('an answer that breaks its contract', () => {
  const cases: Array<[string, (answer: Answer) => void, string]> = [
    // system.md 213, 249
    ['an extra top-level key', (a) => void (a.notes = 'x'), 'answer: unexpected_key'],
    [
      'the directive the server owns',
      (a) => void (a.languageDirective = 'x'),
      'answer: unexpected_key',
    ],
    ['no title', (a) => void delete a.courseTitle, 'answer: invalid courseTitle'],
    ['a blank title', (a) => void (a.courseTitle = ' '), 'answer: invalid courseTitle'],
    ['a title that is no string', (a) => void (a.courseTitle = 4), 'answer: invalid courseTitle'],
    [
      'an outline list that is no array',
      (a) => void (a.outlines = {} as never),
      'answer: no_outline_array',
    ],
    ...['teachingStage', 'order', 'languageDirective', 'languageNote'].map(
      (field): [string, (answer: Answer) => void, string] => [
        `${field} on an outline`,
        at(EPISODE, (e) => void (e[field] = 1)),
        'entry #2: server_field',
      ],
    ),
    // 217, 219
    ['no id', at(EPISODE, (e) => void delete e.id), 'entry #2: invalid id'],
    ['no id on a quiz', at(QUIZ, (e) => void delete e.id), 'entry #4: invalid id'],
    ['a blank id', at(QUIZ, (e) => void (e.id = '  ')), 'entry #4: invalid id'],
    [
      'an id used twice',
      (a) => void (a.outlines[4]!.id = a.outlines[1]!.id),
      'entry #5: repeated_id',
    ],
    ['a reserved id', at(EPISODE, (e) => void (e.id = 'x-attempt')), 'entry #2: reserved_id'],
    ['another type', at(EPISODE, (e) => void (e.type = 'slide')), 'entry #2: invalid type'],
    ['a blank outline title', at(QUIZ, (e) => void (e.title = '')), 'entry #4: invalid title'],
    [
      'no description',
      at(EPISODE, (e) => void delete e.description),
      'entry #2: invalid description',
    ],
    ['no key points', at(EPISODE, (e) => void delete e.keyPoints), 'entry #2: invalid keyPoints'],
    [
      'a blank key point',
      at(EPISODE, (e) => void (e.keyPoints = ['نقطة', ''])),
      'entry #2: invalid keyPoints',
    ],
    ...[undefined, [], ['idea-1', 'idea-1'], [7]].map(
      (ids): [string, (answer: Answer) => void, string] => [
        `citations ${JSON.stringify(ids)}`,
        at(EPISODE, (e) => void (e.sourceContentUnitIds = ids)),
        'entry #2: invalid sourceContentUnitIds',
      ],
    ),
    [
      'an outline that is no object',
      (a) => void (a.outlines[1] = 'x' as never),
      'entry #2: not_an_object',
    ],
    ['a nested answer', at(EPISODE, (e) => void (e.outlines = [])), 'entry #2: nested_answer'],
    // 79, 225
    ['a lesson that opens on a quiz', (a) => void a.outlines.reverse(), 'entry #1: opener_type'],
    [
      'an opener that explains',
      at(OPENER, (e) => void (e.teachingRole = 'explanation')),
      'entry #1: opener_role',
    ],
    [
      'no teaching role',
      at(EPISODE, (e) => void delete e.teachingRole),
      'entry #2: invalid teachingRole',
    ],
    // 226, 227
    [
      'no beats',
      at(OPENER, (e) => void (e.narrationBeats = [])),
      'entry #1: invalid narrationBeats',
    ],
    [
      'no board needs',
      at(EPISODE, (e) => void (e.boardNeeds = [])),
      'entry #2: invalid boardNeeds',
    ],
    [
      'no camera list',
      at(EPISODE, (e) => void delete e.cameraNeeds),
      'entry #2: invalid cameraNeeds',
    ],
    [
      'no predecessor list',
      at(EPISODE, (e) => void (e.predecessorEpisodeIds = null)),
      'entry #2: invalid predecessorEpisodeIds',
    ],
    [
      'a predecessor named twice',
      at(EPISODE, (e) => void (e.predecessorEpisodeIds = ['open@0', 'open@0'])),
      'entry #2: invalid predecessorEpisodeIds',
    ],
    // 229
    [
      'a blank transition',
      at(EPISODE, (e) => void (e.transition = ' ')),
      'entry #2: invalid transition',
    ],
    [
      'a figure named twice',
      at(EPISODE, (e) => void (e.sourceFigureIds = ['src-1', 'src-1'])),
      'entry #2: invalid sourceFigureIds',
    ],
    // 231
    [
      'no opener Skill',
      at(OPENER, (e) => void delete e.teachingSkills),
      'entry #1: invalid teachingSkills',
    ],
    [
      'an opener Skill with no version',
      at(OPENER, (e) => void delete e.teachingSkills.primary.version),
      'entry #1: invalid teachingSkills',
    ],
    [
      'supporting Skills in another shape',
      at(OPENER, (e) => void (e.teachingSkills.supporting = ['learning-to-learn'])),
      'entry #1: invalid teachingSkills',
    ],
    [
      'a Skill the server assigns',
      (a) => void (a.outlines[1]!.teachingSkills = a.outlines[0]!.teachingSkills),
      'entry #2: skills_outside_opener',
    ],
    // 241
    ['an extra quiz field', at(QUIZ, (e) => void (e.questions = [])), 'entry #4: unexpected_field'],
    [
      'a board field on a quiz',
      at(QUIZ, (e) => void (e.boardNeeds = ['x'])),
      'entry #4: unexpected_field',
    ],
    [
      'a point that opens with no reference',
      at(QUIZ, (e) => void (e.keyPoints = ['تذكّر'])),
      'entry #4: reference_not_opening',
    ],
    [
      'a bare reference',
      at(QUIZ, (e) => void (e.keyPoints = [`${FIRST} تذكّر`])),
      'entry #4: reference_not_opening',
    ],
    // 243-247
    ['no quiz settings', at(QUIZ, (e) => void delete e.quizConfig), 'entry #4: invalid quizConfig'],
    [
      'an extra quiz setting',
      at(QUIZ, (e) => void (e.quizConfig.timeLimit = 60)),
      'entry #4: invalid quizConfig',
    ],
    ...[2, 0, 1.5, '1', undefined].map((count): [string, (answer: Answer) => void, string] => [
      `a question count of ${JSON.stringify(count)}`,
      at(QUIZ, (e) => void (e.quizConfig.questionCount = count)),
      'entry #4: question_count',
    ]),
    [
      'another difficulty',
      at(QUIZ, (e) => void (e.quizConfig.difficulty = 'expert')),
      'entry #4: difficulty',
    ],
    ...[['multiple'], ['single', 'text'], ['single', 'single'], [], 'single'].map(
      (types): [string, (answer: Answer) => void, string] => [
        `question types ${JSON.stringify(types)}`,
        at(QUIZ, (e) => void (e.quizConfig.questionTypes = types)),
        'entry #4: question_types',
      ],
    ),
    // 241: each reference once, where its point opens
    [
      'a reference in the title',
      (a) => void (a.courseTitle = `درس [${FIRST}]`),
      'answer: stray_reference',
    ],
    [
      'a reference in an episode',
      at(EPISODE, (e) => void (e.narrationBeats = [`اسأل ${SECOND} الآن`])),
      'entry #2: stray_reference',
    ],
    [
      'a reference in another case',
      at(EPISODE, (e) => void (e.description = FIRST.toUpperCase())),
      'entry #2: stray_reference',
    ],
    [
      'a second reference in one point',
      at(QUIZ, (e) => void (e.keyPoints = [`[${FIRST}] [${SECOND}] تذكّر`])),
      'entry #4: stray_reference',
    ],
    [
      'a reference in an id',
      at(QUIZ, (e) => void (e.id = `quiz-${FIRST}@2`)),
      'entry #4: stray_reference',
    ],
    [
      'a reference of the server form that nobody supplied',
      at(EPISODE, (e) => void (e.boardNeeds = ['[q7-ffffffffff]'])),
      'entry #2: stray_reference',
    ],
  ];

  test.each(cases)('%s', async (_name, breakIt, code) => {
    const answer = changed(breakIt);
    const first = await read(answer);
    expect(first.result).toMatchObject({
      success: false,
      badAnswer: { code: OUTLINE_ANSWER_MALFORMED },
    });
    expect(first.result.badAnswer!.reasons).toContain(code);
    // Refused before the server filled anything.
    expect(first.filled).not.toHaveBeenCalled();
    // The re-read of the last answer refuses it for the same reasons.
    const again = await read(answer, { rejectMalformedAnswer: false });
    expect(again.result.success).toBe(false);
    expect(again.result.badAnswer).toEqual(first.result.badAnswer);
    expect(again.filled).not.toHaveBeenCalled();
  });

  test('a bare array and a text that is no plan', async () => {
    for (const rejectMalformedAnswer of [true, false]) {
      const bare = await read(valid().outlines, { rejectMalformedAnswer });
      expect(bare.result.badAnswer).toEqual({
        code: OUTLINE_ANSWER_MALFORMED,
        reasons: ['answer: not_an_object'],
      });
      const prose = await read('لا توجد خطة', { rejectMalformedAnswer });
      expect(prose.result.success).toBe(false);
      expect(prose.result.badAnswer!.code).toBe(OUTLINE_ANSWER_UNPARSABLE);
    }
  });

  test('says where and what, and never the lesson, an id or a reference', async () => {
    const answer = changed((a) => {
      a.courseTitle = `SECRET-TITLE ${FIRST}`;
      a['SECRET-KEY'] = 1;
      Object.assign(a.outlines[EPISODE]!, { description: `SECRET-TEXT ${SECOND}`, order: 1 });
      a.outlines[QUIZ]!.id = 'SECRET-ID-attempt';
    });
    const { result, log } = await read(answer);
    expect(result.badAnswer!.reasons).toEqual([
      'answer: unexpected_key',
      'answer: stray_reference',
      'entry #2: server_field',
      'entry #2: stray_reference',
      'entry #4: reserved_id',
    ]);
    for (const secret of ['SECRET', FIRST, SECOND]) {
      expect(JSON.stringify(result)).not.toContain(secret);
      expect(log).not.toContain(secret);
    }
  });
});

// Round 2, finding 9: a letter before the reference hid it from a pattern with token boundaries.
describe('a private reference anywhere but the opening of its quiz point', () => {
  const [Q, REST] = [MINTED.slice(0, 2), MINTED.slice(2)];
  /** One reference of the minted form and one that only the issued list can name. */
  const written: Array<[string, string]> = [
    ['after a letter', `X${MINTED}`],
    ['before a letter', `${MINTED}z`],
    ['between digits', `7${MINTED}5`],
    ['inside an Arabic word', `سؤال${MINTED}تذكر`],
    ['in another case, attached', `x${MINTED.toUpperCase()}`],
    ['split by a zero-width space', `${Q}\u200b${REST}`],
    ['split between all its characters', [...MINTED].join('\u2060')],
    ['split by a direction mark', `${MINTED.slice(0, 6)}\u200f${MINTED.slice(6)}`],
    ['split by a line break', `${MINTED.slice(0, 8)}\n${MINTED.slice(8)}`],
    ['split by spaces', `${Q} - ${REST.slice(1)}`],
    ['with another dash', MINTED.replace('-', '\u2011')],
    ['with Arabic digits', MINTED.replace('1-0', '١-٠')],
    ['only on the issued list, attached', `X${SECOND}9`],
    ['only on the issued list, split', SECOND.replace('abc', 'a\u00adbc')],
    // The independent verifier's finding 11: another separator, or the digits alone.
    ['with an underscore', `فكرة ${MINTED.replace('-', '_')}`],
    ['with no separator', `فكرة ${MINTED.replace('-', '')}`],
    ['with other separators', MINTED.replace('-', ' ./: ')],
    ['by its digits alone', `فكرة ${DIGITS}`],
    ['by its digits alone, attached and in capitals', `س${DIGITS.toUpperCase()}ص`],
    ['by its digits alone, in Arabic digits', DIGITS.replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[+d]!)],
    ['by its digits in groups', '0a1b_2c-3d 4e'],
    ['with another number before its digits', `q7_${DIGITS}`],
    // Review 3, defect 8: formatting that a page draws as a space or as nothing.
    ['split by a TeX space', MINTED.replace('2c', '2\\,c')],
    ['split by a TeX control space', MINTED.replace('2c', '2\\ c')],
    ['split by a TeX length', MINTED.replace('2c', '2\\hspace{0.2em}c')],
    ['split by a TeX group', MINTED.replace('2c3d4e', '2\\text{c3d4e}')],
    ['split by maths delimiters', MINTED.replace('2c', '2\\)\\(c')],
  ];
  const places: Array<[string, string, (text: string) => (answer: Answer) => void]> = [
    ['the course title', 'answer', (t) => (a) => void (a.courseTitle = t)],
    ['an episode title', 'entry #2', (t) => at(EPISODE, (e) => void (e.title = t))],
    ['a description', 'entry #2', (t) => at(EPISODE, (e) => void (e.description = t))],
    ['a key point', 'entry #2', (t) => at(EPISODE, (e) => void (e.keyPoints = ['نقطة', t]))],
    ['a beat', 'entry #1', (t) => at(OPENER, (e) => void (e.narrationBeats = [t]))],
    ['a field name', 'entry #2', (t) => at(EPISODE, (e) => void (e[t] = 1))],
    ['a nested name', 'entry #2', (t) => at(EPISODE, (e) => void (e.hint = [{ [t]: 1 }]))],
    [
      'a nested string',
      'entry #1',
      (t) => at(OPENER, (e) => void (e.teachingSkills.note = { deep: [t] })),
    ],
    ['a quiz title', 'entry #4', (t) => at(QUIZ, (e) => void (e.title = t))],
    ['a quiz description', 'entry #4', (t) => at(QUIZ, (e) => void (e.description = t))],
    [
      'a quiz point after its opening',
      'entry #4',
      (t) => at(QUIZ, (e) => void (e.keyPoints = [`[${FIRST}] تذكّر ${t}`])),
    ],
    ['a quiz setting', 'entry #4', (t) => at(QUIZ, (e) => void (e.quizConfig.difficulty = t))],
  ];

  test.each(places)('is refused in %s, however it is written', async (_name, where, put) => {
    for (const [how, value] of written) {
      const { result, filled, log } = await read(changed(put(value)));
      expect(result.success, how).toBe(false);
      expect(result.badAnswer!.reasons, how).toContain(`${where}: stray_reference`);
      expect(filled, how).not.toHaveBeenCalled();
      expect(JSON.stringify(result) + log, how).not.toContain(value);
    }
  });

  test('is refused when the opening only contains it', async () => {
    for (const opening of [
      `X${FIRST}`,
      `${FIRST}9`,
      FIRST.toUpperCase(),
      FIRST.replace('-', '_'),
      DIGITS,
    ]) {
      const { result } = await read(
        changed(at(QUIZ, (e) => void (e.keyPoints = [`[${opening}] تذكّر`]))),
      );
      expect(result.badAnswer?.reasons, opening).toEqual(['entry #4: stray_reference']);
    }
  });

  test('is accepted at the opening, beside the mathematics it could be confused with', async () => {
    for (const text of LOOK_ALIKES) {
      const { result } = await read(
        changed((a) => {
          a.courseTitle = text;
          a.outlines[EPISODE]!.boardNeeds = [text];
          Object.assign(a.outlines[QUIZ]!, {
            title: text,
            keyPoints: [` [ ${FIRST} ]${text}`],
          });
        }),
      );
      expect(result.badAnswer, text).toBeUndefined();
      expect(result.success, text).toBe(true);
    }
  });
});

describe('a submission gate', () => {
  /** The request of a lesson whose first objective authors a gate. */
  const authored = {
    mathPlannerV3: {
      ...input,
      objectiveMap: input.objectiveMap.map((objective, index) =>
        index === 0 ? { ...objective, submissionGate: 'تسليم الاختبار قبل المتابعة' } : objective,
      ),
    },
  };
  const gate = (ids: string[], index = 4) =>
    changed(at(index, (e) => void (e.prerequisiteQuizOutlineIds = ids)));

  // system.md 229. An attempt's id is the engine's: it is made after the plan.
  test.each([
    ['an id nobody wrote', ['quiz-9@2'], 4],
    ['its own quiz, which comes later', ['quiz-1@2'], EPISODE],
    ['the last quiz', ['quiz-2@4'], 4],
    ['an earlier episode', ['idea-1@1'], 4],
    ['itself', ['idea-2@3'], 4],
    ['the attempt the engine derives', ['quiz-1@2-attempt'], 4],
    ['an earlier quiz beside another id', ['quiz-1@2', 'quiz-9@2'], 4],
  ])('that waits for %s is refused where one is authored', async (_name, ids, index) => {
    const { result } = await read(gate(ids, index), authored);
    expect(result.badAnswer!.reasons).toEqual([`entry #${index + 1}: gate_not_an_earlier_quiz`]);
    // Where none is, it is thrown away like a right one, and the plan is not lost for it.
    const left = (await read(gate(ids, index))).result;
    expect(left.badAnswer).toBeUndefined();
    expect(left.data!.outlines[index]).not.toHaveProperty('prerequisiteQuizOutlineIds');
    expect(left.data!.diagnostics).toHaveLength(1);
  });

  test('never waits for a quiz that took a reserved id, or for one quiz twice', async () => {
    const reserved = gate(['quiz-1@2-attempt']);
    reserved.outlines[QUIZ]!.id = 'quiz-1@2-attempt';
    expect((await read(reserved, authored)).result.badAnswer!.reasons).toEqual([
      'entry #4: reserved_id',
      'entry #5: gate_not_an_earlier_quiz',
    ]);
    const noList = changed(at(4, (e) => void (e.prerequisiteQuizOutlineIds = 'quiz-1@2')));
    for (const answer of [gate(['quiz-1@2', 'quiz-1@2']), noList])
      expect((await read(answer, authored)).result.badAnswer!.reasons).toEqual([
        'entry #5: invalid prerequisiteQuizOutlineIds',
      ]);
  });

  // Second independent check of round 2: a gate nobody asked for, on a quiz whose key could not
  // be verified, paused the lesson on every resume, and no person could take it away.
  test('that no objective asks for is left out and recorded, and the answer stands', async () => {
    expect(input.objectiveMap.some((objective) => 'submissionGate' in objective)).toBe(false);
    const { result } = await read(gate(['quiz-1@2']));
    expect(result.badAnswer).toBeUndefined();
    expect(result.data!.outlines[4]).not.toHaveProperty('prerequisiteQuizOutlineIds');
    expect(result.data!.diagnostics).toEqual([
      expect.objectContaining({
        disposition: 'repaired',
        outlineId: 'idea-2@3',
        field: 'prerequisiteQuizOutlineIds',
      }),
    ]);
    // An empty list asks for nothing.
    expect((await read(gate([]))).result.data!.diagnostics).toEqual([]);
  });

  test('that an objective authors is kept as it is', async () => {
    const { result } = await read(gate(['quiz-1@2']), authored);
    expect(result.data!.outlines[4]!.prerequisiteQuizOutlineIds).toEqual(['quiz-1@2']);
    expect(result.data!.diagnostics).toEqual([]);
  });
});

describe('an answer that keeps its contract', () => {
  test('is accepted as it stands, and every optional field in its own shape', async () => {
    const plain = await read(valid());
    expect(plain.result.success).toBe(true);
    expect(plain.result.data!.courseTitle).toBe('درس تجريبي');
    expect(plain.result.data!.diagnostics).toEqual([]);

    const full = changed((a) => {
      Object.assign(a.outlines[EPISODE]!, {
        keyPoints: [],
        transition: 'ننتقل إلى التحقق.',
        predecessorEpisodeIds: ['open@0'],
        sourceFigureIds: ['src-1'],
        // Brackets of the mathematics itself are not references.
        boardNeeds: ['الفترة [2, 5] ثم [3]', 'q1 و q2'],
      });
      a.outlines[OPENER]!.teachingSkills.supporting = [
        { skillId: 'learning-to-learn', version: 'v1' },
      ];
      a.outlines[QUIZ]!.quizConfig.difficulty = 'hard';
    });
    const { result } = await read(full);
    expect(result.badAnswer).toBeUndefined();
    expect(result.success).toBe(true);
    expect(result.data!.diagnostics).toEqual([]);
    expect(result.data!.outlines[EPISODE]).toMatchObject({ ...full.outlines[EPISODE], order: 2 });
  });

  test('is still read out of a fence', async () => {
    const { result } = await read(`\`\`\`json\n${v3Answer(input)}\n\`\`\``);
    expect(result.success).toBe(true);
  });

  test('hands the server each quiz exactly as the model wrote it', async () => {
    const answer = changed(
      at(QUIZ, (e) => {
        e.keyPoints = [`[${FIRST}] تذكّر`, `[${FIRST}] مرة أخرى`];
        e.sourceContentUnitIds = ['check-1', 'idea-2'];
        e.quizConfig.questionCount = 2;
      }),
    );
    const { filled, result } = await read(answer);
    const given = filled.mock.calls[0]![0] as readonly SceneOutline[];
    expect(given[QUIZ]).toEqual({ ...answer.outlines[QUIZ], order: 4 });
    expect(result.success).toBe(true);
  });

  test('leaves the choice of a reference to the server', async () => {
    const answer = changed(at(QUIZ, (e) => void (e.keyPoints = ['[q9-unknown] تذكّر'])));
    const planProblems = vi.fn(() => ['entry #4: unknown_reference']);
    const { result } = await read(answer, { planProblems });
    expect(planProblems).toHaveBeenCalledTimes(1);
    expect(result.badAnswer!.reasons).toEqual(['entry #4: unknown_reference']);
  });

  test('loses an extra episode field, on the record', async () => {
    const answer = changed(
      at(EPISODE, (e) =>
        Object.assign(e, { layoutHint: 'x', sourceBlockIds: ['b1'], 'نص من الدرس': 1 }),
      ),
    );
    const { result, filled } = await read(answer);
    expect(result.success).toBe(true);
    const { layoutHint: _a, sourceBlockIds: _b, 'نص من الدرس': _c, ...kept } = answer.outlines[1]!;
    expect((filled.mock.calls[0]![0] as readonly SceneOutline[])[1]).toEqual({ ...kept, order: 2 });
    expect(result.data!.diagnostics).toEqual(
      ['layoutHint', 'sourceBlockIds', undefined].map((field) => ({
        code: MATH_PLANNER_FIELD_DROPPED,
        disposition: 'repaired',
        outlineIndex: 1,
        outlineId: 'idea-1@1',
        ...(field ? { field } : {}),
        message: `${field ?? 'a field'} is not part of a whiteboard episode and was left out`,
      })),
    );
  });
});

describe('a caller without the V3 data', () => {
  const quiz = () => {
    const { id: _id, ...entry } = valid().outlines[QUIZ]!;
    return { ...entry, quizConfig: { ...entry.quizConfig, questionCount: 3 } };
  };
  const readLegacy = (answer: unknown, rejectMalformedAnswer: boolean) =>
    read(answer, { mathPlannerV3: undefined, rejectMalformedAnswer });

  test.each([true, false])('reads what it read before (checked: %s)', async (checked) => {
    const outlines = [{ ...valid().outlines[EPISODE]!, layoutHint: `[${FIRST}]` }, quiz()];
    const bare = await readLegacy(outlines, checked);
    expect(bare.result.success).toBe(true);
    expect(bare.result.data!.courseTitle).toBeUndefined();
    // A quiz with no id takes its position; an extra field and a stray token stay as they were.
    expect(
      (bare.filled.mock.calls[0]![0] as readonly SceneOutline[]).map((outline) => ({ ...outline })),
    ).toEqual([
      { ...outlines[0], order: 1 },
      { ...outlines[1], id: 'scene_2', order: 2 },
    ]);
    const wrapped = await readLegacy({ outlines, courseTitle: ' ', notes: 'x' }, checked);
    expect(wrapped.result).toEqual({
      ...bare.result,
      ...(checked ? { answer: expect.anything() } : {}),
    });
    expect(wrapped.result.data!.diagnostics.map(({ code }) => code)).not.toContain(
      MATH_PLANNER_FIELD_DROPPED,
    );
  });
});

describe('redactMathPlannerReferences', () => {
  test('takes out every minted reference and nothing else', () => {
    expect(
      redactMathPlannerReferences(`[${MINTED}] تذكّر، ثم q12-ABCDEF0123 و quiz-${MINTED}@2`),
    ).toBe('[ref] تذكّر، ثم ref و quiz-ref@2');
    const plain = 'q1 - 5 = 3 و [2, 5] و q1-abc';
    expect(redactMathPlannerReferences(plain)).toBe(plain);
  });

  test('leaves nothing of a reference that is attached, split or written another way', () => {
    const hidden = `X${MINTED}5 و${[...MINTED].join('\u200b')}ثم ${MINTED.replace('1-0', '١\u2011٠')}.`;
    expect(redactMathPlannerReferences(hidden)).toBe('Xref5 وrefثم ref.');
    // What the pieces around one leave behind is not another one.
    const nested = `${MINTED.slice(0, 5)}${MINTED}${MINTED.slice(5)}`;
    const left = redactMathPlannerReferences(nested);
    expect(left).toBe(`${MINTED.slice(0, 5)}ref${MINTED.slice(5)}`);
    expect(holdsMathPlannerReference(left, [MINTED])).toBe(false);
  });

  test('reads the escapes of a raw JSON answer, and keeps it readable', () => {
    const raw = `{"title":"X${MINTED.replace('-', '\\u200b\\u002d')} ثم \\n q1\\n${MINTED.slice(2)}","a":"\\neq"}`;
    const kept = redactMathPlannerReferences(raw, [MINTED]);
    expect(kept).toBe('{"title":"Xref ثم \\n ref","a":"\\neq"}');
    expect(JSON.parse(kept)).toEqual({ title: 'Xref ثم \n ref', a: '\neq' });
  });

  test('takes out the whole of an issued one, whatever separates its parts', () => {
    const issued = [MINTED, 'q2-1234567890'];
    for (const [text, kept] of [
      ['فكرة q1_0a1b2c3d4e.', 'فكرة ref.'],
      ['فكرة q10a1b2c3d4e', 'فكرة ref'],
      ['فكرة Q١ : 0A1B2C3D4E ثم', 'فكرة ref ثم'],
      ['فكرة 0a1b2c3d4e', 'فكرة ref'],
      ['العدد ١٢٣٤٥٦٧٨٩٠ هنا', 'العدد ref هنا'],
    ] as const) {
      expect(redactMathPlannerReferences(text, issued)).toBe(kept);
      expect(holdsMathPlannerReference(kept, issued)).toBe(false);
    }
    // A quote ends a string of JSON: the names and values around one stay apart.
    expect(redactMathPlannerReferences(`{"q1":"${DIGITS}","a":["q1","x"]}`, issued)).toBe(
      '{"q1":"ref","a":["q1","x"]}',
    );
  });

  test('reads across styled tags and still checks their attributes', () => {
    expect(redactMathPlannerReferences('q1-0a1b2<span dir="ltr">c3d4e</span>', [MINTED])).toBe(
      'ref<span dir="ltr"></span>',
    );
    for (const text of [
      'q1-0a1b2<span dir="ltr">c3d4e</span>',
      '<b title="' + MINTED + '">abc</b>',
      '<td>q1-0a1b2</td><td dir="ltr">c3d4e</td>',
    ]) {
      expect(holdsMathPlannerReference(text, [MINTED])).toBe(true);
      const raw = JSON.stringify({ text });
      const kept = JSON.parse(redactMathPlannerReferences(raw, [MINTED])).text;
      expect(kept).toContain('ref');
      expect(kept).not.toMatch(/0a1b2|c3d4e/);
    }
  });

  test('leaves ordinary text exactly as it is', () => {
    for (const text of LOOK_ALIKES) {
      expect(holdsMathPlannerReference(text, [MINTED, SECOND]), text).toBe(false);
      expect(redactMathPlannerReferences(text, [MINTED, SECOND])).toBe(text);
    }
    // The digits mean something only on the issued list.
    expect(redactMathPlannerReferences(`${DIGITS} و q1_${DIGITS}`)).toBe(
      `${DIGITS} و q1_${DIGITS}`,
    );
  });

  test('takes out an issued reference of any other form', () => {
    expect(redactMathPlannerReferences(`عنوان${SECOND}س`)).toBe(`عنوان${SECOND}س`);
    expect(redactMathPlannerReferences(`عنوان${SECOND}س`, [SECOND])).toBe('عنوانrefس');
    // The longer one first: no tail of it stays.
    expect(redactMathPlannerReferences('r-1-22', ['r-1', 'r-1-22'])).toBe('ref');
  });
});

describe('holdsMathPlannerReference', () => {
  test('reads every name and string of a value', () => {
    for (const value of [
      `س${MINTED}`,
      { a: [{ b: MINTED }] },
      { [`x${MINTED}`]: 1 },
      [[{ deep: { deeper: SECOND } }]],
    ])
      expect(holdsMathPlannerReference(value, [SECOND]), JSON.stringify(value)).toBe(true);
    for (const value of [undefined, null, 7, '', { a: ['q1', 'q2-1-abc12'] }])
      expect(holdsMathPlannerReference(value, [SECOND])).toBe(false);
  });
});
