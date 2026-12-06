/**
 * GTP fix-plan V1.1 E3 (WB12 phrase timing, g5.v16 only): segment-first, capped anchors.
 *
 * - A mark, reveal, spotlight or laser plays where it stands (segment level) by default.
 * - Only where a mid-sentence cue is needed, the model writes `"anchor": { "text": "..." }`
 *   with words copied from the sentence right after the action. Before TTS the speech is
 *   split there (`split-at-cue`), at most {@link MAX_CUE_SPLITS_PER_SCENE} anchors per
 *   scene, so the effect starts at a real clip boundary.
 * - A saved g5.v16 scene never carries an `anchor`: one that is not placed is dropped and
 *   its action stays before its sentence. Pinned versions keep today's strip.
 */
import { describe, expect, it } from 'vitest';

import type { Action } from '@openmaic/dsl';
import { MAX_CUE_SPLITS_PER_SCENE, placeAuthoredCues } from '@/lib/choreography/authored-cues';
import { screenDevelopmentVisualActions } from '@/lib/server/teaching-package/development-visual-actions';

const V16 = { key: 'g5', version: 'g5.v16' };
const V15 = { key: 'g5', version: 'g5.v15' };

const speech = (id: string, text: string, extra: Record<string, unknown> = {}): Action =>
  ({ id, type: 'speech', text, ...extra }) as Action;
const annotate = (id: string, anchorText?: string): Action =>
  ({
    id,
    type: 'annotate',
    elementId: 'text_1',
    mark: 'underline',
    ...(anchorText !== undefined ? { anchor: { text: anchorText } } : {}),
  }) as Action;
const reveal = (id: string, anchorText?: string): Action =>
  ({
    id,
    type: 'reveal',
    elementIds: ['text_2'],
    ...(anchorText !== undefined ? { anchor: { text: anchorText } } : {}),
  }) as Action;

const spokenOf = (actions: readonly Action[]) =>
  actions
    .filter((action) => action.type === 'speech')
    .map((action) => (action as { text: string }).text)
    .join('');
const hasAnchor = (actions: readonly Action[]) => actions.some((action) => 'anchor' in action);

describe('placeAuthoredCues (E3)', () => {
  it('splits the following sentence at the quoted words: the effect sits at the clip boundary, no anchor left, no character lost', () => {
    const text = 'First we read the graph, then the second step gives the slope.';
    const actions = [
      speech('s0', 'Look at the board.'),
      reveal('r1', 'the second step'),
      speech('s1', text),
    ];

    const out = placeAuthoredCues(actions);

    expect(out.split).toBe(1);
    expect(out.actions.map((action) => action.id)).toEqual(['s0', 's1', 'r1', 's1__cue1']);
    expect((out.actions[1] as { text: string }).text).toBe('First we read the graph, then ');
    expect((out.actions[3] as { text: string }).text).toBe('the second step gives the slope.');
    expect(spokenOf(out.actions)).toBe(spokenOf(actions));
    expect(hasAnchor(out.actions)).toBe(false);
  });

  it('caps the cuts per scene: a third anchor is dropped and its action stays before its sentence', () => {
    expect(MAX_CUE_SPLITS_PER_SCENE).toBe(2);
    const actions = [
      annotate('m1', 'second'),
      speech('s1', 'The first and second terms.'),
      annotate('m2', 'third'),
      speech('s2', 'Then the third term.'),
      annotate('m3', 'fourth'),
      speech('s3', 'And the fourth term.'),
    ];

    const out = placeAuthoredCues(actions);

    expect(out.split).toBe(2);
    expect(out.dropped).toEqual([{ actionId: 'm3', reason: 'over_cap' }]);
    expect(out.actions.map((action) => action.id)).toEqual([
      's1',
      'm1',
      's1__cue1',
      's2',
      'm2',
      's2__cue1',
      'm3',
      's3',
    ]);
    expect(hasAnchor(out.actions)).toBe(false);
    expect(spokenOf(out.actions)).toBe(spokenOf(actions));
  });

  it('drops an anchor whose words are not in the following sentence, or that names its start (already a segment boundary)', () => {
    const actions = [
      annotate('m1', 'not there'),
      annotate('m2', 'Speed'),
      speech('s1', 'Speed is distance over time.'),
    ];

    const out = placeAuthoredCues(actions);

    expect(out.split).toBe(0);
    expect(out.actions.map((action) => action.id)).toEqual(['m1', 'm2', 's1']);
    expect(out.dropped).toEqual([
      { actionId: 'm1', reason: 'cue_text_not_found' },
      { actionId: 'm2', reason: 'offset_at_edge' },
    ]);
    expect(hasAnchor(out.actions)).toBe(false);
  });

  it('never splits a speech that already has audio (its clip would no longer match)', () => {
    const actions = [
      annotate('m1', 'over time'),
      speech('s1', 'Speed is distance over time.', { audioId: 'aud_1' }),
    ];

    const out = placeAuthoredCues(actions);

    expect(out.split).toBe(0);
    expect(out.actions.map((action) => action.id)).toEqual(['m1', 's1']);
    expect(out.dropped).toEqual([{ actionId: 'm1', reason: 'speech_has_audio' }]);
    expect(hasAnchor(out.actions)).toBe(false);
  });

  it('refuses a cut the caller refuses (e.g. inside a quoted verse): no split, anchor dropped', () => {
    const actions = [annotate('m1', 'over time'), speech('s1', 'Speed is distance over time.')];

    const out = placeAuthoredCues(actions, { refuseCut: () => true });

    expect(out.split).toBe(0);
    expect(out.dropped).toEqual([{ actionId: 'm1', reason: 'cut_refused' }]);
    expect(hasAnchor(out.actions)).toBe(false);
  });

  it('is the identity (the same list) for a scene without anchors, and idempotent after a split', () => {
    const plain = [annotate('m1'), speech('s1', 'Speed is distance over time.')];
    expect(placeAuthoredCues(plain).actions).toBe(plain);

    const once = placeAuthoredCues([
      annotate('m1', 'over time'),
      speech('s1', 'Speed is distance over time.'),
    ]);
    expect(placeAuthoredCues(once.actions).actions).toBe(once.actions);
  });
});

describe('the g5.v16 generation screen places authored cues; pinned versions keep today', () => {
  const scene = () => ({
    actions: [annotate('m1', 'over time'), speech('s1', 'Speed is distance over time.')],
  });

  it('g5.v16: split before TTS, no anchor saved', () => {
    const out = screenDevelopmentVisualActions(scene(), V16);
    expect(out.actions.map((action) => action.id)).toEqual(['s1', 'm1', 's1__cue1']);
    expect(hasAnchor(out.actions)).toBe(false);
  });

  it('g5.v15: no split; the DG4 additions are stripped as before', () => {
    const out = screenDevelopmentVisualActions(scene(), V15);
    expect(out.actions.map((action) => action.id)).toEqual(['s1']);
  });

  it('g5.v16: a cut inside a quoted verse is refused (the sacred-text checks read one speech at a time)', () => {
    const verse = 'قال تعالى ﴿وأنزلنا الحديد فيه بأس شديد﴾ ثم نكمل الشرح';
    const out = screenDevelopmentVisualActions(
      { actions: [annotate('m1', 'الحديد فيه'), speech('s1', verse)] },
      V16,
    );
    expect(out.actions.map((action) => action.id)).toEqual(['m1', 's1']);
    expect(hasAnchor(out.actions)).toBe(false);
  });

  it('g5.v16: a scene without anchors is returned as the same object', () => {
    const plain = { actions: [annotate('m1'), speech('s1', 'Speed is distance over time.')] };
    expect(screenDevelopmentVisualActions(plain, V16)).toBe(plain);
  });
});
