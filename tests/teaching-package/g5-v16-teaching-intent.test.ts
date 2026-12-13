/**
 * GTP DG2-WP3 Option A on the app side (checkpoint C3a, g5.v16 only): the trim keeps the
 * slide's tagged questions and threads (A6, C8f). Pinned versions keep today's note even
 * for a description that happens to carry tags.
 */
import { describe, expect, it } from 'vitest';

import { liveIntentsFor } from '@openmaic/generation';

import { actionContext } from '@/lib/server/agent-runtime/generation-tools';
import { runLessonBudgetNarrationTrimPass } from '@/lib/server/teaching-package/lesson-budget';
import type { SceneOutline } from '@/lib/types/generation';
import type { Scene } from '@/lib/types/stage';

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

describe('insert / regenerate narration context (DG2-WP4 W4)', () => {
  const plan = [
    { id: 'o1', title: 'افتتاح', keyPoints: ['هدف'], description: '[open Q1: لماذا؟]' },
    { id: 'o2', title: 'تعريف', keyPoints: ['الميل'], description: 'شرح [thread T1: الدرج]' },
    { id: 'o3', title: 'إجابة', keyPoints: ['الجواب'], description: '[resolve Q1]' },
  ] as unknown as SceneOutline[];
  const scenes = plan.map((outline, index) => ({
    id: `s${index + 1}`,
    outlineId: outline.id,
    order: index + 1,
    title: outline.title,
    type: 'slide',
    actions: [{ id: `a${index + 1}`, type: 'speech', text: `كلام ${index + 1}` }],
  })) as unknown as Scene[];

  it('without the v16 argument the context is today’s exactly', () => {
    const today = actionContext(scenes, scenes[2]!);
    expect(today).toEqual({
      pageIndex: 3,
      totalPages: 3,
      allTitles: ['افتتاح', 'تعريف', 'إجابة'],
      previousSpeeches: ['كلام 2'],
    });
  });

  it('g5.v16 gets the same live intents as full generation for that page', () => {
    const ctx = actionContext(scenes, scenes[2]!, {
      outlines: plan,
      currentOutlineId: 'o3',
      mathIndependent: false,
    });
    expect(ctx.liveIntents).toEqual(liveIntentsFor(plan, 3));
    expect(ctx.liveIntents?.resolvesHere).toEqual(['Q1']);
    expect(ctx.previousSpeeches).toEqual(['كلام 2']);
  });

  it('g5.v16 MATH reads no previous narration, only the previous page’s outline', () => {
    const ctx = actionContext(scenes, scenes[2]!, {
      outlines: plan,
      currentOutlineId: 'o3',
      mathIndependent: true,
    });
    expect(ctx.previousSpeeches).toEqual([]);
    expect(ctx.previousPage).toEqual({ title: 'تعريف', keyPoints: ['الميل'] });
  });
});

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
