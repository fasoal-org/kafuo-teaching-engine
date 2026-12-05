/**
 * GTP DG4-WP3 T1/T4 and WP4 T1/T3: the shared target rule (validator and overlay read the
 * same normalization), the scene-scoped lecture marks as a pure function of the action
 * prefix (live = jump = replay = reload), and the server validation of the new actions.
 */
import { describe, expect, it } from 'vitest';

import type { Action } from '@openmaic/dsl';
import {
  findTextTarget,
  isWellFormedTarget,
  mapNormalizedText,
  regionBox,
  targetProblem,
  visibleTextOf,
} from '@/lib/choreography/visual-targets';
import {
  hiddenElementIdsFor,
  isLectureMarkAction,
  lectureMarksBefore,
  revealTargetsOf,
} from '@/lib/choreography/lecture-marks';
import { validateSceneActionStructure } from '@/lib/server/teaching-package/action-validation';
import type { AppScene } from '@/lib/types/stage';

const EQUATION = '<p>المعادلة: <strong>y = 2x&nbsp;+ 3</strong> و&amp; <em>x</em> = 2</p>';

describe('visible text (the normalization both sides share)', () => {
  it('removes tags without inserting anything, decodes entities, collapses whitespace', () => {
    expect(visibleTextOf(EQUATION)).toBe('المعادلة: y = 2x + 3 و& x = 2');
    expect(visibleTextOf('<p>  a </p><p>b</p>\n\t c ')).toBe('a b c');
  });

  it('maps every normalized character back to its DOM text node and offset', () => {
    const mapped = mapNormalizedText(['  y = ', '2x', ' + 3 ']);
    expect(mapped.text).toBe('y = 2x + 3');
    expect(mapped.positions[4]).toEqual({ segment: 1, offset: 0 });
    expect(mapped.positions[7]).toEqual({ segment: 2, offset: 1 });
  });

  it('finds the n-th occurrence of a text target, or nothing', () => {
    const text = visibleTextOf(EQUATION);
    expect(findTextTarget(text, { text: '2x + 3' })).toEqual({ start: 14, end: 20 });
    expect(findTextTarget(text, { text: '=', occurrence: 2 })).not.toBeNull();
    expect(findTextTarget(text, { text: '=', occurrence: 3 })).toBeNull();
    expect(findTextTarget(text, { text: '2x+3' })).toBeNull();
  });
});

describe('target validation (T1) and no silent retarget (T4)', () => {
  const textElement = { id: 'el-eq', type: 'text', content: EQUATION };
  const latex = { id: 'el-latex', type: 'latex', latex: 'y=2x+3' };

  it('accepts a text target present in the element and a region inside it', () => {
    expect(targetProblem({ kind: 'text', text: '2x + 3' }, textElement)).toBeNull();
    expect(
      targetProblem({ kind: 'region', x: 0.5, y: 0, width: 0.5, height: 1 }, latex),
    ).toBeNull();
  });

  it('names why a target does not resolve, never picking another match', () => {
    expect(targetProblem({ kind: 'text', text: 'z = 9' }, textElement)).toBe(
      'TARGET_TEXT_NOT_FOUND',
    );
    expect(targetProblem({ kind: 'text', text: 'y' }, latex)).toBe('TARGET_UNSUPPORTED_ELEMENT');
    expect(targetProblem({ kind: 'region', x: 0.6, y: 0, width: 0.5, height: 1 }, latex)).toBe(
      'TARGET_REGION_OUT_OF_BOUNDS',
    );
    for (const malformed of [
      null,
      { kind: 'text', text: '  ' },
      { kind: 'text', text: 'x', occurrence: 0 },
      { kind: 'region', x: 0, y: 0, width: 0, height: 1 },
      { kind: 'region', x: -0.1, y: 0, width: 0.5, height: 1 },
      { kind: 'word', text: 'x' },
    ]) {
      expect(isWellFormedTarget(malformed)).toBe(false);
      expect(targetProblem(malformed, textElement)).toBe('TARGET_MALFORMED');
    }
  });

  it('a region is a box inside the element box', () => {
    expect(
      regionBox(
        { left: 100, top: 50, width: 200, height: 100 },
        { x: 0.25, y: 0.5, width: 0.5, height: 0.5 },
      ),
    ).toEqual({ left: 150, top: 100, width: 100, height: 50 });
  });
});

describe('lecture marks from the action prefix (WP3 T3, WP4 T1/T3)', () => {
  const actions = [
    { id: 's1', type: 'speech', text: 'أولاً' },
    { id: 'r1', type: 'reveal', elementIds: ['el-step-1'] },
    { id: 'a1', type: 'annotate', elementId: 'el-eq', mark: 'underline' },
    { id: 's2', type: 'speech', text: 'ثانياً' },
    { id: 'r2', type: 'reveal', elementIds: ['el-step-2', 'el-step-1'] },
  ] as Action[];

  it('every reveal target starts hidden and shows once its reveal has played', () => {
    expect(revealTargetsOf(actions)).toEqual(['el-step-1', 'el-step-2']);
    expect(hiddenElementIdsFor(actions, [])).toEqual(['el-step-1', 'el-step-2']);
    const atS2 = lectureMarksBefore(actions, 3);
    expect(atS2.revealedElementIds).toEqual(['el-step-1']);
    expect(atS2.annotations.map((a) => a.id)).toEqual(['a1']);
    expect(hiddenElementIdsFor(actions, atS2.revealedElementIds)).toEqual(['el-step-2']);
    expect(lectureMarksBefore(actions, 99).revealedElementIds).toEqual(['el-step-1', 'el-step-2']);
  });

  it('a jump to the start shows nothing that a later action reveals', () => {
    expect(lectureMarksBefore(actions, 0)).toEqual({ revealedElementIds: [], annotations: [] });
  });

  it("a scene without reveal hides nothing (today's rendering)", () => {
    const plain = [
      { id: 'sp', type: 'spotlight', elementId: 'el' },
      { id: 's', type: 'speech', text: 'x' },
    ] as Action[];
    expect(hiddenElementIdsFor(plain, [])).toEqual([]);
    expect(plain.some(isLectureMarkAction)).toBe(false);
  });
});

function slide(actions: unknown[]): AppScene {
  return {
    id: 'scene-1',
    stageId: 'stage-1',
    type: 'slide',
    order: 1,
    title: 'S',
    content: {
      type: 'slide',
      canvas: {
        elements: [
          { id: 'el-eq', type: 'text', content: EQUATION, left: 0, top: 0, width: 400, height: 80 },
          { id: 'el-img', type: 'image', src: 'x.png', left: 0, top: 100, width: 300, height: 200 },
        ],
      },
    },
    actions,
  } as unknown as AppScene;
}

describe('validateSceneActionStructure — the DG4 additions', () => {
  it('accepts well-formed targets, annotate, reveal and anchors', () => {
    const findings = validateSceneActionStructure([
      slide([
        {
          id: 'sp',
          type: 'spotlight',
          elementId: 'el-eq',
          target: { kind: 'text', text: '2x + 3' },
          anchor: { speechActionId: 's', textOffset: 4 },
        },
        {
          id: 'la',
          type: 'laser',
          elementId: 'el-img',
          target: { kind: 'region', x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
        },
        { id: 'an', type: 'annotate', elementId: 'el-eq', mark: 'label', label: 'الميل' },
        { id: 'rv', type: 'reveal', elementIds: ['el-img'] },
        { id: 's', type: 'speech', text: 'نشوف الميل هنا' },
      ]),
    ]);
    expect(findings).toEqual([]);
  });

  it('reports each broken addition with identity only (never the target text or label)', () => {
    const findings = validateSceneActionStructure([
      slide([
        { id: 'sp', type: 'spotlight', elementId: 'el-eq', target: { kind: 'text', text: 'سر' } },
        { id: 'an1', type: 'annotate', elementId: 'el-missing', mark: 'circle' },
        { id: 'an2', type: 'annotate', elementId: 'el-eq', mark: 'label' },
        { id: 'an3', type: 'annotate', elementId: 'el-eq', mark: 'wave' },
        { id: 'rv1', type: 'reveal', elementIds: [] },
        { id: 'rv2', type: 'reveal', elementIds: ['el-img', 'el-gone'] },
        {
          id: 'la',
          type: 'laser',
          elementId: 'el-img',
          anchor: { speechActionId: 'nope', textOffset: 1 },
        },
        { id: 's', type: 'speech', text: 'قصير' },
        {
          id: 'la2',
          type: 'laser',
          elementId: 'el-img',
          anchor: { speechActionId: 's', textOffset: 99 },
        },
      ]),
    ]);
    const byId = (id: string) =>
      findings.filter((f) => f.actionId === id).map((f) => [f.code, f.path]);
    expect(byId('sp')).toEqual([['ACTION_REFERENCE_INVALID', '/target']]);
    expect(byId('an1')).toEqual([['ACTION_REFERENCE_INVALID', '/elementId']]);
    expect(byId('an2')).toEqual([['ACTION_STRUCTURE_INVALID', '/label']]);
    expect(byId('an3')).toEqual([['ACTION_STRUCTURE_INVALID', '/mark']]);
    expect(byId('rv1')).toEqual([['ACTION_STRUCTURE_INVALID', '/elementIds']]);
    expect(byId('rv2')).toEqual([['ACTION_REFERENCE_INVALID', '/elementIds/1']]);
    expect(byId('la')).toEqual([['ACTION_REFERENCE_INVALID', '/anchor']]);
    expect(byId('la2')).toEqual([['ACTION_REFERENCE_INVALID', '/anchor']]);
    expect(JSON.stringify(findings)).not.toContain('سر');
  });

  it('judges every existing action exactly as before (no DG4 field, no new finding)', () => {
    const findings = validateSceneActionStructure([
      slide([
        { id: 'sp', type: 'spotlight', elementId: 'el-eq' },
        { id: 'la', type: 'laser', elementId: 'el-gone' },
        { id: 's', type: 'speech', text: 'x' },
      ]),
    ]);
    expect(findings.map((f) => [f.actionId, f.code, f.path])).toEqual([
      ['la', 'ACTION_REFERENCE_INVALID', '/elementId'],
    ]);
  });
});
