import { whiteboardRegisterDrift } from '@/lib/server/speech/whiteboard-saudi';
import { describe, expect, it, vi } from 'vitest';
import {
  generateClassroomWhiteboardEpisode,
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
