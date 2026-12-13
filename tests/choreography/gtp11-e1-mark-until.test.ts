/**
 * GTP fix-plan V1.1 E1 (WB05, WB11): selective removal of slide marks. An optional `until`
 * (an action id of the same scene, later in the list) on `annotate` and `reveal`: the mark
 * (or the reveal's elements: re-hide) goes away when the `until` action starts. As every
 * lecture mark, the state is a pure function of the action prefix (`lectureMarksBefore`):
 * the store removes the mark at the cursor of its `until` action (plan §5 E1: that action is
 * starting there), so a jump to it never flashes the mark. A re-hidden element stays shown while another
 * reveal that names it is still active. An `until` that names no later action is ignored
 * at playback (the mark lives to the scene end, today's behaviour) and is a validation
 * finding at the write boundary.
 */
import { describe, expect, it } from 'vitest';

import type { Action } from '@openmaic/dsl';
import { hiddenElementIdsFor, lectureMarksBefore } from '@/lib/choreography/lecture-marks';
import {
  MARK_UNTIL_CAPABILITY,
  VISUAL_DELIVERY_COMPATIBILITY,
  projectActionsFor,
} from '@/lib/delivery/visual-action-compatibility';
import { validateAppScene } from '@/lib/document-store/validators';
import { validateSceneActionStructure } from '@/lib/server/teaching-package/action-validation';
import { screenDevelopmentVisualActions } from '@/lib/server/teaching-package/development-visual-actions';
import type { AppScene } from '@/lib/types/stage';
import { makeSlideScene } from '../agent-runtime/_stage-fixtures';

const speech = (id: string): Action => ({ id, type: 'speech', text: 'كلمة' }) as Action;

const ACTIONS: Action[] = [
  speech('s0'),
  { id: 'an1', type: 'annotate', elementId: 'el-eq', mark: 'circle', until: 's2' } as Action,
  { id: 'rv1', type: 'reveal', elementIds: ['el-a', 'el-b'], until: 's2' } as Action,
  { id: 'rv2', type: 'reveal', elementIds: ['el-b'] } as Action,
  speech('s1'),
  speech('s2'),
  speech('s3'),
];

const marksAt = (index: number) => lectureMarksBefore(ACTIONS, index);

describe('lectureMarksBefore with until (E1)', () => {
  it('a mark shows up to the cursor before its until action and is gone at that cursor', () => {
    expect(marksAt(1).annotations).toEqual([]);
    expect(marksAt(2).annotations.map((a) => a.id)).toEqual(['an1']);
    expect(marksAt(4).annotations.map((a) => a.id)).toEqual(['an1']);
    expect(marksAt(5).annotations).toEqual([]);
    expect(marksAt(7).annotations).toEqual([]);
  });

  it('re-hides a revealed element at its until, unless another active reveal still shows it', () => {
    expect(marksAt(4).revealedElementIds).toEqual(['el-a', 'el-b']);
    expect(marksAt(5).revealedElementIds).toEqual(['el-b']);
    expect(hiddenElementIdsFor(ACTIONS, marksAt(5).revealedElementIds)).toEqual(['el-a']);
  });

  it('ignores an until that names no later action (the mark lives to the scene end)', () => {
    const actions: Action[] = [
      speech('s0'),
      { id: 'an1', type: 'annotate', elementId: 'el-eq', mark: 'box', until: 's0' } as Action,
      { id: 'an2', type: 'annotate', elementId: 'el-eq', mark: 'box', until: 'gone' } as Action,
      speech('s1'),
    ];
    expect(lectureMarksBefore(actions, 4).annotations.map((a) => a.id)).toEqual(['an1', 'an2']);
  });

  it('is unchanged for marks without until (today)', () => {
    const plain: Action[] = [
      speech('s0'),
      { id: 'an1', type: 'annotate', elementId: 'el-eq', mark: 'box' } as Action,
      { id: 'rv1', type: 'reveal', elementIds: ['el-a'] } as Action,
      speech('s1'),
    ];
    expect(lectureMarksBefore(plain, 4)).toEqual({
      revealedElementIds: ['el-a'],
      annotations: [plain[1]],
    });
  });
});

describe('until at the write boundary (E1)', () => {
  const sceneWith = (actions: Action[]): AppScene =>
    ({
      id: 'scene-1',
      stageId: 'stage-1',
      type: 'slide',
      title: 'Scene',
      order: 1,
      content: {
        type: 'slide',
        canvas: {
          id: 'c',
          viewportSize: 1000,
          viewportRatio: 0.5625,
          theme: {},
          elements: [
            { id: 'el-eq', type: 'text', content: '<p>y = mx</p>' },
            { id: 'el-a', type: 'text', content: '<p>a</p>' },
          ],
        },
      },
      actions,
    }) as unknown as AppScene;

  it('accepts an until that names a later action of the scene', () => {
    // EXPECTATION CHANGED (E-review Minor 1): a speech now stands between the mark and its
    // `until` (an `until` on the very next speech would be a 0 ms mark, refused below).
    const findings = validateSceneActionStructure([
      sceneWith([
        { id: 'an1', type: 'annotate', elementId: 'el-eq', mark: 'box', until: 's2' } as Action,
        { id: 'rv1', type: 'reveal', elementIds: ['el-a'], until: 's2' } as Action,
        speech('s1'),
        speech('s2'),
      ]),
    ]);
    expect(findings).toEqual([]);
  });

  // GTP fix-plan V1.1 E-review M1: live play batches a step's drawings after its first
  // (`drawWhileSpeaking` jumps the cursor past them), so a mark could never end at one
  // there while a restore ends it: the write boundary refuses every board drawing target.
  it('E-review M1: refuses an until that names a board drawing or transform', () => {
    const findings = validateSceneActionStructure([
      sceneWith([
        { id: 'an1', type: 'annotate', elementId: 'el-eq', mark: 'box', until: 'd2' } as Action,
        { id: 'rv1', type: 'reveal', elementIds: ['el-a'], until: 't1' } as Action,
        speech('s1'),
        { id: 'o1', type: 'wb_open' } as Action,
        { id: 'd1', type: 'wb_draw_text', content: 'a', x: 1, y: 1 } as Action,
        { id: 'd2', type: 'wb_draw_latex', latex: 'x', x: 1, y: 40 } as Action,
        { id: 't1', type: 'wb_transform', elementId: 'd1', content: 'b' } as Action,
        speech('s2'),
      ]),
    ]).filter((finding) => finding.path === '/until');
    expect(findings.map((f) => [f.actionId, f.code])).toEqual([
      ['an1', 'ACTION_REFERENCE_INVALID'],
      ['rv1', 'ACTION_REFERENCE_INVALID'],
    ]);
  });

  // GTP fix-plan V1.1 F4-review m1: a learner read removes EVERY `wb_*` action
  // (`withoutLectureBoard`), and an authored conditional recheck plays only when the decision
  // asks (and is removed for a client without `activity_conditional_v1`): a mark could never
  // end at either, so the write boundary refuses both as `until` targets.
  it('F4-review m1: refuses an until that names any board action or a conditional recheck', () => {
    const check = {
      id: 'act-check',
      type: 'activity',
      title: 'Check',
      pattern: 'open_response',
      prompt: 'Solve',
    } as unknown as Action;
    const recheck = {
      id: 'act-recheck',
      type: 'activity',
      title: 'Again',
      pattern: 'open_response',
      prompt: 'Solve again',
      conditional: { after: 'act-check', when: 'incorrect' },
    } as unknown as Action;
    const findings = validateSceneActionStructure([
      sceneWith([
        { id: 'an1', type: 'annotate', elementId: 'el-eq', mark: 'box', until: 'o1' } as Action,
        { id: 'an2', type: 'annotate', elementId: 'el-eq', mark: 'box', until: 'c1' } as Action,
        { id: 'rv1', type: 'reveal', elementIds: ['el-a'], until: 'x1' } as Action,
        { id: 'rv2', type: 'reveal', elementIds: ['el-a'], until: 'act-recheck' } as Action,
        {
          id: 'an3',
          type: 'annotate',
          elementId: 'el-eq',
          mark: 'box',
          until: 'act-check',
        } as Action,
        speech('s1'),
        { id: 'o1', type: 'wb_open' } as Action,
        { id: 'c1', type: 'wb_clear' } as Action,
        { id: 'x1', type: 'wb_close' } as Action,
        check,
        recheck,
        speech('s2'),
      ]),
    ]).filter((finding) => finding.path === '/until');
    // The plain (unconditional) activity stays a valid target.
    expect(findings.map((f) => [f.actionId, f.code])).toEqual([
      ['an1', 'ACTION_REFERENCE_INVALID'],
      ['an2', 'ACTION_REFERENCE_INVALID'],
      ['rv1', 'ACTION_REFERENCE_INVALID'],
      ['rv2', 'ACTION_REFERENCE_INVALID'],
    ]);
  });

  it('E-review Minor 1: refuses an until with no speech between the mark and its target', () => {
    const findings = validateSceneActionStructure([
      sceneWith([
        speech('s0'),
        { id: 'an1', type: 'annotate', elementId: 'el-eq', mark: 'box', until: 's1' } as Action,
        { id: 'rv1', type: 'reveal', elementIds: ['el-a'], until: 'sp1' } as Action,
        { id: 'sp1', type: 'spotlight', elementId: 'el-a' } as Action,
        speech('s1'),
      ]),
    ]).filter((finding) => finding.path === '/until');
    expect(findings.map((f) => [f.actionId, f.code])).toEqual([
      ['an1', 'ACTION_REFERENCE_INVALID'],
      ['rv1', 'ACTION_REFERENCE_INVALID'],
    ]);
  });

  it('refuses a malformed until, and one that names no later action', () => {
    const findings = validateSceneActionStructure([
      sceneWith([
        speech('s0'),
        { id: 'an1', type: 'annotate', elementId: 'el-eq', mark: 'box', until: 's0' } as Action,
        {
          id: 'an2',
          type: 'annotate',
          elementId: 'el-eq',
          mark: 'box',
          until: 7,
        } as unknown as Action,
        { id: 'rv1', type: 'reveal', elementIds: ['el-a'], until: 'gone' } as Action,
      ]),
    ]);
    expect(findings.map((f) => [f.actionId, f.code, f.path])).toEqual([
      ['an1', 'ACTION_REFERENCE_INVALID', '/until'],
      ['an2', 'ACTION_STRUCTURE_INVALID', '/until'],
      ['rv1', 'ACTION_REFERENCE_INVALID', '/until'],
    ]);
  });
});

describe('until at the scene write validator (E1)', () => {
  it('a scene whose marks carry until is a valid stored scene, until kept as written', () => {
    const scene = { ...makeSlideScene('scene-1', 'stage-1', 1), actions: ACTIONS } as AppScene;
    const stored = JSON.parse(JSON.stringify(scene)) as AppScene;
    expect(validateAppScene(stored)).toMatchObject({ valid: true });
    expect(stored.actions?.filter((action) => 'until' in action).map((a) => a.id)).toEqual([
      'an1',
      'rv1',
    ]);
  });
});

describe('a model-written until in the generation screen (E1, updated in P6)', () => {
  const V16 = { key: 'g5', version: 'g5.v16' };

  it('g5.v16: legal model-written until is preserved; illegal targets are stripped without dropping marks', () => {
    const screened = screenDevelopmentVisualActions({ actions: ACTIONS }, V16).actions as Action[];
    expect(screened.map((action) => action.id)).toEqual(ACTIONS.map((action) => action.id));
    // Legal until targets on an1 and rv1 survive screening (P6 E1 authoring producer).
    expect(screened[1]).toEqual(ACTIONS[1]);
    expect(screened[2]).toEqual(ACTIONS[2]);
    expect(screened[3]).toBe(ACTIONS[3]);

    // An illegal until (e.g. pointing to a non-existent id or backward) is stripped safely.
    const illegal: Action[] = [
      speech('s0'),
      { id: 'an-bad', type: 'annotate', elementId: 'el-eq', mark: 'circle', until: 's0' } as Action,
      speech('s1'),
    ];
    const cleaned = screenDevelopmentVisualActions({ actions: illegal }, V16).actions as Action[];
    expect(cleaned[1]).toEqual({
      id: 'an-bad',
      type: 'annotate',
      elementId: 'el-eq',
      mark: 'circle',
    });
  });

  it('g5.v16 without any until: the SAME scene (no copy)', () => {
    const scene = { actions: [speech('s0'), ACTIONS[3]!, speech('s1')] };
    expect(screenDevelopmentVisualActions(scene, V16)).toBe(scene);
  });

  it('a pinned version still drops the marks themselves (unchanged)', () => {
    const screened = screenDevelopmentVisualActions(
      { actions: ACTIONS },
      { key: 'g5', version: 'g5.v15' },
    ).actions as Action[];
    expect(screened.map((action) => action.type)).toEqual(['speech', 'speech', 'speech', 'speech']);
  });
});

describe('until on the delivery list (E1)', () => {
  it('joins the list under its own capability; a client without it gets today’s marks', () => {
    expect(VISUAL_DELIVERY_COMPATIBILITY).toContainEqual({
      kind: 'field',
      actionTypes: ['annotate', 'reveal'],
      field: 'until',
      capability: MARK_UNTIL_CAPABILITY,
    });
    const both = new Set(['annotate_v1', 'reveal_v1']);
    expect(projectActionsFor(ACTIONS, both).some((action) => 'until' in action)).toBe(false);
    const all = new Set(['annotate_v1', 'reveal_v1', MARK_UNTIL_CAPABILITY]);
    expect(projectActionsFor(ACTIONS, all)).toBe(ACTIONS);
  });
});
