/**
 * GTP DG2-WP3 Option A on the app side (checkpoint C3a, g5.v16 only): the trim keeps the
 * slide's tagged questions and threads (A6, C8f). Pinned versions keep today's note even
 * for a description that happens to carry tags.
 */
import { describe, expect, it } from 'vitest';

import { runLessonBudgetNarrationTrimPass } from '@/lib/server/teaching-package/lesson-budget';

async function trimNote(version: string): Promise<string> {
  const notes: string[] = [];
  await runLessonBudgetNarrationTrimPass({
    scenes: [
      {
        id: 'scene-trim',
        outlineId: 'o1',
        order: 1,
        type: 'slide',
        title: 'الميل',
        content: { type: 'slide', contentRole: 'explanation' },
        actions: [{ type: 'speech', text: Array.from({ length: 4500 }, () => 'كلمة').join(' ') }],
      },
    ] as never,
    outlines: [
      {
        id: 'o1',
        type: 'slide',
        title: 'الميل',
        description: 'شرح الميل. [resolve Q1] [thread T1: الدرج]',
        keyPoints: ['الميل = الارتفاع ÷ الطول'],
        order: 1,
      },
    ] as never,
    factUnits: [],
    maxExplanationMinutes: 20,
    teachingModel: { key: 'g5', version },
    regenerateNarration: async (_scene, _outline, fixNote) => {
      notes.push(fixNote);
      return null;
    },
  });
  return notes[0]!;
}

describe('g5.v16 trim keeps the tagged lines (A6, C8f)', () => {
  it('lists the slide’s thread and asks to keep tagged lines on g5.v16', async () => {
    const note = await trimNote('g5.v16');
    expect(note).toContain('(الميل = الارتفاع ÷ الطول | T1: الدرج)');
    expect(note).toContain(
      'Keep every line that opens, carries or resolves a tagged question or thread.',
    );
  });

  it('keeps today’s note on g5.v15', async () => {
    const note = await trimNote('g5.v15');
    expect(note).toContain('(الميل = الارتفاع ÷ الطول);');
    expect(note).not.toContain('tagged');
  });
});
