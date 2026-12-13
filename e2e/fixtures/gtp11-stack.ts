/**
 * GTP fix-plan V1.1 F7: the private signed stack's data. TEST-ONLY.
 *
 * Seeds synthetic teaching packages straight into the PRIVATE `gtp11_te` database (there is
 * no HTTP seed route), through the TE's own persistence (`insertVersion`, the owner-bound
 * document store), for both journey layers:
 * - the headless layer (`tests/teaching-package/gtp11-f7-journeys.pg.test.ts`) drives the
 *   real route handlers in-process;
 * - the browser layer (`e2e/tests/gtp11-f7-signed-journeys.spec.ts`) drives a separately
 *   started TE (`pnpm dev`) on the same database.
 *
 * {@link assertPrivateDatabase} refuses any database but `gtp11_te`: never a shared one.
 *
 * Packages (one tenant per run, synthetic ids):
 * - `v16`: an APPROVED g5.v16 lesson whose slide `scene-held` is a held independent attempt
 *   (C1 lead ruling 1 (a)): the bound proof activity `act-proof` (guide item 1A, numeric,
 *   unit سم), a reveal of the solution element after the "try first" cue, and the retained
 *   run that makes the binding verifiable (book unit u-1 `try_it`, teacher guide 1A = 12 سم);
 * - `legacy`: an APPROVED g5.v15 (pinned) lesson with one plain slide;
 * - `draft`: a DRAFT g5.v16 lesson whose slide carries the ungoverned workbench mark (D2).
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { ConnectableQueryable } from '@openmaic/storage/server/reference';

import type { AppDocument, AppStage } from '../../lib/document-store/persistence-types';
import { validateAppScene, validateAppStage } from '../../lib/document-store/validators';
import { createOwnerBoundDocumentStore } from '../../lib/persistence/owner-bound-document-store';
import {
  insertAttempt,
  insertVersion,
  upsertContentUnits,
  upsertSourceContext,
} from '../../lib/persistence/teaching-package';
import { TEACHING_PACKAGE_STAGE_OWNER } from '../../lib/server/teaching-package/owner';
import { teachingPackageStageGuardFence } from '../../lib/server/teaching-package/stage-guard';
import type { AppScene } from '../../lib/types/stage';
import type { GrantTarget } from './signed-grants';

/** Refuses every database but the private `gtp11_te` (never a shared database). */
export function assertPrivateDatabase(url: string | undefined): string {
  if (!url) throw new Error('GTP11 F7: no database URL (the private gtp11_te only)');
  const name = new URL(url.replace(/^postgres(ql)?(\+\w+)?:/, 'http:')).pathname.slice(1);
  if (name !== 'gtp11_te') {
    throw new Error(`GTP11 F7: refusing database "${name}": only the private gtp11_te is allowed`);
  }
  return url;
}

export const F7_ITEM = '1A) أوجد طول ضلع المربع الذي محيطه 48 سم.';
/** The solution narration: the held answer. It must never reach a learner before release. */
export const F7_SECRET = 'نقسم المحيط على 4 فيكون الضلع 12 سم';
/** The solution element's text (revealed after release). */
export const F7_SOLUTION_ELEMENT = 'الحل: 48 ÷ 4 = 12 سم';
export const F7_HELD_SCENE = 'scene-held';
export const F7_PROOF = 'act-proof';
export const F7_RELEASE_ACTIVITY = `independent_attempt:${F7_HELD_SCENE}`;
const V16 = { key: 'g5', version: 'g5.v16' };
const V15 = { key: 'g5', version: 'g5.v15' };
const NOW = 1_785_900_000_000;

export interface SeededPackage {
  target: GrantTarget;
  learningItemId: string;
  attemptId: string | null;
}

export interface F7Packages {
  tenantId: string;
  v16: SeededPackage;
  legacy: SeededPackage;
  draft: SeededPackage;
}

const canvas = (sceneId: string, elements: unknown[]) => ({
  type: 'slide',
  canvas: {
    id: `canvas-${sceneId}`,
    viewportSize: 1000,
    viewportRatio: 0.5625,
    theme: {
      backgroundColor: '#ffffff',
      themeColors: ['#5b9bd5', '#ed7d31', '#a5a5a5', '#ffc000', '#4472c4'],
      fontColor: '#333333',
      fontName: 'Microsoft Yahei',
    },
    elements,
  },
});

const text = (id: string, content: string, top: number) => ({
  type: 'text',
  id,
  content: `<p>${content}</p>`,
  left: 50,
  top,
  width: 900,
  height: 80,
  rotate: 0,
  defaultFontName: 'Microsoft Yahei',
  defaultColor: '#333333',
});

/** The held solution figure: a Stage media file only the release (or authoring) opens. */
export const F7_MEDIA_FILE = 'f7-solution.png';
export const f7MediaPath = (stageId: string) =>
  `/api/classroom-media/${stageId}/media/${F7_MEDIA_FILE}`;
/** A 1×1 PNG (synthetic bytes). */
export const F7_MEDIA_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

/** The held independent attempt (the C1 ruling 1 (a) fixture, stored as a real Stage). */
export function heldScene(stageId: string): AppScene {
  return {
    id: F7_HELD_SCENE,
    stageId,
    order: 1,
    title: 'تطبيق مستقل',
    type: 'slide',
    outlineId: 'o-held',
    sourceContentUnitIds: ['u-1'],
    createdAt: NOW,
    updatedAt: NOW,
    content: canvas(F7_HELD_SCENE, [
      text('el-item', F7_ITEM, 40),
      text('el-sol', F7_SOLUTION_ELEMENT, 200),
      {
        type: 'image',
        id: 'el-sol-img',
        src: f7MediaPath(stageId),
        left: 600,
        top: 300,
        width: 200,
        height: 120,
        rotate: 0,
        fixedRatio: true,
      },
    ]),
    actions: [
      { id: 's-read', type: 'speech', text: 'نقرأ السؤال: أوجد طول ضلع المربع الذي محيطه 48 سم.' },
      {
        id: F7_PROOF,
        type: 'activity',
        pattern: 'independent_application',
        prompt: 'حل السؤال 1A: ما طول ضلع المربع؟',
        inputType: 'numeric',
        evaluation: 'deterministic',
        key: { kind: 'numeric', value: '12', unit: 'سم' },
        authority: { source: 'guide_item', unitId: 'u-1', number: 1, letter: 'A' },
        help: { hint: 'تذكّر أن للمربع أربعة أضلاع متساوية', explanation: F7_SECRET },
      },
      { id: 's-cue', type: 'speech', text: 'جرّب تحل بنفسك قبل ما نشوف الحل.' },
      // E1: the solution is shown while it is explained and re-hidden when the lesson moves on.
      { id: 'rv-sol', type: 'reveal', elementIds: ['el-sol', 'el-sol-img'], until: 's-end' },
      { id: 's-sol', type: 'speech', text: F7_SECRET },
      { id: 's-end', type: 'speech', text: 'هذا هو الحل، نكمل.' },
    ],
  } as unknown as AppScene;
}

/** GTP fix-plan V1.1 F4-review M2 (D1 adaptive teaching): the check slide and its recheck. */
export const F7_CHECK_SCENE = 'scene-check';
export const F7_CHECK = 'act-check';
export const F7_RECHECK = 'act-check-recheck';

/**
 * F4-review M2 (a): a plain (never held: no worked example, no try cue) slide with a bound
 * understanding check and its authored conditional recheck placed right after it (D1). Seeded
 * only into the D1 journey's own package (`seedF7Packages(..., { adaptive: true })`).
 */
export function adaptiveScene(stageId: string): AppScene {
  const check = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    type: 'activity',
    pattern: 'understanding_check',
    prompt: 'حل السؤال 1A: ما طول ضلع المربع؟',
    inputType: 'numeric',
    evaluation: 'deterministic',
    key: { kind: 'numeric', value: '12', unit: 'سم' },
    authority: { source: 'guide_item', unitId: 'u-1', number: 1, letter: 'A' },
    help: { hint: 'للمربع أربعة أضلاع متساوية', explanation: 'نقسم المحيط على أربعة.' },
    ...extra,
  });
  return {
    id: F7_CHECK_SCENE,
    stageId,
    order: 2,
    title: 'محيط المربع',
    type: 'slide',
    sourceContentUnitIds: ['u-1'],
    createdAt: NOW,
    updatedAt: NOW,
    content: canvas(F7_CHECK_SCENE, [text('el-check', 'محيط المربع أربعة أضعاف ضلعه.', 40)]),
    actions: [
      { id: 's-check', type: 'speech', text: 'محيط المربع أربعة أضعاف طول ضلعه.' },
      check(F7_CHECK),
      check(F7_RECHECK, { conditional: { after: F7_CHECK, when: 'incorrect' } }),
      { id: 's-after', type: 'speech', text: 'نكمل الدرس.' },
    ],
  } as unknown as AppScene;
}

function plainScene(stageId: string, sceneId: string, extra: Record<string, unknown> = {}) {
  return {
    id: sceneId,
    stageId,
    order: 1,
    title: 'شريحة',
    type: 'slide',
    createdAt: NOW,
    updatedAt: NOW,
    content: canvas(sceneId, [text('el-title', 'السرعة هي المسافة على الزمن.', 40)]),
    actions: [{ id: 's-1', type: 'speech', text: 'السرعة هي المسافة على الزمن.' }],
    ...extra,
  } as unknown as AppScene;
}

function documentOf(stageId: string, name: string, scenes: AppScene[], held: boolean): AppDocument {
  return {
    stage: { id: stageId, name, language: 'ar', createdAt: NOW, updatedAt: NOW } as AppStage,
    scenes,
    outline: {
      outlines: held
        ? [
            {
              id: 'o-held',
              type: 'slide',
              order: 1,
              title: 'تطبيق مستقل',
              description: 'تطبيق مستقل على محيط المربع',
              keyPoints: ['محيط المربع'],
              slideType: 'content',
              contentRole: 'check_understanding',
              sourceContentUnitIds: ['u-1'],
            },
          ]
        : [],
      requirement: name,
      generationComplete: true,
      createdAt: NOW,
      updatedAt: NOW,
    },
  } as unknown as AppDocument;
}

/** The retained run: the book unit and the approved teacher-guide item the binding needs. */
function snapshotOf(learningItem: { type: 'lesson'; id: string }) {
  return {
    learningItem,
    teachingModel: V16,
    learningObjectives: [],
    contentUnitRefs: [],
    sourceRefs: [],
    generationContext: {},
    generationOptions: {},
    requirementDigest: '0'.repeat(64),
    requirementPreview: 'gtp11 f7',
    pdfContentSummary: null,
    requestedAt: 1,
    subjectCode: 'MATH',
    bookStructure: {
      templateVersionId: '3',
      rules: [],
      units: [
        {
          contentUnitId: 'u-1',
          kind: 'UNDERSTANDING_CHECK',
          element: 'try_it',
          required: true,
          partIndex: 1,
        },
      ],
    },
    teacherGuide: {
      guideId: 'tg-f7',
      items: [
        {
          contentUnitId: 'u-1',
          label: '1A',
          status: 'approved',
          answer: { type: 'number', value: 12, unit: 'سم' },
        },
      ],
    },
  };
}

/**
 * Seeds the three packages for one run (ids carry `run`). `classroomsDir`: the TE's
 * `OPENMAIC_CLASSROOMS_DIR` (a scratch folder), where the held solution figure is written.
 */
export async function seedF7Packages(
  pool: ConnectableQueryable & { query: ConnectableQueryable['query'] },
  run: string,
  /** `adaptive` (F4-review M2): the v16 package also carries {@link adaptiveScene}. */
  options: { classroomsDir?: string; adaptive?: boolean } = {},
): Promise<F7Packages> {
  const tenantId = `tenant-f7-${run}`;
  const store = createOwnerBoundDocumentStore<AppScene, AppStage>({
    pool: pool as never,
    ownerId: TEACHING_PACKAGE_STAGE_OWNER,
    validateScene: validateAppScene,
    validateStage: validateAppStage,
    mutationFence: teachingPackageStageGuardFence(),
  });

  const seed = async (
    kind: 'v16' | 'legacy' | 'draft',
    scenes: (stageId: string) => AppScene[],
  ): Promise<SeededPackage> => {
    const stageId = `stage-f7-${kind}-${run}`;
    const versionId = `tpv-f7-${kind}-${run}`;
    const learningItem = { type: 'lesson' as const, id: `li-f7-${kind}-${run}` };
    const model = kind === 'legacy' ? V15 : V16;
    await store.saveDocument(documentOf(stageId, `F7 ${kind}`, scenes(stageId), kind === 'v16'));
    if (kind === 'v16' && options.classroomsDir) {
      const mediaDir = path.join(options.classroomsDir, stageId, 'media');
      await mkdir(mediaDir, { recursive: true });
      await writeFile(path.join(mediaDir, F7_MEDIA_FILE), F7_MEDIA_BYTES);
    }
    await insertVersion(pool as never, {
      id: versionId,
      aggregate: { tenantId, learningItem },
      version: 1,
      status: kind === 'draft' ? 'draft' : 'approved',
      currentStageId: stageId,
      teachingModel: model,
      now: 1,
    });
    let attemptId: string | null = null;
    if (kind !== 'legacy') {
      attemptId = `tpa-f7-${kind}-${run}`;
      await insertAttempt(pool as never, {
        id: attemptId,
        aggregate: { tenantId, learningItem },
        kind: 'initial',
        status: 'succeeded',
        requestedByActorRef: 'actor-f7',
        teachingModel: model,
        inputSnapshot: snapshotOf(learningItem) as never,
        now: 1,
      });
      await pool.query(
        'UPDATE teaching_package_versions SET current_attempt_id = $2 WHERE id = $1',
        [versionId, attemptId],
      );
      await pool.query(
        'UPDATE teaching_package_generation_attempts SET version_id = $2 WHERE id = $1',
        [attemptId, versionId],
      );
      // The units are this run's own lineage only from a Kafuo normalized source.
      await upsertSourceContext(pool as never, {
        tenantId,
        attemptId,
        contentResourceId: `cr-f7-${run}`,
        measuredSha256: '0'.repeat(64),
        text: F7_ITEM,
        sourceKind: 'kafuo_normalized',
        normalizedPackageId: `np-f7-${run}`,
        normalizedSchemaVersion: '1',
      });
      await upsertContentUnits(pool as never, {
        tenantId,
        attemptId,
        units: [{ unitId: 'u-1', orderIndex: 0, role: 'explanation', normalizedText: F7_ITEM }],
      });
    }
    return {
      target: { tenantId, versionId, stageId },
      learningItemId: learningItem.id,
      attemptId,
    };
  };

  return {
    tenantId,
    v16: await seed('v16', (stageId) =>
      options.adaptive ? [heldScene(stageId), adaptiveScene(stageId)] : [heldScene(stageId)],
    ),
    legacy: await seed('legacy', (stageId) => [plainScene(stageId, 'scene-1')]),
    draft: await seed('draft', (stageId) => [
      plainScene(stageId, 'scene-1', {
        generationIssues: [
          {
            code: 'WORKBENCH_UNGOVERNED_OUTPUT',
            message: 'gtp11 f7: an ungoverned workbench edit',
          },
        ],
      }),
    ]),
  };
}
