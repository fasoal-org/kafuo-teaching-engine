/**
 * GTP DG4-L1: the checked board's gate warning source. On g5.v16 a recorded strip,
 * unverified board or flagged slide LaTeX raises a warning on Submit and Approve (codes
 * and the slide only, never board text). Every pinned version raises none.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  boardRenderFindings,
  LECTURE_BOARD_RENDER_DEFECT,
  LECTURE_BOARD_STRIPPED,
  LECTURE_BOARD_UNVERIFIED,
  lectureBoardValidationSource,
  SLIDE_LATEX_INVALID,
  WARNING_SOURCES,
} from '@/lib/server/teaching-package/gate-warning-sources';
import {
  boardRenderScopeDigest,
  resolveGateWarnings,
  slideScopeDigest,
  type GateWarning,
} from '@/lib/server/teaching-package/gate-warnings';
import {
  boardDerivedValidation,
  boardValidationInputDigest,
} from '@/lib/server/teaching-package/lecture-board-validation-screen';
import type { AppScene, SceneBoardEvidence, SceneVisualValidation } from '@/lib/types/stage';

const scenes = [
  {
    id: 's1',
    order: 1,
    title: 'الميل',
    type: 'slide',
    visualValidation: {
      board: {
        outcome: 'stripped',
        codes: ['WB_STEP_NOT_EQUIVALENT'],
        removed: [{ type: 'wb_draw_latex', latex: 'y=3x' }],
        validator: 'dg4-wp1@1',
      },
      slideLatex: { codes: ['TEX_UNBALANCED'], elementIds: ['e1'] },
    },
  },
  {
    id: 's2',
    order: 2,
    title: 'مثال',
    type: 'slide',
    visualValidation: { board: { outcome: 'unverified', codes: ['X'], validator: 'v' } },
  },
  { id: 's3', order: 3, title: 'بلا لوح', type: 'slide' },
] as unknown as AppScene[];

const contextFor = (version: string, gate: 'submit' | 'approve' = 'submit') =>
  ({
    gate,
    version: { id: 'v1', tenantId: 't1', teachingModel: { key: 'g5', version } },
    queryable: {},
    scenes: async () => scenes,
  }) as never;

describe('lectureBoardValidationSource (DG4-L1)', () => {
  it('g5.v16: one warning per recorded verdict, codes and slide only', async () => {
    const warnings = await lectureBoardValidationSource(contextFor('g5.v16'));
    expect(warnings.map((warning) => [warning.code, warning.scope.sceneIds])).toEqual([
      [LECTURE_BOARD_STRIPPED, ['s1']],
      [SLIDE_LATEX_INVALID, ['s1']],
      [LECTURE_BOARD_UNVERIFIED, ['s2']],
    ]);
    expect(JSON.stringify(warnings)).not.toContain('y=3x');
    expect(warnings[0]).toMatchObject({
      messageKey: 'teachingPackage.warnings.lectureBoardStripped',
      accepterRole: 'teacher',
      reasonRequired: true,
    });
    const approve = await lectureBoardValidationSource(contextFor('g5.v16', 'approve'));
    expect(approve[0]?.accepterRole).toBe('reviewer');
  });

  it('7 Dec 2026 outcomes: `partial` warns like a strip, `corrected` / `flagged` ask for a look; evidence text never leaves', async () => {
    const evidence = [
      {
        source: 'validator',
        code: 'WB_STEP_NOT_EQUIVALENT',
        reason: 'r',
        actionType: 'wb_draw_latex',
        elementId: 'wb_2',
        original: { latex: 'SECRET-BOARD-TEXT' },
        outcome: 'removed',
        revalidation: 'pass',
      },
    ];
    const board = (outcome: string) => ({
      board: { outcome, codes: ['WB_X'], validator: 'dg4-wp1@2', evidence },
    });
    const context = {
      gate: 'submit',
      version: { id: 'v1', tenantId: 't1', teachingModel: { key: 'g5', version: 'g5.v16' } },
      queryable: {},
      scenes: async () =>
        ['partial', 'corrected', 'flagged', 'stripped', 'unverified'].map((outcome, index) => ({
          id: `n${index}`,
          order: index + 1,
          title: outcome,
          type: 'slide',
          visualValidation: board(outcome),
        })),
    } as never;
    const warnings = await lectureBoardValidationSource(context);
    expect(warnings.map((warning) => warning.code)).toEqual([
      LECTURE_BOARD_STRIPPED,
      LECTURE_BOARD_UNVERIFIED,
      LECTURE_BOARD_UNVERIFIED,
      LECTURE_BOARD_STRIPPED,
      LECTURE_BOARD_UNVERIFIED,
    ]);
    expect(JSON.stringify(warnings)).not.toContain('SECRET-BOARD-TEXT');
  });

  it('every pinned version raises none', async () => {
    for (const version of ['g5.v15', 'g5.v14', 'g5.v12']) {
      expect(await lectureBoardValidationSource(contextFor(version))).toEqual([]);
    }
  });

  it('is registered on both gates', () => {
    expect(WARNING_SOURCES.submit).toContain(lectureBoardValidationSource);
    expect(WARNING_SOURCES.approve).toContain(lectureBoardValidationSource);
  });
});

// ---------------------------------------------------------------------------------------
// The render pre-flight warning of a board in the expandable format.
// ---------------------------------------------------------------------------------------

type Action = Record<string, unknown>;
const V16 = { key: 'g5', version: 'g5.v16' };
const TITLE = 'اللوح';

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

const boardScene = (id: string, steps: Action[]): AppScene =>
  ({
    id,
    order: 1,
    title: TITLE,
    type: 'slide',
    content: { type: 'slide', elements: [] },
    actions: [
      { id: 'open', type: 'wb_open' },
      ...steps,
      { id: 'clear', type: 'wb_clear' },
      { id: 'close', type: 'wb_close' },
    ],
  }) as unknown as AppScene;

/** The scene as the server stores it: with the record of its own validation. */
const stored = (scene: AppScene): AppScene => {
  const record = boardDerivedValidation({ scene, teachingModel: V16, subjectCode: 'MATH' });
  return Object.keys(record).length > 0 ? { ...scene, visualValidation: record } : scene;
};
const digestOf = (scene: AppScene) =>
  boardValidationInputDigest({
    sceneId: scene.id,
    teachingModel: V16,
    actions: scene.actions ?? [],
  });
const warningsOf = (
  list: AppScene[],
  context: Record<string, unknown> = {},
): Promise<GateWarning[]> =>
  lectureBoardValidationSource({
    gate: 'submit',
    version: { id: 'v1', tenantId: 't1', teachingModel: V16 },
    queryable: {},
    scenes: async () => list,
    ...context,
  } as never);
const renderOf = (warnings: GateWarning[]) =>
  warnings.filter((warning) => warning.code === LECTURE_BOARD_RENDER_DEFECT);
const withRecord = (
  scene: AppScene,
  change: (record: SceneVisualValidation) => SceneVisualValidation,
) => ({ ...scene, visualValidation: change(scene.visualValidation ?? {}) }) as AppScene;

/** A formula the player would only colour and the strict render refuses; nothing else is wrong. */
const BAD_FORMULA = 'x = \\notacommand{2}';
const renderDefect = (id = 's1') =>
  stored(boardScene(id, [formula('wb_1', BAD_FORMULA, 40), say('s1')]));

describe('LECTURE_BOARD_RENDER_DEFECT: always its own warning', () => {
  it('has its own code, its own key and its own digest; codes and the slide only', async () => {
    const scene = renderDefect();
    const findings = [{ code: 'WB_LATEX_RENDER_FAILED', elementIds: ['wb_1'] }];
    expect(scene.visualValidation).toEqual({
      boardStandalone: {
        state: 'unknown',
        codes: ['WB_STANDALONE_NOT_TEXT_ONLY'],
        inputDigest: digestOf(scene),
      },
      boardPreflight: { findings },
    });
    const warnings = await warningsOf([scene]);
    expect(warnings).toEqual([
      {
        code: 'LECTURE_BOARD_RENDER_DEFECT',
        gate: 'submit',
        scope: {
          kind: 'slides',
          sceneIds: ['s1'],
          unitIds: [],
          digest: boardRenderScopeDigest(digestOf(scene), findings),
          key: 's1:board-render',
        },
        messageKey: 'teachingPackage.warnings.lectureBoardRenderDefect',
        message: `Slide 1 ("${TITLE}"): LECTURE_BOARD_RENDER_DEFECT (WB_LATEX_RENDER_FAILED).`,
        params: { position: 1, title: TITLE, codes: 'WB_LATEX_RENDER_FAILED' },
        scenes: [{ id: 's1', position: 1, title: TITLE }],
        accepterRole: 'teacher',
        reasonRequired: true,
      },
    ]);
    // Never board text, and not the digest of the slide's content.
    expect(JSON.stringify(warnings)).not.toContain('notacommand');
    expect(warnings[0]!.scope.digest).not.toBe(slideScopeDigest([scene]));
    expect(warnings[0]!.scope.digest).toMatch(/^[A-Za-z0-9_-]{22}$/);
    const approve = await warningsOf([scene], { gate: 'approve' });
    expect(approve[0]).toMatchObject({ gate: 'approve', accepterRole: 'reviewer' });
  });

  it('several findings of one scene are one warning that names every code', async () => {
    const scene = stored(
      boardScene('s1', [
        formula('wb_1', BAD_FORMULA, 40),
        say('s1'),
        { id: 'd', type: 'wb_delete', elementId: 'wb_7' },
        say('s2'),
      ]),
    );
    const [warning, ...rest] = renderOf(await warningsOf([scene]));
    expect(rest).toEqual([]);
    expect(warning!.params).toMatchObject({
      codes: 'WB_PREFLIGHT_TARGET_MISSING,WB_LATEX_RENDER_FAILED',
    });
  });

  it('every pinned version raises none, whatever the record holds', async () => {
    for (const version of ['g5.v15', 'g5.v14', 'g5.v12']) {
      expect(
        await warningsOf([renderDefect()], {
          version: { id: 'v1', tenantId: 't1', teachingModel: { key: 'g5', version } },
        }),
      ).toEqual([]);
    }
  });

  it('a legacy-format board never raises it, even with a record that claims findings', async () => {
    const legacy = {
      ...boardScene('s1', [formula('wb_1', BAD_FORMULA, 40, { groupId: undefined }), say('s1')]),
      visualValidation: {
        board: { outcome: 'flagged', codes: ['WB_X'], validator: 'v' },
        boardPreflight: { findings: [{ code: 'WB_LATEX_RENDER_FAILED', elementIds: ['wb_1'] }] },
        boardStandalone: { state: 'unknown', codes: [], inputDigest: 'x' },
      },
    } as unknown as AppScene;
    const warnings = await warningsOf([legacy]);
    expect(warnings.map((warning) => [warning.code, warning.scope.key])).toEqual([
      [LECTURE_BOARD_UNVERIFIED, 's1:board'],
    ]);
  });
});

describe('when the render warning is raised', () => {
  /** Two texts spoken whole; the second is one an executor would skip (its width is no number). */
  const completeWithDefect = () =>
    stored(
      boardScene('s1', [
        text('wb_1', 'الميل يساوي ٢', 40),
        say('s1', 'نبدأ بالقاعدة: الميل يساوي ٢.'),
        text('wb_2', 'المقطع يساوي ٣', 140, { width: 'wide' }),
        say('s2', 'ثم المقطع يساوي ٣.'),
      ]),
    );

  it('complete, for the digest of the scene as stored: no warning, and the findings stay in the record', async () => {
    const scene = completeWithDefect();
    expect(scene.visualValidation).toEqual({
      boardStandalone: { state: 'complete', codes: [], inputDigest: digestOf(scene) },
      boardPreflight: {
        findings: [{ code: 'WB_PREFLIGHT_DRAWING_INVALID', elementIds: ['wb_2'] }],
      },
    });
    expect(await warningsOf([scene])).toEqual([]);
  });

  it('dependent or unknown with no finding left: no warning', async () => {
    const unknown = stored(boardScene('s1', [formula('wb_1', 'y = 5', 40), say('s1')]));
    expect(unknown.visualValidation!.boardStandalone!.state).toBe('unknown');
    expect(await warningsOf([unknown])).toEqual([]);
    const dependent = stored(
      boardScene('s2', [text('wb_1', 'الميل', 40), say('s1', 'انظر هنا: الميل')]),
    );
    expect(dependent.visualValidation!.boardStandalone!.state).toBe('dependent');
    expect(await warningsOf([dependent])).toEqual([]);
  });

  it('dependent or unknown with a finding: one warning for the scene', async () => {
    const dependent = stored(
      boardScene('s1', [
        text('wb_1', 'الميل', 40),
        say('s1', 'انظر هنا: الميل'),
        text('wb_2', 'المقطع', 140, { width: 'wide' }),
        say('s2', 'المقطع'),
      ]),
    );
    expect(dependent.visualValidation!.boardStandalone!.state).toBe('dependent');
    expect(
      renderOf(await warningsOf([dependent, renderDefect('s2')])).map((w) => w.scope.key),
    ).toEqual(['s1:board-render', 's2:board-render']);
  });

  it('a stale `complete` supports nothing: the board is validated again and its real state decides', async () => {
    // The record was made for a board that was complete. The board now holds a formula
    // that does not render, and the record still says complete, for the old input.
    const before = completeWithDefect();
    const edited = {
      ...before,
      actions: [
        ...(before.actions ?? []).slice(0, 5),
        formula('wb_3', BAD_FORMULA, 300),
        say('s3'),
        ...(before.actions ?? []).slice(5),
      ],
    } as AppScene;
    expect(edited.visualValidation!.boardStandalone!.state).toBe('complete');
    expect(edited.visualValidation!.boardStandalone!.inputDigest).not.toBe(digestOf(edited));
    const [warning] = renderOf(await warningsOf([edited]));
    expect(warning!.params).toMatchObject({
      codes: 'WB_PREFLIGHT_DRAWING_INVALID,WB_LATEX_RENDER_FAILED',
    });
    expect(warning!.scope.digest).toBe(
      boardRenderScopeDigest(digestOf(edited), [
        { code: 'WB_PREFLIGHT_DRAWING_INVALID', elementIds: ['wb_2'] },
        { code: 'WB_LATEX_RENDER_FAILED', elementIds: ['wb_3'] },
      ]),
    );
  });

  it('a `complete` a record claims for the right digest of another model is stale too', async () => {
    const scene = completeWithDefect();
    const forged = withRecord(scene, (record) => ({
      ...record,
      boardStandalone: {
        state: 'complete',
        codes: [],
        inputDigest: boardValidationInputDigest({
          sceneId: scene.id,
          teachingModel: { key: 'g5', version: 'g5.v15' },
          actions: scene.actions ?? [],
        }),
      },
    }));
    // Validated again for this version: the board is complete, so no warning either way,
    // and the answer does not come from the forged claim.
    expect(await warningsOf([forged])).toEqual([]);
    const claimed = withRecord(renderDefect(), (record) => ({
      ...record,
      boardStandalone: { state: 'complete', codes: [], inputDigest: 'not-the-digest' },
      boardPreflight: { findings: [] },
    }));
    expect(renderOf(await warningsOf([claimed]))).toHaveLength(1);
  });

  it('no stored state at all: the board is validated at the gate, in memory', async () => {
    const scene = boardScene('s1', [formula('wb_1', BAD_FORMULA, 40), say('s1')]);
    const frozen = JSON.stringify(scene);
    const warnings = await warningsOf([scene]);
    expect(warnings).toEqual(await warningsOf([renderDefect()]));
    // Nothing is written at the gate: the scene it read is as it was.
    expect(JSON.stringify(scene)).toBe(frozen);
    expect(scene).not.toHaveProperty('visualValidation');
  });
});

describe('an acceptance covers exactly its own warning', () => {
  /** A board the checker flags (a transform with no target) that also holds a formula that does not render. */
  const both = () =>
    stored(
      boardScene('s1', [
        formula('wb_1', BAD_FORMULA, 40),
        formula('wb_2', 'y = 5', 140, { groupId: undefined }),
        say('s1'),
      ]),
    );
  const acceptanceOf = (warning: GateWarning, acceptanceId: string) => ({
    acceptanceId,
    code: warning.code,
    accepterRole: warning.accepterRole,
    scope: warning.scope,
  });

  it('an accepted board warning on the same scene does not cover it', async () => {
    const warnings = await warningsOf([both()]);
    expect(warnings.map((warning) => [warning.code, warning.scope.key])).toEqual([
      [LECTURE_BOARD_UNVERIFIED, 's1:board'],
      [LECTURE_BOARD_RENDER_DEFECT, 's1:board-render'],
    ]);
    const resolved = resolveGateWarnings(warnings, [acceptanceOf(warnings[0]!, 'acc-board')]);
    expect(resolved.map((warning) => [warning.code, warning.accepted])).toEqual([
      [LECTURE_BOARD_UNVERIFIED, true],
      [LECTURE_BOARD_RENDER_DEFECT, false],
    ]);
    // And the other way round: its own acceptance covers it and not the board warning.
    const own = resolveGateWarnings(warnings, [acceptanceOf(warnings[1]!, 'acc-render')]);
    expect(own.map((warning) => warning.accepted)).toEqual([false, true]);
  });

  it('a change of the finding list makes its acceptance stale; removing the finding clears the warning', async () => {
    const scene = renderDefect();
    const [first] = await warningsOf([scene]);
    const accepted = [acceptanceOf(first!, 'acc-1')];
    expect(resolveGateWarnings(await warningsOf([scene]), accepted)[0]!.accepted).toBe(true);

    // A second formula that does not render: the list changes, and the warning is asked again.
    const more = stored(
      boardScene('s1', [
        formula('wb_1', BAD_FORMULA, 40),
        formula('wb_2', BAD_FORMULA, 140),
        say('s1'),
      ]),
    );
    const [second] = await warningsOf([more]);
    expect(second!.scope.digest).not.toBe(first!.scope.digest);
    expect(resolveGateWarnings([second!], accepted)[0]!.accepted).toBe(false);

    // The same finding on a board that changed elsewhere is asked again too.
    const moved = stored(boardScene('s1', [formula('wb_1', BAD_FORMULA, 41), say('s1')]));
    const [third] = await warningsOf([moved]);
    expect(third!.params).toEqual(first!.params);
    expect(resolveGateWarnings([third!], accepted)[0]!.accepted).toBe(false);

    // The person corrects the formula: no finding, no warning.
    const fixed = stored(boardScene('s1', [formula('wb_1', 'x = 2', 40), say('s1')]));
    expect(await warningsOf([fixed])).toEqual([]);
  });

  it('an existing warning raised alone is byte-identical with and without the pre-flight', async () => {
    const withPreflight = both();
    const without = withRecord(withPreflight, ({ boardPreflight: _dropped, ...record }) => record);
    const existing = (warnings: GateWarning[]) =>
      warnings.filter((warning) => warning.code !== LECTURE_BOARD_RENDER_DEFECT);
    const before = existing(await warningsOf([without]));
    const after = existing(await warningsOf([withPreflight]));
    expect(before.map((warning) => warning.code)).toEqual([LECTURE_BOARD_UNVERIFIED]);
    expect(after).toEqual(before);
    expect(JSON.stringify(after)).toBe(JSON.stringify(before));
    expect(JSON.stringify(after)).not.toMatch(/PREFLIGHT|WB_LATEX_RENDER_FAILED/);
    // The slide's own LaTeX warning is untouched as well.
    const slideLatex = { codes: ['TEX_STRICT'], elementIds: ['e1'] };
    const latexBefore = existing(
      await warningsOf([withRecord(without, (r) => ({ ...r, slideLatex }))]),
    );
    const latexAfter = existing(
      await warningsOf([withRecord(withPreflight, (r) => ({ ...r, slideLatex }))]),
    );
    expect(latexAfter.map((warning) => warning.code)).toEqual([
      LECTURE_BOARD_UNVERIFIED,
      SLIDE_LATEX_INVALID,
    ]);
    expect(JSON.stringify(latexAfter)).toBe(JSON.stringify(latexBefore));
  });
});

describe('de-duplication, by equivalence only: each row of the table', () => {
  const namesOf = async (scene: AppScene) =>
    renderOf(await warningsOf([scene]))[0]?.params?.codes ?? null;

  it('a transform whose target is not on the board: the checker’s WB_REF_UNKNOWN holds it', async () => {
    const scene = stored(
      boardScene('s1', [
        formula('wb_1', 'y = 5', 40),
        say('s1'),
        { id: 't1', type: 'wb_transform', elementId: 'wb_9', kind: 'equivalence', latex: 'y = 3' },
        say('s2'),
      ]),
    );
    // Which id each side stores: the pre-flight the target, the checker the transform's own
    // id, with the transform (and so its target) kept as the entry's original.
    expect(scene.visualValidation!.boardPreflight).toEqual({
      findings: [{ code: 'WB_PREFLIGHT_TARGET_MISSING', elementIds: ['wb_9'] }],
    });
    expect(
      scene.visualValidation!.board!.evidence!.map((entry) => [
        entry.source,
        entry.code,
        entry.elementId,
        entry.original.elementId,
      ]),
    ).toEqual([['validator', 'WB_REF_UNKNOWN', 't1', 'wb_9']]);
    const warnings = await warningsOf([scene]);
    // No render warning: the board warning, which names WB_REF_UNKNOWN, asks the person.
    expect(warnings.map((warning) => [warning.code, warning.params?.codes])).toEqual([
      [LECTURE_BOARD_UNVERIFIED, 'WB_REF_UNKNOWN'],
    ]);
  });

  it('the same finding raised by a delete has no class: never left out', async () => {
    const byDelete = stored(
      boardScene('s1', [
        formula('wb_1', 'y = 5', 40),
        say('s1'),
        { id: 'd1', type: 'wb_delete', elementId: 'wb_9' },
        say('s2'),
      ]),
    );
    expect(byDelete.visualValidation).not.toHaveProperty('board');
    expect(await namesOf(byDelete)).toBe('WB_PREFLIGHT_TARGET_MISSING');

    // A transform and a delete both name the missing drawing: the stored finding does not
    // say which raised it, so it is kept. The rule errs towards asking.
    const byBoth = stored(
      boardScene('s1', [
        formula('wb_1', 'y = 5', 40),
        say('s1'),
        { id: 't1', type: 'wb_transform', elementId: 'wb_9', kind: 'equivalence', latex: 'y = 3' },
        { id: 'd1', type: 'wb_delete', elementId: 'wb_9' },
        say('s2'),
      ]),
    );
    expect(byBoth.visualValidation!.board!.codes).toEqual(['WB_REF_UNKNOWN']);
    expect(await namesOf(byBoth)).toBe('WB_PREFLIGHT_TARGET_MISSING');
  });

  it('a transform that does not fit the kind of its target: the checker’s WB_TRANSFORM_TARGET_KIND holds it', async () => {
    const held = stored(
      boardScene('s1', [
        text('wb_1', 'نص', 40),
        say('s1'),
        { id: 't1', type: 'wb_transform', elementId: 'wb_1', kind: 'equivalence', latex: 'y = 3' },
        say('s2'),
      ]),
    );
    expect(held.visualValidation!.boardPreflight).toEqual({
      findings: [{ code: 'WB_PREFLIGHT_TARGET_KIND', elementIds: ['wb_1'] }],
    });
    expect(
      held.visualValidation!.board!.evidence!.map((entry) => [
        entry.code,
        entry.elementId,
        entry.original.elementId,
      ]),
    ).toEqual([['WB_TRANSFORM_TARGET_KIND', 't1', 'wb_1']]);
    expect(await namesOf(held)).toBeNull();

    // A move that is no number is the checker's WB_TRANSFORM_GEOMETRY, another class:
    // the pre-flight finding stays.
    const other = stored(
      boardScene('s1', [
        {
          id: 'l',
          type: 'wb_draw_line',
          elementId: 'wb_1',
          groupId: 'wbg_1',
          startX: 100,
          startY: 300,
          endX: 300,
          endY: 300,
        },
        say('s1'),
        { id: 't1', type: 'wb_transform', elementId: 'wb_1', kind: 'geometric', dx: '5' },
        say('s2'),
      ]),
    );
    expect(other.visualValidation!.board!.codes).toContain('WB_TRANSFORM_GEOMETRY');
    expect(await namesOf(other)).toBe('WB_PREFLIGHT_TARGET_KIND');
  });

  it('a reference that names a drawing that is not on the board: the checker’s WB_REFER_TARGET_INVALID holds it', async () => {
    const held = stored(
      boardScene('s1', [
        formula('wb_1', 'y = 5', 40),
        { id: 'r1', type: 'wb_refer', elementIds: ['wb_1', 'wb_9'] },
        say('s1'),
      ]),
    );
    expect(held.visualValidation!.boardPreflight).toEqual({
      findings: [{ code: 'WB_PREFLIGHT_REFER_MISSING', elementIds: ['wb_9'] }],
    });
    expect(
      held.visualValidation!.board!.evidence!.map((entry) => [entry.code, entry.elementId]),
    ).toEqual([['WB_REFER_TARGET_INVALID', 'wb_9']]);
    expect(await namesOf(held)).toBeNull();

    // A reference with no list at all is a finding with no id: never left out, although
    // the checker flags the reference.
    const idless = stored(
      boardScene('s1', [
        formula('wb_1', 'y = 5', 40),
        { id: 'r1', type: 'wb_refer', elementIds: [] },
        say('s1'),
      ]),
    );
    expect(idless.visualValidation!.board!.codes).toEqual(['WB_REFER_TARGET_INVALID']);
    expect(await namesOf(idless)).toBe('WB_PREFLIGHT_REFER_MISSING');
  });

  it('only the checker’s own stored entry counts: not a listed code, not a guard entry, not an entry the limit cut off', async () => {
    const held = stored(
      boardScene('s1', [
        formula('wb_1', 'y = 5', 40),
        { id: 'r1', type: 'wb_refer', elementIds: ['wb_9'] },
        say('s1'),
      ]),
    );
    const entry = held.visualValidation!.board!.evidence![0]!;
    // The entry is gone (the limit cut it off): the code is still listed, and that is not enough.
    const cut = withRecord(held, (record) => ({
      ...record,
      board: { ...record.board!, evidence: [] },
    }));
    expect(await namesOf(cut)).toBe('WB_PREFLIGHT_REFER_MISSING');
    // The same entry as the guard's never de-duplicates.
    const guard = withRecord(held, (record) => ({
      ...record,
      board: { ...record.board!, evidence: [{ ...entry, source: 'guard' } as SceneBoardEvidence] },
    }));
    expect(await namesOf(guard)).toBe('WB_PREFLIGHT_REFER_MISSING');
    // Another drawing in the same class does not either.
    const another = withRecord(held, (record) => ({
      ...record,
      board: { ...record.board!, evidence: [{ ...entry, elementId: 'wb_8' }] },
    }));
    expect(await namesOf(another)).toBe('WB_PREFLIGHT_REFER_MISSING');
  });

  it('a formula that does not render has no class: an incomplete formula on the same drawing does not cover it', async () => {
    // `\frac{1}{` is incomplete for the checker and does not render for the player.
    const scene = stored(boardScene('s1', [formula('wb_1', '\\frac{1}{', 40), say('s1')]));
    expect(scene.visualValidation!.board!.codes).toEqual(['WB_TEX_INCOMPLETE']);
    expect(
      scene.visualValidation!.board!.evidence!.map((entry) => [entry.code, entry.elementId]),
    ).toEqual([['WB_TEX_INCOMPLETE', 'wb_1']]);
    expect(await namesOf(scene)).toBe('WB_LATEX_RENDER_FAILED');
  });

  it('the rule itself, on stored findings', () => {
    const entry = (code: string, elementId: string, original: Record<string, unknown>) =>
      ({
        source: 'validator',
        code,
        reason: 'r',
        actionType: 'wb_transform',
        elementId,
        original,
        outcome: 'kept-flagged',
        revalidation: 'fail',
      }) as SceneBoardEvidence;
    const evidence = [
      entry('WB_REF_UNKNOWN', 't1', { type: 'wb_transform', elementId: 'wb_9' }),
      entry('WB_TRANSFORM_TARGET_KIND', 't2', { type: 'wb_transform', elementId: 'wb_2' }),
      entry('WB_REFER_TARGET_INVALID', 'wb_7', {}),
    ];
    const findings = [
      { code: 'WB_PREFLIGHT_REPLAY_FAILED', elementIds: [] },
      { code: 'WB_PREFLIGHT_NON_FINITE', elementIds: ['wb_9'] },
      { code: 'WB_PREFLIGHT_DRAWING_INVALID', elementIds: ['wb_2'] },
      { code: 'WB_PREFLIGHT_TARGET_MISSING', elementIds: ['wb_5', 'wb_9'] },
      { code: 'WB_PREFLIGHT_TARGET_KIND', elementIds: ['wb_2', 'wb_3'] },
      { code: 'WB_PREFLIGHT_REFER_MISSING', elementIds: ['wb_7'] },
      { code: 'WB_LATEX_RENDER_FAILED', elementIds: ['wb_7', 'wb_9'] },
    ];
    expect(boardRenderFindings(findings, evidence, [])).toEqual([
      { code: 'WB_PREFLIGHT_REPLAY_FAILED', elementIds: [] },
      { code: 'WB_PREFLIGHT_NON_FINITE', elementIds: ['wb_9'] },
      { code: 'WB_PREFLIGHT_DRAWING_INVALID', elementIds: ['wb_2'] },
      { code: 'WB_PREFLIGHT_TARGET_MISSING', elementIds: ['wb_5'] },
      { code: 'WB_PREFLIGHT_TARGET_KIND', elementIds: ['wb_3'] },
      { code: 'WB_LATEX_RENDER_FAILED', elementIds: ['wb_7', 'wb_9'] },
    ]);
    // With no checker evidence nothing is left out.
    expect(boardRenderFindings(findings, undefined, [])).toEqual(findings);
  });
});

describe('gate-time evidence: stale or missing evidence is validated again, with no write', () => {
  const overlapping = (y: number) =>
    boardScene('s1', [formula('wb_1', 'y = 2x + 1', 40), formula('wb_2', 'y = 5', y), say('s1')]);

  it('a fault added after the record was written is found at the gate', async () => {
    const clean = stored(overlapping(140));
    expect(await warningsOf([clean])).toEqual([]);
    // The second line was moved onto the first; the record is still the old one.
    const edited = { ...overlapping(60), visualValidation: clean.visualValidation } as AppScene;
    const frozen = JSON.stringify(edited);
    const warnings = await warningsOf([edited]);
    expect(warnings.map((warning) => [warning.code, warning.params?.codes])).toEqual([
      [LECTURE_BOARD_UNVERIFIED, 'WB_LAYOUT_OVERLAP'],
    ]);
    expect(JSON.stringify(edited)).toBe(frozen);
  });

  it('a fault removed after the record was written no longer warns', async () => {
    const faulty = stored(overlapping(60));
    expect((await warningsOf([faulty])).map((warning) => warning.code)).toEqual([
      LECTURE_BOARD_UNVERIFIED,
    ]);
    const edited = { ...overlapping(140), visualValidation: faulty.visualValidation } as AppScene;
    expect(await warningsOf([edited])).toEqual([]);
  });

  it('the guard’s part of a stale record is still asked about', async () => {
    const guarded = withRecord(stored(overlapping(140)), (record) => ({
      ...record,
      board: {
        outcome: 'partial',
        codes: ['WB_GUARD_PROJECTION'],
        validator: 'dg4-wp1@3',
        evidence: [
          {
            source: 'guard',
            code: 'WB_GUARD_PROJECTION',
            rule: 'latex.grammar',
            reason: 'r',
            actionType: 'wb_draw_latex',
            elementId: 'wb_9',
            original: {},
            outcome: 'removed',
            revalidation: 'pass',
          },
        ],
      },
    }));
    const edited = {
      ...overlapping(141),
      visualValidation: guarded.visualValidation,
    } as AppScene;
    expect(
      (await warningsOf([edited])).map((warning) => [warning.code, warning.params?.codes]),
    ).toEqual([[LECTURE_BOARD_STRIPPED, 'WB_GUARD_PROJECTION']]);
  });

  it('the subject of the Stage is read only when a board has to be validated again', async () => {
    let reads = 0;
    const subjectCode = async () => {
      reads += 1;
      return 'MATH';
    };
    const fresh = stored(overlapping(140));
    const legacy = {
      ...boardScene('s2', [formula('wb_1', 'y = 5', 40, { groupId: undefined }), say('s1')]),
    } as AppScene;
    await warningsOf([fresh, legacy, scenes[0]!], { subjectCode });
    expect(reads).toBe(0);
    await warningsOf(
      [{ ...overlapping(60), visualValidation: fresh.visualValidation } as AppScene],
      {
        subjectCode,
      },
    );
    expect(reads).toBe(1);
  });

  it('a subject that cannot be read does not stop the validation', async () => {
    const stale = { ...overlapping(60) } as AppScene;
    const warnings = await warningsOf([stale], {
      subjectCode: async () => {
        throw new Error('no connection');
      },
    });
    expect(warnings.map((warning) => warning.code)).toEqual([LECTURE_BOARD_UNVERIFIED]);
  });

  it('a board that cannot be validated is asked about, never passed as clean', async () => {
    // The text's font size cannot be read while the checker runs (its second read: the
    // first is the digest of the input).
    const scene = boardScene('s1', [text('wb_1', 'الميل', 40), say('s1', 'الميل')]);
    let reads = 0;
    Object.defineProperty((scene.actions as unknown as Action[])[1]!, 'fontSize', {
      enumerable: true,
      get() {
        reads += 1;
        if (reads === 2) throw new Error('unexpected');
        return 18;
      },
    });
    const warnings = await warningsOf([scene]);
    expect(warnings.map((warning) => [warning.code, warning.params?.codes])).toEqual([
      [LECTURE_BOARD_UNVERIFIED, 'WB_SCREEN_INTERNAL'],
    ]);
  });

  it('a board whose input cannot even be read raises the render warning with a finding that is never left out', async () => {
    const scene = boardScene('s1', [text('wb_1', 'الميل', 40), say('s1', 'الميل')]);
    // The digest of the input is the first thing that walks the list this way.
    Object.defineProperty(scene.actions, 'map', {
      value: () => {
        throw new Error('unexpected');
      },
    });
    const warnings = await warningsOf([scene]);
    expect(
      warnings.map((warning) => [warning.code, warning.scope.key, warning.params?.codes]),
    ).toEqual([[LECTURE_BOARD_RENDER_DEFECT, 's1:board-render', 'WB_PREFLIGHT_REPLAY_FAILED']]);
  });
});

describe('the state, the pre-flight and the warning act on Submit and Approve only', () => {
  const sourcesUnder = (directory: string): string[] =>
    readdirSync(directory).flatMap((name) => {
      const path = join(directory, name);
      if (statSync(path).isDirectory()) return sourcesUnder(path);
      return /\.(ts|tsx)$/.test(name) ? [path] : [];
    });

  it('no player code, no board code and no learner read path reads any of them', () => {
    const root = process.cwd();
    const files = [
      'lib/playback',
      'lib/action',
      'lib/whiteboard',
      'lib/choreography',
      'components/whiteboard',
      'app/api/stage-meta',
    ].flatMap((directory) => sourcesUnder(join(root, directory)));
    expect(files.length).toBeGreaterThan(20);
    const readers = files.filter((file) =>
      /boardStandalone|boardPreflight|LECTURE_BOARD_RENDER_DEFECT|WB_PREFLIGHT_/.test(
        readFileSync(file, 'utf8'),
      ),
    );
    expect(readers).toEqual([]);
  });

  it('a learner read drops the whole record, the two new fields included', async () => {
    const { withoutLectureBoard } = await import('@/lib/whiteboard/lecture-board-delivery');
    const delivered = withoutLectureBoard(renderDefect()) as unknown as Record<string, unknown>;
    expect(delivered).not.toHaveProperty('visualValidation');
    expect(JSON.stringify(delivered)).not.toMatch(/boardStandalone|boardPreflight|wb_/);
  });
});

describe('the digest of the checked input is exact: no part of a board action is left out of it', () => {
  /** 520 characters; every test below changes the formula only after its 500th. */
  const LONG = `x = 1111${' + 1'.repeat(128)}`;
  const longBoard = (latex: string) => boardScene('s1', [formula('wb_1', latex, 40), say('s1')]);

  it('an edit past the 500th character of a formula makes the stored record stale: the gate validates the board again', async () => {
    expect([...LONG]).toHaveLength(520);
    const clean = stored(longBoard(LONG));
    expect(await warningsOf([clean])).toEqual([]);

    // A command that does not render is appended; the record is still the old one.
    const edited = {
      ...longBoard(`${LONG} + \\notacommand{2}`),
      visualValidation: clean.visualValidation,
    } as AppScene;
    expect(digestOf(edited)).not.toBe(clean.visualValidation!.boardStandalone!.inputDigest);
    const warnings = await warningsOf([edited]);
    expect(warnings.map((warning) => [warning.code, warning.params?.codes])).toEqual([
      [LECTURE_BOARD_RENDER_DEFECT, 'WB_LATEX_RENDER_FAILED'],
    ]);
  });

  it('an edit past the 500th character makes an earlier acceptance of the render warning stale', async () => {
    // The same finding on the same drawing before and after: only the tail of the formula differs.
    const defect = (tail: string) =>
      stored(longBoard(`x = \\notacommand{2}${' + 1'.repeat(130)}${tail}`));
    const [first] = await warningsOf([defect(' + 1')]);
    const accepted = [
      {
        acceptanceId: 'acc-1',
        code: first!.code,
        accepterRole: first!.accepterRole,
        scope: first!.scope,
      },
    ];
    expect(resolveGateWarnings(await warningsOf([defect(' + 1')]), accepted)[0]!.accepted).toBe(
      true,
    );

    const [second] = await warningsOf([defect(' + 2')]);
    expect(second!.code).toBe(LECTURE_BOARD_RENDER_DEFECT);
    expect(second!.params).toEqual(first!.params);
    expect(second!.scope.digest).not.toBe(first!.scope.digest);
    expect(resolveGateWarnings([second!], accepted)[0]!.accepted).toBe(false);
  });

  it('a `complete` made for a long text does not survive an edit past its 500th character', async () => {
    const long = 'كلمة '.repeat(110).trim();
    const textBoard = (content: string) =>
      boardScene('s1', [
        text('wb_1', content, 40),
        say('s1', long),
        // One an executor would skip: the pre-flight finding a `complete` keeps silent.
        text('wb_2', 'خاتمة', 400, { width: 'wide' }),
        say('s2', 'خاتمة'),
      ]);
    const complete = stored(textBoard(long));
    expect(complete.visualValidation!.boardStandalone!.state).toBe('complete');
    expect(await warningsOf([complete])).toEqual([]);

    const edited = {
      ...textBoard(`${long.slice(0, 540)}جديد`),
      visualValidation: complete.visualValidation,
    } as AppScene;
    expect(renderOf(await warningsOf([edited]))).toHaveLength(1);
  });
});
