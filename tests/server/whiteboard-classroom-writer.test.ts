import { formalPassages } from '@/lib/server/speech/whiteboard-saudi';
import {
  bindEpisodeAnchors,
  saudiSpeechPatch,
} from '@/lib/server/teaching-package/whiteboard-episode/writer-repair';
import { whiteboardRegisterDrift } from '@/lib/server/speech/whiteboard-saudi';
import { describe, expect, it, vi } from 'vitest';
import {
  generateClassroomWhiteboardEpisode,
  prioritizeMathChecks,
  whiteboardFigureInputs,
  SPEECH_REGISTER_MAX_ATTEMPTS,
  type ClassroomWhiteboardWriterOptions,
} from '@/lib/server/classroom-generation';
import { resolveSpeechRegisterPolicy } from '@/lib/server/speech/register-policy';
import type { SceneOutline } from '@/lib/types/generation';

const outline: SceneOutline = {
  id: 'outline',
  type: 'whiteboard-episode',
  order: 1,
  title: 'تكوين غاز الأوزون',
  teachingRole: 'explanation',
  description: 'Explains the process',
  keyPoints: [],
};
const opts: ClassroomWhiteboardWriterOptions = {
  episodeId: 'episode',
  language: 'ar-SA',
  digitStyle: 'arabic-indic',
  registerPolicy: null,
};

function reply(text: string, label = '12.5 H2O', report?: string) {
  return JSON.stringify({
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: {
      episodeId: 'episode',
      lang: 'ar-SA',
      title: outline.title,
      steps: [
        {
          title: 'نوضح العملية',
          say: text,
          sentences: [{ id: 'voice', text }],
          ops: [{ op: 'write', x: 20, y: 40, text: label }],
        },
      ],
    },
    ...(report
      ? {
          scientificIssueReports: [
            {
              type: 'scientific_issue_report',
              category: 'scientific_inaccuracy',
              suspectedContent: report,
              proposedCorrection: 'The supported value.',
              explanation: 'The text states it.',
            },
          ],
        }
      : {}),
  });
}

describe('classroom whiteboard Writer', () => {
  it('keeps duplicate sentence values out of diagnostics and correction instructions', async () => {
    const bad = JSON.parse(reply('شرح.'));
    const step = bad.program.steps[0];
    step.sentences = [
      { id: 'private-text', text: 'شرح.' },
      { id: 'private-text', text: 'تابع.' },
    ];
    delete step.say;
    const call = vi
      .fn()
      .mockResolvedValueOnce(JSON.stringify(bad))
      .mockResolvedValueOnce(reply('شرح.'));
    const onAttemptIssues = vi.fn();
    await generateClassroomWhiteboardEpisode(outline, call, { ...opts, onAttemptIssues });
    expect(onAttemptIssues.mock.calls[0][1]).toMatchObject({
      reason: 'duplicate sentence id',
      path: '/program/steps/0/sentences/1/id',
      next: 'rewrite',
    });
    expect(JSON.stringify(onAttemptIssues.mock.calls)).not.toContain('private-text');
    expect(call.mock.calls[1][2]).not.toContain('private-text');
  });
  it('repairs just one coordinate without changing narration or source evidence', async () => {
    const bad = JSON.parse(reply('نقرأ القيمة.', undefined, 'original'));
    bad.program.steps[0].ops[0].x = 'bad';
    const call = vi
      .fn()
      .mockResolvedValueOnce(JSON.stringify(bad))
      .mockResolvedValueOnce('{"value":21}');
    const onAttemptIssues = vi.fn();
    const result = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      scientificIssueReporting: true,
      onAttemptIssues,
    });
    expect(call).toHaveBeenCalledTimes(2);
    expect(call.mock.calls[1][2]).not.toContain('original');
    expect(result.content.program.steps[0]).toMatchObject({
      say: 'نقرأ القيمة.',
      ops: [{ x: 21, y: 40 }],
    });
    expect(result.scientificIssueReports).toMatchObject([{ suspectedContent: 'original' }]);
    expect(onAttemptIssues.mock.calls[0][1]).toMatchObject({
      field: 'x',
      path: '/program/steps/0/ops/0',
      next: 'patch',
    });
  });
  it('rejects broad edits from the patch and keeps one full retry', async () => {
    const clean = reply('نقرأ القيمة.');
    const call = vi
      .fn()
      .mockResolvedValueOnce(clean.replace('"x":20', '"x":null'))
      .mockResolvedValueOnce('{"value":12,"say":"injected"}')
      .mockResolvedValueOnce(clean);
    const onAttemptIssues = vi.fn();
    const result = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      onAttemptIssues,
    });
    expect(call).toHaveBeenCalledTimes(3);
    expect(onAttemptIssues.mock.calls[1][1]).toMatchObject({ mode: 'patch', next: 'rewrite' });
    expect(result.content.program.steps[0]).toMatchObject({
      say: 'نقرأ القيمة.',
      ops: [{ x: 20 }],
    });
  });
  it('runs one scene-actions call and uses the existing source digit rule only on visible notation', async () => {
    const call = vi.fn().mockResolvedValue(reply('نقرأ القيمة.'));
    const output = await generateClassroomWhiteboardEpisode(outline, call, opts);
    expect(call).toHaveBeenCalledOnce();
    expect(call.mock.calls[0]![0]).toBe('scene-actions');
    expect(output.content.program.steps[0]).toMatchObject({
      say: 'نقرأ القيمة.',
      sentences: [{ text: 'نقرأ القيمة.' }],
      ops: [{ text: '١٢٫٥ H2O' }],
    });
  });

  it('avoids a provider retry for derived narration and a forced repeated anchor', async () => {
    const text = 'نرسم المستقيم ثم نحدد الميل ونرسم نقطة ثانية.';
    const payload = JSON.parse(reply(text, 'الميل'));
    const step = payload.program.steps[0];
    delete step.say;
    step.ops[0].id = 'label';
    step.ops[0].cue = { sentenceId: 'voice', text: 'الميل' };
    step.ops.push({ op: 'laser', target: 'label', cue: { sentenceId: 'voice', text: 'نرسم' } });
    const call = vi.fn().mockResolvedValue(JSON.stringify(payload));
    const output = await generateClassroomWhiteboardEpisode(outline, call, opts);
    expect(call).toHaveBeenCalledOnce();
    expect(output.content.program.steps[0]?.say).toBe(text);
    expect(output.content.program.steps[0]?.ops[1]?.cue?.occurrence).toBe(2);
  });

  it('repairs a missing anchor on the final rewrite once and rechecks the complete episode', async () => {
    const draft = JSON.parse(reply('نرسم المثلث.'));
    draft.program.steps[0].ops[0].cue = { sentenceId: 'voice', text: 'الدائرة' };
    const model = (text: string) =>
      vi
        .fn()
        .mockResolvedValueOnce('{}')
        .mockResolvedValueOnce('{}')
        .mockResolvedValueOnce(JSON.stringify(draft))
        .mockResolvedValue(JSON.stringify({ cue: { sentenceId: 'voice', text } }));
    const call = model('المثلث');
    const result = await generateClassroomWhiteboardEpisode(outline, call, opts);
    expect(call).toHaveBeenCalledTimes(4);
    expect(result.content.program.steps[0]?.say).toBe('نرسم المثلث.');
    const bad = model('المربع');
    await expect(generateClassroomWhiteboardEpisode(outline, bad, opts)).rejects.toMatchObject({
      code: 'WHITEBOARD_WRITER_INVALID_PROGRAM',
    });
    expect(bad).toHaveBeenCalledTimes(4);
  });

  it('rerolls malformed and leaking replies in the shared allowance, retaining only the accepted report', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce('{"type":"whiteboard-episode"')
      .mockResolvedValueOnce(reply('نقرأ القيمة. <break time="1s"/>', undefined, 'discarded'))
      .mockResolvedValueOnce(reply('نقرأ القيمة.', undefined, 'accepted'));
    const onAttemptIssues = vi.fn();
    const output = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      scientificIssueReporting: true,
      onAttemptIssues,
    });
    expect(call.mock.calls.map(([stage]) => stage)).toEqual(Array(3).fill('scene-actions'));
    expect(call.mock.calls[1]![2]).toContain('WHITEBOARD_WRITER_INVALID_JSON');
    expect(call.mock.calls[2]![2]).toContain('WHITEBOARD_WRITER_INTERNAL_LEAK');
    expect(onAttemptIssues.mock.calls).toEqual([
      [
        ['WHITEBOARD_WRITER_INVALID_JSON'],
        expect.objectContaining({ attempt: 1, next: 'rewrite' }),
      ],
      [
        ['WHITEBOARD_WRITER_INTERNAL_LEAK'],
        expect.objectContaining({ attempt: 2, next: 'rewrite' }),
      ],
    ]);
    expect(output.scientificIssueReports).toMatchObject([{ suspectedContent: 'accepted' }]);
    expect(output.content).not.toHaveProperty('scientificIssueReports');
  });

  it('never falls back to slides or exceeds the shared allowance for invalid content', async () => {
    const call = vi.fn().mockResolvedValue(reply('[[CONTENT_UNIT u-1]]'));
    await expect(generateClassroomWhiteboardEpisode(outline, call, opts)).rejects.toMatchObject({
      code: 'WHITEBOARD_WRITER_INTERNAL_LEAK',
    });
    expect(call).toHaveBeenCalledTimes(SPEECH_REGISTER_MAX_ATTEMPTS);
    expect(call.mock.calls.every(([stage]) => stage === 'scene-actions')).toBe(true);
  });

  it('does not spend another model call on a route failure', async () => {
    const failure = new Error('route interrupted');
    const call = vi.fn().mockRejectedValue(failure);
    await expect(generateClassroomWhiteboardEpisode(outline, call, opts)).rejects.toBe(failure);
    expect(call).toHaveBeenCalledOnce();
  });

  it('recognizes a delivery tag split across the sentences that form a clip', async () => {
    const response = JSON.parse(reply('نقرأ القيمة.'));
    response.program.steps[0].sentences = [
      { id: 'first', text: 'نقرأ القيمة. <break' },
      { id: 'second', text: 'time="1s"/>' },
    ];
    response.program.steps[0].say = 'نقرأ القيمة. <break time="1s"/>';
    const call = vi.fn().mockResolvedValue(JSON.stringify(response));
    await expect(generateClassroomWhiteboardEpisode(outline, call, opts)).rejects.toMatchObject({
      code: 'WHITEBOARD_WRITER_INTERNAL_LEAK',
      path: '/program/steps/0/say',
    });
  });

  it('feeds the accepted program through the existing learner-first validator', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(reply('فيصبح سين يساوي أربعة.', 'x = 4'))
      .mockResolvedValueOnce(reply('فيصبح إكس يساوي أربعة.', 'x = 4'));
    const onAttemptIssues = vi.fn();
    const output = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      learnerFirst: true,
      onAttemptIssues,
    });
    expect(call).toHaveBeenCalledTimes(2);
    expect(call.mock.calls[1]![2]).toContain('SYMBOL_READING_ARABIC_NAME');
    expect(output.content.program.steps[0]?.say).toBe('فيصبح إكس يساوي أربعة.');
  });

  it('uses the shared register and signposting check for episode narration', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(
        reply('السلام عليكم، اليوم بنشرح كيف يتكوّن غاز الأوزون في الجو بشكل مبسط.'),
      )
      .mockResolvedValueOnce(
        reply('كيف يتكوّن غاز الأوزون؟ الأشعة فوق البنفسجية تفكك الأكسجين عشان يتحد من جديد.'),
      );
    const onAttemptIssues = vi.fn();
    const output = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      registerPolicy: resolveSpeechRegisterPolicy({ language: 'ar-SA', subjectCode: 'CHEMISTRY' }),
      signposting: {
        outline,
        ctx: {
          pageIndex: 2,
          totalPages: 3,
          allTitles: ['قصة مادتين', outline.title, 'قياس الأوزون'],
        },
      },
      onAttemptIssues,
    });
    expect(call).toHaveBeenCalledTimes(2);
    expect(onAttemptIssues.mock.calls[0]![0]).toContain('REPEATED_GREETING');
    expect(output.content.program.steps[0]?.say).toContain('تفكك الأكسجين');
  });
});

describe('Saudi whiteboard explanations', () => {
  const passage = [
    'الحين شوفوا الرسم اللي قدامكم.',
    'معادلة المستقيم الأفقي هي واي يساوي بي، حيث بي مقطع المحور واي له.',
    'يعني العدد بي هو قيمة واي عند تقاطع المستقيم مع محور واي، وقيمة واي ثابتة على المستقيم بينما تتغير إكس.',
  ];
  function multi() {
    const result = JSON.parse(reply(passage.join(' '), 'المستقيم الأفقي'));
    result.program.steps[0].sentences = passage.map((text, i) => ({ id: 'voice' + i, text }));
    return JSON.stringify(result);
  }
  it('asks for sustained spoken syntax and retries a formal explanation after a Saudi opener', async () => {
    const good =
      'لو حرّكنا النقطة يمين أو يسار، وش اللي يتغيّر؟ إكس تتغيّر، بس واي تبقى مثل ما هي.';
    const call = vi
      .fn()
      .mockResolvedValueOnce(multi())
      .mockResolvedValueOnce(reply(good, 'المستقيم الأفقي'));
    const onAttemptIssues = vi.fn();
    const accepted = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      registerPolicy: resolveSpeechRegisterPolicy({ language: 'ar', subjectCode: 'MATH' }),
      onAttemptIssues,
    });
    expect(call.mock.calls[0]![1]).toContain('Saudi whiteboard classroom speech');
    expect(onAttemptIssues.mock.calls[0]![0]).toContain('FORMAL_NARRATION');
    expect(call.mock.calls[1]![2]).toContain('حيث بي');
    expect(accepted.content.program.steps[0]?.say).toBe(good);
  });
  it('retains register evidence after an intervening malformed program', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(multi())
      .mockResolvedValueOnce('{}')
      .mockResolvedValueOnce(reply('شوفوا هذي النقطة، وش اللي تغيّر؟'));
    await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      registerPolicy: resolveSpeechRegisterPolicy({ language: 'ar', subjectCode: 'MATH' }),
    });
    expect(call.mock.calls[2]![2]).toContain('حيث بي');
    expect(call.mock.calls[2]![2]).toContain('وسط الحل');
    expect(call.mock.calls[2]![2]).toContain('Fix the indicated Writer check');
  });
  it('does not push Saudi speech into an Arabic language lesson', async () => {
    const call = vi.fn().mockResolvedValue(multi());
    await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      registerPolicy: resolveSpeechRegisterPolicy({ language: 'ar', subjectCode: 'ARABIC' }),
    });
    expect(call).toHaveBeenCalledOnce();
    expect(call.mock.calls[0]![1]).not.toContain('Saudi whiteboard classroom speech');
  });
  it('preserves accurate formula readings and quotations while checking later prose', () => {
    const reading = 'واي يساوي ثلاثة إكس زائد خمسة على اثنين.';
    expect(
      whiteboardRegisterDrift([...Array(6).fill(reading), ...passage.map((t) => '«' + t + '»')]),
    ).toBeUndefined();
    expect(
      whiteboardRegisterDrift([
        'طيب الحين نقدر نشوف هذي النقطة.',
        ...Array(5).fill('المستقيم الأفقي يقطع المحور الرأسي عند نقطة واحدة فقط.'),
      ])?.code,
    ).toBe('FORMAL_NARRATION');
  });
});

it('prioritizes checks without changing source data and scopes writer pixels by selection and unit', () => {
  const images = ['a', 'b', 'c'].map((id, i) => ({
    id,
    src: 'pixels-' + id,
    pageNumber: 1,
    visionPriority: i,
    sourceRole: i === 0 ? 'UNDERSTANDING_CHECK' : 'OTHER',
    sourceContentUnitIds: [i === 2 ? 'other' : 'check'],
  }));
  expect(prioritizeMathChecks(images)[0]?.visionPriority).toBeGreaterThan(2);
  expect(images[0]?.visionPriority).toBe(0);
  const figures = ['a', 'c', 'guide'].map((id) => ({ id, servingPath: '/' + id }));
  expect(whiteboardFigureInputs(images, figures, ['check'])).toEqual([
    { id: '/a', src: 'pixels-a' },
  ]);
  expect(whiteboardFigureInputs(images, figures, [])).toEqual([]);
});

it('repairs a long spoken explanation while preserving the original board, cue and values', async () => {
  const lines = Array(5).fill('المستقيم الأفقي يقطع المحور الرأسي عند نقطة واحدة فقط.');
  expect(Array.from(formalPassages([...lines, ...lines])).map((p) => p.indices.at(-1))).toEqual([
    4, 5, 6, 7, 8, 9,
  ]);
  lines.push('القيمة ثلاثة.');
  const data = JSON.parse(reply(lines.join(' '), 'المستقيم'));
  const step = data.program.steps[0];
  step.sentences = lines.map((text, i) => ({ id: 's' + i, text }));
  step.ops[0].cue = { sentenceId: 's0', text: 'المستقيم' };
  const raw = JSON.stringify(data);
  const fix = saudiSpeechPatch(raw, [])!;
  for (const changed of [raw.replace('المستقيم', 'الخط'), raw.replace('ثلاثة', 'خمسة')]) {
    const sentences = JSON.parse(changed)
      .program.steps[0].say.split('. ')
      .map((s: string) => s + '.');
    expect(() => fix.apply(JSON.stringify({ sentences }))).toThrow();
  }
  for (const [original, changed] of [
    ['سالب ثلاثة', 'موجب ثلاثة'],
    ['إكس ناقص ثلاثة', 'واي ناقص ثلاثة'],
    ['x − ٣', 'x + ٣'],
    ['١٫٥', '١٥'],
  ] as const) {
    const candidate = JSON.parse(raw);
    candidate.program.steps[0].sentences[2].text += ' ' + original;
    const patch = saudiSpeechPatch(JSON.stringify(candidate), [])!;
    const edited = [...lines];
    edited[2] += ' ' + changed;
    expect(() => patch.apply(JSON.stringify({ sentences: edited }))).toThrow();
    edited[2] = lines[2] + ' ' + original;
    expect(() => patch.apply(JSON.stringify({ sentences: edited }))).not.toThrow();
  }
  const sentences = [...lines];
  sentences[2] = 'شوفوا المستقيم الأفقي، وين يقطع المحور الرأسي؟ عند نقطة واحدة بس.';
  const call = vi
    .fn()
    .mockResolvedValueOnce(raw)
    .mockResolvedValueOnce(JSON.stringify({ sentences }));
  const result = await generateClassroomWhiteboardEpisode(outline, call, {
    ...opts,
    registerPolicy: resolveSpeechRegisterPolicy({ language: 'ar', subjectCode: 'MATH' }),
  });
  expect(call).toHaveBeenCalledTimes(2);
  expect(result.content.program.steps[0]?.say).toBe(sentences.join(' '));
  expect(result.content.program.steps[0]?.ops[0]?.cue).toEqual(step.ops[0].cue);
});

it('requests missing history details inside the existing retry budget', async () => {
  const note = 'ولد كارل فريدريش جاوس عام 1777 وتوفي عام 1855.';
  const call = vi
    .fn()
    .mockResolvedValueOnce(reply('نتعرف على جاوس.', 'جاوس'))
    .mockResolvedValueOnce(reply('نتعرف على جاوس.', note));
  await generateClassroomWhiteboardEpisode(outline, call, { ...opts, sourceNotes: [note] });
  expect(call).toHaveBeenCalledTimes(2);
  expect(call.mock.calls[1]!.join(' ')).toContain('Restore the entire printed historical note');
});

describe('native timed interaction contract', () => {
  const questions = { items: [], required: true, subject: 'MATH' };
  const check = { afterStepId: 'ask', seconds: 45, prompt: 'احسب 12 + 7', answer: '19' };
  function response(checks: unknown, words = 'كم يكون المجموع؟') {
    const input = JSON.parse(reply(words, '12 + 7'));
    input.program.steps[0].id = 'ask';
    input.program.steps.push({
      id: 'answer',
      title: 'الحل',
      sentences: [{ id: 'solution', text: 'الناتج تسعة عشر.' }],
      ops: [],
    });
    return JSON.stringify({ ...input, checks });
  }
  it('rejects manual stops and solution disclosures in non-prose ink before a graded hold', async () => {
    const { checkedQuestions } =
      await import('@/lib/server/teaching-package/whiteboard-episode/questions');
    const program = JSON.parse(response([check])).program;
    const ask = program.steps[0];
    ask.say = 'كم يكون المجموع؟';
    expect(checkedQuestions(program, [check], questions).size).toBe(1);
    for (const ink of [
      { op: 'table', rows: [['الجواب', '19']] },
      { op: 'transform', latex: 'x = 19' },
      { op: 'image', alt: 'الجواب 19' },
      { op: 'connector', label: 'الجواب 19' },
    ]) {
      ask.ops = [ink];
      expect(() => checkedQuestions(program, [check], questions)).toThrow();
    }
    ask.ops = [];
    for (const text of ['وقفوا المقطع الحين', 'Pause this recording']) {
      ask.say = text;
      expect(() => checkedQuestions(program, [], { items: [], required: false })).toThrow();
    }
  });
  it('splits measured speech runs and delivers the timer without a key', async () => {
    const call = vi.fn().mockResolvedValue(response([check]));
    const episode = await generateClassroomWhiteboardEpisode(outline, call, { ...opts, questions });
    expect(call).toHaveBeenCalledTimes(1);
    const { episodeActions } =
      await import('@/lib/server/teaching-package/whiteboard-episode/questions');
    const { learnerActivityAction } = await import('@/lib/delivery/interactive-compatibility');
    const actions = episodeActions('scene', episode);
    expect(actions).toMatchObject([
      { type: 'speech', text: 'كم يكون المجموع؟' },
      { type: 'activity', authority: { source: 'calculation' }, key: { value: '19' } },
      { type: 'speech', text: 'الناتج تسعة عشر.' },
    ]);
    const delivered = learnerActivityAction({ ...actions[1] });
    expect(delivered.timer).toEqual({ durationMs: 45000, extensionMs: 23000, maxExtensions: 1 });
    expect(delivered).not.toHaveProperty('key');
    expect(delivered).not.toHaveProperty('authority');
    expect(episode.content).not.toHaveProperty('checks');
  });
  it.each([
    [],
    [check, check],
    [{ ...check, answer: '20' }],
    [{ ...check, seconds: 0 }],
    [{ ...check, afterStepId: 'missing' }],
  ])('rejects an invalid or missing question before accepting a rewrite %#', async (...args) => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(response(args))
      .mockResolvedValue(response([check]));
    const episode = await generateClassroomWhiteboardEpisode(outline, call, { ...opts, questions });
    expect(episode.checks?.size).toBe(1);
    expect(call).toHaveBeenCalledTimes(2);
  });
  it('requires a graded stop for a calculation and rejects early answer ink', async () => {
    const { nativeQuestionScope, checkedQuestions } =
      await import('@/lib/server/teaching-package/whiteboard-episode/questions');
    const scope = nativeQuestionScope(
      { ...outline, teachingRole: 'worked_example', sourceContentUnitIds: ['one'] },
      undefined,
      [{ id: 'one', subtype: 'CHECK_UNDERSTANDING', text: 'أوجد قيمة الزاوية' }],
      'MATH',
    );
    const program = JSON.parse(response([])).program;
    expect(() => checkedQuestions(program, [{ afterStepId: 'ask', think: true }], scope)).toThrow();
    program.steps[0].ops[0].text = '12 + 7 = 19';
    expect(() => checkedQuestions(program, [check], scope)).toThrow();
  });
  it('supports a choice bound to the exact approved guide item', async () => {
    const { checkedQuestions } =
      await import('@/lib/server/teaching-package/whiteboard-episode/questions');
    const program = JSON.parse(response([])).program;
    const item = {
      contentUnitId: 'u-1',
      number: 1,
      letter: 'A',
      display: '1A',
      answer: { type: 'number' as const, value: 12, unit: 'سم' },
      questionText: 'أوجد طول ضلع المربع الذي محيطه 48 سم',
    };
    const rows = [
      {
        afterStepId: 'ask',
        prompt: 'حل السؤال 1A: ما طول الضلع؟',
        item: 0,
        seconds: 60,
        labels: ['12 سم', '24 سم'],
        answer: 0,
      },
    ];
    expect(
      checkedQuestions(program, rows, { ...questions, items: [item] }).get('ask'),
    ).toMatchObject({
      inputType: 'choice',
      authority: { source: 'guide_item' },
      key: { values: ['A'] },
    });
  });
  it('replaces a verbal-only stop with a learner-controlled proof boundary', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(response([], 'وقفوا المقطع الحين وجرّبوا.'))
      .mockResolvedValue(response([{ afterStepId: 'ask', think: true }]));
    const episode = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      questions: { ...questions, required: false },
    });
    expect(episode.checks?.get('ask')).toMatchObject({ type: 'pause', resume: 'learner' });
  });
});

it('asks for distinct live targets for opposite lines on one raster, preserving overview cues', async () => {
  const text = 'الخط الأفقي ثم الخط الرأسي';
  const data = JSON.parse(reply(text));
  const step = data.program.steps[0];
  const image = { op: 'image', id: 'graph', x: 100, y: 100, w: 500, h: 500, src: 'figure' };
  const cue = (target: string, text: string) => ({
    op: 'spotlight',
    target,
    cue: { sentenceId: 'voice', text },
  });
  step.ops = [image, cue('graph', 'الخط الأفقي'), cue('graph', 'الخط الرأسي')];
  const wrong = JSON.stringify(data);
  step.ops = [
    image,
    { op: 'line', id: 'h', x1: 100, y1: 350, x2: 600, y2: 350 },
    cue('h', 'الخط الأفقي'),
    { op: 'line', id: 'v', x1: 270, y1: 100, x2: 270, y2: 600 },
    cue('v', 'الخط الرأسي'),
  ];
  const call = vi.fn().mockResolvedValueOnce(wrong).mockResolvedValue(JSON.stringify(data));
  const accepted = await generateClassroomWhiteboardEpisode(outline, call, {
    ...opts,
    approvedSourceAssets: [{ ref: 'figure' }],
  });
  expect(call).toHaveBeenCalledTimes(2);
  expect(
    accepted.content.program.steps[0]!.ops.filter((op) => op.op === 'spotlight'),
  ).toMatchObject([{ target: 'h' }, { target: 'v' }]);
});

describe('step-wide correction of backwards pen cues', () => {
  const cue = (text: string) => ({ sentenceId: 'voice', text });
  function backwards() {
    const data = JSON.parse(reply('نرسم الرأس ثم الضلع ثم الزاوية.'));
    const step = data.program.steps[0];
    step.ops = ['الرأس', 'الضلع', 'الزاوية'].map((text, i) => ({
      ...step.ops[0],
      id: 'part' + i,
      y: 40 + i * 60,
      text,
      cue: cue(['الزاوية', 'الضلع', 'الرأس'][i]!),
    }));
    step.ops.push({ op: 'laser', target: 'part2', cue: 'same' });
    return JSON.stringify(data);
  }
  it('fixes multiple inversions in one patch and preserves speech, positions and shared references', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(backwards())
      .mockResolvedValueOnce(
        JSON.stringify({
          edits: [
            { operation: 1, cue: cue('الرأس') },
            { operation: 3, cue: cue('الزاوية') },
          ],
        }),
      );
    const output = await generateClassroomWhiteboardEpisode(outline, call, opts);
    expect(call).toHaveBeenCalledTimes(2);
    expect(call.mock.calls[1]?.[2]).toContain('all cue inversions');
    const step = output.content.program.steps[0]!;
    expect(step.say).toBe('نرسم الرأس ثم الضلع ثم الزاوية.');
    expect(step.ops).toMatchObject([
      { id: 'part0', y: 40, cue: cue('الرأس') },
      { id: 'part1', y: 100, cue: cue('الضلع') },
      { id: 'part2', y: 160, cue: cue('الزاوية') },
      { target: 'part2', cue: cue('الزاوية') },
    ]);
  });
  it.each(
    [
      [{ operation: 1, cue: cue('الرأس'), x: 0 }],
      [
        { operation: 1, cue: cue('الرأس') },
        { operation: 1, cue: cue('الرأس') },
      ],
      [{ operation: 4, cue: cue('الرأس') }],
      [{ operation: 2, cue: cue('الزاوية') }],
      [{ operation: 3, cue: cue('غائبة') }],
    ].map((edits) => ({ edits })),
  )('revalidates and rewrites instead of accepting unsafe edits %#', async (patch) => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(backwards())
      .mockResolvedValueOnce(JSON.stringify(patch))
      .mockResolvedValueOnce(reply('شرح صحيح.'));
    const result = await generateClassroomWhiteboardEpisode(outline, call, opts);
    expect(call).toHaveBeenCalledTimes(3);
    expect(result.content.program.steps[0]?.say).toBe('شرح صحيح.');
  });
});

describe('writer word binding before strict validation', () => {
  function draft(text: string, cues: unknown[]) {
    const data = JSON.parse(reply(text));
    const step = data.program.steps[0];
    step.ops = cues.map((cue, i) => ({ ...step.ops[0], id: 'ink' + i, y: 40 + 50 * i, cue }));
    return JSON.stringify(data);
  }
  it('uses both neighbours to bind a unique middle mention and its followers locally', async () => {
    const text = 'ضلع ثم رأس ثم ضلع ثم زاوية ثم ضلع';
    const raw = draft(text, [
      { text: 'رأس' },
      { text: 'ضلع', occurrence: 4 },
      'same',
      { text: 'زاوية' },
    ]);
    const call = vi.fn().mockResolvedValue(raw);
    const step = (await generateClassroomWhiteboardEpisode(outline, call, opts)).content.program
      .steps[0]!;
    expect(call).toHaveBeenCalledOnce();
    expect(step.say).toBe(text);
    expect(step.ops.map((o) => o.cue?.occurrence)).toEqual([undefined, 2, 2, undefined]);
    expect(step.ops.map((o) => 'id' in o && o.id)).toEqual(['ink0', 'ink1', 'ink2', 'ink3']);
  });
  it('repairs an impossible ordinal for a single exact match without another call', async () => {
    const call = vi
      .fn()
      .mockResolvedValue(draft('نحدد الزاوية.', [{ text: 'الزاوية', occurrence: 9 }]));
    const output = await generateClassroomWhiteboardEpisode(outline, call, opts);
    expect(call).toHaveBeenCalledOnce();
    expect(output.content.program.steps[0]?.ops[0]?.cue).toMatchObject({
      text: 'الزاوية',
      occurrence: 1,
    });
  });
  it('requires a choice for ambiguous mentions and derives the occurrence from the chosen word', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(draft('ضلع ثم ضلع', [{ text: 'ضلع', occurrence: 3 }]))
      .mockResolvedValueOnce(JSON.stringify({ edits: [{ operation: 1, words: [3, 3] }] }));
    const result = await generateClassroomWhiteboardEpisode(outline, call, opts);
    expect(call).toHaveBeenCalledTimes(2);
    expect(result.content.program.steps[0]?.ops[0]?.cue).toEqual({
      sentenceId: 'voice',
      text: 'ضلع',
      occurrence: 2,
    });
  });
  it('resolves a backwards pair with exact inclusive word ranges, keeping operation order', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(
        draft('نرسم الضلع ثم الزاوية', [{ text: 'الزاوية' }, { text: 'الضلع' }]),
      )
      .mockResolvedValueOnce(
        JSON.stringify({
          edits: [
            { operation: 1, words: [1, 2] },
            { operation: 2, words: [4, 4] },
          ],
        }),
      );
    const result = await generateClassroomWhiteboardEpisode(outline, call, opts);
    expect(result.content.program.steps[0]?.ops).toMatchObject([
      { id: 'ink0', cue: { text: 'نرسم الضلع' } },
      { id: 'ink1', cue: { text: 'الزاوية' } },
    ]);
  });
  it.each([
    [0, 1],
    [2, 1],
    [1, 9],
    [1, 1.5],
  ])('rejects unsafe word selections %i to %i', async (a, b) => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(draft('نحدد الزاوية', [{ text: 'الضلع' }]))
      .mockResolvedValueOnce(JSON.stringify({ edits: [{ operation: 1, words: [a, b] }] }))
      .mockResolvedValueOnce(reply('نحدد الزاوية'));
    await generateClassroomWhiteboardEpisode(outline, call, opts);
    expect(call).toHaveBeenCalledTimes(3);
  });
});

describe('late order failures and pointer scheduling', () => {
  const laser = { op: 'laser', target: 'left', cue: { text: 'اليسار' } };
  const focus = { op: 'spotlight', target: 'right', cue: { text: 'اليمين' } };
  function board(extra: unknown[]) {
    const data = JSON.parse(reply('اليمين ثم اليسار'));
    const step = data.program.steps[0];
    step.ops = [
      { ...step.ops[0], text: 'اليمين', id: 'right' },
      { ...step.ops[0], text: 'اليسار', id: 'left', y: 100 },
      ...extra,
    ];
    return JSON.stringify(data);
  }
  it('schedules adjacent pointers at their own spoken targets without changing ink', async () => {
    const call = vi.fn().mockResolvedValue(board([laser, focus]));
    const result = await generateClassroomWhiteboardEpisode(outline, call, opts);
    expect(call).toHaveBeenCalledOnce();
    expect(result.content.program.steps[0]?.ops).toMatchObject([
      { id: 'right' },
      { id: 'left' },
      focus,
      laser,
    ]);
  });
  it('never moves pointers across a reveal or separates same followers', () => {
    for (const block of [
      [laser, focus, { op: 'laser', target: 'left', cue: 'same' }],
      [laser, { op: 'write', id: 'result' }, focus],
    ]) {
      const raw = board(block);
      expect(JSON.parse(bindEpisodeAnchors(raw))).toEqual(JSON.parse(raw));
    }
  });
  it.each([1, 2])('can select words after %i unrelated failures', async (count) => {
    const data = JSON.parse(board([]));
    const ops = data.program.steps[0].ops;
    ops[0].cue = laser.cue;
    ops[1].cue = focus.cue;
    const call = vi.fn();
    for (let i = 0; i < count; i++) call.mockResolvedValueOnce('{}');
    call.mockResolvedValueOnce(JSON.stringify(data)).mockResolvedValueOnce(
      JSON.stringify({
        edits: [
          { operation: 1, words: [1, 1] },
          { operation: 2, words: [3, 3] },
        ],
      }),
    );
    const result = await generateClassroomWhiteboardEpisode(outline, call, opts);
    expect(call).toHaveBeenCalledTimes(count + 2);
    expect(call.mock.calls.at(-1)?.[2]).toContain('numberedWords');
    expect(result.content.program.steps[0]?.ops).toMatchObject([
      { id: 'right', cue: focus.cue },
      { id: 'left', cue: laser.cue },
    ]);
  });
});

describe('speech and ink authored together', () => {
  function spoken() {
    const data = JSON.parse(reply('unused'));
    const step = data.program.steps[0];
    const [op] = step.ops;
    delete step.ops;
    delete step.say;
    step.sentences = [
      {
        id: 'voice',
        parts: [
          { text: 'نشوف' },
          { text: 'المُثلّث،', ops: [{ ...op, id: 'first', text: 'المثلث' }] },
          { text: 'ثم نشوف' },
          { text: 'المُثلّث مرّة ثانية.', ops: [{ op: 'laser', target: 'first' }] },
        ],
      },
    ];
    return data;
  }
  it('compiles Arabic words once and binds repeats without model ordinals or extra requests', async () => {
    const call = vi.fn().mockResolvedValue(JSON.stringify(spoken()));
    const result = await generateClassroomWhiteboardEpisode(outline, call, opts);
    expect(call).toHaveBeenCalledOnce();
    const [, system, user] = call.mock.calls[0]!;
    expect(system).toContain('sentence is');
    expect(system).toContain('### Board layout and continuity');
    expect(system).toContain('Choose a visual strategy');
    expect(system).not.toContain('For a word-anchored operation');
    expect(system).not.toContain('short title of this step');
    expect(system).not.toContain('Demand slopes down');
    expect(user).not.toContain('Use a later occurrence for repeated words');
    const step = result.content.program.steps[0]!;
    expect(step.say).toBe('نشوف المُثلّث، ثم نشوف المُثلّث مرّة ثانية.');
    expect(step.sentences).toEqual([{ id: 'voice', text: step.say }]);
    expect(step.ops).toMatchObject([
      { id: 'first', cue: { sentenceId: 'voice', text: 'المُثلّث', occurrence: 1 } },
      { target: 'first', cue: { sentenceId: 'voice', text: 'المُثلّث', occurrence: 2 } },
    ]);
  });
  it('keeps shared actions and separate sentence owners across repeated Arabic particles', () => {
    const data = spoken();
    const step = data.program.steps[0];
    step.sentences[0].parts[1].text = 'والمُثلّث،';
    step.sentences[0].parts[3].ops.push({ op: 'spotlight', target: 'first' });
    step.sentences.push({
      id: 'again',
      parts: [{ text: 'المُثلّث', ops: [{ op: 'laser', target: 'first' }] }],
    });
    const compiled = JSON.parse(bindEpisodeAnchors(JSON.stringify(data))).program.steps[0];
    expect(compiled.ops.map((o: { cue: { occurrence: number } }) => o.cue.occurrence)).toEqual([
      1, 2, 2, 1,
    ]);
    expect(compiled.ops[3].cue.sentenceId).toBe('again');
  });
  it('does not replace an accepted native checkpoint or send its data to the writer', async () => {
    const record = vi.fn();
    const reuse = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(reply('المشهد المحفوظ.'));
    const call = vi.fn();
    const result = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      recoveryScene: { reuse, record, commit: vi.fn(), replayQuizCall: vi.fn() },
    });
    expect(result.content.program.steps[0]?.say).toBe('المشهد المحفوظ.');
    expect(call).not.toHaveBeenCalled();
    expect(record.mock.calls[0]?.[0]).toEqual(reuse.mock.calls[1]?.[0]);
  });
  it('rejects competing operations, misplaced answers, and nested timing overrides', () => {
    for (const extra of [{ ops: [{ op: 'erase', all: true }] }, { ops: undefined }]) {
      const data = spoken();
      const step = data.program.steps[0];
      Object.assign(step, extra);
      if (!step.ops) step.sentences[0].parts[1].ops[0].cue = { text: 'spoof' };
      expect(() => bindEpisodeAnchors(JSON.stringify(data))).toThrow();
    }
    const data = spoken();
    data.program.steps[0].sentences[0].parts[0].answer = 'no';
    expect(() => bindEpisodeAnchors(JSON.stringify(data))).toThrow();
  });
});
