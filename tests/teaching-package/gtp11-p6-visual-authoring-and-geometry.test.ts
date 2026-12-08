/**
 * GTP Fix Plan V1.1 P6: E1 authoring producers for `until`, RN-55 phrase-aligned
 * progressive drawing stages, RN-30 cached-narration measured duration, GT-10a cumulative
 * geometry validation, and scientific graph/unit/scale safeguards.
 */
import { describe, expect, it } from 'vitest';

import type { Action } from '@openmaic/dsl';
import {
  parseActionsAndReportsFromStructuredOutput,
  normalizeLectureBoard,
} from '@/packages/@openmaic/generation/src/index';
import { placeAuthoredCues } from '@/lib/choreography/authored-cues';
import { rewriteSceneNarrationReference } from '@/lib/audio/persist-narration-reference';
import { validateSceneActionStructure } from '@/lib/server/teaching-package/action-validation';
import { screenDevelopmentVisualActions } from '@/lib/server/teaching-package/development-visual-actions';
import { screenLectureBoardValidation } from '@/lib/server/teaching-package/lecture-board-validation-screen';
import { validateBoardActions } from '@/lib/server/teaching-package/visual-validation/validate-board';
import type { BoardActionInput } from '@/lib/server/teaching-package/visual-validation/types';
import { laserV1, spotlightV1 } from '@/lib/choreography';
import { resolveMotionLayer } from '@/components/slide-renderer/Editor/motion-descriptor-adapter';
import type { AppScene, Scene } from '@/lib/types/stage';

const V16 = { key: 'g5', version: 'g5.v16' };
const V15 = { key: 'g5', version: 'g5.v15' };

describe('P6 E1: authoring producers for selective annotation removal and re-hide (`until`)', () => {
  it('resolves model-authored cue_id targets into valid `until` ids on g5.v16 and passes action validation', () => {
    const raw = JSON.stringify([
      {
        type: 'action',
        name: 'annotate',
        params: { elementId: 'el-1', mark: 'underline', until: 'next_point' },
      },
      {
        type: 'action',
        name: 'reveal',
        params: { elementIds: ['el-2'], until: 'next_point' },
      },
      { type: 'text', content: 'Look at this first equation carefully.' },
      { type: 'text', cue_id: 'next_point', content: 'Now let us move to the second step.' },
    ]);

    const parsed = parseActionsAndReportsFromStructuredOutput(raw, 'slide');
    const screened = screenDevelopmentVisualActions({ actions: parsed.actions }, V16, {
      sacredQuotes: [],
    });

    const mark = screened.actions.find((a) => a.type === 'annotate') as Action & { until?: string };
    const rev = screened.actions.find((a) => a.type === 'reveal') as Action & { until?: string };
    const speeches = screened.actions.filter((a) => a.type === 'speech');
    expect(speeches).toHaveLength(2);
    expect(mark.until).toBe(speeches[1]!.id);
    expect(rev.until).toBe(speeches[1]!.id);

    const scene = {
      id: 'scene-e1',
      stageId: 'stage-e1',
      type: 'slide',
      title: 'E1',
      order: 1,
      content: {
        type: 'slide',
        canvas: {
          elements: [
            { id: 'el-1', type: 'text', content: 'First' },
            { id: 'el-2', type: 'text', content: 'Second' },
          ],
        },
      },
      actions: screened.actions,
    } as unknown as AppScene;
    expect(validateSceneActionStructure([scene])).toEqual([]);
  });

  it('strips illegal model-authored `until` (board target, conditional activity, no intervening speech, dangling) without dropping the mark', () => {
    const actions: Action[] = [
      {
        id: 'm-board',
        type: 'annotate',
        elementId: 'el-1',
        mark: 'underline',
        until: 'wb-1',
      } as Action,
      {
        id: 'm-nospeech',
        type: 'annotate',
        elementId: 'el-1',
        mark: 'circle',
        until: 's1',
      } as Action,
      { id: 'm-dangling', type: 'reveal', elementIds: ['el-2'], until: 'missing' } as Action,
      { id: 's1', type: 'speech', text: 'First sentence.' } as Action,
      { id: 'wb-1', type: 'wb_open' } as Action,
      { id: 's2', type: 'speech', text: 'Second sentence.' } as Action,
    ];

    const out = screenDevelopmentVisualActions({ actions }, V16, { sacredQuotes: [] });
    const marks = out.actions.filter((a) => a.type === 'annotate' || a.type === 'reveal');
    expect(marks).toHaveLength(3);
    for (const mark of marks) {
      expect('until' in mark).toBe(false);
    }
  });

  it('continues stripping annotate/reveal/until on g5.v15', () => {
    const actions: Action[] = [
      { id: 'm1', type: 'annotate', elementId: 'el-1', mark: 'underline', until: 's2' } as Action,
      { id: 's1', type: 'speech', text: 'First.' } as Action,
      { id: 's2', type: 'speech', text: 'Second.' } as Action,
    ];
    const out = screenDevelopmentVisualActions({ actions }, V15);
    expect(out.actions.map((a) => a.id)).toEqual(['s1', 's2']);
  });
});

describe('P6 RN-55: phrase-aligned progressive drawing stages (g5.v16)', () => {
  it('places anchored board drawings from model JSON through whiteboard guard and E3 cue split', () => {
    const raw = JSON.stringify([
      { type: 'action', name: 'wb_open', params: {} },
      {
        type: 'action',
        name: 'wb_draw_text',
        params: {
          elementId: 'step1',
          content: 'الخطوة الأولى',
          x: 60,
          y: 40,
          width: 320,
          height: 60,
        },
      },
      {
        type: 'action',
        name: 'wb_draw_latex',
        params: {
          elementId: 'eq1',
          latex: 'y = 2x + 1',
          x: 60,
          y: 140,
          width: 320,
          height: 60,
          anchor: { text: 'المعادلة الثانية' },
        },
      },
      {
        type: 'text',
        content: 'نبدأ بالخطوة الأولى ثم نكتب المعادلة الثانية على السبورة.',
      },
      { type: 'action', name: 'wb_close', params: {} },
    ]);

    const parsed = parseActionsAndReportsFromStructuredOutput(raw, 'slide');
    const guarded = normalizeLectureBoard(parsed.actions, { eligible: true, profile: 'g5.v16' });
    const screened = screenDevelopmentVisualActions({ actions: guarded }, V16, {
      sacredQuotes: [],
    });

    const types = screened.actions.map((a) => a.type);
    expect(types).toEqual([
      'wb_open',
      'wb_draw_text',
      'speech',
      'wb_draw_latex',
      'speech',
      'wb_clear',
      'wb_close',
    ]);
    const speeches = screened.actions.filter((a) => a.type === 'speech') as Array<
      Action & { text: string }
    >;
    expect(speeches[0]!.text).toBe('نبدأ بالخطوة الأولى ثم نكتب ');
    expect(speeches[1]!.text).toBe('المعادلة الثانية على السبورة.');
    expect(screened.actions.some((a) => 'anchor' in a)).toBe(false);
  });

  it('never reorders an anchored board drawing past an unanchored later board drawing', () => {
    const actions: Action[] = [
      {
        id: 'd1',
        type: 'wb_draw_text',
        elementId: 'd1',
        content: 'First',
        x: 60,
        y: 40,
        anchor: { text: 'second phrase' },
      } as unknown as Action,
      {
        id: 'd2',
        type: 'wb_draw_text',
        elementId: 'd2',
        content: 'Second',
        x: 60,
        y: 120,
      } as unknown as Action,
      { id: 's1', type: 'speech', text: 'Start here then second phrase ends.' } as Action,
    ];

    const out = placeAuthoredCues(actions);
    expect(out.split).toBe(0);
    expect(out.dropped).toEqual([{ actionId: 'd1', reason: 'not_next_to_speech' }]);
    expect(out.actions.map((a) => a.id)).toEqual(['d1', 'd2', 's1']);
  });
});

describe('P6 RN-30: measured-duration adoption for cached narration', () => {
  it('stamps measuredDurationMs when adopting a clip that carries genuine audioProvenance', () => {
    const scene = {
      id: 'sc-1',
      stageId: 'st-1',
      type: 'slide',
      title: 'Test',
      order: 1,
      content: { type: 'slide', canvas: { elements: [] } },
      actions: [
        {
          id: 'sp-1',
          type: 'speech',
          text: 'Hello',
          audioId: 'tts_s1_sp-1',
          audioProvenance: {
            fingerprint: 'fp-1',
            providerId: 'openai-tts',
            modelId: 'tts-1',
            voice: 'alloy',
            preparedDigest: 'dig-1',
          },
        },
      ],
    } as unknown as Scene;

    const changed = rewriteSceneNarrationReference(scene, 'tts_s1_sp-1', 'asset_abc', 2.45);
    expect(changed).toBe(true);
    const speech = scene.actions![0] as Action & {
      audioId?: string;
      audioProvenance?: { measuredDurationMs?: number; fingerprint?: string };
    };
    expect(speech.audioId).toBe('asset_abc');
    expect(speech.audioProvenance?.measuredDurationMs).toBe(2450);
    expect(speech.audioProvenance?.fingerprint).toBe('fp-1');
  });

  it('never fabricates audioProvenance when adopting a model-less legacy cache', () => {
    const scene = {
      id: 'sc-legacy',
      stageId: 'st-legacy',
      type: 'slide',
      title: 'Legacy',
      order: 1,
      content: { type: 'slide', canvas: { elements: [] } },
      actions: [
        {
          id: 'sp-1',
          type: 'speech',
          text: 'Legacy text',
          audioId: 'tts_s1_sp-1',
        },
      ],
    } as unknown as Scene;

    const changed = rewriteSceneNarrationReference(scene, 'tts_s1_sp-1', 'asset_legacy', 3.2);
    expect(changed).toBe(true);
    const speech = scene.actions![0] as Action & { audioId?: string; audioProvenance?: unknown };
    expect(speech.audioId).toBe('asset_legacy');
    expect(speech.audioProvenance).toBeUndefined();
  });
});

describe('P6 GT-10a: cumulative transform geometry and scientific graph safeguards', () => {
  it('fails WB_TRANSFORM_GEOMETRY when two successive +300 px moves push x=150..420 past the 1000 px board', () => {
    const actions: BoardActionInput[] = [
      { id: 'open', type: 'wb_open' },
      {
        id: 'line-1',
        type: 'wb_draw_line',
        elementId: 'line-1',
        startX: 150,
        startY: 200,
        endX: 420,
        endY: 200,
      },
      { id: 'mv-1', type: 'wb_transform', elementId: 'line-1', kind: 'geometric', dx: 300, dy: 0 },
      { id: 'mv-2', type: 'wb_transform', elementId: 'line-1', kind: 'geometric', dx: 300, dy: 0 },
      { id: 's1', type: 'speech', text: 'Move the segment twice to the right.' },
      { id: 'close', type: 'wb_close' },
    ];

    const result = validateBoardActions(actions, { sourceTexts: [] });
    expect(result.verdict).toBe('fail');
    expect(result.findings.map((f) => f.code)).toContain('WB_TRANSFORM_GEOMETRY');

    // Owner's ruling, 8 Dec 2026: the enforce screen removes nothing from a board. The move
    // that leaves the board is kept as written and flagged for review (before, 7 Dec: the
    // move was removed, `partial`). A learner never receives a board.
    const scene: Parameters<typeof screenLectureBoardValidation>[0] = {
      actions: [...actions] as unknown[],
      content: { elements: [] },
    };
    const outcome = screenLectureBoardValidation(scene, { mode: 'enforce', sourceTexts: [] });
    expect(outcome).toBe('flagged');
    expect(scene.actions).toEqual(actions);
    expect(scene.visualValidation).toMatchObject({
      board: {
        outcome: 'flagged',
        codes: ['WB_TRANSFORM_GEOMETRY'],
        evidence: [{ source: 'validator', actionType: 'wb_transform', outcome: 'kept-flagged' }],
      },
    });
  });

  it('rejects a transform targeting an already-deleted board element', () => {
    const actions: BoardActionInput[] = [
      { id: 'open', type: 'wb_open' },
      { id: 'eq1', type: 'wb_draw_latex', elementId: 'eq1', latex: '2x = 6', x: 60, y: 60 },
      { id: 'del1', type: 'wb_delete', elementId: 'eq1' },
      {
        id: 'tr1',
        type: 'wb_transform',
        elementId: 'eq1',
        kind: 'equivalence',
        latex: 'x = 3',
      },
      { id: 's1', type: 'speech', text: 'Solve for x.' },
      { id: 'close', type: 'wb_close' },
    ];

    const result = validateBoardActions(actions, { sourceTexts: ['2x = 6'] });
    expect(result.verdict).toBe('fail');
    expect(result.findings.map((f) => f.code)).toContain('WB_REF_UNKNOWN');
  });

  it('fails WB_GRAPH_SCALE_INCONSISTENT when a single non-zero point is plotted on the wrong side of the origin', () => {
    const actions: BoardActionInput[] = [
      { id: 'open', type: 'wb_open' },
      // Axes crossing at origin (400, 300)
      {
        id: 'ax',
        type: 'wb_draw_line',
        elementId: 'ax',
        startX: 150,
        startY: 300,
        endX: 650,
        endY: 300,
      },
      {
        id: 'ay',
        type: 'wb_draw_line',
        elementId: 'ay',
        startX: 400,
        startY: 80,
        endX: 400,
        endY: 460,
      },
      // Point labelled (2, 4) but drawn at x = 300 (LEFT of origin -> negative sx!)
      {
        id: 'pt1',
        type: 'wb_draw_shape',
        elementId: 'pt1',
        shape: 'circle',
        x: 295,
        y: 195,
        width: 10,
        height: 10,
      },
      { id: 'lb1', type: 'wb_draw_text', elementId: 'lb1', content: '(2, 4)', x: 305, y: 190 },
      { id: 's1', type: 'speech', text: 'Plot the point (2, 4).' },
      { id: 'close', type: 'wb_close' },
    ];

    const result = validateBoardActions(actions, { sourceTexts: [] });
    expect(result.verdict).toBe('fail');
    expect(result.findings.map((f) => f.code)).toContain('WB_GRAPH_SCALE_INCONSISTENT');
  });

  it('still fails WB_GRAPH_SCALE_INCONSISTENT and flags the board (kept, narration kept) when a later transform fixes an earlier taught wrong-side point', () => {
    const actions: BoardActionInput[] = [
      { id: 'open', type: 'wb_open' },
      // Axes crossing at origin (400, 300)
      {
        id: 'ax',
        type: 'wb_draw_line',
        elementId: 'ax',
        startX: 150,
        startY: 300,
        endX: 650,
        endY: 300,
      },
      {
        id: 'ay',
        type: 'wb_draw_line',
        elementId: 'ay',
        startX: 400,
        startY: 80,
        endX: 400,
        endY: 460,
      },
      // Teaching point 1: point labelled (2, 4) drawn LEFT of origin (center x=385 -> negative sx!)
      // Label sits at (405, 195), within 40 px of both x=385 (before) and x=420 (after).
      {
        id: 'pt1',
        type: 'wb_draw_shape',
        elementId: 'pt1',
        shape: 'circle',
        x: 380,
        y: 195,
        width: 10,
        height: 10,
      },
      { id: 'lb1', type: 'wb_draw_text', elementId: 'lb1', content: '(2, 4)', x: 405, y: 195 },
      { id: 's1', type: 'speech', text: 'Plot the point (2, 4) in the first quadrant.' },
      // Teaching point 2: later legal circle transform moves pt1 +35 px right to center x=420 (valid positive sx)
      { id: 'mv1', type: 'wb_transform', elementId: 'pt1', kind: 'geometric', dx: 35, dy: 0 },
      { id: 's2', type: 'speech', text: 'Now see the point on the right side.' },
      { id: 'close', type: 'wb_close' },
    ];

    const result = validateBoardActions(actions, { sourceTexts: [] });
    expect(result.verdict).toBe('fail');
    expect(result.findings.map((f) => f.code)).toContain('WB_GRAPH_SCALE_INCONSISTENT');

    // Owner's ruling, 8 Dec 2026: the enforce screen never removes a board. The graph fault
    // is flagged for review; the board and the narration stay as written (before: stripped).
    const scene = { actions: [...actions] as unknown[], content: { elements: [] } };
    const outcome = screenLectureBoardValidation(scene, { mode: 'enforce', sourceTexts: [] });
    expect(outcome).toBe('flagged');
    expect(scene.actions).toEqual(actions);
  });

  it('fails when a later transform breaks a previously valid graph and keeps the board flagged', () => {
    const actions: BoardActionInput[] = [
      { id: 'open', type: 'wb_open' },
      {
        id: 'ax',
        type: 'wb_draw_line',
        elementId: 'ax',
        startX: 150,
        startY: 300,
        endX: 650,
        endY: 300,
      },
      {
        id: 'ay',
        type: 'wb_draw_line',
        elementId: 'ay',
        startX: 400,
        startY: 80,
        endX: 400,
        endY: 460,
      },
      // Teaching point 1: valid (2, 4) at center (420, 200) -> sx = 10, sy = 25
      {
        id: 'pt1',
        type: 'wb_draw_shape',
        elementId: 'pt1',
        shape: 'circle',
        x: 415,
        y: 195,
        width: 10,
        height: 10,
      },
      { id: 'lb1', type: 'wb_draw_text', elementId: 'lb1', content: '(2, 4)', x: 405, y: 195 },
      { id: 's1', type: 'speech', text: 'First plot (2, 4) cleanly.' },
      // Teaching point 2: legal circle transform moves pt1 left of origin (center x=385 -> negative sx!)
      { id: 'mv1', type: 'wb_transform', elementId: 'pt1', kind: 'geometric', dx: -35, dy: 0 },
      { id: 's2', type: 'speech', text: 'Observe after moving.' },
      { id: 'close', type: 'wb_close' },
    ];

    const result = validateBoardActions(actions, { sourceTexts: [] });
    expect(result.verdict).toBe('fail');
    expect(result.findings.map((f) => f.code)).toContain('WB_GRAPH_SCALE_INCONSISTENT');

    const scene = { actions: [...actions] as unknown[], content: { elements: [] } };
    expect(screenLectureBoardValidation(scene, { mode: 'enforce', sourceTexts: [] })).toBe(
      'flagged',
    );
    expect(scene.actions).toEqual(actions);
  });

  it('allows an in-progress progressive graph (axes -> intercept -> second point + line) to finish without intermediate false alarms', () => {
    const actions: BoardActionInput[] = [
      { id: 'open', type: 'wb_open' },
      // Step 1: axes only (origin 300, 400)
      {
        id: 'ax',
        type: 'wb_draw_line',
        elementId: 'ax',
        startX: 150,
        startY: 400,
        endX: 700,
        endY: 400,
      },
      {
        id: 'ay',
        type: 'wb_draw_line',
        elementId: 'ay',
        startX: 300,
        startY: 100,
        endX: 300,
        endY: 460,
      },
      { id: 's1', type: 'speech', text: 'First draw the coordinate axes.' },
      // Step 2: intercept (0, 4) at (300, 300) -> sy = 25, no x scale yet (in progress!)
      {
        id: 'pt0',
        type: 'wb_draw_shape',
        elementId: 'pt0',
        shape: 'circle',
        x: 295,
        y: 295,
        width: 10,
        height: 10,
      },
      { id: 'lb0', type: 'wb_draw_text', elementId: 'lb0', content: '(0, 4)', x: 305, y: 290 },
      { id: 's2', type: 'speech', text: 'Mark the y-intercept at (0, 4).' },
      // Step 3: point (2, 8) at (400, 200) -> sx = 50, sy = 25 + joined line through both points
      {
        id: 'pt1',
        type: 'wb_draw_shape',
        elementId: 'pt1',
        shape: 'circle',
        x: 395,
        y: 195,
        width: 10,
        height: 10,
      },
      { id: 'lb1', type: 'wb_draw_text', elementId: 'lb1', content: '(2, 8)', x: 405, y: 190 },
      {
        id: 'ln1',
        type: 'wb_draw_line',
        elementId: 'ln1',
        startX: 300,
        startY: 300,
        endX: 400,
        endY: 200,
      },
      { id: 's3', type: 'speech', text: 'Plot (2, 8) and connect the points.' },
      { id: 'close', type: 'wb_close' },
    ];

    const result = validateBoardActions(actions, { sourceTexts: [] });
    expect(result.verdict).toBe('pass');
    expect(result.findings).toEqual([]);
  });

  // The wrong state is drawn, moved and narrated in ONE step: it lands during that speech,
  // so the learner sees the point on the wrong side before the move, with no beat between.
  it('fails a wrong-side point that is corrected by a transform inside the same narrated step', () => {
    const actions: BoardActionInput[] = [
      { id: 'open', type: 'wb_open' },
      {
        id: 'ax',
        type: 'wb_draw_line',
        elementId: 'ax',
        startX: 150,
        startY: 300,
        endX: 650,
        endY: 300,
      },
      {
        id: 'ay',
        type: 'wb_draw_line',
        elementId: 'ay',
        startX: 400,
        startY: 80,
        endX: 400,
        endY: 460,
      },
      {
        id: 'pt1',
        type: 'wb_draw_shape',
        elementId: 'pt1',
        shape: 'circle',
        x: 380,
        y: 195,
        width: 10,
        height: 10,
      },
      { id: 'lb1', type: 'wb_draw_text', elementId: 'lb1', content: '(2, 4)', x: 405, y: 195 },
      { id: 'mv1', type: 'wb_transform', elementId: 'pt1', kind: 'geometric', dx: 35, dy: 0 },
      { id: 's1', type: 'speech', text: 'Plot the point (2, 4) in the first quadrant.' },
      { id: 'close', type: 'wb_close' },
    ];

    const result = validateBoardActions(actions, { sourceTexts: [] });
    expect(result.verdict).toBe('fail');
    const scale = result.findings.filter((f) => f.code === 'WB_GRAPH_SCALE_INCONSISTENT');
    expect(scale).toHaveLength(1);
    expect(scale[0]!.drawingIds).toEqual(['pt1']);

    const scene = { actions: [...actions] as unknown[], content: { elements: [] } };
    expect(screenLectureBoardValidation(scene, { mode: 'enforce', sourceTexts: [] })).toBe(
      'flagged',
    );
    expect(scene.actions).toEqual(actions);
  });

  it('reports a failure taught at two points once, and keeps the corrected final state out of it', () => {
    const actions: BoardActionInput[] = [
      { id: 'open', type: 'wb_open' },
      {
        id: 'ax',
        type: 'wb_draw_line',
        elementId: 'ax',
        startX: 150,
        startY: 300,
        endX: 650,
        endY: 300,
      },
      {
        id: 'ay',
        type: 'wb_draw_line',
        elementId: 'ay',
        startX: 400,
        startY: 80,
        endX: 400,
        endY: 460,
      },
      {
        id: 'pt1',
        type: 'wb_draw_shape',
        elementId: 'pt1',
        shape: 'circle',
        x: 380,
        y: 195,
        width: 10,
        height: 10,
      },
      { id: 'lb1', type: 'wb_draw_text', elementId: 'lb1', content: '(2, 4)', x: 405, y: 195 },
      { id: 's1', type: 'speech', text: 'Plot the point (2, 4).' },
      { id: 's2', type: 'speech', text: 'Look at it again.' },
      { id: 'mv1', type: 'wb_transform', elementId: 'pt1', kind: 'geometric', dx: 35, dy: 0 },
      { id: 's3', type: 'speech', text: 'Now it is on the right side.' },
      { id: 'close', type: 'wb_close' },
    ];

    const result = validateBoardActions(actions, { sourceTexts: [] });
    expect(result.findings.filter((f) => f.code === 'WB_GRAPH_SCALE_INCONSISTENT')).toHaveLength(1);
    expect(result.verdict).toBe('fail');
  });

  // In progress, not complete: a helper segment (the drop from the first point to the
  // x-axis) is the only non-axis line until the curve is drawn. It is not the curve.
  it('does not read a helper segment as the curve while the graph is still being drawn', () => {
    const actions: BoardActionInput[] = [
      { id: 'open', type: 'wb_open' },
      // Origin (300, 400); sx = 50, sy = 25.
      {
        id: 'ax',
        type: 'wb_draw_line',
        elementId: 'ax',
        startX: 150,
        startY: 400,
        endX: 700,
        endY: 400,
      },
      {
        id: 'ay',
        type: 'wb_draw_line',
        elementId: 'ay',
        startX: 300,
        startY: 100,
        endX: 300,
        endY: 460,
      },
      {
        id: 'p1',
        type: 'wb_draw_shape',
        elementId: 'p1',
        shape: 'circle',
        x: 345,
        y: 345,
        width: 10,
        height: 10,
      },
      { id: 'l1', type: 'wb_draw_text', elementId: 'l1', content: '(1, 2)', x: 355, y: 340 },
      {
        id: 'p2',
        type: 'wb_draw_shape',
        elementId: 'p2',
        shape: 'circle',
        x: 395,
        y: 295,
        width: 10,
        height: 10,
      },
      { id: 'l2', type: 'wb_draw_text', elementId: 'l2', content: '(2, 4)', x: 405, y: 290 },
      // The helper: a vertical drop from (1, 2) to the x-axis. It misses (2, 4).
      {
        id: 'drop',
        type: 'wb_draw_line',
        elementId: 'drop',
        startX: 350,
        startY: 350,
        endX: 350,
        endY: 400,
      },
      { id: 's1', type: 'speech', text: 'Mark both points and drop a line from the first.' },
      // The curve through both points, drawn last.
      {
        id: 'curve',
        type: 'wb_draw_line',
        elementId: 'curve',
        startX: 300,
        startY: 400,
        endX: 450,
        endY: 250,
      },
      { id: 's2', type: 'speech', text: 'Now join the points.' },
      { id: 'close', type: 'wb_close' },
    ];

    const result = validateBoardActions(actions, { sourceTexts: [] });
    expect(result.findings.map((f) => f.code)).not.toContain('WB_GRAPH_LINE_MISSES_POINT');
    expect(result.verdict).toBe('pass');
  });

  it('still fails the curve itself when it misses a point at a taught beat and is moved onto it later', () => {
    const actions: BoardActionInput[] = [
      { id: 'open', type: 'wb_open' },
      {
        id: 'ax',
        type: 'wb_draw_line',
        elementId: 'ax',
        startX: 150,
        startY: 400,
        endX: 700,
        endY: 400,
      },
      {
        id: 'ay',
        type: 'wb_draw_line',
        elementId: 'ay',
        startX: 300,
        startY: 100,
        endX: 300,
        endY: 460,
      },
      {
        id: 'p1',
        type: 'wb_draw_shape',
        elementId: 'p1',
        shape: 'circle',
        x: 345,
        y: 345,
        width: 10,
        height: 10,
      },
      { id: 'l1', type: 'wb_draw_text', elementId: 'l1', content: '(1, 2)', x: 355, y: 340 },
      {
        id: 'p2',
        type: 'wb_draw_shape',
        elementId: 'p2',
        shape: 'circle',
        x: 395,
        y: 295,
        width: 10,
        height: 10,
      },
      { id: 'l2', type: 'wb_draw_text', elementId: 'l2', content: '(2, 4)', x: 405, y: 290 },
      // The curve drawn 40 px too low: it misses both points while it is narrated.
      {
        id: 'curve',
        type: 'wb_draw_line',
        elementId: 'curve',
        startX: 300,
        startY: 440,
        endX: 450,
        endY: 290,
      },
      { id: 's1', type: 'speech', text: 'The line passes through both points.' },
      { id: 'fix', type: 'wb_transform', elementId: 'curve', kind: 'geometric', dx: 0, dy: -40 },
      { id: 's2', type: 'speech', text: 'There.' },
      { id: 'close', type: 'wb_close' },
    ];

    const result = validateBoardActions(actions, { sourceTexts: [] });
    expect(result.verdict).toBe('fail');
    expect(result.findings.map((f) => f.code)).toContain('WB_GRAPH_LINE_MISSES_POINT');
  });

  it('scales only exit transition durations above 1x while keeping 1x and 0.75x byte-identical to pinned descriptors', () => {
    const geom = { x: 10, y: 10, w: 30, h: 15, centerX: 25, centerY: 20 };
    const spDefault = resolveMotionLayer(spotlightV1, 'dim', { geometry: geom });
    const sp1x = resolveMotionLayer(spotlightV1, 'dim', { geometry: geom, exitRate: 1 });
    const sp075x = resolveMotionLayer(spotlightV1, 'dim', { geometry: geom, exitRate: 0.75 });
    const sp15x = resolveMotionLayer(spotlightV1, 'dim', { geometry: geom, exitRate: 1.5 });

    expect(sp1x.exit).toEqual(spDefault.exit);
    expect(sp075x.exit).toEqual(spDefault.exit);
    expect(
      (spDefault.exit?.transition as { opacity?: { duration?: number } }).opacity?.duration,
    ).toBe(0.3);
    expect(
      (sp15x.exit?.transition as { opacity?: { duration?: number } }).opacity?.duration,
    ).toBeCloseTo(0.2, 6);
    // Enter transition untouched at 1.5x
    expect(sp15x.transition).toEqual(spDefault.transition);

    const ls1x = resolveMotionLayer(laserV1, 'dot', {
      geometry: geom,
      units: { left: '%', top: '%' },
      exitRate: 1,
    });
    const ls15x = resolveMotionLayer(laserV1, 'dot', {
      geometry: geom,
      units: { left: '%', top: '%' },
      exitRate: 1.5,
    });
    expect((ls1x.exit?.transition as { opacity?: { duration?: number } }).opacity?.duration).toBe(
      0.25,
    );
    expect(
      (ls15x.exit?.transition as { opacity?: { duration?: number } }).opacity?.duration,
    ).toBeCloseTo(0.25 / 1.5, 6);
  });
});
