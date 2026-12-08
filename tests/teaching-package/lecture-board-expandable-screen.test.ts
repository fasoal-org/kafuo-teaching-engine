/**
 * The lecture board validation screen on a board in the expandable format: the checker's
 * new findings with their evidence, the status from the guard's evidence summary, the two
 * classes of guard codes, the standalone state, the render pre-flight, the input digest,
 * and the same validation run without changing anything (an authorized edit, the gate).
 *
 * A legacy-format board keeps today's record: `lecture-board-legacy-format-baseline.test.ts`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const logs = vi.hoisted(() => ({ warn: [] as string[] }));
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: (message: string) => logs.warn.push(message),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

import {
  BOARD_VALIDATOR_ID,
  boardDerivedValidation,
  boardGuardFindingsOfRecord,
  boardValidationInputDigest,
  fitFormationToSpeech,
  holdsExpandableBoard,
  isRoutineGuardCode,
  screenLectureBoardValidation,
  type BoardGuardDetailInput,
  type BoardGuardFindingsInput,
  type LectureBoardScreenReport,
} from '@/lib/server/teaching-package/lecture-board-validation-screen';
import { BOARD_STANDALONE_CODES } from '@/lib/server/teaching-package/lecture-board-standalone';
import type { SceneVisualValidation } from '@/lib/types/stage';

// The storage layer's own plain-JSON check: what a stored record must pass.
import { assertJsonValue } from '../../packages/@openmaic/storage/src/runtime/json-value';

type Action = Record<string, unknown>;
interface TestScene {
  id: string;
  content: unknown;
  actions: unknown[];
  visualValidation?: SceneVisualValidation;
}

const V16 = { key: 'g5', version: 'g5.v16' };
const formula = (id: string, latex: string, y: number, extra: Action = {}): Action => ({
  id: `a-${id}`,
  type: 'wb_draw_latex',
  elementId: id,
  groupId: 'wbg_1',
  latex,
  x: 60,
  y,
  width: 400,
  height: 80,
  ...extra,
});
const text = (id: string, content: string, y: number, extra: Action = {}): Action => ({
  id: `a-${id}`,
  type: 'wb_draw_text',
  elementId: id,
  groupId: 'wbg_1',
  content,
  x: 60,
  y,
  width: 400,
  height: 100,
  fontSize: 18,
  ...extra,
});
const say = (id: string, spoken = 'نشرح هذه الخطوة.'): Action => ({
  id,
  type: 'speech',
  text: spoken,
});
const sceneWith = (steps: Action[], id = 'scene-1'): TestScene => ({
  id,
  content: { type: 'slide', elements: [] },
  actions: [
    { id: 'open', type: 'wb_open' },
    ...steps,
    { id: 'clear', type: 'wb_clear' },
    { id: 'close', type: 'wb_close' },
  ],
});
const enforce = (scene: TestScene, guardFindings?: BoardGuardFindingsInput) =>
  screenLectureBoardValidation(scene, {
    mode: 'enforce',
    sourceTexts: [],
    subjectCode: 'MATH',
    guardFindings: guardFindings ?? null,
  });
const digestOf = (scene: TestScene, actions: unknown[] = scene.actions) =>
  boardValidationInputDigest({ sceneId: scene.id, teachingModel: V16, actions });
const withoutGroups = (scene: TestScene): TestScene => ({
  ...scene,
  actions: scene.actions.map((action) => {
    const { groupId: _groupId, ...rest } = action as Action;
    return rest;
  }),
});

/** A formula board, clean under every rule. */
const cleanBoard = () =>
  sceneWith([
    formula('wb_1', 'y = 2x + 1', 40),
    say('s1'),
    formula('wb_2', 'y = 5', 140),
    say('s2'),
  ]);
/** A text board spoken whole, step by step. */
const spokenBoard = () =>
  sceneWith([
    text('wb_1', 'الميل يساوي ٢', 40),
    say('s1', 'نبدأ بالقاعدة: الميل يساوي ٢.'),
    text('wb_2', 'المقطع يساوي ٣', 140),
    say('s2', 'ثم المقطع يساوي ٣.'),
  ]);

const routine = (n: number): BoardGuardDetailInput => ({
  code: 'WB_LAYOUT_REFLOW',
  rule: 'layout.flow-spacing',
  reason: 'A row was moved below the row before it.',
  actionIndex: n,
  actionType: 'wb_draw_latex',
  elementId: `line_${n}`,
  outcome: 'corrected',
  original: { y: 40 },
  corrected: { y: 48 },
});
const notRoutine = (
  code: string,
  extra: Partial<BoardGuardDetailInput> = {},
): BoardGuardDetailInput => ({
  code,
  rule: 'layout.label-no-room',
  reason: 'The label has no free place.',
  actionIndex: 1,
  actionType: 'wb_draw_latex',
  elementId: 'eq1',
  outcome: 'corrected',
  original: { y: 40 },
  ...extra,
});

beforeEach(() => {
  logs.warn = [];
});

describe('the format decides the record', () => {
  it('a clean expandable board: no board record, a standalone state bound to the input, nothing changed', () => {
    const scene = cleanBoard();
    const before = scene.actions;
    const copy = JSON.parse(JSON.stringify(before)) as unknown;
    expect(holdsExpandableBoard(scene.actions)).toBe(true);
    expect(enforce(scene)).toBe('pass');
    expect(scene.actions).toBe(before);
    expect(scene.actions).toEqual(copy);
    expect(scene.visualValidation).toEqual({
      boardStandalone: {
        state: 'unknown',
        codes: [BOARD_STANDALONE_CODES.notTextOnly],
        inputDigest: digestOf(scene),
      },
    });
    expect(scene.visualValidation!.boardStandalone!.inputDigest).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(logs.warn).toEqual([]);
    expect(() => assertJsonValue(scene.visualValidation, 'visualValidation')).not.toThrow();
  });

  it('the same board in the legacy format gets no record at all', () => {
    const scene = withoutGroups(cleanBoard());
    expect(holdsExpandableBoard(scene.actions)).toBe(false);
    expect(enforce(scene)).toBe('pass');
    expect(scene).not.toHaveProperty('visualValidation');
  });

  it('an invalid mix is flagged WB_GROUP_INVALID, with its evidence, and is still an expandable board', () => {
    const scene = sceneWith([
      formula('wb_1', 'y = 2x + 1', 40),
      formula('wb_2', 'y = 5', 140, { groupId: undefined }),
      say('s1'),
    ]);
    const before = JSON.parse(JSON.stringify(scene.actions)) as unknown;
    expect(enforce(scene)).toBe('flagged');
    expect(scene.actions).toEqual(before);
    expect(scene.visualValidation!.board).toEqual({
      outcome: 'flagged',
      codes: ['WB_GROUP_INVALID'],
      validator: BOARD_VALIDATOR_ID,
      evidence: [
        {
          source: 'validator',
          code: 'WB_GROUP_INVALID',
          reason: 'The group identifiers of the board are missing, misplaced or malformed.',
          actionType: 'wb_draw_latex',
          elementId: 'wb_2',
          original: {
            id: 'a-wb_2',
            type: 'wb_draw_latex',
            elementId: 'wb_2',
            latex: 'y = 5',
            x: 60,
            y: 140,
            width: 400,
            height: 80,
          },
          outcome: 'kept-flagged',
          revalidation: 'fail',
        },
      ],
      // The validators' own codes, stored for a board in the expandable format.
      validatorCodes: ['WB_GROUP_INVALID'],
    });
    expect(scene.visualValidation!.boardStandalone!.state).toBe('unknown');
    expect(logs.warn).toEqual(['LECTURE_BOARD_FLAGGED codes=WB_GROUP_INVALID']);
  });

  it('an occlusion is flagged with both ids, the predicate and the measure; nothing is moved', () => {
    const line = {
      id: 'a-wb_2',
      type: 'wb_draw_line',
      elementId: 'wb_2',
      groupId: 'wbg_2',
      startX: 50,
      startY: 150,
      endX: 600,
      endY: 150,
    };
    const scene = sceneWith([
      formula('wb_1', 'y = 5', 100, { x: 100, height: 100 }),
      line,
      say('s1'),
    ]);
    const before = JSON.parse(JSON.stringify(scene.actions)) as unknown;
    expect(enforce(scene)).toBe('flagged');
    expect(scene.actions).toEqual(before);
    const record = scene.visualValidation!.board!;
    expect(record.codes).toContain('WB_LAYOUT_OCCLUSION');
    expect(record.evidence!.filter((entry) => entry.code === 'WB_LAYOUT_OCCLUSION')).toEqual([
      {
        source: 'validator',
        code: 'WB_LAYOUT_OCCLUSION',
        rule: 'occlusion.stroke-box',
        reason: 'A drawing visibly covers another drawing.',
        actionType: 'wb_draw_line',
        elementId: 'wb_2',
        original: line,
        outcome: 'kept-flagged',
        revalidation: 'fail',
        pair: { with: 'wb_1', predicate: 'stroke-box', measure: 386 },
      },
    ]);
  });

  it('a reference whose target is not on the board is flagged; a reference with no list is named by itself', () => {
    const empty = { id: 'r2', type: 'wb_refer', elementIds: [] };
    const scene = sceneWith([
      formula('wb_1', 'y = 5', 40),
      { id: 'r1', type: 'wb_refer', elementIds: ['wb_9'] },
      empty,
      say('s1'),
    ]);
    expect(enforce(scene)).toBe('flagged');
    const evidence = scene.visualValidation!.board!.evidence!;
    expect(evidence.map((entry) => [entry.code, entry.elementId, entry.actionType])).toEqual([
      ['WB_REFER_TARGET_INVALID', 'wb_9', 'wb_open'],
      ['WB_REFER_TARGET_INVALID', 'r2', 'wb_refer'],
    ]);
    expect(evidence[1]!.original).toEqual(empty);
    // A reference adds no text for the Academic Checker to read and removes none.
    expect(scene.actions).toHaveLength(7);
  });
});

describe('evidence that survives the caps', () => {
  const summary = [
    {
      code: 'WB_LAYOUT_REFLOW',
      count: 100,
      rules: ['layout.flow-spacing'],
      outcome: 'corrected' as const,
    },
    {
      code: 'WB_LAYOUT_UNRESOLVED',
      count: 1,
      rules: ['layout.label-no-room'],
      elementIds: ['wb_1'],
      outcome: 'corrected' as const,
    },
  ];
  /** The guard's own limit let 48 details through, all routine: the one that is not fell out. */
  const capped = Array.from({ length: 48 }, (_unused, n) => routine(n));

  it('100 routine corrections and one finding that is not routine give a status that is not routine', () => {
    const scene = cleanBoard();
    expect(enforce(scene, { codes: [], details: capped, summary })).toBe('corrected');
    const record = scene.visualValidation!.board!;
    expect(record.outcome).toBe('corrected');
    expect(record.codes).toEqual([]);
    expect(record.guardSummary).toEqual([
      {
        code: 'WB_LAYOUT_REFLOW',
        count: 100,
        rules: ['layout.flow-spacing'],
        elementIds: [],
        outcome: 'corrected',
      },
      {
        code: 'WB_LAYOUT_UNRESOLVED',
        count: 1,
        rules: ['layout.label-no-room'],
        elementIds: ['wb_1'],
        outcome: 'corrected',
      },
    ]);
    expect(record.evidence).toHaveLength(48);
    expect(logs.warn).toEqual(['LECTURE_BOARD_CORRECTED codes= source=guard']);
    expect(() => assertJsonValue(scene.visualValidation, 'visualValidation')).not.toThrow();
  });

  it('with no summary the status is today’s: the same details give no record', () => {
    const scene = cleanBoard();
    expect(enforce(scene, { codes: [], details: capped })).toBe('pass');
    expect(scene.visualValidation).not.toHaveProperty('board');
    // And with no summary a record never carries one.
    const flagged = cleanBoard();
    enforce(flagged, { codes: [], details: [...capped, notRoutine('WB_LAYOUT_UNRESOLVED')] });
    expect(flagged.visualValidation!.board!.outcome).toBe('corrected');
    expect(flagged.visualValidation!.board).not.toHaveProperty('guardSummary');
  });

  it('a summary of routine codes only changes no status', () => {
    const scene = cleanBoard();
    expect(enforce(scene, { codes: [], details: capped, summary: [summary[0]!] })).toBe('pass');
    expect(scene.visualValidation).not.toHaveProperty('board');
  });

  it('the summary’s strongest outcome decides a drop and a removed board, also when no detail says so', () => {
    const dropped = cleanBoard();
    expect(
      enforce(dropped, {
        codes: [],
        details: capped,
        summary: [{ code: 'WB_GUARD_PROJECTION', count: 1, outcome: 'dropped' }],
      }),
    ).toBe('partial');
    expect(dropped.visualValidation!.board!.outcome).toBe('partial');

    const removed: TestScene = { id: 'scene-2', content: { elements: [] }, actions: [say('s1')] };
    expect(
      enforce(removed, {
        codes: [],
        details: [],
        summary: [{ code: 'WB_GUARD_INTERNAL', count: 1, outcome: 'board-removed' }],
      }),
    ).toBe('guard-stripped');
    expect(removed.visualValidation!.board!.outcome).toBe('stripped');
  });

  it('a summary entry that counts nothing changes nothing', () => {
    const scene = cleanBoard();
    expect(
      enforce(scene, {
        codes: [],
        details: [],
        summary: [{ code: 'WB_LAYOUT_UNRESOLVED', count: 0, outcome: 'corrected' }],
      }),
    ).toBe('pass');
  });

  it('with a summary the listed evidence is ordered: what is not routine first, the validators’ entries kept, routine last', () => {
    // A board the validators flag (two formulas in one place), 100 routine details and two
    // that are not routine at the very end of the guard's list.
    const board = () =>
      sceneWith([formula('wb_1', 'y = 2x + 1', 40), formula('wb_2', 'y = 5', 60), say('s1')]);
    const details = [
      ...Array.from({ length: 100 }, (_unused, n) => routine(n)),
      notRoutine('WB_LAYOUT_UNRESOLVED', { elementId: 'late_1' }),
      notRoutine('WB_GROUP_AMBIGUOUS', { elementId: 'late_2', rule: 'group.tie' }),
    ];
    const ordered = board();
    expect(enforce(ordered, { codes: [], details, summary })).toBe('flagged');
    const evidence = ordered.visualValidation!.board!.evidence!;
    expect(evidence).toHaveLength(96);
    expect(
      evidence.slice(0, 4).map((entry) => [entry.source, entry.code, entry.elementId]),
    ).toEqual([
      ['guard', 'WB_LAYOUT_UNRESOLVED', 'late_1'],
      ['guard', 'WB_GROUP_AMBIGUOUS', 'late_2'],
      ['validator', 'WB_LAYOUT_OVERLAP', 'wb_1'],
      ['validator', 'WB_LAYOUT_OVERLAP', 'wb_2'],
    ]);
    expect(evidence.slice(4).every((entry) => entry.code === 'WB_LAYOUT_REFLOW')).toBe(true);

    // Without a summary the order is the one it always had: the guard's first 96 as given,
    // which leaves the validators' entries out.
    const asBefore = board();
    enforce(asBefore, { codes: [], details });
    const listed = asBefore.visualValidation!.board!.evidence!;
    expect(listed).toHaveLength(96);
    expect(
      listed.every((entry) => entry.source === 'guard' && entry.code === 'WB_LAYOUT_REFLOW'),
    ).toBe(true);
  });

  it('a guard detail with a minted id joins the validators’ findings; with the authored name alone it does not', () => {
    // The validators flag wb_1 (a formula too small to read); the guard corrected the
    // drawing the Writer named `eq1`, which was minted wb_1.
    const board = () => sceneWith([formula('wb_1', 'y = 5', 40, { height: 20 }), say('s1')]);
    const joined = board();
    enforce(joined, {
      codes: [],
      details: [notRoutine('WB_REGION_UNKNOWN', { mintedId: 'wb_1' })],
    });
    const guardEntry = joined.visualValidation!.board!.evidence!.find(
      (entry) => entry.source === 'guard',
    )!;
    expect(guardEntry).toMatchObject({ elementId: 'eq1', mintedId: 'wb_1', revalidation: 'fail' });

    const apart = board();
    enforce(apart, { codes: [], details: [notRoutine('WB_REGION_UNKNOWN')] });
    const authored = apart.visualValidation!.board!.evidence!.find(
      (entry) => entry.source === 'guard',
    )!;
    expect(authored.revalidation).toBe('pass');
    expect(authored).not.toHaveProperty('mintedId');
  });

  it('a dropped reference the guard records as corrected is not a strip: at most `corrected`', () => {
    const scene = cleanBoard();
    expect(
      enforce(scene, {
        codes: [],
        details: [notRoutine('WB_REF_FORWARD', { rule: 'ref.forward', actionType: 'wb_refer' })],
      }),
    ).toBe('corrected');
    expect(scene.visualValidation!.board!.outcome).toBe('corrected');
  });
});

describe('routine and not routine: every code of the table in its class', () => {
  const ROUTINE = [
    'WB_LAYOUT_REFLOW',
    'WB_FORMATION_TYPE',
    'WB_FORMATION_TOO_LONG',
    'WB_LAYOUT_GROUP_MOVE',
    'WB_GROUP_FALLBACK',
    'WB_REFER_ANCHOR_DROPPED',
    'WB_CAMERA_TARGET_OVERSIZED',
  ];
  const NOT_ROUTINE = [
    'WB_LAYOUT_UNRESOLVED',
    'WB_REGION_UNKNOWN',
    'WB_REF_UNKNOWN',
    'WB_REF_FORWARD',
    'WB_REF_DELETED',
    'WB_REF_DUPLICATE',
    'WB_GROUP_ID_INVALID',
    'WB_GROUP_AMBIGUOUS',
    'WB_LAYOUT_OCCLUSION',
    'WB_REFER_TARGET_INVALID',
    'WB_GROUP_INVALID',
  ];

  it.each(ROUTINE)('%s is routine: recorded, and the status is not changed', (code) => {
    expect(isRoutineGuardCode(code)).toBe(true);
    const byDetail = cleanBoard();
    expect(enforce(byDetail, { codes: [], details: [notRoutine(code)] })).toBe('pass');
    expect(byDetail.visualValidation).not.toHaveProperty('board');
    const bySummary = cleanBoard();
    expect(
      enforce(bySummary, {
        codes: [],
        details: [],
        summary: [{ code, count: 3, outcome: 'corrected' }],
      }),
    ).toBe('pass');
    expect(bySummary.visualValidation).not.toHaveProperty('board');
  });

  it.each(NOT_ROUTINE)('%s is not routine: the outcome is at least `corrected`', (code) => {
    expect(isRoutineGuardCode(code)).toBe(false);
    const byDetail = cleanBoard();
    expect(enforce(byDetail, { codes: [], details: [notRoutine(code)] })).toBe('corrected');
    const bySummary = cleanBoard();
    expect(
      enforce(bySummary, {
        codes: [],
        details: [],
        summary: [{ code, count: 1, outcome: 'corrected' }],
      }),
    ).toBe('corrected');
    expect(bySummary.visualValidation!.board!.outcome).toBe('corrected');
  });

  it('the list is by name, not by prefix: a code that only starts like a routine one is not routine', () => {
    expect(isRoutineGuardCode('WB_LAYOUT_GROUP_MOVE_FAILED')).toBe(false);
    expect(isRoutineGuardCode('WB_GROUP_FALLBACK_X')).toBe(false);
    expect(isRoutineGuardCode('WB_LAYOUT_REFLOW_X')).toBe(false);
    // The pre-flight codes are in neither class: they never reach the board's status.
    expect(isRoutineGuardCode('WB_LATEX_RENDER_FAILED')).toBe(false);
  });

  it('the checker’s own three codes flag the board', () => {
    const scene = sceneWith([
      formula('wb_1', 'y = 5', 40),
      { id: 'r', type: 'wb_refer', elementIds: ['wb_9'] },
      say('s1'),
    ]);
    expect(enforce(scene)).toBe('flagged');
    expect(scene.visualValidation!.board!.codes).toEqual(['WB_REFER_TARGET_INVALID']);
  });
});

describe('the standalone state and the pre-flight are recorded beside the board record', () => {
  it('a text board spoken whole is complete, for the digest of its own input', () => {
    const scene = spokenBoard();
    expect(enforce(scene)).toBe('pass');
    expect(scene.visualValidation).toEqual({
      boardStandalone: { state: 'complete', codes: [], inputDigest: digestOf(scene) },
    });
  });

  it('a pre-flight finding is stored in boardPreflight and nowhere else', () => {
    // The player would only colour this command; the strict render throws. The checker's
    // own rules find nothing on this board.
    const scene = sceneWith([formula('wb_1', 'x = \\notacommand{2}', 40), say('s1')]);
    const reports: LectureBoardScreenReport[] = [];
    expect(
      screenLectureBoardValidation(scene, {
        mode: 'enforce',
        sourceTexts: [],
        onReport: (report) => reports.push(report),
      }),
    ).toBe('pass');
    expect(scene.visualValidation).toEqual({
      boardStandalone: {
        state: 'unknown',
        codes: [BOARD_STANDALONE_CODES.notTextOnly],
        inputDigest: digestOf(scene),
      },
      boardPreflight: { findings: [{ code: 'WB_LATEX_RENDER_FAILED', elementIds: ['wb_1'] }] },
    });
    expect(logs.warn).toEqual([]);
    expect(reports).toEqual([]);
  });

  it('with a board record too: the pre-flight codes are not in its codes, its evidence or its outcome', () => {
    const scene = sceneWith([
      formula('wb_1', 'x = \\notacommand{2}', 40),
      { id: 't', type: 'wb_transform', elementId: 'wb_9', kind: 'equivalence', latex: 'y = 3' },
      say('s1'),
    ]);
    expect(enforce(scene)).toBe('flagged');
    const record = scene.visualValidation!;
    expect(record.board!.codes).toEqual(['WB_REF_UNKNOWN']);
    expect(record.board!.evidence!.map((entry) => entry.code)).toEqual(['WB_REF_UNKNOWN']);
    expect(record.boardPreflight).toEqual({
      findings: [
        { code: 'WB_PREFLIGHT_TARGET_MISSING', elementIds: ['wb_9'] },
        { code: 'WB_LATEX_RENDER_FAILED', elementIds: ['wb_1'] },
      ],
    });
    expect(JSON.stringify(record.board)).not.toMatch(/PREFLIGHT|WB_LATEX_RENDER_FAILED/);
    expect(logs.warn.join('\n')).not.toMatch(/PREFLIGHT|WB_LATEX_RENDER_FAILED/);
  });

  it('a legacy-format board with the same formula gets neither record', () => {
    const scene = withoutGroups(
      sceneWith([formula('wb_1', 'x = \\notacommand{2}', 40), say('s1')]),
    );
    expect(enforce(scene)).toBe('pass');
    expect(scene).not.toHaveProperty('visualValidation');
  });

  it('the state and the digest are those of the actions as the screen leaves them', () => {
    // Three parts take 1400 ms to form; with the reference's slot the step takes 2300 ms,
    // more than the 2000 ms of its sentence, so the screen drops the formation.
    const formed = formula('wb_1', 'y = 2x + 1', 40, {
      formation: { parts: ['y', '= 2x', '+ 1'], partMs: 700 },
    });
    const scene = sceneWith([
      formula('wb_0', 'x = 1', 140),
      say('s0'),
      formed,
      { id: 'r', type: 'wb_refer', elementIds: ['wb_0'] },
      say('s1', 'نطرح.'),
    ]);
    const given = scene.actions;
    expect(enforce(scene)).toBe('pass');
    expect(scene.actions).not.toBe(given);
    expect(
      scene.actions.find((action) => (action as Action).elementId === 'wb_1'),
    ).not.toHaveProperty('formation');
    expect(logs.warn).toEqual(['WB_FORMATION_TOO_LONG drops=1']);
    const digest = scene.visualValidation!.boardStandalone!.inputDigest;
    expect(digest).toBe(digestOf(scene));
    expect(digest).not.toBe(digestOf(scene, given));
  });

  it('a board the screen cannot check supports no claim: recorded as not checked, state unknown', () => {
    const scene = spokenBoard();
    const broken = scene.actions[1] as Action;
    // The checker reads a text's width; the pre-flight and the digest do not fail on it.
    let reads = 0;
    Object.defineProperty(broken, 'fontSize', {
      enumerable: true,
      get() {
        reads += 1;
        if (reads === 1) throw new Error('unexpected');
        return 18;
      },
    });
    expect(enforce(scene)).toBe('unverified');
    expect(scene.visualValidation!.board).toEqual({
      outcome: 'unverified',
      codes: ['WB_SCREEN_INTERNAL'],
      validator: BOARD_VALIDATOR_ID,
    });
    expect(scene.visualValidation!.boardStandalone).toMatchObject({
      state: 'unknown',
      codes: [BOARD_STANDALONE_CODES.unchecked],
    });
    expect(logs.warn).toEqual(['LECTURE_BOARD_UNVERIFIED codes=WB_SCREEN_INTERNAL']);
  });
});

describe('the formation fit on an expandable board: a reference is one slot', () => {
  const formed = (grouped: boolean) => ({
    id: 'f',
    type: 'wb_draw_latex',
    elementId: 'wb_1',
    ...(grouped ? { groupId: 'wbg_1' } : {}),
    latex: 'y = 2x + 1',
    x: 60,
    y: 40,
    formation: { parts: ['y', '= 2x', '+ 1'], partMs: 700 },
  });
  const reference = { id: 'r', type: 'wb_refer', elementIds: ['wb_1'] };
  const speech = { id: 's', type: 'speech', text: 'نطرح.' };

  it('a formed drawing and a reference: 1400 + 900 ms does not fit the 2000 ms of the sentence', () => {
    const { actions, dropped } = fitFormationToSpeech([formed(true), reference, speech] as never[]);
    expect(dropped).toBe(1);
    expect(actions[0]).not.toHaveProperty('formation');
    expect(actions[1]).toBe(reference);
  });

  it('the same drawing alone fits: 1400 ms', () => {
    const list = [formed(true), speech] as never[];
    expect(fitFormationToSpeech(list)).toEqual({ actions: list, dropped: 0 });
  });

  it('on a legacy-format board a step is its drawings, as before', () => {
    const list = [formed(false), speech] as never[];
    expect(fitFormationToSpeech(list)).toEqual({ actions: list, dropped: 0 });
  });
});

describe('the input digest', () => {
  const base = () => spokenBoard();
  const changed = (change: (actions: Action[]) => Action[]) => {
    const scene = base();
    return digestOf(scene, change(scene.actions.map((action) => ({ ...(action as Action) }))));
  };

  it('changes with what the check reads', () => {
    const digest = digestOf(base());
    // A board action: a place, a group, a text.
    expect(
      changed((actions) => actions.map((a) => (a.elementId === 'wb_1' ? { ...a, y: 41 } : a))),
    ).not.toBe(digest);
    expect(
      changed((actions) =>
        actions.map((a) => (a.elementId === 'wb_1' ? { ...a, groupId: 'wbg_2' } : a)),
      ),
    ).not.toBe(digest);
    // The narration of a step.
    expect(
      changed((actions) => actions.map((a) => (a.id === 's1' ? { ...a, text: 'نبدأ' } : a))),
    ).not.toBe(digest);
    // The order, and a cue between two board actions.
    expect(
      changed((actions) => [
        actions[0]!,
        actions[3]!,
        actions[2]!,
        actions[1]!,
        ...actions.slice(4),
      ]),
    ).not.toBe(digest);
    expect(
      changed((actions) => [
        ...actions.slice(0, 3),
        { id: 'cue', type: 'spotlight', elementId: 'e1' },
        ...actions.slice(3),
      ]),
    ).not.toBe(digest);
    // The scene and the model.
    expect(
      boardValidationInputDigest({
        sceneId: 'scene-2',
        teachingModel: V16,
        actions: base().actions,
      }),
    ).not.toBe(digest);
    expect(
      boardValidationInputDigest({
        sceneId: 'scene-1',
        teachingModel: { key: 'g5', version: 'g5.v17' },
        actions: base().actions,
      }),
    ).not.toBe(digest);
  });

  it('does not change with what the check does not read', () => {
    const digest = digestOf(base());
    // Narration audio and its provenance.
    expect(
      changed((actions) =>
        actions.map((a) =>
          a.type === 'speech'
            ? {
                ...a,
                audioId: 'tts_1',
                audioUrl: '/x.mp3',
                audioProvenance: { measuredDurationMs: 2100 },
              }
            : a,
        ),
      ),
    ).toBe(digest);
    // The id of a spoken line, and what a slide cue points at.
    expect(
      changed((actions) => actions.map((a) => (a.id === 's1' ? { ...a, id: 's1-new' } : a))),
    ).toBe(digest);
    const cue = (elementId: string) =>
      changed((actions) => [...actions, { id: 'cue', type: 'spotlight', elementId }]);
    expect(cue('e1')).toBe(cue('e2'));
    // The scene's derived record, its slide content and its title are no input at all.
    const scene = {
      ...base(),
      title: 'عنوان',
      content: { elements: [{ id: 'e1', type: 'text' }] },
    };
    expect(digestOf(scene as TestScene)).toBe(digest);
  });

  describe('is exact: every character and every entry of a board action counts', () => {
    const digestWith = (action: Action) => digestOf(sceneWith([action, say('s1')]));

    it('a formula 520 characters long, changed only after its 500th character', () => {
      const long = `x = 1111${' + 1'.repeat(128)}`;
      expect([...long]).toHaveLength(520);
      const edited = `${long.slice(0, 516)} + 2`;
      expect(edited.slice(0, 500)).toBe(long.slice(0, 500));
      expect(digestWith(formula('wb_1', edited, 40))).not.toBe(
        digestWith(formula('wb_1', long, 40)),
      );
    });

    it('a text longer than 500 code points, changed only after the 500th', () => {
      const long = 'كلمة '.repeat(110).trim();
      expect([...long].length).toBeGreaterThan(500);
      const edited = `${long.slice(0, 540)}جديد`;
      expect(edited.slice(0, 500)).toBe(long.slice(0, 500));
      expect(digestWith(text('wb_1', edited, 40))).not.toBe(digestWith(text('wb_1', long, 40)));
    });

    it('a table of 80 rows, changed in its 70th row', () => {
      const table = (cell: string): Action => ({
        id: 'a-wb_1',
        type: 'wb_draw_table',
        elementId: 'wb_1',
        groupId: 'wbg_1',
        data: Array.from({ length: 80 }, (_unused, row) => [
          `س${row}`,
          row === 69 ? cell : `ص${row}`,
        ]),
        x: 60,
        y: 40,
        width: 400,
        height: 2880,
      });
      expect(digestWith(table('ص جديدة'))).not.toBe(digestWith(table('ص69')));
    });

    it('a reference to 80 drawings, changed in its 70th id', () => {
      const reference = (seventieth: string): Action => ({
        id: 'r',
        type: 'wb_refer',
        elementIds: Array.from({ length: 80 }, (_unused, at) =>
          at === 69 ? seventieth : `wb_${at + 1}`,
        ),
      });
      expect(digestWith(reference('wb_999'))).not.toBe(digestWith(reference('wb_70')));
    });

    it('a value nested deeper than the evidence copy keeps', () => {
      const nested = (leaf: string): Action =>
        formula('wb_1', 'y = 5', 40, {
          extra: { a: { b: { c: { d: { e: { f: { g: leaf } } } } } } },
        });
      expect(digestWith(nested('one'))).not.toBe(digestWith(nested('two')));
    });

    it('a number that is not finite reads as the stored scene reads it', () => {
      // JSON stores it as null, so the digest made at generation is the stored scene's.
      const inMemory = digestWith(formula('wb_1', 'y = 5', 40, { width: Number.NaN }));
      const asStored = digestWith(
        JSON.parse(JSON.stringify(formula('wb_1', 'y = 5', 40, { width: Number.NaN }))) as Action,
      );
      expect(inMemory).toBe(asStored);
    });
  });
});

describe('the same validation without changing anything (an authorized edit, the gate)', () => {
  it('gives the record the screen gives, logs nothing and changes no action', () => {
    const screened = sceneWith([
      formula('wb_1', 'x = \\notacommand{2}', 40),
      formula('wb_2', 'y = 5', 140, { groupId: undefined }),
      say('s1'),
    ]);
    enforce(screened);
    logs.warn = [];

    const stored = JSON.parse(
      JSON.stringify({ ...screened, visualValidation: undefined }),
    ) as TestScene;
    const frozen = JSON.stringify(stored);
    const derived = boardDerivedValidation({
      scene: stored,
      teachingModel: V16,
      subjectCode: 'MATH',
    });
    expect(derived).toEqual({
      board: screened.visualValidation!.board,
      boardStandalone: screened.visualValidation!.boardStandalone,
      boardPreflight: screened.visualValidation!.boardPreflight,
    });
    expect(JSON.stringify(stored)).toBe(frozen);
    expect(logs.warn).toEqual([]);
  });

  it('never drops a formation: that is generation’s step, not an edit’s', () => {
    const formed = formula('wb_1', 'y = 2x + 1', 40, {
      formation: { parts: ['y', '= 2x', '+ 1'], partMs: 700 },
    });
    const scene = sceneWith([
      formula('wb_0', 'x = 1', 140),
      say('s0'),
      formed,
      { id: 'r', type: 'wb_refer', elementIds: ['wb_0'] },
      say('s1', 'نطرح.'),
    ]);
    const given = scene.actions;
    const derived = boardDerivedValidation({ scene, teachingModel: V16 });
    expect(scene.actions).toBe(given);
    expect(scene.actions[3]).toHaveProperty('formation');
    expect(derived.boardStandalone!.inputDigest).toBe(digestOf(scene));
    expect(scene).not.toHaveProperty('visualValidation');
  });

  it('a legacy-format board gives its legacy checker record and neither new field', () => {
    const scene = withoutGroups(
      sceneWith([formula('wb_1', 'y = 2x + 1', 40), formula('wb_2', 'y = 5', 60), say('s1')]),
    );
    const derived = boardDerivedValidation({ scene, teachingModel: V16 });
    expect(Object.keys(derived)).toEqual(['board']);
    expect(derived.board).toMatchObject({ outcome: 'flagged', codes: ['WB_LAYOUT_OVERLAP'] });
  });

  it('a scene with no board gives nothing', () => {
    expect(
      boardDerivedValidation({
        scene: { id: 's', actions: [say('s1')], content: {} },
        teachingModel: V16,
      }),
    ).toEqual({});
  });

  it('a failed check is recorded as not checked, never as an empty result or a complete state', () => {
    const scene = spokenBoard();
    Object.defineProperty(scene.actions[1] as Action, 'fontSize', {
      enumerable: true,
      get() {
        throw new Error('unexpected');
      },
    });
    const derived = boardDerivedValidation({ scene, teachingModel: V16 });
    expect(derived.board).toEqual({
      outcome: 'unverified',
      codes: ['WB_SCREEN_INTERNAL'],
      validator: BOARD_VALIDATOR_ID,
    });
    expect(derived.boardStandalone?.state ?? 'none').not.toBe('complete');
  });
});

describe('the guard’s part of a stored record is carried when a board is validated again', () => {
  const guarded = (guard: BoardGuardFindingsInput, board = cleanBoard()) => {
    enforce(board, guard);
    return board;
  };

  it('a guard correction stays, with its evidence, when the checker finds nothing new', () => {
    const scene = guarded({
      codes: [],
      details: [notRoutine('WB_LAYOUT_UNRESOLVED', { mintedId: 'wb_1' })],
    });
    const again = boardDerivedValidation({
      scene,
      previous: scene.visualValidation,
      teachingModel: V16,
    });
    expect(again.board).toEqual(scene.visualValidation!.board);
  });

  it('a guard drop stays a drop: the code and the outcome are carried, and nothing is lost on a second pass', () => {
    const scene = guarded({
      codes: ['WB_GUARD_PROJECTION'],
      details: [notRoutine('WB_GUARD_PROJECTION', { outcome: 'dropped', elementId: 'wb_9' })],
    });
    expect(scene.visualValidation!.board!.outcome).toBe('partial');
    const once = boardDerivedValidation({
      scene,
      previous: scene.visualValidation,
      teachingModel: V16,
    });
    expect(once.board).toEqual(scene.visualValidation!.board);
    const twice = boardDerivedValidation({ scene, previous: once, teachingModel: V16 });
    expect(twice.board).toEqual(once.board);
  });

  it('the checker’s part is computed again: a fault that was edited away is gone, the guard’s part is not', () => {
    const overlapping = sceneWith([
      formula('wb_1', 'y = 2x + 1', 40),
      formula('wb_2', 'y = 5', 60),
      say('s1'),
    ]);
    guarded({ codes: [], details: [notRoutine('WB_REGION_UNKNOWN')] }, overlapping);
    expect(overlapping.visualValidation!.board!.codes).toEqual(['WB_LAYOUT_OVERLAP']);
    // The person moves the second line clear of the first.
    const edited = {
      ...overlapping,
      actions: overlapping.actions.map((action) =>
        (action as Action).elementId === 'wb_2' ? { ...(action as Action), y: 140 } : action,
      ),
    };
    const derived = boardDerivedValidation({
      scene: edited,
      previous: overlapping.visualValidation,
      teachingModel: V16,
    });
    expect(derived.board).toMatchObject({ outcome: 'corrected', codes: [] });
    expect(derived.board!.evidence!.map((entry) => [entry.source, entry.code])).toEqual([
      ['guard', 'WB_REGION_UNKNOWN'],
    ]);
  });

  it('reads the guard’s codes back without losing one, and never carries the screen’s own code', () => {
    const evidence = (source: 'guard' | 'validator', code: string, outcome: string) => ({
      source,
      code,
      reason: 'r',
      actionType: 'wb_draw_latex',
      original: {},
      outcome,
      revalidation: 'pass',
    });
    const record = (codes: string[], entries: unknown[]) =>
      ({ board: { outcome: 'partial', codes, validator: 'v', evidence: entries } }) as never;
    // The validators alone explain a code: it is not the guard's.
    expect(
      boardGuardFindingsOfRecord(
        record(['WB_LAYOUT_OVERLAP'], [evidence('validator', 'WB_LAYOUT_OVERLAP', 'kept-flagged')]),
      ),
    ).toBeNull();
    // A code of both: the guard removed something under it, so it stays the guard's.
    expect(
      boardGuardFindingsOfRecord(
        record(
          ['WB_REF_UNKNOWN'],
          [
            evidence('guard', 'WB_REF_UNKNOWN', 'removed'),
            evidence('validator', 'WB_REF_UNKNOWN', 'kept-flagged'),
          ],
        ),
      )!.codes,
    ).toEqual(['WB_REF_UNKNOWN']);
    // A code with no entry at all is kept as the guard's.
    expect(boardGuardFindingsOfRecord(record(['WB_GUARD_STEP_TOO_LONG'], []))!.codes).toEqual([
      'WB_GUARD_STEP_TOO_LONG',
    ]);
    // A board the screen could not check is checked again from nothing.
    expect(
      boardGuardFindingsOfRecord({
        board: { outcome: 'unverified', codes: ['WB_SCREEN_INTERNAL'], validator: 'v' },
      }),
    ).toBeNull();
    expect(boardGuardFindingsOfRecord(undefined)).toBeNull();
    expect(
      boardGuardFindingsOfRecord({ slideLatex: { codes: ['TEX_STRICT'], elementIds: ['e1'] } }),
    ).toBeNull();
  });

  it('the summary is carried too, so the status does not fall back to the listed details', () => {
    const summary = [
      { code: 'WB_LAYOUT_REFLOW', count: 100, outcome: 'corrected' as const },
      { code: 'WB_LAYOUT_UNRESOLVED', count: 1, outcome: 'corrected' as const },
    ];
    const scene = guarded({
      codes: [],
      details: Array.from({ length: 48 }, (_unused, n) => routine(n)),
      summary,
    });
    const again = boardDerivedValidation({
      scene,
      previous: scene.visualValidation,
      teachingModel: V16,
    });
    expect(again.board!.outcome).toBe('corrected');
    expect(again.board!.guardSummary).toEqual(scene.visualValidation!.board!.guardSummary);
  });

  describe('a validator code whose evidence entries the limit cut is still the validators’', () => {
    /**
     * A formula with 100 lines drawn through it: 100 occlusion pairs, one evidence entry
     * each, which fill the 96 places of the list. The reference to a drawing that is not on
     * the board is flagged after them, so its own entry is cut.
     */
    const crowded = (dangling: boolean): TestScene =>
      sceneWith([
        formula('wb_1', 'y = 5', 100, { x: 100, height: 100 }),
        ...Array.from(
          { length: 100 },
          (_unused, n): Action => ({
            id: `a-line-${n}`,
            type: 'wb_draw_line',
            elementId: `wb_${n + 2}`,
            groupId: 'wbg_2',
            startX: 50,
            startY: 110 + n * 0.8,
            endX: 600,
            endY: 110 + n * 0.8,
          }),
        ),
        ...(dangling ? [{ id: 'r', type: 'wb_refer', elementIds: ['wb_999'] }] : []),
        say('s1'),
      ]);

    it('the record lists the code although no entry of it is left', () => {
      const scene = crowded(true);
      expect(enforce(scene)).toBe('flagged');
      const record = scene.visualValidation!.board!;
      expect(record.codes).toEqual(
        expect.arrayContaining(['WB_LAYOUT_OCCLUSION', 'WB_REFER_TARGET_INVALID']),
      );
      expect(record.evidence).toHaveLength(96);
      expect(record.evidence!.every((entry) => entry.code === 'WB_LAYOUT_OCCLUSION')).toBe(true);
      // The validators' own codes are stored, so the limit cannot hide whose a code is.
      expect(record.validatorCodes).toEqual(record.codes);
    });

    it('after a refresh the outcome is not escalated: nothing was removed, and nothing says so', () => {
      const scene = crowded(true);
      enforce(scene);
      const again = boardDerivedValidation({
        scene,
        previous: scene.visualValidation,
        teachingModel: V16,
        subjectCode: 'MATH',
      });
      expect(again.board!.outcome).toBe('flagged');
      expect(again.board).toEqual(scene.visualValidation!.board);
      expect(boardGuardFindingsOfRecord(scene.visualValidation)).toBeNull();
      // A second refresh, from the refreshed record, is the same again.
      const twice = boardDerivedValidation({
        scene,
        previous: again,
        teachingModel: V16,
        subjectCode: 'MATH',
      });
      expect(twice.board).toEqual(again.board);
    });

    it('after an edit that removes the cause the code is gone', () => {
      const scene = crowded(true);
      enforce(scene);
      const derived = boardDerivedValidation({
        scene: crowded(false),
        previous: scene.visualValidation,
        teachingModel: V16,
        subjectCode: 'MATH',
      });
      expect(derived.board!.outcome).toBe('flagged');
      expect(derived.board!.codes).toContain('WB_LAYOUT_OCCLUSION');
      expect(derived.board!.codes).not.toContain('WB_REFER_TARGET_INVALID');
    });

    it('a guard code keeps its place beside the stored list: a drop is still a drop', () => {
      const scene = crowded(true);
      enforce(scene, {
        codes: ['WB_GUARD_PROJECTION'],
        details: [notRoutine('WB_GUARD_PROJECTION', { outcome: 'dropped', elementId: 'wb_500' })],
      });
      expect(scene.visualValidation!.board!.outcome).toBe('partial');
      expect(scene.visualValidation!.board!.validatorCodes).not.toContain('WB_GUARD_PROJECTION');
      const again = boardDerivedValidation({
        scene,
        previous: scene.visualValidation,
        teachingModel: V16,
        subjectCode: 'MATH',
      });
      expect(again.board!.outcome).toBe('partial');
      expect(boardGuardFindingsOfRecord(scene.visualValidation)!.codes).toEqual([
        'WB_GUARD_PROJECTION',
      ]);
    });

    it('a legacy-format record never carries the list', () => {
      const legacy = withoutGroups(
        sceneWith([formula('wb_1', 'y = 2x + 1', 40), formula('wb_2', 'y = 5', 60), say('s1')]),
      );
      expect(enforce(legacy)).toBe('flagged');
      expect(legacy.visualValidation!.board).not.toHaveProperty('validatorCodes');
    });
  });

  it('a previous record that cannot be read does not stop the validation: the board is recorded as not checked', () => {
    const scene = cleanBoard();
    const malformed = {
      board: { outcome: 'flagged', codes: ['WB_X'], validator: 'v', evidence: [null] },
    } as unknown as SceneVisualValidation;
    let derived: ReturnType<typeof boardDerivedValidation> | null = null;
    expect(() => {
      derived = boardDerivedValidation({ scene, previous: malformed, teachingModel: V16 });
    }).not.toThrow();
    expect(derived!.board).toEqual({
      outcome: 'unverified',
      codes: ['WB_SCREEN_INTERNAL'],
      validator: BOARD_VALIDATOR_ID,
    });
    expect(derived!.boardStandalone).toMatchObject({
      state: 'unknown',
      codes: [BOARD_STANDALONE_CODES.unchecked],
      inputDigest: digestOf(scene),
    });
  });
});
