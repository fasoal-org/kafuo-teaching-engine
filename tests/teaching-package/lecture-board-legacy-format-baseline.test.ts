/**
 * The legacy-format baseline of the Whiteboard Checker, its screen and its gate warnings.
 *
 * A board with no `groupId` and no `wb_refer` is in the legacy format, and every board
 * stored today is: the trunk's guard writes nothing else. Such a board keeps today's rules,
 * today's results and today's warnings whatever the expandable format adds. This file holds
 * that: the outcome, the record, the stored actions, the log lines, the checker's findings
 * and the gate warnings of every seeded board fixture and of the boards of lesson 336
 * (learning item 214), as the code gave them before the expandable rules existed
 * (`tests/fixtures/whiteboard-expandable/legacy-format-baseline.json`, written from commit
 * 9884186e and never rewritten by a test).
 *
 * The stored boards of lesson 336 are read from the frozen
 * `tests/fixtures/whiteboard-expandable/lesson-336-stored-legacy-boards.json`: the lists the
 * trunk g5.v16 guard gave for the Writer's lists of that lesson at commit a4c139d3, with
 * what the guard reported for each, captured once. This file never runs the guard: a later
 * guard gives another format, and a board stored before it stays as it was stored. No test
 * reads a database.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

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

import { boardFormatOf } from '@openmaic/dsl';

import { lectureBoardValidationSource } from '@/lib/server/teaching-package/gate-warning-sources';
import {
  screenLectureBoardValidation,
  type BoardGuardFindingsInput,
} from '@/lib/server/teaching-package/lecture-board-validation-screen';
import { canonicalJson } from '@/lib/server/teaching-package/package-review-input';
import type { BoardActionInput } from '@/lib/server/teaching-package/visual-validation/types';
import { validateBoardActions } from '@/lib/server/teaching-package/visual-validation/validate-board';
import type { AppScene, SceneVisualValidation } from '@/lib/types/stage';

import { lesson336StoredLegacyBoards } from '../fixtures/whiteboard-expandable/lesson-336-stored-legacy-boards';
import { boardInputOf, FIXTURES } from './visual-validation/fixture-loader';

const readJson = <T>(path: string): T =>
  JSON.parse(readFileSync(join(process.cwd(), path), 'utf8')) as T;

const sha = (value: unknown): string =>
  createHash('sha256').update(canonicalJson(value)).digest('hex').slice(0, 32);

interface ScreenedScene {
  id: string;
  order: number;
  title: string;
  type: 'slide';
  content: unknown;
  actions: unknown[];
  visualValidation?: SceneVisualValidation;
}

const findingLines = (actions: readonly BoardActionInput[], ctx: Record<string, unknown>) =>
  validateBoardActions(actions, ctx as never).findings.map(
    (item) => `${item.code}|${item.verdict}|${item.drawingIds.join(',')}`,
  );

/** One scene through the enforce screen and the warn-only screen, as a baseline entry. */
function screened(
  scene: ScreenedScene,
  ctx: { sourceTexts: readonly string[]; subjectCode?: string },
  guardFindings?: BoardGuardFindingsInput | null,
) {
  const input = scene.actions;
  const given = sha(input);
  const warnOnlyScene = { ...scene, actions: input };
  logs.warn = [];
  const warnOnlyOutcome = screenLectureBoardValidation(warnOnlyScene, {
    ...ctx,
    mode: 'warn-only',
    guardFindings: guardFindings ?? null,
  });
  const warnOnlyLogs = [...logs.warn];
  logs.warn = [];
  const outcome = screenLectureBoardValidation(scene, {
    ...ctx,
    mode: 'enforce',
    guardFindings: guardFindings ?? null,
  });
  const board = scene.visualValidation?.board;
  return {
    id: scene.id,
    format: boardFormatOf(input as never),
    enforce: {
      outcome,
      board: board
        ? `${board.outcome}|${board.codes.join(',')}|${board.evidence?.length ?? 0}`
        : null,
      slideLatex: scene.visualValidation?.slideLatex?.codes.join(',') ?? null,
      record: sha(scene.visualValidation ?? null),
      actions: sha(scene.actions),
      actionsChanged: sha(scene.actions) !== given,
      logs: [...logs.warn],
    },
    warnOnly: {
      outcome: warnOnlyOutcome,
      untouched: sha(warnOnlyScene.actions) === given,
      logs: warnOnlyLogs,
    },
    checker: findingLines(input as BoardActionInput[], {
      sourceTexts: ctx.sourceTexts,
      ...(ctx.subjectCode ? { subjectCode: ctx.subjectCode } : {}),
      cursorLayout: true,
      compareBasis: true,
      materialOverlap: true,
      boardCheckerOnly: true,
    }),
    pinnedRun: findingLines(input as BoardActionInput[], {
      sourceTexts: ctx.sourceTexts,
      ...(ctx.subjectCode ? { subjectCode: ctx.subjectCode } : {}),
    }),
  };
}

function seededScenes(): {
  scene: ScreenedScene;
  ctx: { sourceTexts: string[]; subjectCode: string };
}[] {
  return FIXTURES.filter((entry) => entry.actions || entry.guarded).map((entry, index) => ({
    scene: {
      id: entry.id,
      order: index + 1,
      title: entry.id,
      type: 'slide' as const,
      content: { type: 'slide', elements: entry.slideElements ?? [] },
      actions: boardInputOf(entry) as unknown[],
    },
    ctx: { sourceTexts: entry.source ?? [], subjectCode: entry.subject },
  }));
}

function lessonScenes(): { scene: ScreenedScene; guard: BoardGuardFindingsInput | null }[] {
  return lesson336StoredLegacyBoards().map((board, index) => {
    const guard = board.guardFindings as unknown as BoardGuardFindingsInput | null;
    // The stored results were written with each action named by its position in the list
    // (the guard's own ids of board actions were random then); the same names are given
    // here, so the frozen lists give the stored records.
    const actions = board.actions.map((action, at) => ({ ...action, id: `a${at}` }));
    return {
      scene: {
        id: `lesson-336-scene-${board.scene}`,
        order: 1000 + index,
        title: `lesson 336, scene ${board.scene}`,
        type: 'slide' as const,
        content: { type: 'slide', elements: [] },
        actions: actions as unknown[],
      },
      guard,
    };
  });
}

async function warningLines(scenes: readonly ScreenedScene[], gate: 'submit' | 'approve') {
  const warnings = await lectureBoardValidationSource({
    gate,
    version: { id: 'v1', tenantId: 't1', teachingModel: { key: 'g5', version: 'g5.v16' } },
    queryable: {},
    scenes: async () => scenes as unknown as AppScene[],
  } as never);
  return {
    list: warnings.map(
      (warning) =>
        `${warning.code}|${warning.scope.key}|${warning.scope.digest}|${warning.messageKey}|${warning.accepterRole}|${warning.message}`,
    ),
    all: sha(warnings),
  };
}

async function computeBaseline() {
  const seeded = seededScenes();
  const seededEntries = seeded.map(({ scene, ctx }) => screened(scene, ctx));
  const lesson = lessonScenes();
  const lessonEntries = lesson.map(({ scene, guard }) => ({
    ...screened(scene, { sourceTexts: [], subjectCode: 'MATH' }, guard),
    guard: guard
      ? `${(guard.codes ?? []).join(',')}|${guard.details?.length ?? 0}|${sha(guard)}`
      : null,
  }));
  const scenes = [...seeded.map((entry) => entry.scene), ...lesson.map((entry) => entry.scene)];
  return {
    seeded: seededEntries,
    lesson336: lessonEntries,
    warnings: {
      submit: await warningLines(scenes, 'submit'),
      approve: await warningLines(scenes, 'approve'),
    },
  };
}

type Baseline = Awaited<ReturnType<typeof computeBaseline>>;

const stored = readJson<Baseline>(
  'tests/fixtures/whiteboard-expandable/legacy-format-baseline.json',
);

beforeEach(() => {
  logs.warn = [];
});

describe('legacy-format boards: today’s results, records and warnings', () => {
  it('every seeded fixture and every board of lesson 336 is in the legacy format', async () => {
    const baseline = await computeBaseline();
    expect(baseline.seeded.length).toBeGreaterThan(60);
    expect(baseline.lesson336).toHaveLength(6);
    for (const entry of [...baseline.seeded, ...baseline.lesson336]) {
      expect([entry.id, entry.format]).toEqual([entry.id, 'legacy']);
    }
  });

  it('no legacy-format record holds a standalone state or a pre-flight', () => {
    for (const { scene, ctx } of seededScenes()) {
      screenLectureBoardValidation(scene, { ...ctx, mode: 'enforce' });
      expect(Object.keys(scene.visualValidation ?? {}).sort()).toEqual(
        Object.keys(scene.visualValidation ?? {})
          .filter((key) => key === 'board' || key === 'slideLatex')
          .sort(),
      );
    }
    for (const { scene, guard } of lessonScenes()) {
      screenLectureBoardValidation(scene, {
        mode: 'enforce',
        sourceTexts: [],
        subjectCode: 'MATH',
        guardFindings: guard,
      });
      expect(JSON.stringify(scene.visualValidation ?? {})).not.toMatch(
        /boardStandalone|boardPreflight/,
      );
    }
  });

  it('the seeded fixtures give the stored outcome, record, actions, log lines and findings', async () => {
    const baseline = await computeBaseline();
    expect(baseline.seeded.map((entry) => entry.id)).toEqual(
      stored.seeded.map((entry) => entry.id),
    );
    for (const [index, entry] of baseline.seeded.entries()) {
      expect(entry).toEqual(stored.seeded[index]);
    }
  });

  it('the boards of lesson 336 (learning item 214) give the stored results', async () => {
    const baseline = await computeBaseline();
    for (const [index, entry] of baseline.lesson336.entries()) {
      expect(entry).toEqual(stored.lesson336[index]);
    }
  });

  it('the gate warnings of those scenes are byte-identical, on Submit and on Approve', async () => {
    const baseline = await computeBaseline();
    expect(baseline.warnings.submit.list).toEqual(stored.warnings.submit.list);
    expect(baseline.warnings.approve.list).toEqual(stored.warnings.approve.list);
    expect(baseline.warnings).toEqual(stored.warnings);
    // No legacy-format scene raises the pre-flight warning.
    expect(baseline.warnings.submit.list.join('\n')).not.toContain('LECTURE_BOARD_RENDER_DEFECT');
  });
});
