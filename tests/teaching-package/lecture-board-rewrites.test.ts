/**
 * Lecture whiteboard plan rev 4 §5.4 ("later rewrites keep the structure", R3-06/R3-07):
 * a guarded phase run through the real list rewrites after generation still passes
 * `checkLectureBoardPhase`. None of them adds a board verb or a cue.
 */
import { describe, expect, it } from 'vitest';

import { checkLectureBoardPhase, normalizeLectureBoard } from '@openmaic/generation';
import type { Action } from '@openmaic/dsl';
import { splitLongSpeechActions } from '@/lib/audio/tts-utils';
import { repairInvalidActions } from '@/lib/server/classroom-generation';
import {
  sacredQuotesFromManifest,
  stripSacredNarration,
} from '@/lib/server/teaching-package/sacred-text';
import type { Scene, Stage } from '@/lib/types/stage';

const VERSE = '﴿هُوَ الَّذِي أَنزَلَ عَلَيْكَ الْكِتَابَ مِنْهُ آيَاتٌ مُّحْكَمَاتٌ﴾';
const quotes = sacredQuotesFromManifest([
  {
    id: 'cu-1',
    normalizedText: `قال تعالى: ${VERSE}`,
    sacred_quotes: [{ kind: 'quran', text: VERSE, reference: null, canonical_status: 'unchecked' }],
  },
] as never);

function guardedPhase(longSpeech = 'the step in words'): Action[] {
  return normalizeLectureBoard(
    [
      { id: 'cue', type: 'spotlight', elementId: 'missing-element' },
      { id: 'intro', type: 'speech', text: 'intro' },
      { id: 'm1', type: 'wb_draw_text', content: 'ص = 3س + 8', x: 60, y: 40 },
      { id: 'step-1', type: 'speech', text: longSpeech },
      { id: 'm2', type: 'wb_draw_latex', latex: 'y = 3x + 8', x: 60, y: 120 },
      { id: 'step-2', type: 'speech', text: `قال تعالى: ${VERSE}. نكمل الحل.` },
    ] as Action[],
    { eligible: true },
  );
}

function scene(actions: Action[]): Scene {
  return {
    id: 'scene-1',
    stageId: 'stage-1',
    type: 'slide',
    title: 'Scene',
    order: 1,
    content: { type: 'slide', canvas: { elements: [{ id: 'rule', type: 'text' }] } },
    actions,
  } as unknown as Scene;
}

const boardIds = (actions: readonly Action[]) =>
  actions.filter((action) => action.type.startsWith('wb_')).map((action) => action.id);

describe('a guarded board phase survives the later list rewrites', () => {
  it('starts as one valid phase', () => {
    expect(checkLectureBoardPhase(guardedPhase())).toEqual([]);
    expect(boardIds(guardedPhase())).toHaveLength(5);
  });

  it('repairInvalidActions removes only the invalid cue, never a board Action', () => {
    const actions = guardedPhase();
    const target = scene(actions);
    expect(repairInvalidActions([target], {} as Stage)).toBe(1);
    expect(target.actions!.map((action) => action.id)).not.toContain('cue');
    expect(boardIds(target.actions!)).toEqual(boardIds(actions));
    expect(checkLectureBoardPhase(target.actions!)).toEqual([]);
  });

  it('stripSacredNarration edits speech text only', () => {
    const actions = guardedPhase();
    const target = scene(actions);
    expect(stripSacredNarration([target as never], quotes)).toBe(1);
    expect(target.actions!.map((action) => action.type)).toEqual(actions.map((a) => a.type));
    expect(JSON.stringify(target.actions)).not.toContain(VERSE);
    expect(checkLectureBoardPhase(target.actions!)).toEqual([]);
  });

  it('splitLongSpeechActions splits a step speech in place', () => {
    const long = Array.from({ length: 60 }, (_, i) => `This is sentence number ${i}.`).join(' ');
    const actions = guardedPhase(long);
    const split = splitLongSpeechActions(actions, 'glm-tts');
    expect(split.length).toBeGreaterThan(actions.length);
    expect(boardIds(split)).toEqual(boardIds(actions));
    expect(checkLectureBoardPhase(split)).toEqual([]);
  });
});
