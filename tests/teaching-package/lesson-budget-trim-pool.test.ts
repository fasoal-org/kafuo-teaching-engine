/**
 * Experiment C5.6 (owner, 1 Dec 2026, N1 narration): the g5.v13 narration-trim pass may run
 * its calls side by side (the runner passes the slide-content limit), and judges every candidate
 * exactly as the serial pass did: the same note, the same acceptance, and the same order of
 * the result lists (longest first), whatever order the calls finish in.
 */
import { describe, expect, it, vi } from 'vitest';
import type { SceneOutline } from '@openmaic/generation';
import { runLessonBudgetNarrationTrimPass } from '@/lib/server/teaching-package/lesson-budget';
import { extractBookFacts } from '@/lib/server/teaching-package/book-fact-coverage';

const FACT = '300 دوبسون (DU)';
const factUnits = [
  {
    unit: {
      contentUnitId: 'u1',
      kind: 'CORE' as const,
      element: 'key_concept' as const,
      required: true,
      partIndex: 0,
    },
    facts: extractBookFacts(
      'تُقدّر كمية غاز الأوزون الطبيعية بنحو 300 دوبسون (DU) في الغلاف الجوي.',
    ),
  },
];

/** Five explanation slides, 300 down to 260 words: all over the 220-word cap, longest first. */
const IDS = ['s1', 's2', 's3', 's4', 's5'];
const WORDS = [300, 290, 280, 270, 260];
// Exactly WORDS[index] words: the fact counts three of them.
const longText = (index: number) =>
  `${Array.from({ length: WORDS[index]! - 3 }, (_unused, word) => `كلمة${word}`).join(' ')} ${FACT}`;

const outlines = IDS.map((id, index) => ({
  id,
  type: 'slide',
  order: index + 1,
  title: `Slide ${index + 1}`,
  description: 'desc',
  keyPoints: [] as string[],
  slideType: 'content',
  contentRole: 'explanation',
  // Slide 4 cites the unit whose fact a trim of its narration must keep.
  ...(id === 's4'
    ? { keyPoints: ['كمية الأوزون'], narrationPoints: [FACT], sourceContentUnitIds: ['u1'] }
    : {}),
})) satisfies SceneOutline[];

const scenesOf = () =>
  IDS.map((id, index) => ({
    id: `sc-${id}`,
    outlineId: id,
    order: index + 1,
    type: 'slide',
    content: { type: 'slide', contentRole: 'explanation' },
    actions: [{ type: 'speech', text: longText(index) }],
  }));

async function trim(concurrency?: number) {
  const scenes = scenesOf();
  const started: string[] = [];
  const notes: Record<string, string> = {};
  let inFlight = 0;
  let maxInFlight = 0;
  const regenerateNarration = vi.fn(
    async (scene: { id: string; outlineId?: string }, _outline: SceneOutline, fixNote: string) => {
      const id = scene.outlineId ?? '';
      const position = Number(id.slice(1)) - 1;
      started.push(id);
      notes[id] = fixNote;
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      // The first candidate is the slowest: a serial pass never overlaps two calls.
      await new Promise((resolve) => setTimeout(resolve, 5 * (IDS.length - position)));
      inFlight -= 1;
      if (id === 's3') return null; // no narration kept → rejected
      if (id === 's4') return [{ type: 'speech', text: 'كمية الأوزون متوازنة في الغلاف الجو.' }]; // fact lost
      return [{ type: 'speech', text: `شرح قصير ${FACT}.` }];
    },
  );
  const result = await runLessonBudgetNarrationTrimPass({
    scenes,
    outlines,
    factUnits,
    maxExplanationMinutes: 1,
    ...(concurrency === undefined ? {} : { concurrency }),
    regenerateNarration,
  });
  return {
    result,
    scenes,
    started,
    notes,
    maxInFlight,
    calls: regenerateNarration.mock.calls.length,
  };
}

const SERIAL_RESULT = {
  ran: true,
  trimmedSceneIds: ['sc-s1', 'sc-s2', 'sc-s5'],
  rejectedSceneIds: ['sc-s3', 'sc-s4'],
};

describe('C5.6: the narration-trim pass in a bounded pool', () => {
  it('runs the calls side by side within the given limit and keeps the serial result', async () => {
    const { result, scenes, started, notes, maxInFlight, calls } = await trim(4);

    expect(started).toEqual(IDS); // the candidates' order, longest first
    expect(maxInFlight).toBe(4);
    expect(calls).toBe(IDS.length);
    expect(result).toEqual(SERIAL_RESULT);
    // Only the accepted narrations replace the originals.
    expect(scenes[0]?.actions?.[0]?.text).toBe(`شرح قصير ${FACT}.`);
    expect(scenes[2]?.actions?.[0]?.text).toBe(longText(2));
    expect(scenes[3]?.actions?.[0]?.text).toBe(longText(3));
    // Each candidate is asked with its own note, as before.
    expect(notes.s1).toContain(`under 220 words (currently 300 words)`);
    expect(notes.s5).toContain(`under 220 words (currently 260 words)`);
    expect(notes.s4).toContain('(كمية الأوزون | 300 دوبسون (DU))');
  });

  it('with no limit given the calls never overlap (one at a time, as before) and the result is the same', async () => {
    const { result, started, maxInFlight } = await trim();

    expect(maxInFlight).toBe(1);
    expect(started).toEqual(IDS);
    expect(result).toEqual(SERIAL_RESULT);
  });

  it('a limit of one is the serial pass', async () => {
    const { result, started, maxInFlight } = await trim(1);

    expect(maxInFlight).toBe(1);
    expect(started).toEqual(IDS);
    expect(result).toEqual(SERIAL_RESULT);
  });
});
