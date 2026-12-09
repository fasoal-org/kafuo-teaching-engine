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
      [['WHITEBOARD_WRITER_INVALID_JSON']],
      [['WHITEBOARD_WRITER_INTERNAL_LEAK']],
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
