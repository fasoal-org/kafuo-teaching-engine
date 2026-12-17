/**
 * A-34 / A-34b (27 Nov 2026): a finished AI review is a verdict on what its reviewer READ
 * of the Stage. It goes stale only when that changes -- a text edit, a reordered, added
 * or deleted slide -- never on a save that changed nothing or an editor auto-height pass.
 * Submit and Approve refuse PACKAGE_REVIEW_STALE; a legacy row with no revision is stale
 * (fail closed); Regenerate flagged asks ONE fresh review that only reviews. Every
 * Teaching Model. A PGlite database, no model call.
 */
import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ensureDocumentSchema } from '@openmaic/storage/document/pg';
import { readStageFreshnessManifest } from '@openmaic/storage';
import type { ConnectableQueryable } from '@openmaic/storage/server/reference';

import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
import type { AppStage } from '@/lib/document-store/persistence-types';
import { createOwnerBoundDocumentStore } from '@/lib/persistence/owner-bound-document-store';
import { ensureStageMetaSchema } from '@/lib/persistence/stage-meta';
import {
  ensureTeachingPackageSchema,
  insertAttempt,
  insertVersion,
  upsertContentUnits,
} from '@/lib/persistence/teaching-package';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import {
  PACKAGE_REVIEW_FINDINGS_OPEN,
  openReviewFindingsWarnings,
} from '@/lib/server/teaching-package/review-findings-warning';
import {
  intentFindingGate,
  readStageScenesOn,
  refuseStaleReview,
  reviewIsStale,
} from '@/lib/server/teaching-package/package-review-freshness';
import {
  refuseUnacceptedGateWarnings,
  teachingIntentWarningSource,
  WARNING_SOURCES,
} from '@/lib/server/teaching-package/gate-warning-sources';
import { resolveGateWarnings } from '@/lib/server/teaching-package/gate-warnings';
import { sceneMaterialFingerprint } from '@/lib/server/teaching-package/alignment';
import {
  TEACHING_INTENT_DROPPED,
  TEACHING_INTENT_FINDING_OPEN,
  TEACHING_INTENT_NOT_VOICED,
  TEACHING_INTENT_ORDER,
  teachingIntentWarnings,
} from '@/lib/server/teaching-package/teaching-intent-warnings';
import {
  reviewBaselineOf,
  reviewInputDigest,
  reviewSlidesOf,
  sceneEditDigest,
} from '@/lib/server/teaching-package/package-review-input';
import { runPackageReview } from '@/lib/server/teaching-package/package-review';
import {
  queueFlaggedSlideRefix,
  refixReviewId,
  reaskReviewId,
  seedRefixFindings,
} from '@/lib/server/teaching-package/package-review-refix';
import {
  listScientificIssueReportsForVersion,
  persistScientificIssueReports,
} from '@/lib/server/teaching-package/scientific-issue-reports';
import { refuseUnverifiedScientificIssueReports } from '@/lib/server/teaching-package/lifecycle';
import {
  claimReview,
  finishReview,
  insertQueuedReview,
  packageReviewWire,
  readPackageReview,
  saveReviewProgress,
  type PackageReview,
  type StoredFinding,
  type StoredFix,
} from '@/lib/server/teaching-package/package-review-store';
import { teachingPackageStageGuardFence } from '@/lib/server/teaching-package/stage-guard';
import type { AppScene } from '@/lib/types/stage';
import { makeDocument, makeSlideScene } from '../agent-runtime/_stage-fixtures';

class PGlitePool {
  constructor(readonly db: PGlite) {}

  query(text: string, params?: unknown[]) {
    return this.db.query(text, params);
  }

  async connect() {
    return {
      query: (text: string, params?: unknown[]) => this.db.query(text, params),
      release() {},
    };
  }

  async end() {
    await this.db.close();
  }
}

const TENANT = 'tenant-a34';
const STAGE = 'stage-a34';
const VERSION = 'tpv-a34';
const ITEM = { type: 'lesson' as const, id: '226' };

describe('A-34b: a verdict is stale only when what the reviewer reads changed', () => {
  let pool: PGlitePool;
  const qp = () => pool as never;
  const cp = () => pool as unknown as ConnectableQueryable;

  const currentRev = async () => (await readStageFreshnessManifest(STAGE, qp()))?.rev ?? 0;
  const liveDigest = async () => reviewInputDigest(await readStageScenesOn(qp(), STAGE));
  const version = { id: VERSION, tenantId: TENANT, currentStageId: STAGE, status: 'draft' };
  const refuse = async () => refuseStaleReview(qp(), version, await currentRev());
  const setStatus = (status: string) =>
    pool.query(`UPDATE teaching_package_versions SET status = $2 WHERE id = $1`, [VERSION, status]);

  beforeEach(async () => {
    const db = new PGlite();
    await db.waitReady;
    pool = new PGlitePool(db);
    await ensureDocumentSchema(qp());
    await ensureStageMetaSchema(qp());
    await ensureTeachingPackageSchema(qp());
    const store = createOwnerBoundDocumentStore<AppScene, AppStage>({
      pool,
      ownerId: TEACHING_PACKAGE_STAGE_OWNER,
      validateScene: validateAppScene,
      validateStage: validateAppStage,
      mutationFence: teachingPackageStageGuardFence(),
    });
    await store.saveDocument(
      makeDocument(STAGE, 'A-34', [
        makeSlideScene('scene-1', STAGE, 1),
        makeSlideScene('scene-2', STAGE, 2),
      ]),
    );
    // A text box on the first slide, the way a generated slide carries one.
    await pool.query(
      `UPDATE document_scenes
          SET data = jsonb_set(data, '{content,canvas,elements}',
            '[{"id":"t1","type":"text","content":"<p>الماء يغلي عند 100</p>",
               "left":10,"top":10,"width":400,"height":60}]'::jsonb)
        WHERE stage_id = $1 AND id = 'scene-1'`,
      [STAGE],
    );
    await insertVersion(qp(), {
      id: VERSION,
      aggregate: { tenantId: TENANT, learningItem: ITEM },
      version: 1,
      status: 'draft',
      currentStageId: STAGE,
      // g5.v11: the rule is approval safety, not planner text -- every Teaching Model.
      teachingModel: { key: 'g5', version: 'g5.v11' },
      now: 1,
    });
  });

  afterEach(async () => {
    await pool.end();
  });

  /** A review of the Stage that finished `status`, about the Stage as it is now, or none. */
  async function finished(
    status: 'passed' | 'needs_teacher' | 'unavailable',
    about: 'now' | 'none' | { rev: number | null; digest: string | null } = 'now',
    id = 'tpr-a34',
    findings: StoredFinding[] = [],
  ): Promise<PackageReview> {
    await insertQueuedReview(qp(), {
      id,
      aggregate: { tenantId: TENANT, learningItem: ITEM },
      versionId: VERSION,
      attemptId: `tpa-${id}`,
      stageId: STAGE,
      subjectCode: null,
      now: 2,
    });
    await claimReview(qp(), id, { workerId: 'w', now: 3, leaseMs: 60_000 });
    // Its first answer is stored (an unavailable one never got one).
    if (status !== 'unavailable') {
      await pool.query(`UPDATE teaching_package_reviews SET reviewed_at = 3 WHERE id = $1`, [id]);
    }
    const verdict =
      about === 'now'
        ? { reviewedStageRev: await currentRev(), reviewedStageDigest: await liveDigest() }
        : about === 'none'
          ? { reviewedStageRev: null, reviewedStageDigest: null }
          : { reviewedStageRev: about.rev, reviewedStageDigest: about.digest };
    const done = await finishReview(qp(), id, 'w', { status, findings, fixes: [], ...verdict }, 4);
    return done!;
  }

  const update = (sql: string) =>
    pool.query(`UPDATE document_scenes SET ${sql} WHERE stage_id = $1 AND id = 'scene-1'`, [STAGE]);
  const editText = () =>
    update(
      `data = jsonb_set(data, '{content,canvas,elements,0,content}', '"<p>الماء يغلي عند 90</p>"')`,
    );

  it('the run’s reader and the gate’s reader give one review input for one Stage', async () => {
    // The job stamps from the document store's slides; Submit reads them on its transaction.
    const { loadLiveScenes } = await import('@/lib/server/teaching-package/package-review');
    const loaded = (await loadLiveScenes(cp(), STAGE))!;
    expect(reviewInputDigest(loaded)).toBe(await liveDigest());
  });

  it('the finish stores the revision and the review input on the TE row only', async () => {
    const review = await finished('passed');
    expect(review.reviewedStageRev).toBe(await currentRev());
    expect(review.reviewedStageDigest).toBe(await liveDigest());
    expect(packageReviewWire(review)).not.toHaveProperty('reviewedStageRev');
    expect(packageReviewWire(review)).not.toHaveProperty('reviewedStageDigest');
    await expect(refuse()).resolves.toBeUndefined();
  });

  it('a save that changed nothing moves the revision but stays fresh', async () => {
    const review = await finished('passed');
    await update(`data = data`);
    expect(await currentRev()).toBeGreaterThan(review.reviewedStageRev!);
    await expect(refuse()).resolves.toBeUndefined();
  });

  it('an auto-height pass (a text box’s size only) stays fresh; so do a move and a restyle', async () => {
    await finished('passed');
    await update(`data = jsonb_set(data, '{content,canvas,elements,0,height}', '84')`);
    await update(`data = jsonb_set(data, '{content,canvas,elements,0,top}', '30')`);
    await update(
      `data = jsonb_set(data, '{content,canvas,elements,0,content}',
         '"<p style=\\"line-height:1.5\\">الماء يغلي عند 100</p>"')`,
    );
    await expect(refuse()).resolves.toBeUndefined();
  });

  it('a text edit after a passed review: STALE (409) with both revisions', async () => {
    const review = await finished('passed');
    await editText();
    await expect(refuse()).rejects.toMatchObject({
      code: 'PACKAGE_REVIEW_STALE',
      status: 409,
      details: { reviewedStageRev: review.reviewedStageRev, currentRev: await currentRev() },
    });
  });

  it('a deleted slide is stale', async () => {
    await finished('passed');
    await pool.query(`DELETE FROM document_scenes WHERE stage_id = $1 AND id = 'scene-2'`, [STAGE]);
    await expect(refuse()).rejects.toMatchObject({ code: 'PACKAGE_REVIEW_STALE' });
  });

  it('a reorder is stale', async () => {
    await finished('passed');
    await pool.query(
      `UPDATE document_scenes
          SET scene_order = CASE id WHEN 'scene-1' THEN 2 ELSE 1 END,
              data = jsonb_set(data, '{order}', CASE id WHEN 'scene-1' THEN '2' ELSE '1' END::jsonb)
        WHERE stage_id = $1`,
      [STAGE],
    );
    await expect(refuse()).rejects.toMatchObject({ code: 'PACKAGE_REVIEW_STALE' });
  });

  it('a legacy row is stale: fail closed (no revision, or no review input)', async () => {
    await finished('passed', 'none');
    await expect(refuse()).rejects.toMatchObject({
      code: 'PACKAGE_REVIEW_STALE',
      details: { reviewedStageRev: null },
    });
    const sameRev = { status: 'passed' as const, reviewedStageRev: 3, reviewedStageDigest: null };
    expect(await reviewIsStale(sameRev, 3, async () => 'x')).toBe(true);
  });

  it('not this gate’s to refuse: no review, a review on its way, an unavailable one', async () => {
    await expect(refuse()).resolves.toBeUndefined();
    await insertQueuedReview(qp(), {
      id: 'tpr-queued',
      aggregate: { tenantId: TENANT, learningItem: ITEM },
      versionId: VERSION,
      attemptId: 'tpa-queued',
      stageId: STAGE,
      subjectCode: null,
      now: 2,
    });
    await expect(refuse()).resolves.toBeUndefined();
    const never = async () => {
      throw new Error('the live Stage is read only when the revision moved');
    };
    const of = (status: PackageReview['status'], rev: number | null) => ({
      status,
      reviewedStageRev: rev,
      reviewedStageDigest: rev === null ? null : 'd',
    });
    expect(await reviewIsStale(of('unavailable', null), 3, never)).toBe(false);
    expect(await reviewIsStale(of('running', null), 3, never)).toBe(false);
    expect(await reviewIsStale(of('needs_teacher', 3), 3, never)).toBe(false);
    expect(await reviewIsStale(of('fixed', 2), 3, async () => 'd')).toBe(false);
    expect(await reviewIsStale(of('fixed', 2), 3, async () => 'other')).toBe(true);
  });

  async function press(key = 'learning_item_tp_command:226:regeneration:stamp:1:k') {
    return queueFlaggedSlideRefix(
      cp(),
      { tenantId: TENANT, versionId: VERSION, idempotencyKey: key },
      { now: () => 9 },
    );
  }

  it.each(['unavailable', 'passed'] as const)(
    'replays a delayed A after B without replacing B or paying again (%s)',
    async (status) => {
      await finished(status, 'none');
      const first = await press('A');
      const finish = async (id: string) => {
        await claimReview(qp(), id, { workerId: 'worker', now: 10, leaseMs: 60_000 });
        return finishReview(
          qp(),
          id,
          'worker',
          {
            status,
            findings: [],
            fixes: [],
            ...(status === 'unavailable' ? { errorCode: 'REVIEW_FAILED' } : {}),
            reviewedStageRev: null,
            reviewedStageDigest: null,
          },
          11,
        );
      };
      const accepted = await finish(first.review.id);
      const other = await press('B');
      expect(other.replayed).toBe(false);
      const latest = await finish(other.review.id);
      expect(latest?.id).not.toBe(accepted?.id);

      const delayed = await press('A');
      expect(delayed.replayed).toBe(true);
      expect(delayed.previousReviewId).toBeNull();
      expect(delayed.review).toEqual(accepted);
      expect(await readPackageReview(qp(), other.review.id, { tenantId: TENANT })).toEqual(latest);
      expect(await press('B')).toMatchObject({ replayed: true, review: latest });

      const next = await press('C');
      expect(next.replayed).toBe(false);
      expect(await press('A')).toMatchObject({ replayed: true, review: accepted });
      expect(await readPackageReview(qp(), next.review.id, { tenantId: TENANT })).toEqual(
        next.review,
      );
    },
  );

  it('uses an archived verdict before its completion event and refuses a legacy key with only an event', async () => {
    await finished('passed', 'none', refixReviewId(TENANT, VERSION, 'old'));
    const current = await press('next');
    for (const [id, sequence] of [
      [current.previousReviewId, 1],
      [reaskReviewId(TENANT, VERSION, 'legacy'), 2],
    ] as const) {
      await pool.query(
        `INSERT INTO teaching_package_webhook_deliveries
         (id, tenant_id, learning_item_type, learning_item_id, sequence, event_type, occurred_at,
          payload, status, next_attempt_at)
         VALUES ($1, $2, $3, $4, $5, 'teaching_package.review_completed', 1, $6, 'delivered', 1)`,
        [
          `event-${sequence}`,
          TENANT,
          ITEM.type,
          ITEM.id,
          sequence,
          { review: { id, versionId: VERSION } },
        ],
      );
    }
    expect(await press('old')).toMatchObject({
      replayed: true,
      review: { id: current.previousReviewId, status: 'passed' },
    });
    await expect(press('legacy')).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    expect(await readPackageReview(qp(), current.review.id, { tenantId: TENANT })).toEqual(
      current.review,
    );
  });

  it('never reuses an accepted key from a different Stage or exposes its review', async () => {
    await finished('passed', 'none', refixReviewId(TENANT, VERSION, 'other-stage'));
    await pool.query(`UPDATE teaching_package_reviews SET stage_id = 'former-stage'`);
    await expect(press('other-stage')).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    await expect(press('fresh')).rejects.toMatchObject({ code: 'PACKAGE_REVIEW_NOT_READY' });
  });

  it('a press on a stale verdict asks ONE fresh review that only reviews; then Submit waits for it', async () => {
    const done = await finished('passed');
    await editText();
    const queued = await press();
    expect(queued).toMatchObject({ previousReviewId: done.id, sceneIds: [], replayed: false });
    expect(queued.review).toMatchObject({
      status: 'queued',
      findings: [],
      fixes: [],
      reviewedAt: null,
      summary: null,
      reviewedStageRev: null,
      reviewedStageDigest: null,
    });
    // A `tpr-rf-` id: its run is a first review that only reviews (`isPressedFirstReview`).
    expect(queued.review.id.startsWith('tpr-rf-')).toBe(true);
    const row = await readPackageReview(qp(), queued.review.id, { tenantId: TENANT });
    expect(row).toMatchObject({ status: 'queued', reviewedAt: null });
    // The fresh review is on its way: not stale, and another press is "in progress".
    await expect(refuse()).resolves.toBeUndefined();
    await expect(press('another-key')).rejects.toMatchObject({
      code: 'PACKAGE_REVIEW_IN_PROGRESS',
    });
  });

  it('a press on a legacy row asks the fresh review too', async () => {
    await finished('passed', 'none');
    const queued = await press();
    expect(queued.review).toMatchObject({ status: 'queued', reviewedAt: null, findings: [] });
  });

  it('a press after a save that changed nothing keeps the old path (nothing to regenerate)', async () => {
    await finished('passed');
    await update(`data = data`);
    await expect(press()).rejects.toMatchObject({ code: 'NO_REGENERABLE_SLIDES' });
  });

  it('HIGH-1: a rejected version a teacher edits gets its fresh review from a press', async () => {
    const done = await finished('passed');
    await setStatus('rejected');
    await editText();
    const queued = await press();
    expect(queued).toMatchObject({ previousReviewId: done.id, sceneIds: [], replayed: false });
    expect(queued.review).toMatchObject({ status: 'queued', reviewedAt: null, findings: [] });
  });

  it('MEDIUM-1: no press opens on a version in review; the refusal names Start Edit first', async () => {
    await finished('passed', 'none');
    await setStatus('in_review');
    await expect(press()).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    await expect(
      refuseStaleReview(qp(), { ...version, status: 'in_review' }, await currentRev()),
    ).rejects.toMatchObject({
      code: 'PACKAGE_REVIEW_STALE',
      details: { remedy: 'start_edit_then_regenerate_flagged' },
      message: expect.stringContaining('start an edit'),
    });
    await expect(refuse()).rejects.toMatchObject({
      details: { remedy: 'regenerate_flagged' },
    });
    await expect(
      refuseStaleReview(qp(), { ...version, status: 'rejected' }, await currentRev()),
    ).rejects.toMatchObject({ details: { remedy: 'regenerate_flagged' } });
  });

  it('GTP V1.1 D2: an open AP1 or AP4 on a fresh verdict refuses Submit and Approve; fixed, other checks or a stale verdict do not', async () => {
    const apFinding = (
      id: string,
      check: StoredFinding['check'],
      status: StoredFinding['status'],
    ): StoredFinding => ({
      id,
      targetId: 'scene-1',
      targetTitle: 't',
      targetOrder: 1,
      check,
      severity: 'high',
      bookEvidence: { quote: '', unitId: null },
      whatIsWrong: 'w',
      fixNote: 'n',
      status,
      teacherReason: check === 'AP1' ? 'TEACHING_NOTE' : null,
    });
    await finished('needs_teacher', 'now', 'tpr-ap', [
      apFinding('f1', 'AP1', 'open'),
      apFinding('f2', 'AP4', 'fixed'),
      apFinding('f3', 'AP2', 'open'),
      apFinding('f4', 'AP4', 'open'),
    ]);
    await expect(refuse()).rejects.toMatchObject({
      code: 'PACKAGE_REVIEW_INTENT_OPEN',
      status: 409,
      details: { findingIds: ['f1', 'f4'], sceneIds: ['scene-1'], remedy: 'regenerate_flagged' },
    });
    await expect(
      refuseStaleReview(qp(), { ...version, status: 'in_review' }, await currentRev()),
    ).rejects.toMatchObject({
      code: 'PACKAGE_REVIEW_INTENT_OPEN',
      details: { remedy: 'start_edit_then_regenerate_flagged' },
    });
    // A stale verdict is refused as stale first (its findings are of another Stage).
    await editText();
    await expect(refuse()).rejects.toMatchObject({ code: 'PACKAGE_REVIEW_STALE' });
  });

  it('GTP V1.1 D2: only open AP1/AP4 refuse; an unavailable review is not this gate’s', async () => {
    const open = (check: StoredFinding['check']): StoredFinding => ({
      id: `f-${check}`,
      targetId: 'scene-2',
      targetTitle: 't',
      targetOrder: 2,
      check,
      severity: 'medium',
      bookEvidence: { quote: '', unitId: null },
      whatIsWrong: 'w',
      fixNote: 'n',
      status: 'open',
      teacherReason: null,
    });
    await finished('needs_teacher', 'now', 'tpr-other', [open('AP2'), open('AP3'), open('AP5')]);
    await expect(refuse()).resolves.toBeUndefined();
    await finished('unavailable', 'now', 'tpr-unavailable', [open('AP1')]);
    await expect(refuse()).resolves.toBeUndefined();
  });

  const intentFinding = (
    id: string,
    check: StoredFinding['check'],
    teacherReason: StoredFinding['teacherReason'],
    heldFor?: StoredFinding['heldFor'],
  ): StoredFinding => ({
    id,
    targetId: 'scene-1',
    targetTitle: 'Opening',
    targetOrder: 1,
    check,
    severity: 'high',
    bookEvidence: { quote: '', unitId: null },
    whatIsWrong: 'w',
    fixNote: 'n',
    status: 'open',
    teacherReason,
    ...(heldFor ? { heldFor } : {}),
  });
  const intentContext = (teachingModelVersion = 'g5.v16', gate: 'submit' | 'approve' = 'submit') =>
    ({
      gate,
      version: {
        ...version,
        teachingModel: { key: 'g5', version: teachingModelVersion },
      },
      queryable: qp(),
      scenes: () => readStageScenesOn(qp(), STAGE),
    }) as never;

  it('GTP V1.1 D2-review B1: a refused AP1/AP4 is one the real press regenerates or re-checks; an audio failure is neither refused nor warned', async () => {
    const slides = reviewSlidesOf(await readStageScenesOn(qp(), STAGE));
    const reasons: StoredFinding['teacherReason'][] = [
      null,
      'NOT_ATTEMPTED',
      'STILL_WRONG',
      'VERSION_CHANGED',
      'TEACHING_NOTE',
      'NARRATION_AUDIO_FAILED',
      'REGENERATION_REFUSED',
      'BANK_QUIZ_NOT_REGENERABLE',
      'S5_TEACHER_ONLY',
      'REREVIEW_UNAVAILABLE',
    ];
    const helds: Array<StoredFinding['heldFor'] | undefined> = [
      undefined,
      'recheck',
      'audio',
      'person',
    ];
    const fixSets = (id: string): StoredFix[][] =>
      [
        [],
        [
          {
            sceneId: 'scene-1',
            findingIds: [id],
            outcome: 'still_wrong',
            code: 'REREVIEW_UNAVAILABLE',
          },
        ],
        [
          {
            sceneId: 'scene-1',
            findingIds: [id],
            outcome: 'stopped',
            code: 'REREVIEW_FIGURES_HELD',
          },
        ],
        [
          {
            sceneId: 'scene-1',
            findingIds: [id],
            outcome: 'stopped',
            code: 'REREVIEW_FIGURES_HELD',
            retryForFigures: [id],
          },
        ],
      ] as unknown as StoredFix[][];
    let refused = 0;
    for (const check of ['AP1', 'AP4'] as const) {
      for (const reason of reasons) {
        for (const held of helds) {
          for (const failed of [false, true]) {
            for (const fixes of fixSets('f')) {
              const finding = {
                ...intentFinding('f', check, reason, held),
                ...(failed ? { recheckFailed: true as const } : {}),
              };
              const gate = intentFindingGate(finding, fixes, slides);
              if (reason === 'NARRATION_AUDIO_FAILED') expect(gate).toBe('none');
              if (gate === 'refuse') {
                refused += 1;
                expect(seedRefixFindings([finding], slides, new Map(), fixes).sceneIds).toEqual([
                  'scene-1',
                ]);
              }
            }
          }
        }
      }
    }
    expect(refused).toBeGreaterThan(0);
    // Tried once already: never refused again (the warning path is the exit).
    expect(intentFindingGate(intentFinding('f', 'AP4', 'STILL_WRONG'), [], slides)).toBe('warn');
    // M2: a re-check-only press that failed once moves the finding to the warning path.
    const recheck = intentFinding('f', 'AP4', 'REREVIEW_UNAVAILABLE', 'recheck');
    expect(intentFindingGate(recheck, [], slides)).toBe('refuse');
    expect(intentFindingGate({ ...recheck, recheckFailed: true }, [], slides)).toBe('warn');
    // VERSION_CHANGED: the press retries it, so the gate refuses (they agree now).
    expect(intentFindingGate(intentFinding('f', 'AP4', 'VERSION_CHANGED'), [], slides)).toBe(
      'refuse',
    );
  });

  it('GTP V1.1 D2-review B1: an AP4 whose content was fixed but whose audio failed neither refuses nor warns', async () => {
    await finished('needs_teacher', 'now', 'tpr-audio', [
      intentFinding('f1', 'AP4', 'NARRATION_AUDIO_FAILED'),
    ]);
    await expect(refuse()).resolves.toBeUndefined();
    expect(await teachingIntentWarnings(intentContext())).toEqual([]);
  });

  it('GTP V1.1 D2-review B1: the warning path clears: Submit’s warning gate passes once each warning is accepted', async () => {
    await finished('needs_teacher', 'now', 'tpr-accept', [
      intentFinding('f1', 'AP1', 'STILL_WRONG'),
    ]);
    const v16 = { ...version, teachingModel: { key: 'g5', version: 'g5.v16' } } as never;
    await expect(refuseUnacceptedGateWarnings(qp(), 'submit', v16)).rejects.toMatchObject({
      code: 'WARNING_ACCEPTANCE_REQUIRED',
    });
    // 17 Dec 2026: Submit also raises the one warning for the review's open HIGH findings.
    const warnings = [
      ...(await teachingIntentWarnings(intentContext())),
      ...(await openReviewFindingsWarnings(intentContext())),
    ];
    expect(warnings.map((warning) => warning.code)).toEqual([
      TEACHING_INTENT_FINDING_OPEN,
      PACKAGE_REVIEW_FINDINGS_OPEN,
    ]);
    const acceptances = warnings.map((warning, index) => ({
      acceptanceId: `acc-${index}`,
      code: warning.code,
      accepterRole: warning.accepterRole,
      scope: warning.scope,
    }));
    await expect(
      refuseUnacceptedGateWarnings(qp(), 'submit', v16, acceptances),
    ).resolves.toBeUndefined();
    await expect(refuse()).resolves.toBeUndefined();
  });

  it('decision 5: an open HIGH finding is one Approve warning for the reviewer; low and medium never raise it', async () => {
    const context = (gate: 'submit' | 'approve') => intentContext('g5.v16', gate);
    // No finished review: nothing to decide here (the backend refuses a missing review).
    expect(await openReviewFindingsWarnings(context('approve'))).toEqual([]);

    // The helper stamps every review at the same time, so the newest is the highest id.
    await finished('needs_teacher', 'now', 'tpr-1-low', [
      { ...intentFinding('f1', 'S4', 'REGENERATION_REFUSED'), severity: 'low' },
      { ...intentFinding('f2', 'S6', 'REGENERATION_REFUSED'), severity: 'medium' },
    ]);
    expect(await openReviewFindingsWarnings(context('approve'))).toEqual([]);

    await finished('needs_teacher', 'now', 'tpr-2-high', [
      intentFinding('f1', 'S3', 'REGENERATION_REFUSED'),
      { ...intentFinding('f2', 'S4', 'REGENERATION_REFUSED'), severity: 'low' },
      { ...intentFinding('f3', 'S1', null), status: 'fixed' },
    ]);
    const [warning, ...rest] = await openReviewFindingsWarnings(context('approve'));
    expect(rest).toEqual([]);
    expect(warning).toMatchObject({
      code: PACKAGE_REVIEW_FINDINGS_OPEN,
      gate: 'approve',
      scope: { kind: 'review', sceneIds: [], unitIds: [], key: 'tpr-2-high' },
      messageKey: 'teachingPackage.warnings.reviewFindingsOpen',
      params: { open: 2, high: 1 },
      accepterRole: 'reviewer',
      reasonRequired: false,
    });
    expect(warning!.scope.digest).toHaveLength(22);
    // Owner, 17 Dec 2026: the teacher's approval approves the package, so Submit raises the
    // same warning, with the same scope, for the teacher.
    const [atSubmit, ...others] = await openReviewFindingsWarnings(context('submit'));
    expect(others).toEqual([]);
    expect(atSubmit).toMatchObject({
      code: PACKAGE_REVIEW_FINDINGS_OPEN,
      gate: 'submit',
      accepterRole: 'teacher',
      scope: warning!.scope,
    });
    expect(WARNING_SOURCES.approve).toContain(openReviewFindingsWarnings);
    expect(WARNING_SOURCES.submit).toContain(openReviewFindingsWarnings);

    // A new review of the same Stage is a new decision.
    await finished('needs_teacher', 'now', 'tpr-3-next', [
      intentFinding('f1', 'S3', 'REGENERATION_REFUSED'),
    ]);
    const [next] = await openReviewFindingsWarnings(context('approve'));
    expect(next!.scope.key).toBe('tpr-3-next');
    expect(next!.scope.digest).not.toBe(warning!.scope.digest);
  });

  it('GTP V1.1 D2 follow-up: after its one regeneration an AP1/AP4 is an acceptable warning, not a refusal', async () => {
    await finished('needs_teacher', 'now', 'tpr-still', [
      intentFinding('f1', 'AP1', 'STILL_WRONG'),
      intentFinding('f2', 'AP4', 'REREVIEW_UNAVAILABLE', 'person'),
    ]);
    await expect(refuse()).resolves.toBeUndefined();
    const warnings = await teachingIntentWarnings(intentContext());
    expect(warnings.map((warning) => [warning.code, warning.scope.key])).toEqual([
      [TEACHING_INTENT_FINDING_OPEN, 'tpr-still:f1'],
      [TEACHING_INTENT_FINDING_OPEN, 'tpr-still:f2'],
    ]);
    expect(warnings[0]).toMatchObject({
      messageKey: 'teachingPackage.warnings.teachingIntentFindingOpen',
      message: expect.stringContaining('slide 1 ("Opening")'),
      accepterRole: 'teacher',
      reasonRequired: true,
      scope: { kind: 'slides', sceneIds: ['scene-1'] },
    });
    expect((await teachingIntentWarnings(intentContext('g5.v16', 'approve')))[0]).toMatchObject({
      accepterRole: 'reviewer',
    });
    // An acceptance with a reason covers it until the slide changes.
    const acceptances = warnings.map((warning, index) => ({
      acceptanceId: `acc-${index}`,
      code: warning.code,
      accepterRole: warning.accepterRole,
      scope: warning.scope,
    }));
    expect(resolveGateWarnings(warnings, acceptances).every((warning) => warning.accepted)).toBe(
      true,
    );
    expect(await teachingIntentWarnings(intentContext('g5.v15'))).toEqual([]);
    expect(WARNING_SOURCES.submit).toContain(teachingIntentWarningSource);
    expect(WARNING_SOURCES.approve).toContain(teachingIntentWarningSource);
    // A stale verdict raises no warning: it is refused as stale.
    await editText();
    expect(await teachingIntentWarnings(intentContext())).toEqual([]);
  });

  it('GTP V1.1 D2-review M1/m1/m2: with no finished review, only an EDITED slide’s unvoiced intent and an order an edit broke are warnings; each clears', async () => {
    await pool.query(
      `INSERT INTO document_outlines (stage_id, data) VALUES ($1, $2::jsonb)
         ON CONFLICT (stage_id) DO UPDATE SET data = EXCLUDED.data`,
      [
        STAGE,
        JSON.stringify({
          outlines: [
            {
              id: 'p1',
              // Q9 is never resolved by the plan itself: a plan-inherent diagnostic.
              description:
                'Open. [open Q9: where does heat go?] [open Q1: why does the ball slow down?]',
            },
            { id: 'p2', description: 'Answer. [resolve Q1]' },
          ],
        }),
      ],
    );
    const narrate = (sceneId: string, outlineId: string, text: string) =>
      pool.query(
        `UPDATE document_scenes
            SET data = jsonb_set(jsonb_set(data, '{outlineId}', to_jsonb($2::text)),
                                 '{actions}', jsonb_build_array(jsonb_build_object(
                                   'id', 'a-' || $3::text, 'type', 'speech', 'text', $3::text)))
          WHERE stage_id = $1 AND id = $4`,
        [STAGE, outlineId, text, sceneId],
      );
    /** The generation baseline a governed run stamps (its material fingerprint, as is). */
    const stampGenerated = async () => {
      for (const scene of await readStageScenesOn(qp(), STAGE)) {
        await pool.query(
          `UPDATE document_scenes SET data = jsonb_set(data, '{alignmentBaseline}', $3::jsonb)
            WHERE stage_id = $1 AND id = $2`,
          [
            STAGE,
            scene.id,
            JSON.stringify({
              classification: 'instructional',
              fingerprint: sceneMaterialFingerprint(scene),
              establishedAt: 1,
              origin: 'generation',
            }),
          ],
        );
      }
    };
    const v16 = { ...version, teachingModel: { key: 'g5', version: 'g5.v16' } } as never;
    const codes = async () => (await teachingIntentWarnings(intentContext())).map((w) => w.code);
    const acceptAll = async () =>
      (await teachingIntentWarnings(intentContext())).map((warning, index) => ({
        acceptanceId: `acc-${index}`,
        code: warning.code,
        accepterRole: warning.accepterRole,
        scope: warning.scope,
      }));
    const passesOnceAccepted = async () => {
      await expect(refuseUnacceptedGateWarnings(qp(), 'submit', v16)).rejects.toMatchObject({
        code: 'WARNING_ACCEPTANCE_REQUIRED',
      });
      await expect(
        refuseUnacceptedGateWarnings(qp(), 'submit', v16, await acceptAll()),
      ).resolves.toBeUndefined();
    };
    await narrate('scene-1', 'p1', 'Today we study friction.');
    await narrate('scene-2', 'p2', 'Now we know why the ball slows down.');
    await stampGenerated();
    // As generated (its run checked it), and the plan's own unresolved Q9: nothing raised.
    expect(await codes()).toEqual([]);
    // A person edits scene-1: it no longer says Q9 or Q1 -- one warning, ids sorted (m1).
    await narrate('scene-1', 'p1', 'We study friction now.');
    const [notVoiced] = await teachingIntentWarnings(intentContext());
    expect(notVoiced).toMatchObject({
      code: TEACHING_INTENT_NOT_VOICED,
      scope: { sceneIds: ['scene-1'], key: 'scene-1:not-voiced:Q1,Q9' },
      params: { intentIds: 'Q1,Q9' },
    });
    expect(await codes()).toEqual([TEACHING_INTENT_NOT_VOICED]);
    await passesOnceAccepted();
    // Voiced again by the edit: nothing raised.
    await narrate('scene-1', 'p1', 'Why does the ball slow down, and where does heat go?');
    expect(await codes()).toEqual([]);
    // An edit takes the resolve slide out of the plan's place: Q1 is now unresolved.
    await narrate('scene-2', 'p-extra', 'Now we know why the ball slows down.');
    const order = await teachingIntentWarnings(intentContext());
    expect(order.map((w) => [w.code, w.params?.intentId, w.params?.diagnostic])).toEqual([
      [TEACHING_INTENT_ORDER, 'Q1', 'INTENT_UNRESOLVED'],
    ]);
    expect(order[0]!.message).toContain('The planned question Q1');
    await passesOnceAccepted();
    // EXPECTATION CHANGED by the D2-rereview M-B ruling (it reverses this part of M1): a
    // review queued (or running) does not hold Submit or Approve, so the edited slide's
    // NOT_VOICED and the edit-made ORDER stay raised, with the after-fix note (B2).
    await narrate('scene-1', 'p1', 'We study friction now.');
    await pool.query(
      `UPDATE document_scenes SET data = jsonb_set(data, '{generationIssues}', $2::jsonb)
        WHERE stage_id = $1 AND id = 'scene-2'`,
      [STAGE, JSON.stringify([{ code: 'INTENT_DROPPED_AFTER_FIX', message: 'x' }])],
    );
    await insertQueuedReview(qp(), {
      id: 'tpr-q1',
      aggregate: { tenantId: TENANT, learningItem: ITEM },
      versionId: VERSION,
      attemptId: 'tpa-tpr-q1',
      stageId: STAGE,
      subjectCode: null,
      now: 2,
    });
    expect(await codes()).toEqual([
      TEACHING_INTENT_DROPPED,
      TEACHING_INTENT_NOT_VOICED,
      TEACHING_INTENT_ORDER,
    ]);
    // Submit and Approve both ask for these to be accepted; accepted, both pass, and nothing
    // waits for the review (a stuck queue is never a dead end).
    await expect(refuse()).resolves.toBeUndefined();
    for (const gate of ['submit', 'approve'] as const) {
      await expect(refuseUnacceptedGateWarnings(qp(), gate, v16)).rejects.toMatchObject({
        code: 'WARNING_ACCEPTANCE_REQUIRED',
      });
      const accepted = (await teachingIntentWarnings(intentContext('g5.v16', gate))).map(
        (warning, index) => ({
          acceptanceId: `acc-${gate}-${index}`,
          code: warning.code,
          accepterRole: warning.accepterRole,
          scope: warning.scope,
        }),
      );
      await expect(
        refuseUnacceptedGateWarnings(qp(), gate, v16, accepted),
      ).resolves.toBeUndefined();
    }
    // A slide already marked INTENT_DROPPED is refused by its own mark, never warned twice;
    // an unavailable review's open AP1 (kept from its first answer) is a warning.
    await pool.query(
      `UPDATE document_scenes SET data = data - 'generationIssues' WHERE stage_id = $1`,
      [STAGE],
    );
    await pool.query(
      `UPDATE document_scenes SET data = jsonb_set(data, '{generationIssues}', $2::jsonb)
        WHERE stage_id = $1 AND id = 'scene-1'`,
      [STAGE, JSON.stringify([{ code: 'INTENT_DROPPED', message: 'Q1' }])],
    );
    await finished('unavailable', 'now', 'tpr-unav', [intentFinding('f9', 'AP1', null)]);
    expect(await codes()).toEqual([TEACHING_INTENT_FINDING_OPEN, TEACHING_INTENT_ORDER]);
  });

  it('GTP V1.1 D2-review m2: a thread an edit leaves unresolved is named a thread, not a question', async () => {
    await pool.query(
      `INSERT INTO document_outlines (stage_id, data) VALUES ($1, $2::jsonb)
         ON CONFLICT (stage_id) DO UPDATE SET data = EXCLUDED.data`,
      [
        STAGE,
        JSON.stringify({
          outlines: [
            { id: 'p1', description: 'Open. [thread T1: the rolling ball]' },
            { id: 'p2', description: 'Close. [resolve T1]' },
          ],
        }),
      ],
    );
    await pool.query(
      `UPDATE document_scenes SET data = jsonb_set(data, '{outlineId}', to_jsonb($2::text))
        WHERE stage_id = $1 AND id = 'scene-1'`,
      [STAGE, 'p1'],
    );
    const order = (await teachingIntentWarnings(intentContext())).find(
      (warning) => warning.code === TEACHING_INTENT_ORDER,
    );
    expect(order).toMatchObject({ params: { intentId: 'T1' } });
    expect(order!.message).toContain('The planned thread T1');
    expect(order!.message).toContain('never resolved');
    expect(order!.message).not.toContain('question');
  });

  it('GTP V1.1 D2-review B2: the note a regeneration leaves is a warning keyed to the slide and its intent ids, in every review state, and clears when accepted', async () => {
    await pool.query(
      `INSERT INTO document_outlines (stage_id, data) VALUES ($1, $2::jsonb)
         ON CONFLICT (stage_id) DO UPDATE SET data = EXCLUDED.data`,
      [
        STAGE,
        JSON.stringify({
          outlines: [
            {
              id: 'p1',
              description:
                'Open. [open Q2: why does the ball slow down?] [open Q1: where does heat go?]',
            },
            { id: 'p2', description: 'Answer. [resolve Q1] [resolve Q2]' },
          ],
        }),
      ],
    );
    const narrate = (sceneId: string, outlineId: string, text: string) =>
      pool.query(
        `UPDATE document_scenes
            SET data = jsonb_set(jsonb_set(data, '{outlineId}', to_jsonb($2::text)),
                                 '{actions}', jsonb_build_array(jsonb_build_object(
                                   'id', 'a-' || $3::text, 'type', 'speech', 'text', $3::text)))
          WHERE stage_id = $1 AND id = $4`,
        [STAGE, outlineId, text, sceneId],
      );
    await narrate('scene-1', 'p1', 'Today we study friction.');
    await narrate('scene-2', 'p2', 'The ball slows down, and the heat goes into the floor.');
    await pool.query(
      `UPDATE document_scenes SET data = jsonb_set(data, '{generationIssues}', $2::jsonb)
        WHERE stage_id = $1 AND id = 'scene-1'`,
      [STAGE, JSON.stringify([{ code: 'INTENT_DROPPED_AFTER_FIX', message: 'Q2, Q1' }])],
    );
    const v16 = { ...version, teachingModel: { key: 'g5', version: 'g5.v16' } } as never;
    const dropWarnings = async () =>
      (await teachingIntentWarnings(intentContext())).filter(
        (warning) => warning.code === TEACHING_INTENT_DROPPED,
      );
    const acceptAll = async () =>
      (await teachingIntentWarnings(intentContext())).map((warning, index) => ({
        acceptanceId: `acc-${index}`,
        code: warning.code,
        accepterRole: warning.accepterRole,
        scope: warning.scope,
      }));

    // D2-rereview minor 1: a note that names its ids is raised for those ids only.
    await pool.query(
      `UPDATE document_scenes SET data = jsonb_set(data, '{generationIssues}', $2::jsonb)
        WHERE stage_id = $1 AND id = 'scene-1'`,
      [
        STAGE,
        JSON.stringify([{ code: 'INTENT_DROPPED_AFTER_FIX', message: 'Q2', intentIds: ['Q2'] }]),
      ],
    );
    expect((await dropWarnings()).map((warning) => warning.scope.key)).toEqual([
      'scene-1:intent-dropped:Q2',
    ]);
    // A note that names none (an older one): every tag still missing counts (fail closed).
    await pool.query(
      `UPDATE document_scenes SET data = jsonb_set(data, '{generationIssues}', $2::jsonb)
        WHERE stage_id = $1 AND id = 'scene-1'`,
      [STAGE, JSON.stringify([{ code: 'INTENT_DROPPED_AFTER_FIX', message: 'Q2, Q1' }])],
    );

    // No review at all.
    const [none] = await dropWarnings();
    expect(none).toMatchObject({
      scope: { kind: 'slides', sceneIds: ['scene-1'], key: 'scene-1:intent-dropped:Q1,Q2' },
      params: { intentIds: 'Q1,Q2' },
      accepterRole: 'teacher',
      reasonRequired: true,
      message: expect.stringContaining('Slide 1'),
    });
    await expect(refuseUnacceptedGateWarnings(qp(), 'submit', v16)).rejects.toMatchObject({
      code: 'WARNING_ACCEPTANCE_REQUIRED',
    });
    await expect(
      refuseUnacceptedGateWarnings(qp(), 'submit', v16, await acceptAll()),
    ).resolves.toBeUndefined();

    // A fresh finished verdict: the note is still a warning, never a refusal.
    await finished('passed', 'now', 'tpr-b2');
    await expect(refuse()).resolves.toBeUndefined();
    expect((await dropWarnings()).map((warning) => warning.scope.key)).toEqual([
      'scene-1:intent-dropped:Q1,Q2',
    ]);
    await expect(refuseUnacceptedGateWarnings(qp(), 'submit', v16)).rejects.toMatchObject({
      code: 'WARNING_ACCEPTANCE_REQUIRED',
    });
    await expect(
      refuseUnacceptedGateWarnings(qp(), 'submit', v16, await acceptAll()),
    ).resolves.toBeUndefined();
  });

  it('LOW: renumbering the slides without moving one stays fresh', async () => {
    await finished('passed');
    await pool.query(
      `UPDATE document_scenes
          SET scene_order = scene_order * 10,
              data = jsonb_set(data, '{order}', to_jsonb((data->>'order')::int * 10))
        WHERE stage_id = $1`,
      [STAGE],
    );
    await expect(refuse()).resolves.toBeUndefined();
  });

  it('a tag inside a word is read as the reviewer reads it (a space): stale, failing safe; a superscript stays «10 3»', async () => {
    // Review of 9009dfc4 (MEDIUM-A): the reviewer keeps `stripTags` on every model, so
    // `10<sup>3</sup>` is never read as 103; a coloured letter costs one extra review.
    await finished('passed');
    await update(
      `data = jsonb_set(data, '{content,canvas,elements,0,content}',
         '"<p>الماء يغ<span style=\\"color:red\\">ل</span>ي عند 100</p>"')`,
    );
    await expect(refuse()).rejects.toMatchObject({ code: 'PACKAGE_REVIEW_STALE' });
    const [slide] = reviewSlidesOf([
      {
        ...makeSlideScene('x', STAGE, 1),
        content: {
          type: 'slide',
          canvas: {
            elements: [{ id: 'e', type: 'text', content: '<p>المسافة 10<sup>3</sup> متر</p>' }],
          },
        },
      } as unknown as AppScene,
    ]);
    expect(slide!.visibleText).toBe('المسافة 10 3 متر');
  });

  it('LOW-A (9009dfc4): an unavailable end keeps what its first answer read; an unstamped verdict drops it', async () => {
    const baseline = reviewBaselineOf(await readStageScenesOn(qp(), STAGE));
    const end = async (id: string, status: 'unavailable' | 'passed') => {
      await insertQueuedReview(qp(), {
        id,
        aggregate: { tenantId: TENANT, learningItem: ITEM },
        versionId: VERSION,
        attemptId: `tpa-${id}`,
        stageId: STAGE,
        subjectCode: null,
        now: 2,
      });
      await claimReview(qp(), id, { workerId: 'w', now: 3, leaseMs: 60_000 });
      await saveReviewProgress(qp(), id, 'w', { reviewedAt: 3, reviewBaseline: baseline }, 3);
      return (await finishReview(qp(), id, 'w', { status, errorCode: null }, 4))!;
    };
    expect((await end('tpr-unavailable', 'unavailable')).reviewBaseline).toEqual(baseline);
    expect((await end('tpr-unstamped', 'passed')).reviewBaseline).toBeNull();
  });

  it('an unavailable review is left to its own rule, never counted stale', async () => {
    await finished('unavailable', 'none');
    await editText();
    await expect(refuse()).resolves.toBeUndefined();
  });

  it('SCI-02 Gap 1: finished review + post-review regeneration report refuses PACKAGE_REVIEW_STALE (not UNVERIFIED), fresh flagged review settles it, then gates pass', async () => {
    await finished('passed');
    const scenes = await readStageScenesOn(qp(), STAGE);
    const scene1 = scenes.find((s) => s.id === 'scene-1')!;
    // Persist a post-review pending_verification report (even with unchanged slide text).
    await persistScientificIssueReports(
      qp(),
      {
        tenantId: TENANT,
        versionId: VERSION,
        stageId: STAGE,
        sceneId: scene1.id,
        sceneDigest: sceneEditDigest(scene1),
        originPath: 'full_regeneration',
        now: 100,
      },
      [
        {
          category: 'scientific_inaccuracy',
          suspectedContent: 'الماء يغلي عند 100',
          proposedCorrection: 'الماء يغلي عند 100 درجة مئوية عند الضغط الجوي القياسي',
          explanation: 'بلاغ بعد المراجعة.',
        },
      ],
    );

    // Gate order: stale-review fires first (PACKAGE_REVIEW_STALE), never UNVERIFIED_SCIENTIFIC_ISSUE_REPORTS.
    await expect(refuse()).rejects.toMatchObject({ code: 'PACKAGE_REVIEW_STALE' });

    // Regenerate flagged sees the same staleness and queues ONE fresh first review (reviewedAt === null).
    const queued = await queueFlaggedSlideRefix(cp(), {
      tenantId: TENANT,
      versionId: VERSION,
      idempotencyKey: 'sci02-fresh-after-report',
    });
    expect(queued.review.reviewedAt).toBeNull();

    // Insert the producing attempt and one retained book unit so the fresh review runs cleanly.
    await insertAttempt(qp(), {
      id: queued.review.attemptId,
      aggregate: { tenantId: TENANT, learningItem: ITEM },
      versionId: VERSION,
      kind: 'initial',
      status: 'succeeded',
      requestedByActorRef: 'system:test',
      teachingModel: { key: 'g5', version: 'g5.v11' },
      inputSnapshot: { lessonTitle: 'الغليان' } as never,
      now: 1,
    });
    await upsertContentUnits(qp(), {
      tenantId: TENANT,
      attemptId: queued.review.attemptId,
      units: [
        {
          unitId: 'u-1',
          orderIndex: 1,
          role: 'concept',
          title: 'الغليان',
          normalizedText: 'الماء يغلي عند 100 درجة مئوية.',
        },
      ],
    });

    const ran = await runPackageReview(queued.review.id, {
      pool: cp(),
      workerId: 'w-sci02',
      loadScenes: async () => readStageScenesOn(qp(), STAGE),
      readStageRev: async () => currentRev(),
      callReviewer: async () => ({
        answer: { summary: 'الشريحة سليمة.', findings: [] },
        call: { provider: 'openai', modelString: 'openai:mock', usage: null },
      }),
    });
    expect(ran?.status).toBe('passed');

    // Report is now settled (`rejected`), so neither stale-review nor unverified-reports refuses.
    const reports = await listScientificIssueReportsForVersion(qp(), {
      tenantId: TENANT,
      versionId: VERSION,
    });
    expect(reports).toHaveLength(1);
    expect(reports[0]!.status).toBe('rejected');
    await expect(refuse()).resolves.toBeUndefined();
    await expect(
      refuseUnverifiedScientificIssueReports(qp(), {
        tenantId: TENANT,
        versionId: VERSION,
        stageId: STAGE,
        scenes: await readStageScenesOn(qp(), STAGE),
      }),
    ).resolves.toBeUndefined();
  });

  it('SCI-02 Gap 1: narration-only regeneration changes reviewInputDigest, triggers PACKAGE_REVIEW_STALE, and fresh review settles its report', async () => {
    await finished('passed');
    const beforeDigest = await liveDigest();
    // Narration-only regeneration updates only `actions` (spoken text), leaving canvas untouched.
    await update(
      `data = jsonb_set(data, '{actions}', '[{"id":"a-narr","type":"speech","text":"شرح جديد بعد إعادة توليد السرد"}]'::jsonb)`,
    );
    const afterDigest = await liveDigest();
    expect(afterDigest).not.toBe(beforeDigest);

    const scenes = await readStageScenesOn(qp(), STAGE);
    const scene1 = scenes.find((s) => s.id === 'scene-1')!;
    await persistScientificIssueReports(
      qp(),
      {
        tenantId: TENANT,
        versionId: VERSION,
        stageId: STAGE,
        sceneId: scene1.id,
        sceneDigest: sceneEditDigest(scene1),
        originPath: 'narration_regeneration',
        now: 200,
      },
      [
        {
          category: 'source_contradiction',
          suspectedContent: 'الماء يغلي عند 100',
          proposedCorrection: 'تصحيح',
          explanation: 'بلاغ أثناء إعادة توليد السرد فقط.',
        },
      ],
    );

    await expect(refuse()).rejects.toMatchObject({ code: 'PACKAGE_REVIEW_STALE' });
    const queued = await queueFlaggedSlideRefix(cp(), {
      tenantId: TENANT,
      versionId: VERSION,
      idempotencyKey: 'sci02-narration-only-fresh',
    });
    expect(queued.review.reviewedAt).toBeNull();
  });
});
