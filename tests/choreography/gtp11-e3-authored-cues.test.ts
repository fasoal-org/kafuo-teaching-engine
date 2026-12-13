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
import { isAdvisorySceneIssue } from '@/lib/server/teaching-package/definition-verbatim-guard';
import {
  AUTHORED_CUES_PLACED,
  screenDevelopmentVisualActions,
  screenDevelopmentVisualActionsInPlace,
} from '@/lib/server/teaching-package/development-visual-actions';
import {
  SACRED_NARRATION_LINE,
  sha256Hex,
  stripSacredNarration,
  type SacredQuote,
} from '@/lib/server/teaching-package/sacred-text';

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

  // E-review minor: an anchor is placed only when nothing but visual actions (mark, reveal,
  // spotlight, laser) stands between its action and the speech it splits; moving the action
  // past a board step, an activity or a pause would reorder the lesson.
  it('places an anchor only across visual actions; any other action in between drops it', () => {
    const text = 'Speed is distance over time.';
    const draw = { id: 'd1', type: 'wb_draw_text', elementId: 'w1', content: 'v', x: 0, y: 0 };
    const pause = { id: 'p1', type: 'pause', purpose: 'think', resume: 'learner' };
    for (const between of [draw, pause]) {
      const actions = [annotate('m1', 'over time'), between as Action, speech('s1', text)];
      const out = placeAuthoredCues(actions);
      expect(out.split, between.type).toBe(0);
      expect(out.dropped, between.type).toEqual([{ actionId: 'm1', reason: 'not_next_to_speech' }]);
      expect(out.actions.map((action) => action.id)).toEqual(['m1', between.id, 's1']);
      expect(hasAnchor(out.actions)).toBe(false);
    }

    const visual = [
      annotate('m1', 'over time'),
      { id: 'l1', type: 'laser', elementId: 'text_1' } as Action,
      reveal('r1'),
      speech('s1', text),
    ];
    const placed = placeAuthoredCues(visual);
    expect(placed.split).toBe(1);
    expect(placed.dropped).toEqual([]);
    expect(placed.actions.map((action) => action.id)).toEqual(['l1', 'r1', 's1', 'm1', 's1__cue1']);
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
    // EXPECTATION CHANGED (E-review B1): the screen cuts only with the lesson's quotes
    // (`[]` for a package without pins); without them nothing is cut (fail closed).
    expect(screenDevelopmentVisualActions(scene(), V16).actions.map((a) => a.id)).toEqual([
      'm1',
      's1',
    ]);
    const out = screenDevelopmentVisualActions(scene(), V16, { sacredQuotes: [] });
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

/**
 * E-review minor: what the E3 step did to a scene's anchors (how many were placed at a clip
 * boundary, how many dropped and why) is recorded, when an anchor was dropped, as the code
 * `AUTHORED_CUES_PLACED`: a note, never a block (it never refuses Submit/Approve and never
 * starts a regeneration). Counts and reasons only, no spoken text.
 */
describe('E-review minor: E3 split/dropped counts as an advisory scene code', () => {
  type Issue = { code: string; message: string };
  const issuesOf = (scene: object) =>
    ((scene as { generationIssues?: Issue[] }).generationIssues ?? []).filter(
      (issue) => issue.code === AUTHORED_CUES_PLACED,
    );
  const anchored = () => ({
    generationIssues: [{ code: 'OTHER', message: 'kept' }] as Issue[],
    actions: [
      annotate('m1', 'second'),
      speech('s1', 'The first and second terms.'),
      annotate('m2', 'not there'),
      speech('s2', 'Then the third term.'),
    ],
  });

  it('g5.v16: a scene with anchors carries the counts once, other issues kept', () => {
    const out = screenDevelopmentVisualActions(anchored(), V16, { sacredQuotes: [] });
    expect(issuesOf(out)).toEqual([
      {
        code: AUTHORED_CUES_PLACED,
        message:
          'Authored cues (E3): 1 placed at a clip boundary, 1 dropped (cue_text_not_found: 1). Advisory note, never a block.',
      },
    ]);
    expect((out as { generationIssues: Issue[] }).generationIssues[0]).toEqual({
      code: 'OTHER',
      message: 'kept',
    });
    expect(isAdvisorySceneIssue({ code: AUTHORED_CUES_PLACED })).toBe(true);
    // Screening again (regeneration screens twice) neither duplicates nor clears it.
    expect(screenDevelopmentVisualActions(out, V16, { sacredQuotes: [] })).toBe(out);
  });

  it('the in-place screen of a full run keeps the code on the scene', () => {
    const scenes = [anchored()];
    screenDevelopmentVisualActionsInPlace(scenes, V16, { sacredQuotes: [] });
    expect(issuesOf(scenes[0]!)).toHaveLength(1);
  });

  // Lead ruling (6 Dec): a clean split (every anchor placed) never flags the slide.
  it('g5.v16: a scene whose anchors were all placed carries no code', () => {
    const clean = {
      actions: [annotate('m1', 'over time'), speech('s1', 'Speed is distance over time.')],
    };
    const out = screenDevelopmentVisualActions(clean, V16, { sacredQuotes: [] });
    expect(out.actions.map((action) => action.id)).toEqual(['s1', 'm1', 's1__cue1']);
    expect(issuesOf(out)).toEqual([]);
  });

  it('g5.v15 and a g5.v16 scene without anchors carry no code', () => {
    expect(issuesOf(screenDevelopmentVisualActions(anchored(), V15))).toEqual([]);
    const plain = { actions: [annotate('m1'), speech('s1', 'Speed is distance over time.')] };
    expect(issuesOf(screenDevelopmentVisualActions(plain, V16))).toEqual([]);
  });
});

/**
 * GTP fix-plan V1.1 E-review B1 (Blocker; owner rules: sacred text is never cut, and no
 * audio of a quote is ever made). The narration strip after the split reads one speech
 * at a time with more than the bracket/attribution spans: a spoken intro without marks,
 * runs of a source quote's words, explanation sentences and intro carry-over. So a cut is
 * refused in any speech the strip's own check would change as a WHOLE, and in the speech
 * right after one that reads a quote (carry-over).
 */
describe('E-review B1: no cut in a speech that reads a quote', () => {
  const HADITH = 'إنما الأعمال بالنيات وإنما لكل امرئ ما نوى';
  const QUOTES: SacredQuote[] = [
    {
      kind: 'hadith',
      text: HADITH,
      reference: null,
      sourceBlockId: null,
      sha256: sha256Hex(HADITH),
      canonicalStatus: 'unchecked',
      contentUnitId: 'cu-1',
      origin: 'export',
    },
  ];
  const slide = (actions: Action[]) => ({
    id: 'scene-1',
    type: 'slide',
    title: 'Slide',
    content: { type: 'slide', canvas: { elements: [] } },
    actions,
  });
  /** The screened scene, then the strip exactly as generation runs it before TTS. */
  const screenThenStrip = (actions: Action[], quotes: SacredQuote[] = []) => {
    const screened = screenDevelopmentVisualActions(slide(actions), V16, {
      sacredQuotes: quotes,
    });
    const stripped = JSON.parse(JSON.stringify(screened)) as typeof screened;
    stripSacredNarration([stripped as never], quotes);
    return { screened, stripped };
  };
  const spokenLines = (scene: { actions: Action[] }) =>
    scene.actions
      .filter((action) => action.type === 'speech')
      .map((action) => (action as { text: string }).text);

  it('a spoken verse intro without brackets (reviewer probe 1)', () => {
    const text = 'قال تعالى: إن مع العسر يسرا، فلا تيأس أبدا.';
    const { screened, stripped } = screenThenStrip([
      annotate('m1', 'العسر يسرا'),
      speech('s1', text),
    ]);
    expect(screened.actions.map((action) => action.id)).toEqual(['m1', 's1']);
    expect(hasAnchor(screened.actions)).toBe(false);
    // The whole speech is the owner's line (the sentence end is kept): nothing spoken.
    expect(spokenLines(stripped)).toEqual([`${SACRED_NARRATION_LINE.quran}.`]);
  });

  it('a spoken hadith intro without quote marks (reviewer probe 2)', () => {
    const text = 'قال رسول الله ﷺ إنما الأعمال بالنيات وإنما لكل امرئ ما نوى.';
    const { screened, stripped } = screenThenStrip([
      annotate('m1', 'وإنما لكل'),
      speech('s1', text),
    ]);
    expect(screened.actions.map((action) => action.id)).toEqual(['m1', 's1']);
    expect(spokenLines(stripped)).toEqual([`${SACRED_NARRATION_LINE.hadith}.`]);
  });

  it('a bracketed verse (reviewer probe 3, control)', () => {
    const text = 'قال تعالى ﴿إن مع العسر يسرا﴾ فلا تيأس.';
    const { screened } = screenThenStrip([annotate('m1', 'فلا تيأس'), speech('s1', text)]);
    expect(screened.actions.map((action) => action.id)).toEqual(['m1', 's1']);
  });

  it('a 5-word run of a real source quote that the cut would straddle', () => {
    const text = 'تذكر دائما أن إنما الأعمال بالنيات وإنما لكل امرئ ما نوى، فاجتهد.';
    const { screened, stripped } = screenThenStrip(
      [annotate('m1', 'لكل امرئ'), speech('s1', text)],
      QUOTES,
    );
    expect(screened.actions.map((action) => action.id)).toEqual(['m1', 's1']);
    expect(spokenLines(stripped)).toEqual([`${SACRED_NARRATION_LINE.hadith}.`]);
  });

  it('the speech right after a spoken intro (carry-over) is never cut', () => {
    const { screened } = screenThenStrip([
      speech('s0', 'قال تعالى:'),
      annotate('m1', 'فلا تيأس'),
      speech('s1', 'إن مع العسر يسرا، فلا تيأس.'),
    ]);
    expect(screened.actions.map((action) => action.id)).toEqual(['s0', 'm1', 's1']);
    expect(hasAnchor(screened.actions)).toBe(false);
  });

  it('a plain speech with source quotes in the lesson still splits (control)', () => {
    const { screened } = screenThenStrip(
      [annotate('m1', 'over time'), speech('s1', 'Speed is distance over time.')],
      QUOTES,
    );
    expect(screened.actions.map((action) => action.id)).toEqual(['s1', 'm1', 's1__cue1']);
  });
});
