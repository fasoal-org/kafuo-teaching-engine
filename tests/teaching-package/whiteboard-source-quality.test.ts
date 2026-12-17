import { describe, it, expect, vi } from 'vitest';
import {
  conflictingFigureFocus,
  auditMathQuiz,
  solveUnkeyedCheck,
  localQuizIssues,
  quizEvidence,
  missingNoteFacts,
  completeProofStem,
  proofStatements,
  mathQuestionRules,
  mathAttemptGuidance,
  mathAttemptReview,
  workedQuizGuidance,
} from '@/lib/server/teaching-package/whiteboard-episode/source-quality';
import { exerciseQuestionText } from '@/lib/server/teaching-package/attempt-quizzes';
import type { WhiteboardEpisodeContent } from '@openmaic/dsl';

describe('book-grounded Arabic math', () => {
  it('limits distinct attempts to the configured count and reports only coverage counts', () => {
    const points = [
      'context',
      '(11) private',
      '(12) private',
      '(13) private',
      '(14) private',
      '(١٤) private',
    ];
    expect(mathAttemptGuidance).toContain('Within the configured question count');
    expect(mathAttemptReview(points, 4, 4)).toBeUndefined();
    const excess = mathAttemptReview([...points, 'المثال ٢ (١٥) private'], 4, 4);
    expect(excess).toContain('additional numbered tasks beyond plan 1');
    expect(excess).not.toMatch(/private|context|11|١٥/);
    expect(mathAttemptReview(points, 4, 2)).toContain('planned 4, retained 2');
  });
  it('identifies potential recall by reference without exposing unrelated keys', () => {
    const references = [
      { tag: 'ITEM_1', item: { contentUnitId: 1, answer: 'private' } },
      { tag: 'ITEM_2', item: { contentUnitId: 2, answer: 'private' } },
    ];
    const guidance = workedQuizGuidance(
      [
        { type: 'whiteboard-episode', teachingRole: 'worked_example', sourceContentUnitIds: ['1'] },
        { type: 'whiteboard-episode', teachingRole: 'explanation', sourceContentUnitIds: ['2'] },
      ],
      references,
    );
    expect(guidance).toContain('ITEM_1');
    expect(guidance).toContain('frame as recall');
    expect(guidance).not.toMatch(/ITEM_2|private/);
    expect(workedQuizGuidance([], references)).toBe('');
    expect(mathQuestionRules).toContain('every defining condition and its reason');
    expect(mathQuestionRules).not.toContain('Match vertices by position');
  });
  it('grounds planned proofs only in exact cited theorem statements for the writer and verifier', async () => {
    const units = [
      { id: 'a', text: 'نظرية 2.1', subtype: 'DEFINITION' },
      { id: 'b', text: 'التعبير اللفظي: العبارة المطلوبة\nالبرهان: حل خاص', subtype: 'DEFINITION' },
      { id: 'c', text: 'نظرية 2.2', subtype: 'DEFINITION' },
      { id: 'd', text: 'التعبير اللفظي: عبارة أخرى', subtype: 'DEFINITION' },
      { id: 'e', text: 'برهان للنظرية ٢.١، ثم للنظرية 2.20' },
    ];
    const points = ['برهان للنظرية 2.1', 'برهان للنظرية ٢.٢'];
    const evidence = quizEvidence(units, ['e'], [], 1, points);
    expect(evidence.targets).toEqual([{ number: '2.1', statement: 'العبارة المطلوبة' }]);
    expect(quizEvidence(units, ['e'], []).targets).toBeUndefined();
    expect(quizEvidence(units, ['e'], [], 1, points.slice(1)).targets).toBeUndefined();
    const call = vi.fn().mockResolvedValue('[{"question":1,"issues":[]}]');
    const question = {
      id: '1',
      type: 'single' as const,
      question: 'ما التبرير؟',
      answer: ['A'],
      points: 1,
    };
    expect(await auditMathQuiz([question], evidence, call)).toEqual([]);
    expect(JSON.parse(call.mock.calls[0][1]).targets).toEqual(evidence.targets);
    expect(call.mock.calls[0][1]).not.toMatch(/حل خاص|عبارة أخرى/);
  });
  it('withholds the proposed key and rejects ambiguous, unsupported or mismatched blind solutions', async () => {
    const evidence = quizEvidence([{ id: 'a', text: 'التماثل' }], ['a'], []);
    const item = {
      id: 'q',
      type: 'single' as const,
      question: 'ما الخاصية؟',
      options: ['س', 'ص', 'ع', 'ل'].map((label, i) => ({ label, value: 'private' + i })),
      answer: ['private1'],
      analysis: 'private explanation',
    };
    const valid = { choice: 2, unique: true, grounded: true, reason: 'تماثل العلاقة' };
    const call = vi.fn().mockResolvedValue(JSON.stringify(valid));
    expect(await solveUnkeyedCheck([item], evidence, call)).toBe(true);
    expect(call.mock.calls[0]![1]).not.toContain('private');
    for (const invalid of [
      { ...valid, choice: 1 },
      { ...valid, unique: false },
      { ...valid, grounded: false },
      { ...valid, reason: '' },
      null,
    ]) {
      call.mockResolvedValueOnce(JSON.stringify(invalid));
      expect(await solveUnkeyedCheck([item], evidence, call)).toBe(false);
    }
    call.mockClear();
    expect(await solveUnkeyedCheck([item, item], evidence, call)).toBe(false);
    expect(await solveUnkeyedCheck([item], { ...evidence, source: [] }, call)).toBe(false);
    expect(call).not.toHaveBeenCalled();
  });
  it('keeps a proof separate from previous tasks and supplies only its theorem statement', () => {
    const text =
      'المثال 1 في كل من السؤالين الآتيين، بيّن أن المضلعين متطابقان.\nالمثال 2 إذا كان المضلعان متطابقين فأوجد مما يأتي:\nx (10) y (11) z (12) w (13)\nالمثال 3 أوجد قيمة كلّ من x, y في الأسئلة الآتية:\nالمثال 4 (17) برهان: اكتب برهانًا ذا عمودين للنظرية 3.3.\n(18) برهان: رتب العبارات.';
    const stem = exerciseQuestionText(text, 17, null, true)!;
    expect(stem).toBe('برهان: اكتب برهانًا ذا عمودين للنظرية 3.3.');
    const refs = proofStatements([
      { id: 't', text: 'نظرية 3.3', subtype: 'DEFINITION' },
      {
        id: 'u',
        text: 'نظرية الزاوية الثالثة\nالتعبير اللفظي: نص النظرية\nالبرهان: لا ينقل',
        subtype: 'DEFINITION',
      },
    ]);
    expect(completeProofStem(stem, refs)).toBe(stem + '\nنص النظرية');
  });
  it('rejects hidden figures, unsupported rationale and an incorrect vertex map', () => {
    expect(
      localQuizIssues({
        question: 'في الشكل المجاور إذا كان المثلث RSV مطابقاً للمثلث TVS، فما هي قيمتا x و y؟',
        analysis: 'الرأس S يتطابق مع الرأس S، حسب المرجع',
      }),
    ).toEqual(['unseen_figure', 'reference_instead_of_reason', 'vertex_order']);
    expect(localQuizIssues({ question: 'RSV ≅ TVS', analysis: 'الرأس S يناظر الرأس V' })).toEqual(
      [],
    );
  });
  it('passes only associated source visuals and rejects an incomplete verifier response', async () => {
    const evidence = quizEvidence(
      [
        { id: 'a', text: 'احسب' },
        { id: 'b', text: 'غير مرتبط' },
      ],
      ['a'],
      ['a', 'b'].map((id) => ({ id, pageNumber: 1, sourceContentUnitIds: [id], src: 'img' + id })),
    );
    const call = vi
      .fn()
      .mockResolvedValueOnce('[]')
      .mockResolvedValueOnce('[{"question":1,"issues":["wrong_distractor","wrong_source"]}]');
    const questions = [
      { id: '1', type: 'single' as const, question: 'احسب', answer: ['A'], points: 1 },
    ];
    expect(await auditMathQuiz(questions, evidence, call)).toEqual(['unverified']);
    expect(await auditMathQuiz(questions, evidence, call)).toEqual([
      'Q1 wrong_distractor',
      'Q1 wrong_source',
    ]);
    expect(call.mock.calls[0][1]).not.toContain('غير مرتبط');
    expect(call.mock.calls[0][2]).toEqual([{ id: 'a', src: 'imga' }]);
  });
  it('checks what is actually taught, not only the history citation', () => {
    const note =
      'تاريخ الرياضيات\nجوهان كارل فردريك\nجاوس (1777م – 1855م) قدّم رمز التطابق. برهان النظرية الأساسية في الجبر.';
    const episode = (say: string) =>
      ({ program: { steps: [{ say, ops: [] }] } }) as unknown as WhiteboardEpisodeContent;
    expect(missingNoteFacts(episode('قدّم جاوس رمز التطابق'), [note])).toEqual([note]);
    expect(missingNoteFacts(episode(note), [note])).toEqual([]);
    expect(missingNoteFacts(episode(note.replace('كارل ', '')), [note])).toEqual([note]);
    expect(missingNoteFacts(episode(note.replace('الجبر', 'الْجَبْر')), [note])).toEqual([]);
  });
});

it('checks substitution and the actual value produced by skipping division', () => {
  const question = {
    type: 'single' as const,
    question: 'إذا كانت المعادلة ٢x + ١ = ٩، فما قيمة x؟',
    analysis: 'الخيار (ب) خطأ ناتج عن نسيان القسمة على ٢.',
    answer: ['B'],
    options: [
      { value: 'A', label: 'x = 4' },
      { value: 'B', label: 'x = 5' },
      { value: 'C', label: 'x = 8' },
    ],
  };
  expect(localQuizIssues(question)).toEqual(['wrong_answer', 'wrong_distractor']);
  expect(
    localQuizIssues({
      ...question,
      answer: ['A'],
      analysis: question.analysis.replace('(ب)', '(ج)'),
    }),
  ).toEqual([]);
});

it('detects a second valid name for a polygon in reverse order', () => {
  const q = {
    type: 'single' as const,
    question: 'كيف نكتب اسم هذا المضلع؟',
    analysis: 'وفقاً للنص المرجعي',
    answer: ['A'],
    options: [
      { value: 'A', label: 'GFED' },
      { value: 'B', label: 'GDEF' },
    ],
  };
  expect(localQuizIssues(q)).toEqual(['reference_instead_of_reason', 'ambiguous']);
  expect(
    localQuizIssues({ ...q, question: 'كيف نكتب اسم المضلع باتجاه عقارب الساعة؟', analysis: '' }),
  ).toEqual([]);
});

it('rejects a missing solution without substituting x for a different requested expression', () => {
  const q = {
    type: 'single' as const,
    question: 'إذا كانت ٢x + ١ = ٩، فما قيمة x؟',
    analysis: '',
    answer: ['A'],
    options: [
      { label: '٥', value: 'A' },
      { label: '٨', value: 'B' },
    ],
  };
  expect(localQuizIssues(q)).toEqual(['wrong_answer']);
  expect(localQuizIssues({ ...q, question: q.question.replace('قيمة x', 'قيمة x + 1') })).toEqual(
    [],
  );
  expect(localQuizIssues({ ...q, options: [{ label: '٤', value: 'A' }, q.options[1]!] })).toEqual(
    [],
  );
});

it('distinguishes an unordered corresponding edge from a wrong pair', () => {
  const question = '△RSV ≅ △TVS';
  expect(localQuizIssues({ question, analysis: 'RS يناظر الضلع VT' })).toEqual([]);
  expect(localQuizIssues({ question, analysis: 'RV يناظر الضلع TV' })).toContain('side_order');
});
it('a starting vertex alone does not specify direction and digits can duplicate the key', () => {
  const q = {
    type: 'single' as const,
    answer: ['A'],
    analysis: '',
    question: 'اكتب اسم المضلع بدءًا من G',
    options: [
      { value: 'A', label: 'GFED' },
      { value: 'B', label: 'G، D، E، F' },
    ],
  };
  expect(localQuizIssues(q)).toContain('ambiguous');
  expect(
    localQuizIssues({
      ...q,
      question: 'كم مرة؟',
      options: [
        { value: 'A', label: '١٢' },
        { value: 'B', label: '12' },
      ],
    }),
  ).toContain('ambiguous');
});

it('separates a standalone theorem proof even with a plural example header and no colon', () => {
  const stem = exerciseQuestionText(
    'أوجد قيمة كل من المتغيرات الآتية:\nالأمثلة ١–٣ (١٧) اكتب برهانًا ذا عمودين للنظرية ٣.٣.',
    17,
    null,
    true,
  );
  expect(stem).toContain('اكتب برهان');
  expect(stem).not.toContain('المتغيرات');
});

it('requires distinct regions for opposite features of the same plot', () => {
  const horizontal = { x: 0, y: 0.6, w: 1, h: 0.05 };
  const vertical = { x: 0.3, y: 0, w: 0.05, h: 1 };
  const check = (focus: typeof horizontal) =>
    conflictingFigureFocus({
      steps: [
        {
          ops: [
            { op: 'image', id: 'plot' },
            {
              op: 'spotlight',
              target: 'plot',
              cue: { text: 'horizontal line' },
              focus: horizontal,
            },
            { op: 'laser', target: 'plot', cue: { text: 'vertical line' }, focus },
          ],
        },
      ],
    } as unknown as WhiteboardEpisodeContent['program']);
  expect(check(horizontal)).toBe('/program/steps/0/ops/2/target');
  expect(check(vertical)).toBeNull();
});
