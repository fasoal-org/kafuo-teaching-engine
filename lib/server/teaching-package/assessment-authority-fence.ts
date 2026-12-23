/**
 * GTP final closure (fix pass): the database half of `assessment-authority.ts`.
 *
 * - {@link assessmentAuthorityFence}: the owner-bound `mutationFence` half the persistence
 *   route composes for every document write. On a development-model (g5.v16) package stage
 *   it reads the stored scenes INSIDE the write transaction before the body (under
 *   `stage_meta FOR UPDATE`, so no other owner-bound writer can commit in between), and
 *   after the body rewrites each written scene to what `enforceSceneAuthority` derives —
 *   before COMMIT, so the bytes a client sent are never visible un-normalized. It covers
 *   the three writes that replace or remove a scene: `PUT /documents/<s>` (whole document),
 *   `PUT /documents/<s>/scenes/<x>` and `DELETE /documents/<s>/scenes/<x>`.
 * - {@link withDerivedAuthorityIssues}: the same derivation over a persisted document, in
 *   memory, for Submit and Approve ({@link lockedStageWithDerivedAuthorityIssues}: the same,
 *   read under Submit's own lock).
 *
 * Round 2 (independent review): a slide that carries an open server-only mark cannot be
 * removed or re-id'd ({@link BLOCKING_ISSUE_SCENE_REMOVED}); a book-bound obligation may be
 * answered from another slide (one pool per write / check); a slide the store never held
 * may cite only the book units the stored plan already teaches.
 *
 * Round 3 (second independent review): only the ungoverned-output mark holds its slide
 * (`PINNED_MARK_CODES`); a slide the store never held with the same content as a marked one
 * is stored with that mark, and a marked slide may leave while a slide that stays has the
 * same content and the same mark (the editor's Duplicate, then deleting either one).
 *
 * Every other stage (not a package stage, or a package of g5.v1–g5.v15) costs one read of
 * `teaching_package_versions` and nothing else: no lock, no write, no refusal.
 */
import type { Queryable } from '@openmaic/storage/document/pg';

import type {
  BindableBankQuestion,
  BindableGuideItem,
} from '@/lib/server/teaching-package/activity-key-authority';
import {
  anchoredRequiredObligations,
  carriesOpenObligationMark,
  coverageSlideOf,
  createCoveragePool,
  enforceSceneAuthority,
  keepSceneAuthority,
  namesBankQuestion,
  namesGuideItem,
  pinnedMarkCodesOf,
  pinnedMarksOf,
  requiredBankBindingsOf,
  sameActivities,
  sameJson,
  sameSlideContent,
  sceneCarriesAssessment,
  type AuthorityScene,
  type CoveragePool,
  type CoverageSlide,
  type SceneAuthorityInputs,
} from '@/lib/server/teaching-package/assessment-authority';
import { isDevelopmentTeachingModel } from '@/lib/server/teaching-package/book-coverage';
import {
  sceneBindableGuideItemsOf,
  scopeGuideItemsForScene,
} from '@/lib/server/teaching-package/learner-activity';
import {
  readStageReleaseContext,
  type StageReleaseContext,
} from '@/lib/server/teaching-package/learner-attempt-hold';
import type { SceneOutline } from '@/lib/types/generation';

/** The refusal code of a write that removes the slide a required assessment lives on. */
export const REQUIRED_ASSESSMENT_SCENE_REMOVED = 'REQUIRED_ASSESSMENT_SCENE_REMOVED';

/**
 * Round 2 (review finding 1), narrowed in round 3: the refusal code of a write that removes
 * (or replaces under another id, with other content) a slide that carries a mark of the
 * pinned class — `WORKBENCH_UNGOVERNED_OUTPUT` — while no slide that stays holds the same
 * content with that mark.
 */
export const BLOCKING_ISSUE_SCENE_REMOVED = 'BLOCKING_ISSUE_SCENE_REMOVED';

/** Per-request state the fence fills and the route reads after the handler. */
export interface AssessmentAuthorityState {
  refusal?: {
    status: 422;
    code: typeof REQUIRED_ASSESSMENT_SCENE_REMOVED | typeof BLOCKING_ISSUE_SCENE_REMOVED;
    message: string;
    /** `codes`: the open marks of a {@link BLOCKING_ISSUE_SCENE_REMOVED} slide. */
    scenes: Array<{ id: string; codes?: string[] }>;
  };
}

/**
 * The fence's refusal. Its message avoids the phrases the storage handler's error
 * classifier matches on, so it surfaces as a plain failure the route then replaces.
 */
export class RequiredAssessmentSceneRemovedError extends Error {
  constructor(readonly sceneIds: string[]) {
    super(`required assessment slide removal refused for ${sceneIds.length} scene(s)`);
    this.name = 'RequiredAssessmentSceneRemovedError';
  }
}

/** The same, for {@link BLOCKING_ISSUE_SCENE_REMOVED}. */
export class BlockingIssueSceneRemovedError extends Error {
  constructor(readonly sceneIds: string[]) {
    super(`removal of ${sceneIds.length} slide(s) with an open server mark refused`);
    this.name = 'BlockingIssueSceneRemovedError';
  }
}

type StoredScene = AuthorityScene & Record<string, unknown>;

interface DevelopmentVersion {
  id: string;
  tenantId: string;
  teachingModel: { key: string; version: string };
}

function decode(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function recordOf(value: unknown): Record<string, unknown> | null {
  const decoded = decode(value);
  return decoded && typeof decoded === 'object' && !Array.isArray(decoded)
    ? (decoded as Record<string, unknown>)
    : null;
}

/**
 * The development-model version whose working Stage this is, or `null`: every other stage
 * is left exactly as it is today.
 */
export async function readDevelopmentVersionOfStage(
  queryable: Queryable,
  stageId: string,
): Promise<DevelopmentVersion | null> {
  const result = await queryable.query<{
    id: string;
    tenant_id: string;
    teaching_model_key: string;
    teaching_model_version: string;
  }>(
    `SELECT id, tenant_id, teaching_model_key, teaching_model_version
       FROM teaching_package_versions
      WHERE current_stage_id = $1
      ORDER BY id`,
    [stageId],
  );
  for (const row of result.rows) {
    const teachingModel = { key: row.teaching_model_key, version: row.teaching_model_version };
    if (isDevelopmentTeachingModel(teachingModel)) {
      return { id: row.id, tenantId: row.tenant_id, teachingModel };
    }
  }
  return null;
}

/** What one stage's scenes are judged against (the guide is read once, only when needed). */
export interface StageAuthorityReader {
  /** Reads the retained guide of the version; call before {@link inputsFor} on a scene with an assessment. */
  ensureGuide(): Promise<void>;
  /** `scope` is the scene whose lineage decides the bindable items (the STORED one when it exists). */
  inputsFor(scope: AuthorityScene): SceneAuthorityInputs;
}

export function stageAuthorityReader(
  queryable: Queryable,
  input: {
    version: DevelopmentVersion;
    language: string | null;
    stageSubjectCode: string | null;
    outlines: readonly SceneOutline[];
  },
): StageAuthorityReader {
  let guide: StageReleaseContext | null = null;
  const cache = new Map<string, readonly BindableGuideItem[]>();
  return {
    async ensureGuide() {
      // A failed read fails the caller (a save is never relabelled, and a Submit never
      // passed, on a guess). A version with no retained run reads as "no guide items".
      guide ??= await readStageReleaseContext(queryable, input.version.id, input.version.tenantId, {
        guideSource: true,
      });
    },
    inputsFor(scope) {
      const outline = input.outlines.find((entry) => entry.id === (scope.outlineId ?? scope.id));
      const scopeScene = {
        id: scope.id,
        ...(scope.outlineId !== undefined ? { outlineId: scope.outlineId } : {}),
        ...(scope.sourceContentUnitIds !== undefined
          ? { sourceContentUnitIds: [...scope.sourceContentUnitIds].map(String) }
          : {}),
      };
      return {
        teachingModel: input.version.teachingModel,
        subjectCode: guide?.subjectCode || input.stageSubjectCode || null,
        bindable: () => {
          const hit = cache.get(scope.id);
          if (hit) return hit;
          // The grader's own scope (`gradeLearnerActivity`): the slide's plan when the
          // outline has it, else the slide's own source units; then the slide's own units.
          const items = scopeGuideItemsForScene(
            scopeScene as never,
            sceneBindableGuideItemsOf({
              teachingModel: input.version.teachingModel,
              guideSource: guide?.guideSource,
              language: input.language,
              outlines: input.outlines,
              scene: scopeScene as never,
            }) ?? [],
          );
          cache.set(scope.id, items);
          return items;
        },
        ...(outline
          ? {
              outline: {
                ...(outline.sourceContentUnitIds
                  ? { sourceContentUnitIds: outline.sourceContentUnitIds.map(String) }
                  : {}),
                ...((outline as { learningObjectives?: unknown }).learningObjectives
                  ? {
                      learningObjectives: (outline as { learningObjectives?: never })
                        .learningObjectives,
                    }
                  : {}),
              },
            }
          : {}),
      };
    },
  };
}

/**
 * L3 correction B2 (GT-05c / V11-02): the trusted pinned bank rows behind the REQUIRED
 * assessments of `scenes` — the read the grader makes for the same activities
 * (`gradeLearnerActivity`: the signed `bank-activity-evidence` contract, which answers only
 * for an approved, current row of the same tenant). A row that is missing, stale, revoked,
 * mismatched or unreachable is simply not in the result: the caller fails closed on it.
 * No bank-bound required assessment: no call at all.
 */
export async function readRequiredBankEvidence(
  tenantId: string,
  scenes: readonly (AuthorityScene | null | undefined)[],
): Promise<BindableBankQuestion[]> {
  const wanted = new Map<string, { questionId: number; rowVersion: number }>();
  for (const scene of scenes) {
    for (const binding of requiredBankBindingsOf(scene)) {
      wanted.set(`${binding.questionId}:${binding.rowVersion}`, binding);
    }
  }
  if (wanted.size === 0) return [];
  const { getKafuoIntegrationClient, isKafuoIntegrationConfigured } =
    await import('@/lib/server/tutor/kafuo-integration-client');
  if (!isKafuoIntegrationConfigured()) return [];
  const rows: BindableBankQuestion[] = [];
  for (const binding of wanted.values()) {
    try {
      const row = await getKafuoIntegrationClient().bankActivityEvidence({
        tenantId,
        questionId: binding.questionId,
        rowVersion: binding.rowVersion,
      });
      if (row && row.questionId === binding.questionId && row.rowVersion === binding.rowVersion) {
        rows.push(row);
      }
    } catch {
      // Unreachable evidence is no evidence.
    }
  }
  return rows;
}

async function readScenes(
  queryable: Queryable,
  stageId: string,
  sceneId?: string,
): Promise<Map<string, StoredScene>> {
  const result = await queryable.query<{ id: string; data: unknown }>(
    `SELECT id, data FROM document_scenes
      WHERE stage_id = $1 ${sceneId === undefined ? '' : 'AND id = $2'}
      ORDER BY scene_order, id`,
    sceneId === undefined ? [stageId] : [stageId, sceneId],
  );
  const scenes = new Map<string, StoredScene>();
  for (const row of result.rows) {
    const data = recordOf(row.data);
    if (data) scenes.set(row.id, { ...data, id: row.id } as StoredScene);
  }
  return scenes;
}

async function readOutlineRecord(
  queryable: Queryable,
  stageId: string,
): Promise<Record<string, unknown> | null> {
  const result = await queryable.query<{ data: unknown }>(
    'SELECT data FROM document_outlines WHERE stage_id = $1',
    [stageId],
  );
  return result.rows[0] ? recordOf(result.rows[0].data) : null;
}

function outlinesOf(record: Record<string, unknown> | null): SceneOutline[] {
  return Array.isArray(record?.outlines) ? (record!.outlines as SceneOutline[]) : [];
}

interface FenceSnapshot {
  version: DevelopmentVersion;
  scenes: Map<string, StoredScene>;
  outline: Record<string, unknown> | null;
  language: string | null;
  stageSubjectCode: string | null;
}

interface FenceOperation {
  stageId?: string;
  mode: string;
  scope?: string;
  sceneId?: string;
  lookup?: true;
}

/**
 * The owner-bound `mutationFence` half for one document request. Compose it LAST in
 * `'before'` (after the revision precondition and the stage guard, which refuse first) and
 * FIRST in `'after'` (so the revisions the route reports, and the `scene_changed` events,
 * are those of the bytes finally stored).
 */
export function assessmentAuthorityFence(
  state: AssessmentAuthorityState,
): (queryable: Queryable, operation: FenceOperation, phase: 'before' | 'after') => Promise<void> {
  const snapshots = new WeakMap<Queryable, FenceSnapshot>();
  return async (queryable, operation, phase) => {
    const stageId = operation.stageId;
    if (!stageId || operation.scope === 'library' || operation.lookup) return;
    // `saveDocument` (tagged `create`, an overwrite included) and the single-scene writes.
    // `putStage` (`mutate` with no scene) replaces no scene.
    const wholeDocument = operation.mode === 'create';
    const sceneWrite = operation.mode === 'mutate' && operation.sceneId !== undefined;
    if (!wholeDocument && !sceneWrite) return;

    if (phase === 'before') {
      const version = await readDevelopmentVersionOfStage(queryable, stageId);
      if (!version) return;
      // Re-entrant with the owner-bound store's own lock: the snapshot below is the state
      // this write replaces, whatever another writer does meanwhile.
      await queryable.query('SELECT 1 FROM stage_meta WHERE stage_id = $1 FOR UPDATE', [stageId]);
      const stage = await queryable.query<{ data: unknown }>(
        'SELECT data FROM document_stages WHERE id = $1',
        [stageId],
      );
      const stageData = recordOf(stage.rows[0]?.data);
      snapshots.set(queryable, {
        version,
        scenes: await readScenes(queryable, stageId, operation.sceneId),
        outline: await readOutlineRecord(queryable, stageId),
        language: typeof stageData?.language === 'string' ? stageData.language : null,
        stageSubjectCode: typeof stageData?.subjectCode === 'string' ? stageData.subjectCode : null,
      });
      return;
    }

    const before = snapshots.get(queryable);
    if (!before) return;
    snapshots.delete(queryable);
    const storedOutlines = outlinesOf(before.outline);
    const reader = stageAuthorityReader(queryable, {
      version: before.version,
      language: before.language,
      stageSubjectCode: before.stageSubjectCode,
      outlines: storedOutlines,
    });

    if (wholeDocument) {
      // The plan entries decide which book items a slide's activities may be bound to: on
      // a package stage they are the server's (generation, insertion), never a save's.
      const written = await readOutlineRecord(queryable, stageId);
      if (!written) {
        if (before.outline) {
          await queryable.query(
            `INSERT INTO document_outlines (stage_id, data) VALUES ($1, $2::jsonb)
             ON CONFLICT (stage_id) DO UPDATE SET data = EXCLUDED.data`,
            [stageId, JSON.stringify(before.outline)],
          );
        }
      } else if (!sameJson(outlinesOf(written), storedOutlines)) {
        await queryable.query('UPDATE document_outlines SET data = $2::jsonb WHERE stage_id = $1', [
          stageId,
          JSON.stringify({ ...written, outlines: storedOutlines }),
        ]);
      }
    }

    const written = await readScenes(queryable, stageId, operation.sceneId);

    // The slides this write did not touch (a single-scene write only; a whole-document
    // write names every slide). Read once, and only when another slide's facts are needed.
    let untouched: Map<string, StoredScene> | null = wholeDocument ? new Map() : null;
    const untouchedScenes = async (): Promise<Map<string, StoredScene>> => {
      if (!untouched) {
        untouched = await readScenes(queryable, stageId);
        for (const sceneId of written.keys()) untouched.delete(sceneId);
      }
      return untouched;
    };

    // Review finding 7: the book units the STORED plan teaches (its plan entries and the
    // slides it already holds). A slide the store never held may cite those and no other.
    let planUnits: Set<string> | null = null;
    const storedPlanUnits = async (): Promise<Set<string>> => {
      if (!planUnits) {
        planUnits = new Set();
        const scenes = [...before.scenes.values(), ...(await untouchedScenes()).values()];
        for (const entry of [...storedOutlines, ...scenes]) {
          for (const unitId of entry.sourceContentUnitIds ?? []) planUnits.add(String(unitId));
        }
      }
      return planUnits;
    };

    // Round 3 (review finding 2): the slides that were stored BEFORE this write with a mark
    // of the pinned class. A slide the store never held whose content is the same as one of
    // them is its copy, and the mark follows the copy — whether the client sent it or not.
    let pinnedStored: StoredScene[] | null = null;
    const storedPinnedScenes = async (): Promise<StoredScene[]> => {
      pinnedStored ??= [...before.scenes.values(), ...(await untouchedScenes()).values()].filter(
        (scene) => pinnedMarksOf(scene).length > 0,
      );
      return pinnedStored;
    };

    interface Settled {
      stored: StoredScene | null;
      /** What was written, with a new slide's lineage held to the stored plan. */
      scene: StoredScene;
      result: { scene: StoredScene; changed: boolean };
      rewritten: boolean;
    }
    const settledScenes = new Map<string, Settled>();
    const uncovered: string[] = [];
    // L3 correction B2: the bank evidence a slide of this write was judged with (kept for
    // its second pass below).
    const bankRead = new Map<string, BindableBankQuestion[]>();
    for (const [sceneId, raw] of written) {
      const stored = before.scenes.get(sceneId) ?? null;
      let scene = raw;
      // Independent quiz checks belong to the server. A document or scene save
      // can neither create a proof nor erase or replace the stored one.
      if (raw.auditedQuestions !== undefined || stored?.auditedQuestions !== undefined) {
        scene = { ...raw };
        if (stored?.auditedQuestions === undefined) delete scene.auditedQuestions;
        else scene.auditedQuestions = stored.auditedQuestions;
      }
      if (
        !stored &&
        Array.isArray(raw.sourceContentUnitIds) &&
        raw.sourceContentUnitIds.length > 0
      ) {
        const taught = await storedPlanUnits();
        const kept = raw.sourceContentUnitIds.map(String).filter((unitId) => taught.has(unitId));
        // Never `undefined`: a slide that cites no unit of the plan has no book scope at all.
        if (kept.length !== raw.sourceContentUnitIds.length) {
          scene = { ...scene, sourceContentUnitIds: kept };
        }
      }
      if (!stored) {
        const issues = [...(scene.generationIssues ?? [])];
        for (const source of await storedPinnedScenes()) {
          if (!sameSlideContent(source, scene)) continue;
          for (const mark of pinnedMarksOf(source)) {
            if (!issues.some((issue) => issue.code === mark.code)) issues.push(mark);
          }
        }
        if (issues.length !== (scene.generationIssues ?? []).length) {
          scene = { ...scene, generationIssues: issues };
        }
      }
      let result: { scene: StoredScene; changed: boolean };
      if (stored && sameActivities(stored, scene) && !carriesOpenObligationMark(stored)) {
        // The usual save (a rename, a narration or canvas edit): no activity changed, so
        // nothing is judged and the guide is not read. (A slide with an open obligation is
        // derived again: another slide may cover it by now.)
        result = keepSceneAuthority(stored, scene);
      } else {
        if (sceneCarriesAssessment(stored) || sceneCarriesAssessment(scene)) {
          await reader.ensureGuide();
        }
        let enforced = enforceSceneAuthority(
          stored,
          scene,
          reader.inputsFor(stored ?? scene),
          'save',
        );
        if (enforced.unsatisfied.some(namesBankQuestion)) {
          // L3 correction B2 (owner C-R): this save leaves a pinned bank question's
          // assessment open. Only now is its evidence read: when the row is no longer
          // approved and current, a trusted assessment of the same objective answers it.
          const bankItems = await readRequiredBankEvidence(before.version.tenantId, [
            stored,
            scene,
          ]);
          bankRead.set(sceneId, bankItems);
          enforced = enforceSceneAuthority(
            stored,
            scene,
            { ...reader.inputsFor(stored ?? scene), bankItems },
            'save',
          );
        }
        if (enforced.unsatisfied.some(namesGuideItem)) uncovered.push(sceneId);
        result = enforced;
      }
      settledScenes.set(sceneId, { stored, scene, result, rewritten: scene !== raw });
    }

    // Review findings 4 and 7: ONE pool for this write, so a verified required activity
    // covers one other slide's obligation, whether that slide stays or leaves.
    let pool: CoveragePool | null = null;
    const coveragePool = async (): Promise<CoveragePool> => {
      if (!pool) {
        await reader.ensureGuide();
        const slides: CoverageSlide[] = [];
        const add = (sceneId: string, scene: StoredScene, scope: StoredScene) => {
          if (!sceneCarriesAssessment(scene)) return;
          slides.push(coverageSlideOf(sceneId, scene, reader.inputsFor(scope)));
        };
        for (const [sceneId, entry] of settledScenes) {
          add(sceneId, entry.result.scene, entry.stored ?? entry.scene);
        }
        for (const [sceneId, scene] of await untouchedScenes()) add(sceneId, scene, scene);
        pool = createCoveragePool(slides);
      }
      return pool;
    };

    // A verified required activity for the same book item on another slide answers the
    // obligation: the slide that lost its own is stored without the mark.
    for (const sceneId of uncovered) {
      const entry = settledScenes.get(sceneId)!;
      const shared = await coveragePool();
      entry.result = enforceSceneAuthority(
        entry.stored,
        entry.scene,
        {
          ...reader.inputsFor(entry.stored ?? entry.scene),
          ...(bankRead.has(sceneId) ? { bankItems: bankRead.get(sceneId) } : {}),
        },
        'save',
        (obligation) => shared.claim(obligation, sceneId, true),
      );
    }

    for (const [sceneId, entry] of settledScenes) {
      if (!entry.result.changed && !entry.rewritten) continue;
      await queryable.query(
        'UPDATE document_scenes SET data = $3::jsonb WHERE stage_id = $1 AND id = $2',
        [stageId, sceneId, JSON.stringify(entry.result.scene)],
      );
    }

    // A removed slide takes its marks with it.
    // - A mark of the pinned class (round 3: the ungoverned-output mark only) would be gone
    //   with the slide. The slide may leave only when everything its removal would hide is
    //   still held: a slide that STAYS has the same content and carries the same mark (the
    //   copy the mark followed, or the original of a deleted copy). Every other mark leaves
    //   with its slide, as before this pass.
    // - The slide of a required assessment (met or still open) may leave only when a valid
    //   required activity that stays covers it.
    const staying = async (): Promise<StoredScene[]> => [
      ...[...settledScenes.values()].map((entry) => entry.result.scene),
      ...(await untouchedScenes()).values(),
    ];
    const marked: Array<{ id: string; codes: string[] }> = [];
    const required: string[] = [];
    for (const [sceneId, stored] of before.scenes) {
      if (written.has(sceneId)) continue;
      const codes = pinnedMarkCodesOf(stored);
      if (codes.length > 0 && !pinnedMarksHeldBy(stored, codes, await staying())) {
        marked.push({ id: sceneId, codes });
        continue;
      }
      if (!sceneCarriesAssessment(stored)) continue;
      await reader.ensureGuide();
      const obligations = anchoredRequiredObligations(stored, reader.inputsFor(stored));
      if (obligations.length === 0) continue;
      const shared = await coveragePool();
      if (obligations.some((obligation) => !shared.claim(obligation, sceneId, false))) {
        required.push(sceneId);
      }
    }
    if (marked.length > 0) {
      state.refusal = {
        status: 422,
        code: BLOCKING_ISSUE_SCENE_REMOVED,
        message:
          'this slide was written outside the governed path and still carries that mark; it can be removed only after it is regenerated, or while another slide holds the same content with the same mark. The change was not saved',
        scenes: marked,
      };
      throw new BlockingIssueSceneRemovedError(marked.map((scene) => scene.id));
    }
    if (required.length > 0) {
      state.refusal = {
        status: 422,
        code: REQUIRED_ASSESSMENT_SCENE_REMOVED,
        message:
          'this slide carries the lesson’s required assessment; it can be removed only after a verified required activity for the same objective is on another slide. The change was not saved',
        scenes: required.map((id) => ({ id })),
      };
      throw new RequiredAssessmentSceneRemovedError(required);
    }
  };
}

/**
 * Round 3 (review finding 2): whether the pinned-class marks (`codes`) of a slide that is
 * leaving are still held — a slide that stays has the same content (`sameSlideContent`) and
 * carries every one of them.
 */
function pinnedMarksHeldBy(
  removed: StoredScene,
  codes: readonly string[],
  staying: readonly StoredScene[],
): boolean {
  return staying.some((scene) => {
    const held = pinnedMarkCodesOf(scene);
    return codes.every((code) => held.includes(code)) && sameSlideContent(removed, scene);
  });
}

/**
 * Round 2 (review finding 1): the same two removal rules for a server path that deletes ONE
 * slide of a loaded document outside the editor route (the Agent API's duplicate delete,
 * `delete-duplicate-scene.ts`, which fences the delete on the revisions it read). `null`:
 * the slide may leave (always, for a version that is not the development model).
 */
export async function sceneRemovalRefusal(
  queryable: Queryable,
  version: {
    id: string;
    tenantId: string;
    teachingModel: { key?: string | null; version?: string | null } | null | undefined;
  },
  document: { stage?: unknown; scenes: readonly unknown[]; outline?: unknown },
  sceneId: string,
): Promise<
  | { code: typeof BLOCKING_ISSUE_SCENE_REMOVED; codes: string[] }
  | { code: typeof REQUIRED_ASSESSMENT_SCENE_REMOVED }
  | null
> {
  if (!isDevelopmentTeachingModel(version.teachingModel)) return null;
  const scenes = document.scenes as readonly StoredScene[];
  const removed = scenes.find((scene) => scene.id === sceneId);
  if (!removed) return null;
  const outlines = outlinesOf((document.outline ?? null) as Record<string, unknown> | null);
  const staying = scenes.filter((scene) => scene.id !== sceneId);
  const codes = pinnedMarkCodesOf(removed);
  if (codes.length > 0 && !pinnedMarksHeldBy(removed, codes, staying)) {
    return { code: BLOCKING_ISSUE_SCENE_REMOVED, codes };
  }
  if (!sceneCarriesAssessment(removed)) return null;
  const stage = (document.stage ?? {}) as { language?: unknown; subjectCode?: unknown };
  const reader = stageAuthorityReader(queryable, {
    version: {
      id: version.id,
      tenantId: version.tenantId,
      teachingModel: {
        key: String(version.teachingModel?.key),
        version: String(version.teachingModel?.version),
      },
    },
    language: typeof stage.language === 'string' ? stage.language : null,
    stageSubjectCode: typeof stage.subjectCode === 'string' ? stage.subjectCode : null,
    outlines,
  });
  await reader.ensureGuide();
  const obligations = anchoredRequiredObligations(removed, reader.inputsFor(removed));
  if (obligations.length === 0) return null;
  const pool = createCoveragePool(
    staying
      .filter((scene) => sceneCarriesAssessment(scene))
      .map((scene) => coverageSlideOf(scene.id, scene, reader.inputsFor(scene))),
  );
  return obligations.some((obligation) => !pool.claim(obligation, sceneId, false))
    ? { code: REQUIRED_ASSESSMENT_SCENE_REMOVED }
    : null;
}

/**
 * Round 2 (review finding 3): the stored document of a development-model version, read on
 * the caller's own connection (Submit's transaction, under its `stage_meta` lock) with its
 * live authority marks; `null` for every other version (they are not re-checked there) and
 * for a stage that holds no document.
 */
export async function lockedStageWithDerivedAuthorityIssues(
  queryable: Queryable,
  version: {
    id: string;
    tenantId: string;
    currentStageId: string;
    teachingModel: { key?: string | null; version?: string | null } | null | undefined;
  },
): Promise<{ stage: unknown; scenes: StoredScene[]; outline: unknown } | null> {
  if (!isDevelopmentTeachingModel(version.teachingModel)) return null;
  const stage = await queryable.query<{ data: unknown }>(
    'SELECT data FROM document_stages WHERE id = $1',
    [version.currentStageId],
  );
  const stageData = recordOf(stage.rows[0]?.data);
  if (!stageData) return null;
  return withDerivedAuthorityIssues(queryable, version, {
    stage: stageData,
    scenes: [...(await readScenes(queryable, version.currentStageId)).values()],
    outline: await readOutlineRecord(queryable, version.currentStageId),
  });
}

/**
 * Submit / Approve: the persisted document with every scene's LIVE authority marks (the
 * stored blocking marks stay; `ACTIVITY_AUTHORITY_MISSING` and
 * `ACTIVITY_KEY_UNAUTHORITATIVE` are what the persisted content derives now). The same
 * document object is returned for every stage that is not a development-model package.
 * Nothing is written.
 */
export async function withDerivedAuthorityIssues<
  TDocument extends { stage?: unknown; scenes: readonly unknown[]; outline?: unknown },
>(
  queryable: Queryable,
  version: {
    id: string;
    tenantId: string;
    teachingModel: { key?: string | null; version?: string | null } | null | undefined;
  },
  document: TDocument,
): Promise<TDocument> {
  if (!isDevelopmentTeachingModel(version.teachingModel)) return document;
  const stage = (document.stage ?? {}) as { language?: unknown; subjectCode?: unknown };
  const reader = stageAuthorityReader(queryable, {
    version: {
      id: version.id,
      tenantId: version.tenantId,
      teachingModel: {
        key: String(version.teachingModel?.key),
        version: String(version.teachingModel?.version),
      },
    },
    language: typeof stage.language === 'string' ? stage.language : null,
    stageSubjectCode: typeof stage.subjectCode === 'string' ? stage.subjectCode : null,
    outlines: outlinesOf((document.outline ?? null) as Record<string, unknown> | null),
  });
  // L3 correction B2: readiness reads the evidence the grader reads, so a required bank
  // assessment counts only while that evidence verifies it.
  const bankItems = await readRequiredBankEvidence(
    version.tenantId,
    document.scenes as readonly StoredScene[],
  );
  const inputsFor = (scene: StoredScene): SceneAuthorityInputs => ({
    ...reader.inputsFor(scene),
    bankItems,
  });
  let changed = false;
  const scenes: unknown[] = [];
  const assessed: Array<{ at: number; scene: StoredScene }> = [];
  const uncovered: Array<{ at: number; scene: StoredScene }> = [];
  for (const entry of document.scenes) {
    const scene = entry as StoredScene;
    if (!sceneCarriesAssessment(scene)) {
      scenes.push(entry);
      continue;
    }
    await reader.ensureGuide();
    const result = enforceSceneAuthority(scene, scene, inputsFor(scene), 'check');
    assessed.push({ at: scenes.length, scene });
    if (result.unsatisfied.some(namesGuideItem)) uncovered.push({ at: scenes.length, scene });
    if (result.changed) changed = true;
    scenes.push(result.changed ? result.scene : entry);
  }
  if (uncovered.length > 0) {
    // Review finding 4: a verified required activity for the same book item on another
    // slide answers the obligation (one activity, one other slide, per check).
    const pool = createCoveragePool(
      assessed.map(({ scene }) => coverageSlideOf(scene.id, scene, inputsFor(scene))),
    );
    for (const { at, scene } of uncovered) {
      const result = enforceSceneAuthority(scene, scene, inputsFor(scene), 'check', (obligation) =>
        pool.claim(obligation, scene.id, true),
      );
      if (result.changed) changed = true;
      scenes[at] = result.changed ? result.scene : document.scenes[at];
    }
  }
  return changed ? ({ ...document, scenes } as TDocument) : document;
}
