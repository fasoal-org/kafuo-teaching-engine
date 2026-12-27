import type { WhiteboardEpisodeContent, WhiteboardOp } from '@openmaic/dsl';
import { describe, expect, it } from 'vitest';

import {
  checkWhiteboardEpisode,
  flowWhiteboardEpisode,
  independentWhiteboardPaint,
  placeIndependentEpisode,
} from '@/lib/server/teaching-package/whiteboard-episode/checker';
import { WHITEBOARD_CHECKER_CODES as CODE } from '@/lib/server/teaching-package/whiteboard-episode/checker-codes';
import { mergeSections } from '@/lib/server/teaching-package/whiteboard-episode/sections';

function episode(
  episodeId: string,
  ops: WhiteboardOp[],
  text = 'نكتب المعادلة ثم نراجعها.',
): WhiteboardEpisodeContent {
  return {
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: {
      episodeId,
      title: 'درس تجريبي',
      lang: 'ar-SA',
      steps: [{ id: 's1', title: 'Step', say: text, sentences: [{ id: 'sentence', text }], ops }],
    },
  };
}

const equation = (id: string, latex: string, x: number, y: number): WhiteboardOp => ({
  op: 'equation',
  id,
  latex,
  x,
  y,
});

const rect = (id: string, x: number, y: number): Extract<WhiteboardOp, { op: 'rect' }> => ({
  op: 'rect',
  id,
  x,
  y,
  w: 50,
  h: 40,
});

describe('independent Whiteboard paint for editor reorder', () => {
  const a = rect('a', 100, 300);
  const b = rect('b', 500, 300);
  const title: WhiteboardOp = {
    op: 'write',
    id: 'title',
    x: 100,
    y: 36,
    text: 'عنوان الدرس',
    anchor: 'middle',
  };

  it('moves independent shapes below a title in the same or an earlier board', () => {
    expect(independentWhiteboardPaint(episode('same', [title, a, b]), [], 's1', 1)).toBe(true);
    expect(
      independentWhiteboardPaint(
        episode('current', [a, b]),
        [episode('previous', [title])],
        's1',
        0,
      ),
    ).toBe(true);
  });

  it('reuses bounded equation, table, curved path and connector paint away from the pair', () => {
    const setup: WhiteboardOp[] = [
      title,
      { op: 'equation', id: 'equation', x: 120, y: 70, size: 18, latex: '\\frac{2}{3}=x' },
      { op: 'table', id: 'table', x: 20, y: 150, size: 20, rows: [['قيمة', '2']] },
      { op: 'path', id: 'path', d: 'M 170 100 Q 200 120 230 100', width: 12, arrow: true },
      rect('end', 400, 155),
      { op: 'connector', id: 'edge', from: 'path', to: 'end', label: 'relates' },
    ];
    expect(
      independentWhiteboardPaint(
        episode('later', [
          { ...a, y: 550 },
          { ...b, y: 550 },
        ]),
        [episode('before', setup)],
        's1',
        0,
      ),
    ).toBe(true);
  });

  it('keeps paint overlap, connector rerouting and unproven text out of the reorder path', () => {
    const overlap = [
      [{ ...title, y: 280 }],
      [equation('equation', 'x + 2 = 4', 60, 295)],
      [{ op: 'table', id: 'table', x: 85, y: 300, rows: [['value']] }],
      [{ op: 'path', id: 'path', d: 'M 150 272 H 100', width: 10, arrow: true }],
      [
        rect('top', 125, 220),
        rect('bottom', 125, 390),
        { op: 'connector', id: 'edge', from: 'top', to: 'bottom' },
      ],
      [{ ...title, text: 'Unproven emoji size 😃' }],
      [equation('complex', '\\rule{1em}{3em}', 60, 20)],
      [title, { op: 'erase', region: { x: 0, y: 0, w: 20, h: 20 } }],
    ] satisfies WhiteboardOp[][];
    for (const ops of overlap) {
      expect(
        independentWhiteboardPaint(episode('current', [a, b]), [episode('previous', ops)], 's1', 0),
      ).toBe(false);
    }
  });
});

describe('whiteboard episode technical checker', () => {
  it('passes a wrong slope equation with technically clean notation', () => {
    // With slope 2 and point (1, 5), the correct intercept is 3.
    const content = episode('wrong-slope', [equation('solution', 'y = 2x + 8', 240, 145)]);
    expect(checkWhiteboardEpisode(content)).toEqual({ verdict: 'pass', findings: [] });
  });

  it('reports crowded but correct equations as an advisory layout finding and keeps every op', () => {
    const content = episode('crowded', [
      equation('original', 'y = 2x + 1', 200, 170),
      equation('equivalent', '2x - y = -1', 206, 173),
    ]);
    const original = JSON.stringify(content);
    const result = checkWhiteboardEpisode(content);
    expect(result).toMatchObject({
      verdict: 'pass',
      findings: [
        { code: CODE.LAYOUT_OVERLAP, severity: 'warning', objectIds: ['original', 'equivalent'] },
      ],
    });
    expect(JSON.stringify(content)).toBe(original);
    expect(checkWhiteboardEpisode(content)).toEqual(result);
  });

  it('passes distinct equations using the same variables at separate board positions', () => {
    const content = episode('same-variables', [
      equation('first', 'y = 2x + 1', 200, 170),
      equation('second', 'y = -3x + 4', 720, 170),
    ]);
    expect(checkWhiteboardEpisode(content)).toEqual({ verdict: 'pass', findings: [] });
  });

  it('uses live authored predecessors and rejects invented, forward, and erased references', () => {
    const predecessor = episode('previous', [rect('known', 120, 180)]);
    const current = episode('current', [{ op: 'refer', ids: ['known'] }]);
    expect(checkWhiteboardEpisode(current, { predecessors: [predecessor] }).verdict).toBe('pass');
    expect(checkWhiteboardEpisode(current).findings).toMatchObject([
      { code: CODE.REFERENCE_NOT_LIVE, episodeId: 'current', objectIds: ['known'] },
    ]);

    const forward = episode('forward', [{ op: 'refer', ids: ['later'] }, rect('later', 120, 180)]);
    expect(checkWhiteboardEpisode(forward).findings).toMatchObject([
      { code: CODE.REFERENCE_NOT_LIVE, path: '/program/steps/0/ops/0', objectIds: ['later'] },
    ]);
    const cleared = episode('cleared', [{ op: 'erase', all: true }]);
    expect(
      checkWhiteboardEpisode(current, { predecessors: [predecessor, cleared] }).findings,
    ).toMatchObject([{ code: CODE.REFERENCE_NOT_LIVE, objectIds: ['known'] }]);
  });

  it('refuses duplicate live IDs and permits a new authored object after definite erasure', () => {
    const duplicate = episode('duplicate', [rect('symbol', 100, 100), rect('symbol', 250, 100)]);
    expect(checkWhiteboardEpisode(duplicate).findings).toMatchObject([
      { code: CODE.DUPLICATE_OBJECT_ID, objectIds: ['symbol'] },
    ]);
    const reuse = episode('reuse', [
      rect('symbol', 100, 100),
      { op: 'erase', ids: ['symbol'] },
      rect('symbol', 250, 100),
    ]);
    expect(checkWhiteboardEpisode(reuse).verdict).toBe('pass');
  });

  it('cascades explicit and definite regional erasure through authored connectors', () => {
    const reference = episode('erasures', [
      rect('a', 100, 100),
      rect('b', 500, 100),
      rect('c', 800, 100),
      { op: 'connector', id: 'ab', from: 'a', to: 'b' },
      { op: 'connector', id: 'next', from: 'ab', to: 'c' },
      { op: 'erase', region: { x: 90, y: 90, w: 90, h: 80 } },
      { op: 'refer', ids: ['a', 'ab', 'next'] },
    ]);

    const result = checkWhiteboardEpisode(reference);
    expect(result.verdict).toBe('fail');
    expect(result.findings).toMatchObject(
      ['a', 'ab', 'next'].map((id) => ({ code: CODE.REFERENCE_NOT_LIVE, objectIds: [id] })),
    );
  });

  it('does not assert liveness after regional erase of text with only estimated ink', () => {
    const content = episode('possibly-erased', [
      { op: 'write', id: 'annotation', x: 100, y: 120, size: 42, text: 'علامة' },
      { op: 'erase', region: { x: 80, y: 100, w: 80, h: 80 } },
      { op: 'refer', ids: ['annotation'] },
      { op: 'write', id: 'annotation', x: 120, y: 320, text: 'تعليق' },
    ]);
    expect(checkWhiteboardEpisode(content).findings).toMatchObject([
      { code: CODE.REFERENCE_UNVERIFIABLE, objectIds: ['annotation'] },
      { code: CODE.REFERENCE_UNVERIFIABLE, objectIds: ['annotation'] },
    ]);
  });

  it('checks grouped movement at its destination and still flags collisions with stationary ink', () => {
    const label = (id: string, y: number): WhiteboardOp => ({
      op: 'write',
      id,
      text: 'العنوان الأول',
      x: 400,
      y,
      groupId: 'wbg_1',
    });
    const ops: WhiteboardOp[] = [
      { ...rect('box', 100, 40), w: 600, h: 260, groupId: 'wbg_1' },
      label('upper', 100),
      label('lower', 200),
      ...['box', 'upper', 'lower'].map(
        (target): WhiteboardOp => ({
          op: 'transform',
          target,
          kind: 'geometric',
          dy: 100,
        }),
      ),
    ];
    const overlaps = () =>
      checkWhiteboardEpisode(episode('movement', ops)).findings.filter(
        (f) => f.code === CODE.LAYOUT_OVERLAP,
      );
    expect(overlaps()).toEqual([]);
    ops.unshift({ op: 'write', id: 'outside', text: 'العنوان الأول', x: 400, y: 300 });
    expect(overlaps()).toMatchObject([{ objectIds: ['outside', 'lower'] }]);
  });

  it('finds invalid geometry, command syntax and off-board transforms without capping vertical growth', () => {
    const content = episode('geometry', [
      { op: 'rect', id: 'negative', x: 100, y: 120, w: -3, h: 12 },
      { op: 'path', id: 'relative', d: 'M 60 72 l 81 93' },
      { op: 'path', id: 'no-ink', d: 'M 100 100' },
      { op: 'path', id: 'valid-path', d: 'M 110 1080 H 160 V 1140 Q 190 1200 205 1280' },
      rect('move', 1400, 1180),
      { op: 'transform', target: 'move', kind: 'geometric', dx: 190 },
    ]);
    expect(checkWhiteboardEpisode(content).findings).toMatchObject([
      { code: CODE.GEOMETRY_INVALID, objectIds: ['negative'] },
      { code: CODE.PATH_INVALID, objectIds: ['relative'] },
      { code: CODE.PATH_INVALID, objectIds: ['no-ink'] },
      { code: CODE.OUT_OF_BOUNDS, objectIds: ['move'], severity: 'warning' },
    ]);
  });

  it('validates widget author fields while allowing same-kind partial updates', () => {
    const content = episode('widgets', [
      {
        op: 'widget',
        kind: 'supply-demand',
        id: 'supply',
        params: { demandShift: 2, show: ['axes', 'demand', 'supply', 'equilibrium'] },
        // Shape is sound. Academic correctness of the directional answer is separate.
        expect: { price: 'down', quantity: 'down' },
      },
      { op: 'widget', kind: 'supply-demand', id: 'supply', params: { interactive: 'none' } },
      { op: 'widget', kind: 'seasons', id: 'earth', params: { position: 'summer-solstice' } },
    ]);
    expect(checkWhiteboardEpisode(content)).toEqual({ verdict: 'pass', findings: [] });

    const invalid = episode('bad-widget', [
      { op: 'widget', kind: 'supply-demand', id: 'shift', params: { demandShift: 10 } },
      { op: 'widget', kind: 'seasons', id: 'position', params: { position: 'invalid' } },
      { op: 'widget', kind: 'seasons', id: 'format', expect: { north: 0 } },
      { op: 'widget', kind: 'supply-demand', id: 'internal', params: { answered: true } },
    ]);
    expect(checkWhiteboardEpisode(invalid).findings).toMatchObject(
      ['shift', 'position', 'format', 'internal'].map((id) => ({
        code: CODE.WIDGET_INVALID,
        objectIds: [id],
      })),
    );
  });

  it('refuses a widget kind change, an invented widget child and unsupported root erase', () => {
    const content = episode('widget-liveness', [
      { op: 'widget', kind: 'seasons', id: 'orbit' },
      rect('orbit.invented', 600, 120),
      { op: 'refer', ids: ['orbit.invented', 'orbit'] },
      { op: 'erase', ids: ['orbit'] },
      { op: 'widget', kind: 'supply-demand', id: 'orbit' },
    ]);
    expect(checkWhiteboardEpisode(content).findings).toMatchObject([
      { code: CODE.DUPLICATE_OBJECT_ID, objectIds: ['orbit.invented'] },
      { code: CODE.REFERENCE_NOT_LIVE, objectIds: ['orbit.invented'] },
      { code: CODE.REFERENCE_NOT_LIVE, objectIds: ['orbit'] },
      { code: CODE.REFERENCE_NOT_LIVE, objectIds: ['orbit'] },
      { code: CODE.DUPLICATE_OBJECT_ID, objectIds: ['orbit'] },
    ]);
  });

  it('rejects backwards authored cue occurrences using the same whole-word Arabic rule as C1', () => {
    const content = episode(
      'cue-order',
      [
        {
          ...rect('later', 100, 100),
          cue: { sentenceId: 'sentence', text: 'نربط', occurrence: 2 },
        },
        { ...rect('earlier', 420, 100), cue: { sentenceId: 'sentence', text: 'نربط' } },
      ],
      'نربط الطرف الأول ونربط الطرف الثاني.',
    );
    expect(checkWhiteboardEpisode(content).findings).toMatchObject([
      { code: CODE.NARRATION_ORDER, path: '/program/steps/0/ops/1' },
    ]);
  });

  it('leaves malformed C1 narration and TeX syntax as technical failures', () => {
    const malformed = episode('narration', []);
    malformed.program.steps[0]!.say = 'Enough words for the wrong narration.';
    expect(checkWhiteboardEpisode(malformed).findings).toMatchObject([
      { code: CODE.CONTENT_INVALID, path: '/program/steps/0/say' },
    ]);
    expect(
      checkWhiteboardEpisode(episode('bad-tex', [equation('math', '\\frac{', 100, 100)])).findings,
    ).toMatchObject([{ code: CODE.EQUATION_SYNTAX, objectIds: ['math'] }]);
  });

  it('refuses to reuse the same episode as its own predecessor', () => {
    const same = episode('same', []);
    expect(checkWhiteboardEpisode(same, { predecessors: [same] }).findings).toMatchObject([
      { code: CODE.DUPLICATE_EPISODE_ID, path: '/program/episodeId' },
    ]);
  });
});

describe('independent episode placement', () => {
  it('moves whole guided pages without compacting the margins or exposing stale section origins', () => {
    const first = episode('first', [equation('a', '1', 160, 90)]);
    const second = episode('second', [equation('b', '2', 160, 90), equation('c', '3', 160, 990)]);
    Object.assign(first.program, { guidedBoard: true, penGestures: true, guidedViewTops: [0] });
    Object.assign(second.program, {
      guidedBoard: true,
      penGestures: true,
      guidedViewTops: [0, 900],
    });
    const moved = flowWhiteboardEpisode(second, [first], true);
    expect(moved.program.guidedViewTops).toEqual([900, 1800]);
    expect(moved.program.steps[0]!.ops).toMatchObject([{ y: 990 }, { y: 1890 }]);
    expect(flowWhiteboardEpisode(moved, [first], true)).toEqual(moved);
    const merge = () =>
      JSON.parse(
        mergeSections(
          [first, second].map((content) => ({ content, reports: [] })),
          'test',
        ),
      );
    expect(merge().program.guidedViewTops).toEqual([0, 900, 1800]);
    delete second.program.guidedViewTops;
    expect(merge().program).not.toHaveProperty('guidedViewTops');
  });
  const first = episode('a', [rect('original', 20, 30)]);
  it('uses live predecessor positions after an exact erase and geometric move on fresh and resumed placement', () => {
    const initial = episode('initial', [rect('old', 20, 3000), rect('box', 20, 40)]);
    const revised = episode('revised', [
      { op: 'erase', ids: ['old'] },
      { op: 'transform', kind: 'geometric', target: 'box', dy: 900 },
    ]);
    const prior = [initial, revised];
    const next = episode('next', [equation('after', 'x+1=2', 20, 940)]);
    const fresh = flowWhiteboardEpisode(next, prior, false, true);
    const resumed = placeIndependentEpisode(next, prior);
    expect(fresh.program.steps[0]!.ops[0]).toMatchObject({ y: 1080 });
    expect(resumed).toEqual(fresh);
    expect(placeIndependentEpisode(resumed, prior)).toBe(resumed);
    expect(next.program.steps[0]!.ops[0]).toMatchObject({ y: 940 });
  });
  it('keeps a closed triangle valid and addressable after vertical flow', () => {
    const triangle = episode('b', [
      { op: 'path', id: 'triangle', d: 'M20 30L40 50L60 30Z' },
      { op: 'refer', ids: ['triangle'] },
    ]);
    const placed = flowWhiteboardEpisode(triangle, [first]);
    expect(placed.program.steps[0]!.ops[0]).not.toEqual(triangle.program.steps[0]!.ops[0]);
    expect(
      checkWhiteboardEpisode(placed, { predecessors: [first] }).findings.filter(
        (finding) => finding.severity === 'error',
      ),
    ).toEqual([]);
  });
  it('moves a colliding diagram together without changing speech, IDs or input', () => {
    const second = episode('b', [
      rect('box', 20, 30),
      { op: 'path', id: 'curve', d: 'M20 30L40 50' },
      { op: 'ellipse', id: 'dot', cx: 40, cy: 50, rx: 4, ry: 4 },
      { op: 'refer', ids: ['dot'] },
    ]);
    const placed = placeIndependentEpisode(second, [first]);
    expect(placed.program.steps[0]).toMatchObject({
      say: second.program.steps[0]!.say,
      ops: [
        { id: 'box', y: 170 },
        { id: 'curve', d: 'M20 170L40 190' },
        { id: 'dot', cy: 190 },
        { op: 'refer', ids: ['dot'] },
      ],
    });
    expect(second.program.steps[0]!.ops[0]).toMatchObject({ y: 30 });
  });
  it('moves only colliding local ink and keeps references to earlier ink intact', () => {
    const separate = episode('b', [rect('box', 400, 30)]);
    const shared = episode('c', [rect('label', 20, 30), { op: 'refer', ids: ['original'] }]);
    expect(placeIndependentEpisode(separate, [first])).toBe(separate);
    const placed = placeIndependentEpisode(shared, [first]);
    expect(placed.program.steps[0]!.ops).toMatchObject([
      { id: 'label', y: 170 },
      { op: 'refer', ids: ['original'] },
    ]);
    expect(placeIndependentEpisode(placed, [first])).toBe(placed);
    expect(first.program.steps[0]!.ops[0]).toMatchObject({ y: 30 });
  });
});

it('flags a centered definition crossing its callout without blocking review', () => {
  const content = episode('definition', [
    { op: 'rect', id: 'frame', x: 500, y: 80, w: 600, h: 150 },
    {
      op: 'write',
      id: 'definition',
      text: 'إذا تطابقت زاويتان في مثلث مع زاويتين في مثلث آخر فإن الزاوية الثالثة في المثلث الأول تطابق الزاوية الثالثة في المثلث الثاني',
      size: 32,
      x: 800,
      y: 100,
      anchor: 'middle',
    },
  ]);
  expect(checkWhiteboardEpisode(content).findings).toContainEqual(
    expect.objectContaining({ code: CODE.LAYOUT_OVERLAP, severity: 'warning' }),
  );
});
