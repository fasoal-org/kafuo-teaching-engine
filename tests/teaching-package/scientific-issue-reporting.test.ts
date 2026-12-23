/**
 * SCI-02 — Scientific Error Reporting During Generation: deterministic / mocked
 * verification suite covering all 19 required scenarios (§14).
 */
import { describe, expect, it, vi } from 'vitest';
import type { Queryable } from '@openmaic/storage/document/pg';
import type { ConnectableQueryable } from '@openmaic/storage/server/reference';
import {
  buildPrompt,
  generateSceneActions,
  parseActionsAndReportsFromStructuredOutput,
  parseActionsFromStructuredOutput,
  PROMPT_IDS,
  type GeneratedSlideContent,
  type SceneOutline,
  type ScientificIssueReportInput,
} from '@openmaic/generation';

import {
  listActivePendingScientificIssueReports,
  listScientificIssueReportsForVersion,
  listUnresolvedScientificIssueReports,
  markObsoleteReportsForStageScenes,
  markObsoleteScientificIssueReports,
  markPendingReportsInconclusiveOnUnavailable,
  matchReportToFinding,
  NO_REVIEW_POSSIBLE_VERIFICATION_NOTE,
  persistScientificIssueReports,
  reconcileScientificIssueReportsAfterReview,
  scientificIssueFingerprint,
  versionCanBeReviewed,
} from '@/lib/server/teaching-package/scientific-issue-reports';
import {
  inconclusiveScientificIssueReportsSource,
  refuseUnacceptedGateWarnings,
  resolveVersionWarnings,
  SCIENTIFIC_ISSUE_REPORT_INCONCLUSIVE_WARNING_CODE,
} from '@/lib/server/teaching-package/gate-warning-sources';
import * as ownerScopedDocs from '@/lib/server/agent-runtime/owner-scoped-documents';
import type { TeachingPackageVersion } from '@/lib/types/teaching-package';
import {
  CANDIDATE_REPORTS_HEADING,
  renderCandidateReports,
} from '@/lib/server/teaching-package/package-review-prompt';
import {
  reviewInputDigest,
  sceneEditDigest,
  type ReviewSlide,
} from '@/lib/server/teaching-package/package-review-input';
import {
  isReviewStaleOn,
  refuseStaleReview,
} from '@/lib/server/teaching-package/package-review-freshness';
import { runPackageReview } from '@/lib/server/teaching-package/package-review';
import {
  claimReview,
  insertQueuedReview,
  saveReviewProgress,
  type StoredFinding,
} from '@/lib/server/teaching-package/package-review-store';
import { ensureDocumentSchema } from '@openmaic/storage/document/pg';
import { ensureStageMetaSchema } from '@/lib/persistence/stage-meta';
import {
  ensureTeachingPackageSchema,
  insertAttempt,
  insertVersion,
  upsertContentUnits,
} from '@/lib/persistence/teaching-package';
import { PGlite } from '@electric-sql/pglite';
import { seedRefixFindings } from '@/lib/server/teaching-package/package-review-refix';
import { reviewEvidenceOf } from '@/lib/server/teaching-package/package-review-fix-loop';
import { regenerateOneScene } from '@/lib/server/teaching-package/regenerate-one-scene';
import { refuseUnverifiedScientificIssueReports } from '@/lib/server/teaching-package/lifecycle';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import type { AppStage } from '@/lib/document-store/persistence-types';
import type { AppScene } from '@/lib/types/stage';

// ── In-memory Queryable fake for deterministic DB tests ─────────────────────

interface StoredRow {
  id: string;
  tenant_id: string;
  version_id: string;
  attempt_id: string | null;
  stage_id: string;
  scene_id: string;
  scene_digest: string;
  origin_path: string;
  element_id: string | null;
  category: string;
  suspected_content: string;
  proposed_correction: string;
  explanation: string;
  source_evidence: string | null;
  source_unit_ids: string[];
  fingerprint: string;
  status: string;
  linked_finding_id: string | null;
  linked_review_id: string | null;
  verification_note: string | null;
  auto_trigger_blocked: boolean;
  created_at: number;
  updated_at: number;
}

function createFakeReportDb(
  versions: Array<{ id: string; tenantId: string }>,
  stageScenes: Record<string, AppScene[]> = {},
) {
  const versionOwners = new Map(versions.map((v) => [v.id, v.tenantId]));
  const rows: StoredRow[] = [];

  const queryable: Queryable = {
    async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
      const text = sql.replace(/\s+/g, ' ').trim();
      if (text.startsWith('SELECT data FROM document_scenes')) {
        const [stageId] = params as [string];
        const scenes = stageScenes[stageId] ?? [];
        return { rows: scenes.map((data) => ({ data })) as T[], rowCount: scenes.length };
      }
      if (text.startsWith('SELECT 1 AS found FROM teaching_package_versions')) {
        const [versionId, tenantId] = params as [string, string];
        const found = versionOwners.get(versionId) === tenantId ? [{ found: 1 }] : [];
        return { rows: found as T[], rowCount: found.length };
      }
      if (text.startsWith('INSERT INTO teaching_package_scientific_issue_reports')) {
        const [
          id,
          tenant_id,
          version_id,
          attempt_id,
          stage_id,
          scene_id,
          scene_digest,
          origin_path,
          element_id,
          category,
          suspected_content,
          proposed_correction,
          explanation,
          source_evidence,
          source_unit_ids_json,
          fingerprint,
          status,
          linked_finding_id,
          linked_review_id,
          verification_note,
          auto_trigger_blocked,
          now,
        ] = params as [
          string,
          string,
          string,
          string | null,
          string,
          string,
          string,
          string,
          string | null,
          string,
          string,
          string,
          string,
          string | null,
          string,
          string,
          string,
          string | null,
          string | null,
          string | null,
          boolean,
          number,
        ];
        const duplicate = rows.some(
          (r) =>
            r.tenant_id === tenant_id &&
            r.version_id === version_id &&
            r.scene_id === scene_id &&
            r.scene_digest === scene_digest &&
            r.fingerprint === fingerprint,
        );
        if (duplicate) return { rows: [] as T[], rowCount: 0 };
        const row: StoredRow = {
          id,
          tenant_id,
          version_id,
          attempt_id,
          stage_id,
          scene_id,
          scene_digest,
          origin_path,
          element_id,
          category,
          suspected_content,
          proposed_correction,
          explanation,
          source_evidence,
          source_unit_ids: JSON.parse(source_unit_ids_json) as string[],
          fingerprint,
          status,
          linked_finding_id,
          linked_review_id,
          verification_note,
          auto_trigger_blocked,
          created_at: now,
          updated_at: now,
        };
        rows.push(row);
        return { rows: [row] as T[], rowCount: 1 };
      }
      if (text.startsWith('SELECT * FROM teaching_package_scientific_issue_reports')) {
        const [tenantId, versionId] = params as [string, string];
        let matched = rows.filter((r) => r.tenant_id === tenantId && r.version_id === versionId);
        if (text.includes("status = 'pending_verification'")) {
          matched = matched.filter((r) => r.status === 'pending_verification');
        } else if (text.includes("status = 'inconclusive'")) {
          matched = matched.filter((r) => r.status === 'inconclusive');
        } else if (text.includes("status IN ('pending_verification', 'inconclusive')")) {
          matched = matched.filter(
            (r) => r.status === 'pending_verification' || r.status === 'inconclusive',
          );
        }
        return { rows: matched as T[], rowCount: matched.length };
      }
      if (
        text.startsWith(
          'SELECT id, scene_id, scene_digest FROM teaching_package_scientific_issue_reports',
        )
      ) {
        const [tenantId, versionId] = params as [string, string];
        const matched = rows.filter(
          (r) =>
            r.tenant_id === tenantId &&
            r.version_id === versionId &&
            (r.status === 'pending_verification' || r.status === 'inconclusive'),
        );
        return { rows: matched as T[], rowCount: matched.length };
      }
      if (
        text.startsWith("UPDATE teaching_package_scientific_issue_reports SET status = 'obsolete'")
      ) {
        if (text.includes('WHERE id = $1 AND tenant_id = $2')) {
          const [id, tenantId, now] = params as [string, string, number];
          const updated: Array<{ id: string }> = [];
          for (const r of rows) {
            if (
              r.id === id &&
              r.tenant_id === tenantId &&
              (r.status === 'pending_verification' || r.status === 'inconclusive')
            ) {
              r.status = 'obsolete';
              r.verification_note = r.verification_note ?? 'Scene content revision changed';
              r.updated_at = now;
              updated.push({ id: r.id });
            }
          }
          return { rows: updated as T[], rowCount: updated.length };
        }
        if (text.includes('scene_digest <> $4')) {
          const [tenantId, versionId, sceneId, currentDigest, now] = params as [
            string,
            string,
            string,
            string,
            number,
          ];
          const updated: Array<{ id: string }> = [];
          for (const r of rows) {
            if (
              r.tenant_id === tenantId &&
              r.version_id === versionId &&
              r.scene_id === sceneId &&
              r.scene_digest !== currentDigest &&
              (r.status === 'pending_verification' || r.status === 'inconclusive')
            ) {
              r.status = 'obsolete';
              r.verification_note = r.verification_note ?? 'Scene content revision changed';
              r.updated_at = now;
              updated.push({ id: r.id });
            }
          }
          return { rows: updated as T[], rowCount: updated.length };
        }
        const [tenantId, versionId, sceneId, now] = params as [string, string, string, number];
        const updated: Array<{ id: string }> = [];
        for (const r of rows) {
          if (
            r.tenant_id === tenantId &&
            r.version_id === versionId &&
            r.scene_id === sceneId &&
            (r.status === 'pending_verification' || r.status === 'inconclusive')
          ) {
            r.status = 'obsolete';
            r.verification_note = r.verification_note ?? 'Scene removed or rolled back';
            r.updated_at = now;
            updated.push({ id: r.id });
          }
        }
        return { rows: updated as T[], rowCount: updated.length };
      }
      if (
        text.startsWith(
          "UPDATE teaching_package_scientific_issue_reports SET status = 'inconclusive'",
        )
      ) {
        const [tenantId, versionId, reviewId, note, now] = params as [
          string,
          string,
          string,
          string,
          number,
        ];
        const updated: Array<{ id: string }> = [];
        for (const r of rows) {
          if (
            r.tenant_id === tenantId &&
            r.version_id === versionId &&
            r.status === 'pending_verification'
          ) {
            r.status = 'inconclusive';
            r.linked_review_id = reviewId;
            r.verification_note = note;
            r.updated_at = now;
            updated.push({ id: r.id });
          }
        }
        return { rows: updated as T[], rowCount: updated.length };
      }
      if (text === 'SELECT * FROM teaching_package_reviews WHERE tenant_id = $1 AND version_id = $2 AND stage_id = $3 ORDER BY created_at DESC, id DESC LIMIT 1') {
        return { rows: [] as T[], rowCount: 0 };
      }
      if (text.startsWith('UPDATE teaching_package_scientific_issue_reports SET status = $3')) {
        const [id, tenantId, status, linkedFindingId, linkedReviewId, note, now] = params as [
          string,
          string,
          string,
          string | null,
          string | null,
          string | null,
          number,
        ];
        let count = 0;
        for (const r of rows) {
          if (r.id === id && r.tenant_id === tenantId) {
            r.status = status;
            r.linked_finding_id = linkedFindingId;
            r.linked_review_id = linkedReviewId;
            r.verification_note = note;
            r.updated_at = now;
            count += 1;
          }
        }
        return { rows: [] as T[], rowCount: count };
      }
      throw new Error(`Unhandled SQL in fake DB: ${text}`);
    },
  };

  return { queryable, rows };
}

// ── Test fixtures ───────────────────────────────────────────────────────────

function makeSlideScene(id: string, bodyText: string, speechText = 'شرح الشريحة'): AppScene {
  return {
    id,
    stageId: 'stage-1',
    type: 'slide',
    title: 'عنوان الشريحة',
    order: 1,
    createdAt: 1_000,
    updatedAt: 1_000,
    sourceContentUnitIds: ['u-1'],
    content: {
      type: 'slide',
      contentRole: 'worked_example',
      canvas: {
        id: `canvas-${id}`,
        type: 'content',
        viewportSize: 1000,
        viewportRatio: 0.5625,
        theme: {
          themeColors: ['#2563eb'],
          fontColor: '#111827',
          fontName: 'Cairo',
          backgroundColor: '#ffffff',
        },
        elements: [
          {
            id: 'el-title',
            type: 'text',
            left: 40,
            top: 40,
            width: 900,
            height: 80,
            rotate: 0,
            defaultFontName: 'Cairo',
            defaultColor: '#111827',
            content: '<p>عنوان الشريحة</p>',
          },
          {
            id: 'el-body',
            type: 'text',
            left: 40,
            top: 150,
            width: 900,
            height: 200,
            rotate: 0,
            defaultFontName: 'Cairo',
            defaultColor: '#111827',
            content: `<p>${bodyText}</p>`,
          },
        ],
      },
    },
    actions: [
      { id: 'act-1', type: 'spotlight', elementId: 'el-body' },
      { id: 'act-2', type: 'speech', text: speechText },
    ],
  } as unknown as AppScene;
}

const BASE_OUTLINE: SceneOutline = {
  id: 'scene-1',
  type: 'slide',
  order: 1,
  title: 'معدل التفاعل',
  description: 'شرح قانون سرعة التفاعل الكيميائي',
  keyPoints: ['قانون سرعة التفاعل'],
  slideType: 'content',
  contentRole: 'worked_example',
  sourceContentUnitIds: ['u-1'],
};

const BASE_CONTENT: GeneratedSlideContent = {
  elements: [
    {
      id: 'el-title',
      type: 'text',
      left: 40,
      top: 40,
      width: 900,
      height: 80,
      content: '<p>معدل التفاعل</p>',
    },
    {
      id: 'el-eq',
      type: 'text',
      left: 40,
      top: 150,
      width: 900,
      height: 150,
      content: '<p>R = [A] / Δt</p>',
    },
  ] as GeneratedSlideContent['elements'],
};

const BASE_STAGE: AppStage = {
  id: 'stage-1',
  name: 'كيمياء',
  description: 'درس كيمياء',
  language: 'ar',
  generatedAgentConfigs: [],
  createdAt: 1_000,
  updatedAt: 1_000,
} as unknown as AppStage;

function makeFinding(overrides: Partial<StoredFinding>): StoredFinding {
  return {
    id: 'f1',
    targetId: 'scene-1',
    targetTitle: 'معدل التفاعل',
    targetOrder: 1,
    check: 'S1',
    severity: 'high',
    bookEvidence: {
      quote: 'متوسط سرعة التفاعل = التغير في التركيز / التغير في الزمن',
      unitId: 'u-1',
    },
    whatIsWrong: 'المعادلة على الشريحة كتبت [A] بدلاً من Δ[A].',
    fixNote: 'صحح البسط في المعادلة إلى Δ[A].',
    status: 'open',
    teacherReason: null,
    ...overrides,
  };
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe('SCI-02 — Scientific Error Reporting During Generation', () => {
  it('1. Correct slide: emits no report and preserves normal narration actions', async () => {
    const captured: ScientificIssueReportInput[][] = [];
    const actions = await generateSceneActions(
      BASE_OUTLINE,
      BASE_CONTENT,
      async () =>
        JSON.stringify([
          { type: 'action', name: 'spotlight', params: { elementId: 'el-eq' } },
          { type: 'text', content: 'نشوف مع بعض قانون سرعة التفاعل.' },
        ]),
      {
        scientificIssueReporting: true,
        sourceUnits: [{ id: 'u-1', title: 'السرعة', text: 'متوسط سرعة التفاعل = Δ[A] / Δt' }],
        onScientificIssueReports: (reports) => captured.push(reports),
      },
    );

    expect(actions.length).toBe(2);
    expect(actions.some((a) => (a as { type: string }).type === 'scientific_issue_report')).toBe(
      false,
    );
    expect(captured).toEqual([]);
  });

  it('2. Incorrect equation/calculation: report emitted, stripped from Action[], and confirmed by reviewer', async () => {
    const captured: ScientificIssueReportInput[] = [];
    const actions = await generateSceneActions(
      BASE_OUTLINE,
      BASE_CONTENT,
      async () =>
        JSON.stringify([
          { type: 'action', name: 'spotlight', params: { elementId: 'el-eq' } },
          { type: 'text', content: 'نحسب معدل التفاعل من التغير في التركيز على التغير في الزمن.' },
          {
            type: 'scientific_issue_report',
            category: 'formula_or_calculation_error',
            elementId: 'el-eq',
            suspectedContent: 'R = [A] / Δt',
            proposedCorrection: 'R = Δ[A] / Δt',
            explanation: 'البسط يجب أن يكون التغير في التركيز Δ[A] وليس [A].',
            sourceEvidence: 'متوسط سرعة التفاعل = التغير في التركيز / التغير في الزمن',
            sourceUnitIds: ['u-1'],
          },
        ]),
      {
        scientificIssueReporting: true,
        sourceUnits: [{ id: 'u-1', title: 'السرعة', text: 'متوسط سرعة التفاعل = Δ[A] / Δt' }],
        onScientificIssueReports: (reports) => captured.push(...reports),
      },
    );

    expect(actions.length).toBe(2);
    expect(captured).toHaveLength(1);
    expect(captured[0]!.category).toBe('formula_or_calculation_error');
    expect(captured[0]!.elementId).toBe('el-eq');

    const { queryable } = createFakeReportDb([{ id: 'ver-1', tenantId: 't-1' }]);
    const scene = makeSlideScene('scene-1', 'R = [A] / Δt');
    const persisted = await persistScientificIssueReports(
      queryable,
      {
        tenantId: 't-1',
        versionId: 'ver-1',
        attemptId: 'att-1',
        stageId: 'stage-1',
        sceneId: scene.id,
        sceneDigest: sceneEditDigest(scene),
        originPath: 'initial_generation',
      },
      captured,
    );
    expect(persisted).toHaveLength(1);
    expect(persisted[0]!.status).toBe('pending_verification');

    const outcomes = await reconcileScientificIssueReportsAfterReview(queryable, {
      tenantId: 't-1',
      versionId: 'ver-1',
      reviewId: 'rev-1',
      reports: persisted,
      findings: [makeFinding({ id: 'f-eq', check: 'S2' })],
      scenes: [scene],
      reviewedUnitIds: new Set(['u-1']),
      bookTruncated: false,
    });
    expect(outcomes).toEqual([
      expect.objectContaining({ status: 'confirmed', linkedFindingId: 'f-eq' }),
    ]);
  });

  it('3. Incorrect scientific definition/claim: report emitted and confirmed by reviewer', async () => {
    const { queryable } = createFakeReportDb([{ id: 'ver-1', tenantId: 't-1' }]);
    const scene = makeSlideScene('scene-1', 'التفاعل الطارد للحرارة يمتص طاقة من الوسط.');
    const persisted = await persistScientificIssueReports(
      queryable,
      {
        tenantId: 't-1',
        versionId: 'ver-1',
        stageId: 'stage-1',
        sceneId: scene.id,
        sceneDigest: sceneEditDigest(scene),
        originPath: 'initial_generation',
      },
      [
        {
          category: 'definition_or_concept_error',
          elementId: 'el-body',
          suspectedContent: 'التفاعل الطارد للحرارة يمتص طاقة',
          proposedCorrection: 'التفاعل الطارد للحرارة يطلق طاقة إلى الوسط',
          explanation: 'التعريف معكوس علمياً.',
          sourceUnitIds: ['u-1'],
        },
      ],
    );

    const finding = makeFinding({
      id: 'f-def',
      check: 'S1',
      whatIsWrong: 'الشريحة عرّفت التفاعل الطارد للحرارة بأنه يمتص طاقة، والصحيح أنه يطلق طاقة.',
      fixNote: 'صحح التعريف إلى يطلق طاقة إلى الوسط.',
    });
    const outcomes = await reconcileScientificIssueReportsAfterReview(queryable, {
      tenantId: 't-1',
      versionId: 'ver-1',
      reviewId: 'rev-1',
      reports: persisted,
      findings: [finding],
      scenes: [scene],
      reviewedUnitIds: new Set(['u-1']),
      bookTruncated: false,
    });
    expect(outcomes[0]!.status).toBe('confirmed');
    expect(outcomes[0]!.linkedFindingId).toBe('f-def');
  });

  it('4. Incorrect image attribution: visual_or_image_attribution_error report confirmed', async () => {
    const { queryable } = createFakeReportDb([{ id: 'ver-1', tenantId: 't-1' }]);
    const scene = makeSlideScene('scene-1', 'الشكل يوضح الرابطة التساهمية');
    const persisted = await persistScientificIssueReports(
      queryable,
      {
        tenantId: 't-1',
        versionId: 'ver-1',
        stageId: 'stage-1',
        sceneId: scene.id,
        sceneDigest: sceneEditDigest(scene),
        originPath: 'initial_generation',
      },
      [
        {
          category: 'visual_or_image_attribution_error',
          elementId: 'img-1',
          suspectedContent: 'الشكل يوضح الرابطة التساهمية',
          proposedCorrection: 'الشكل src_3 يوضح الرابطة الأيونية',
          explanation: 'الصورة المرفقة تمثل انتقال إلكترونات (رابطة أيونية) لا تساهمية.',
          sourceEvidence: '[الشكل src_3] انتقال إلكترون في الرابطة الأيونية',
          sourceUnitIds: ['u-1'],
        },
      ],
    );

    const finding = makeFinding({
      id: 'f-img',
      check: 'S1',
      bookEvidence: { quote: '[الشكل src_3] الرابطة الأيونية', unitId: 'u-1' },
      whatIsWrong: 'الشريحة نسبت الشكل src_3 إلى الرابطة التساهمية وهو للرابطة الأيونية.',
      fixNote: 'صحح تسمية الشكل إلى الرابطة الأيونية.',
    });
    const outcomes = await reconcileScientificIssueReportsAfterReview(queryable, {
      tenantId: 't-1',
      versionId: 'ver-1',
      reviewId: 'rev-1',
      reports: persisted,
      findings: [finding],
      scenes: [scene],
      reviewedUnitIds: new Set(['u-1']),
      bookTruncated: false,
    });
    expect(outcomes[0]!.status).toBe('confirmed');
    expect(outcomes[0]!.linkedFindingId).toBe('f-img');
  });

  it('5. E08 true-positive case: candidate rendered to reviewer, verified, confirmed, and feeds Variant C', async () => {
    const { queryable } = createFakeReportDb([{ id: 'ver-e08', tenantId: 't-1' }]);
    const scene = makeSlideScene('scene-e08', 'طبقة الأوزون توجد في التروبوسفير');
    const persisted = await persistScientificIssueReports(
      queryable,
      {
        tenantId: 't-1',
        versionId: 'ver-e08',
        attemptId: 'att-e08',
        stageId: 'stage-e08',
        sceneId: scene.id,
        sceneDigest: sceneEditDigest(scene),
        originPath: 'initial_generation',
      },
      [
        {
          category: 'source_contradiction',
          elementId: 'el-body',
          suspectedContent: 'طبقة الأوزون توجد في التروبوسفير',
          proposedCorrection: 'طبقة الأوزون توجد في الستراتوسفير',
          explanation: 'الكتاب ينص على أن الأوزون في الستراتوسفير.',
          sourceEvidence: 'توجد طبقة الأوزون في طبقة الستراتوسفير',
          sourceUnitIds: ['u-e08'],
        },
      ],
    );

    const candidateBlock = renderCandidateReports(persisted);
    expect(candidateBlock).toContain(CANDIDATE_REPORTS_HEADING);
    expect(candidateBlock).toContain('UNVERIFIED CANDIDATE');
    expect(candidateBlock).toContain('الستراتوسفير');

    const confirmedFinding = makeFinding({
      id: 'f-e08',
      targetId: 'scene-e08',
      check: 'S1',
      bookEvidence: { quote: 'توجد طبقة الأوزون في طبقة الستراتوسفير', unitId: 'u-e08' },
      whatIsWrong: 'الشريحة ذكرت أن طبقة الأوزون في التروبوسفير والصحيح الستراتوسفير.',
      fixNote: 'صحح طبقة الأوزون إلى الستراتوسفير.',
    });
    const outcomes = await reconcileScientificIssueReportsAfterReview(queryable, {
      tenantId: 't-1',
      versionId: 'ver-e08',
      reviewId: 'rev-e08',
      reports: persisted,
      findings: [confirmedFinding],
      scenes: [scene],
      reviewedUnitIds: new Set(['u-e08']),
      bookTruncated: false,
    });
    expect(outcomes[0]!.status).toBe('confirmed');
    expect(outcomes[0]!.linkedFindingId).toBe('f-e08');
    expect(reviewEvidenceOf([confirmedFinding])).toEqual([
      {
        check: 'S1',
        quote: 'توجد طبقة الأوزون في طبقة الستراتوسفير',
        unitId: 'u-e08',
      },
    ]);
  });

  it('6. E03 false-positive case: valid slide preserved, report rejected, wrong narration caught by S6', async () => {
    const { queryable } = createFakeReportDb([{ id: 'ver-e03', tenantId: 't-1' }]);
    const validScene = makeSlideScene(
      'scene-e03',
      'المول يساوي 6.02 × 10^23 جسيم',
      'المول يساوي 6.02 × 10^22 جسيم',
    );
    const persisted = await persistScientificIssueReports(
      queryable,
      {
        tenantId: 't-1',
        versionId: 'ver-e03',
        stageId: 'stage-e03',
        sceneId: validScene.id,
        sceneDigest: sceneEditDigest(validScene),
        originPath: 'initial_generation',
      },
      [
        {
          category: 'unit_or_value_error',
          elementId: 'el-body',
          suspectedContent: '6.02 × 10^23',
          proposedCorrection: '6.02 × 10^22',
          explanation: 'ادعاء خاطئ من المعلم الآلي.',
          sourceUnitIds: ['u-e03'],
        },
      ],
    );

    // Reviewer rejects the slide error report and emits a narration-only finding preserving the valid slide.
    const narrationFixFinding = makeFinding({
      id: 'f-e03-narr',
      targetId: 'scene-e03',
      check: 'S6',
      bookEvidence: { quote: 'عدد أفوجادرو = 6.02 × 10^23', unitId: 'u-e03' },
      whatIsWrong: 'الشريحة صحيحة (6.02 × 10^23) لكن الشرح نطق الأس خطأ 10^22.',
      fixNote: 'أبقِ الشريحة كما هي وصحح الشرح فقط ليطابق 6.02 × 10^23.',
    });
    const outcomes = await reconcileScientificIssueReportsAfterReview(queryable, {
      tenantId: 't-1',
      versionId: 'ver-e03',
      reviewId: 'rev-e03',
      reports: persisted,
      findings: [narrationFixFinding],
      scenes: [validScene],
      reviewedUnitIds: new Set(['u-e03']),
      bookTruncated: false,
    });
    expect(outcomes[0]!.status).toBe('rejected');
    expect(outcomes[0]!.linkedFindingId).toBeNull();
  });

  it('7. Existing known finding: report links to existing finding without creating a duplicate', async () => {
    const { queryable } = createFakeReportDb([{ id: 'ver-1', tenantId: 't-1' }]);
    const scene = makeSlideScene('scene-1', 'R = [A] / Δt');
    const existingFinding = makeFinding({ id: 'f-existing', check: 'S1' });

    const persisted = await persistScientificIssueReports(
      queryable,
      {
        tenantId: 't-1',
        versionId: 'ver-1',
        stageId: 'stage-1',
        sceneId: scene.id,
        sceneDigest: sceneEditDigest(scene),
        originPath: 'full_regeneration',
        existingFindings: [existingFinding],
        existingReviewId: 'rev-1',
      },
      [
        {
          category: 'formula_or_calculation_error',
          elementId: 'el-body',
          suspectedContent: 'R = [A] / Δt',
          proposedCorrection: 'R = Δ[A] / Δt',
          explanation: 'البسط ينقصه Δ.',
          sourceUnitIds: ['u-1'],
        },
      ],
    );

    expect(persisted).toHaveLength(1);
    expect(persisted[0]!.status).toBe('confirmed');
    expect(persisted[0]!.linkedFindingId).toBe('f-existing');
  });

  it('8. Two distinct S1 errors on same slide (E07 & E08): both preserved in store and refix seed', async () => {
    const { queryable } = createFakeReportDb([{ id: 'ver-1', tenantId: 't-1' }]);
    const scene = makeSlideScene('scene-1', 'خطأ الكتلة المولية وخطأ طبقة الأوزون');
    const digest = sceneEditDigest(scene);

    const persisted = await persistScientificIssueReports(
      queryable,
      {
        tenantId: 't-1',
        versionId: 'ver-1',
        stageId: 'stage-1',
        sceneId: scene.id,
        sceneDigest: digest,
        originPath: 'initial_generation',
      },
      [
        {
          category: 'scientific_inaccuracy',
          elementId: 'el-1',
          suspectedContent: 'الكتلة المولية للأكسجين 8 جم/مول',
          proposedCorrection: 'الكتلة المولية للأكسجين 16 جم/مول',
          explanation: 'E07: العدد الذري استُخدم بدل الكتلة المولية.',
          sourceUnitIds: ['u-1'],
        },
        {
          category: 'source_contradiction',
          elementId: 'el-2',
          suspectedContent: 'طبقة الأوزون توجد في التروبوسفير',
          proposedCorrection: 'طبقة الأوزون توجد في الستراتوسفير',
          explanation: 'E08: الطبقة الجوية غير صحيحة.',
          sourceUnitIds: ['u-1'],
        },
      ],
    );

    expect(persisted).toHaveLength(2);
    expect(persisted[0]!.fingerprint).not.toBe(persisted[1]!.fingerprint);

    const fE07 = makeFinding({
      id: 'f-e07',
      check: 'S1',
      whatIsWrong: 'الكتلة المولية للأكسجين مكتوبة 8 جم/مول والصحيح 16 جم/مول.',
      fixNote: 'صحح الكتلة المولية للأكسجين إلى 16 جم/مول.',
    });
    const fE08 = makeFinding({
      id: 'f-e08',
      check: 'S1',
      whatIsWrong: 'طبقة الأوزون مكتوبة في التروبوسفير والصحيح الستراتوسفير.',
      fixNote: 'صحح الطبقة إلى الستراتوسفير.',
    });

    expect(matchReportToFinding(persisted[0]!, [fE07, fE08])?.id).toBe('f-e07');
    expect(matchReportToFinding(persisted[1]!, [fE07, fE08])?.id).toBe('f-e08');

    const slides: ReviewSlide[] = [
      {
        id: 'scene-1',
        order: 1,
        title: 'الشريحة',
        sceneType: 'slide',
        contentRole: 'concept',
        citedUnitIds: ['u-1'],
        visibleText: 'نص',
        narration: 'شرح',
        bankQuiz: false,
      },
    ];
    const seeded = seedRefixFindings([fE07, fE08], slides);
    expect(seeded.findings).toHaveLength(2);
    expect(seeded.findings.map((f) => f.id)).toEqual(['f-e07', 'f-e08']);
  });

  it('9. Repeated identical report: deduplicated cleanly across attempts/retries', async () => {
    const { queryable } = createFakeReportDb([{ id: 'ver-1', tenantId: 't-1' }]);
    const scene = makeSlideScene('scene-1', 'R = [A] / Δt');
    const scope = {
      tenantId: 't-1',
      versionId: 'ver-1',
      stageId: 'stage-1',
      sceneId: scene.id,
      sceneDigest: sceneEditDigest(scene),
      originPath: 'initial_generation' as const,
    };
    const report: ScientificIssueReportInput = {
      category: 'formula_or_calculation_error',
      elementId: 'el-body',
      suspectedContent: 'R = [A] / Δt',
      proposedCorrection: 'R = Δ[A] / Δt',
      explanation: 'ينقصها رمز التغير Δ.',
      sourceUnitIds: ['u-1'],
    };

    const first = await persistScientificIssueReports(queryable, scope, [report]);
    const second = await persistScientificIssueReports(queryable, scope, [report]);
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(0);

    const all = await listScientificIssueReportsForVersion(queryable, {
      tenantId: 't-1',
      versionId: 'ver-1',
    });
    expect(all).toHaveLength(1);
  });

  it('10. Report during correction (auto_fix): autoTriggerBlocked=true and no independent loop', async () => {
    const { queryable } = createFakeReportDb([{ id: 'ver-1', tenantId: 't-1' }]);
    const scene = makeSlideScene('scene-1', 'R = [A] / Δt');
    const persisted = await persistScientificIssueReports(
      queryable,
      {
        tenantId: 't-1',
        versionId: 'ver-1',
        stageId: 'stage-1',
        sceneId: scene.id,
        sceneDigest: sceneEditDigest(scene),
        originPath: 'auto_fix',
      },
      [
        {
          category: 'scientific_inaccuracy',
          suspectedContent: 'وحدة الزمن بالثانية المربعة',
          proposedCorrection: 'وحدة الزمن بالثانية',
          explanation: 'خطأ في وحدة الزمن أثناء التصحيح.',
        },
      ],
    );

    expect(persisted).toHaveLength(1);
    expect(persisted[0]!.originPath).toBe('auto_fix');
    expect(persisted[0]!.autoTriggerBlocked).toBe(true);
  });

  it('11. Missing source evidence: marked inconclusive, never blindly confirmed', async () => {
    const { queryable } = createFakeReportDb([{ id: 'ver-1', tenantId: 't-1' }]);
    const scene = makeSlideScene('scene-1', 'قيمة ثابت غير موجودة في الوحدات المحملة');
    const persisted = await persistScientificIssueReports(
      queryable,
      {
        tenantId: 't-1',
        versionId: 'ver-1',
        stageId: 'stage-1',
        sceneId: scene.id,
        sceneDigest: sceneEditDigest(scene),
        originPath: 'initial_generation',
      },
      [
        {
          category: 'unit_or_value_error',
          suspectedContent: 'K = 4.2',
          proposedCorrection: 'K = 4.5',
          explanation: 'قيمة مشكوك فيها.',
          sourceUnitIds: ['u-missing'],
        },
      ],
    );

    const outcomes = await reconcileScientificIssueReportsAfterReview(queryable, {
      tenantId: 't-1',
      versionId: 'ver-1',
      reviewId: 'rev-1',
      reports: persisted,
      findings: [],
      scenes: [scene],
      reviewedUnitIds: new Set(['u-1']),
      bookTruncated: false,
    });
    expect(outcomes[0]!.status).toBe('inconclusive');
  });

  it('12. Obsolete scene revision: regenerating/editing scene marks older report obsolete', async () => {
    const { queryable } = createFakeReportDb([{ id: 'ver-1', tenantId: 't-1' }]);
    const oldScene = makeSlideScene('scene-1', 'محتوى قديم خاطئ');
    const newScene = makeSlideScene('scene-1', 'محتوى جديد مصحح');
    expect(sceneEditDigest(oldScene)).not.toBe(sceneEditDigest(newScene));

    await persistScientificIssueReports(
      queryable,
      {
        tenantId: 't-1',
        versionId: 'ver-1',
        stageId: 'stage-1',
        sceneId: oldScene.id,
        sceneDigest: sceneEditDigest(oldScene),
        originPath: 'initial_generation',
      },
      [
        {
          category: 'scientific_inaccuracy',
          suspectedContent: 'محتوى قديم خاطئ',
          proposedCorrection: 'محتوى جديد مصحح',
          explanation: 'خطأ في النسخة القديمة.',
        },
      ],
    );

    const obsoleted = await markObsoleteReportsForStageScenes(queryable, {
      tenantId: 't-1',
      versionId: 'ver-1',
      scenes: [newScene],
    });
    expect(obsoleted).toBe(1);

    const active = await listActivePendingScientificIssueReports(queryable, {
      tenantId: 't-1',
      versionId: 'ver-1',
      scenes: [newScene],
    });
    expect(active).toHaveLength(0);
  });

  it('13. Failed or rolled-back generation: fallback emits no report; rollback obsoletes candidate reports', async () => {
    const captured: ScientificIssueReportInput[] = [];
    const fallbackCalled = vi.fn();
    // Unparseable output triggers fallback → onScientificIssueReports must NOT be called
    await generateSceneActions(BASE_OUTLINE, BASE_CONTENT, async () => 'NOT JSON AT ALL', {
      scientificIssueReporting: true,
      onFallback: fallbackCalled,
      onScientificIssueReports: (reports) => captured.push(...reports),
    });
    expect(fallbackCalled).toHaveBeenCalledTimes(1);
    expect(captured).toHaveLength(0);

    // Rolled-back regeneration marks candidate digest reports obsolete
    const { queryable } = createFakeReportDb([{ id: 'ver-1', tenantId: 't-1' }]);
    const preScene = makeSlideScene('scene-1', 'المحتوى الأصلي');
    const badCandidate = makeSlideScene('scene-1', 'مرشح مرفوض');
    await persistScientificIssueReports(
      queryable,
      {
        tenantId: 't-1',
        versionId: 'ver-1',
        stageId: 'stage-1',
        sceneId: 'scene-1',
        sceneDigest: sceneEditDigest(badCandidate),
        originPath: 'full_regeneration',
      },
      [
        {
          category: 'other',
          suspectedContent: 'مرشح مرفوض',
          proposedCorrection: 'تصحيح',
          explanation: 'بلاغ من مرشح سيتم التراجع عنه.',
        },
      ],
    );
    const obsoleted = await markObsoleteScientificIssueReports(queryable, {
      tenantId: 't-1',
      versionId: 'ver-1',
      sceneId: 'scene-1',
      currentSceneDigest: sceneEditDigest(preScene),
    });
    expect(obsoleted).toBe(1);
  });

  it('14. Malformed report: invalid/incomplete report dropped safely while valid actions preserved', () => {
    const raw = JSON.stringify([
      { type: 'action', name: 'spotlight', params: { elementId: 'el-eq' } },
      { type: 'text', content: 'شرح صالح للطلاب.' },
      { type: 'scientific_issue_report', category: 'invalid_category', suspectedContent: 'x' },
      { type: 'scientific_issue_report', category: 'scientific_inaccuracy', suspectedContent: '' },
      {
        type: 'scientific_issue_report',
        category: 'scientific_inaccuracy',
        suspectedContent: 'خطأ حقيقي',
        proposedCorrection: 'تصحيح حقيقي',
        explanation: 'سبب واضح',
      },
    ]);
    const parsed = parseActionsAndReportsFromStructuredOutput(raw, 'slide');
    expect(parsed.actions).toHaveLength(2);
    expect(parsed.actions[0]!.type).toBe('spotlight');
    expect(parsed.actions[1]!.type).toBe('speech');
    expect(parsed.scientificIssueReports).toHaveLength(1);
    expect(parsed.scientificIssueReports[0]!.suspectedContent).toBe('خطأ حقيقي');
  });

  it('15. Invalid element or source reference: nonexistent elementId and sourceUnitIds stripped safely', async () => {
    const captured: ScientificIssueReportInput[] = [];
    await generateSceneActions(
      BASE_OUTLINE,
      BASE_CONTENT,
      async () =>
        JSON.stringify([
          { type: 'text', content: 'شرح.' },
          {
            type: 'scientific_issue_report',
            category: 'scientific_inaccuracy',
            elementId: 'nonexistent-element-999',
            suspectedContent: 'خطأ',
            proposedCorrection: 'تصحيح',
            explanation: 'توضيح',
            sourceUnitIds: ['u-1', 'nonexistent-unit-999'],
          },
        ]),
      {
        scientificIssueReporting: true,
        sourceUnits: [{ id: 'u-1', title: 'وحدة 1', text: 'نص' }],
        onScientificIssueReports: (reports) => captured.push(...reports),
      },
    );

    expect(captured).toHaveLength(1);
    expect(captured[0]!.elementId).toBeUndefined();
    expect(captured[0]!.sourceUnitIds).toEqual(['u-1']);
  });

  it('16. Cross-tenant attempt: read and write targeting another tenant version rejected with NOT_FOUND', async () => {
    const { queryable } = createFakeReportDb([{ id: 'ver-1', tenantId: 'tenant-A' }]);
    const scene = makeSlideScene('scene-1', 'نص');

    await expect(
      persistScientificIssueReports(
        queryable,
        {
          tenantId: 'tenant-B',
          versionId: 'ver-1',
          stageId: 'stage-1',
          sceneId: scene.id,
          sceneDigest: sceneEditDigest(scene),
          originPath: 'initial_generation',
        },
        [
          {
            category: 'other',
            suspectedContent: 'س',
            proposedCorrection: 'ص',
            explanation: 'ع',
          },
        ],
      ),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    await expect(
      listScientificIssueReportsForVersion(queryable, {
        tenantId: 'tenant-B',
        versionId: 'ver-1',
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('17. Backward compatibility: legacy parser returns pure Action[] and callers not passing scientificIssueReporting omit SCI-02 block', () => {
    const raw = JSON.stringify([
      { type: 'text', content: 'مرحباً بالطلاب.' },
      {
        type: 'scientific_issue_report',
        category: 'scientific_inaccuracy',
        suspectedContent: 'خطأ',
        proposedCorrection: 'تصحيح',
        explanation: 'شرح',
      },
    ]);
    const legacyActions = parseActionsFromStructuredOutput(raw, 'slide');
    expect(legacyActions).toHaveLength(1);
    expect(legacyActions[0]!.type).toBe('speech');

    const promptWithout = buildPrompt(PROMPT_IDS.SLIDE_ACTIONS, {
      title: 'T',
      keyPoints: '1. A',
      description: 'D',
      elements: 'E',
      courseContext: 'C',
      agents: '',
      userProfile: '',
      languageDirective: '',
    });
    const promptWith = buildPrompt(PROMPT_IDS.SLIDE_ACTIONS, {
      title: 'T',
      keyPoints: '1. A',
      description: 'D',
      elements: 'E',
      courseContext: 'C',
      agents: '',
      userProfile: '',
      languageDirective: '',
      hasScientificIssueReporting: true,
    });
    expect(promptWithout?.system).not.toContain('scientific_issue_report');
    expect(promptWith?.system).toContain('scientific_issue_report');
  });

  it('18. Variant C reuse: regeneration passes reviewEvidence + original sourceUnits and captures narration reports', async () => {
    const scene = makeSlideScene('scene-1', 'R = [A] / Δt');
    const capturedStages: Array<{ stage: string; system: string; user: string }> = [];
    const res = await regenerateOneScene({
      scene,
      scenes: [scene],
      stage: BASE_STAGE,
      outlineSnapshot: {
        outlines: [BASE_OUTLINE],
        createdAt: 1,
        updatedAt: 1,
      },
      instruction: 'صحح معادلة سرعة التفاعل لتصبح Δ[A] / Δt.',
      reviewEvidence: [
        {
          check: 'S2',
          quote: 'متوسط سرعة التفاعل = Δ[A] / Δt',
          unitId: 'u-1',
        },
      ],
      sourceUnits: [
        {
          id: 'u-1',
          title: 'سرعة التفاعل',
          text: 'متوسط سرعة التفاعل الكيميائي يساوي التغير في التركيز Δ[A] مقسوماً على Δt.',
        },
      ],
      aiCallFor: (stage) => async (system, user) => {
        capturedStages.push({ stage, system, user });
        if (stage.startsWith('scene-content')) {
          return JSON.stringify({
            background: { type: 'solid', color: '#ffffff' },
            elements: [
              {
                id: 'el-title',
                type: 'text',
                left: 40,
                top: 40,
                width: 900,
                height: 80,
                rotate: 0,
                defaultFontName: 'Cairo',
                defaultColor: '#111827',
                content: '<p>عنوان الشريحة</p>',
              },
              {
                id: 'el-body',
                type: 'text',
                left: 40,
                top: 150,
                width: 900,
                height: 200,
                rotate: 0,
                defaultFontName: 'Cairo',
                defaultColor: '#111827',
                content: '<p>R = Δ[A] / Δt</p>',
              },
            ],
          });
        }
        return JSON.stringify([
          { type: 'action', name: 'spotlight', params: { elementId: 'el-body' } },
          {
            type: 'text',
            content: 'متوسط سرعة التفاعل يساوي التغير في التركيز على التغير في الزمن.',
          },
        ]);
      },
      registerPolicy: null,
      refuseFallbackActions: true,
    });

    if (!res.ok) throw new Error(`${res.code}: ${res.message}`);
    expect(res.ok).toBe(true);
    const contentCall = capturedStages.find((c) => c.stage.startsWith('scene-content'));
    const actionsCall = capturedStages.find((c) => c.stage === 'scene-actions');
    expect(contentCall?.user).toContain('متوسط سرعة التفاعل = Δ[A] / Δt');
    expect(actionsCall?.user).toContain('متوسط سرعة التفاعل = Δ[A] / Δt');
    expect(actionsCall?.system).toContain('scientific_issue_report');
  });

  it('19. Publication safety: unresolved reports block submit/approve with UNVERIFIED_SCIENTIFIC_ISSUE_REPORTS, never generationIssues', async () => {
    const { queryable } = createFakeReportDb([{ id: 'ver-1', tenantId: 't-1' }]);
    const scene = makeSlideScene('scene-1', 'محتوى قيد التحقق');
    expect(scene.generationIssues).toBeUndefined();

    const persisted = await persistScientificIssueReports(
      queryable,
      {
        tenantId: 't-1',
        versionId: 'ver-1',
        stageId: 'stage-1',
        sceneId: scene.id,
        sceneDigest: sceneEditDigest(scene),
        originPath: 'initial_generation',
      },
      [
        {
          category: 'scientific_inaccuracy',
          suspectedContent: 'محتوى قيد التحقق',
          proposedCorrection: 'محتوى مصحح',
          explanation: 'بلاغ معلّق.',
          sourceUnitIds: ['u-1'],
        },
      ],
    );

    // Still pending_verification → gate refuses with UNVERIFIED_SCIENTIFIC_ISSUE_REPORTS (409)
    await expect(
      refuseUnverifiedScientificIssueReports(queryable as unknown as ConnectableQueryable, {
        tenantId: 't-1',
        versionId: 'ver-1',
        stageId: 'stage-1',
        scenes: [scene],
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof TeachingPackageError &&
        err.code === 'UNVERIFIED_SCIENTIFIC_ISSUE_REPORTS' &&
        err.status === 409,
    );

    // Once verified and rejected → gate passes cleanly
    await reconcileScientificIssueReportsAfterReview(queryable, {
      tenantId: 't-1',
      versionId: 'ver-1',
      reviewId: 'rev-1',
      reports: persisted,
      findings: [],
      scenes: [scene],
      reviewedUnitIds: new Set(['u-1']),
      bookTruncated: false,
    });
    expect(
      await listUnresolvedScientificIssueReports(queryable, {
        tenantId: 't-1',
        versionId: 'ver-1',
        scenes: [scene],
      }),
    ).toHaveLength(0);
    await expect(
      refuseUnverifiedScientificIssueReports(queryable as unknown as ConnectableQueryable, {
        tenantId: 't-1',
        versionId: 'ver-1',
        stageId: 'stage-1',
        scenes: [scene],
      }),
    ).resolves.toBeUndefined();
  });

  it('Fingerprint sanity: normalizes whitespace/case/diacritics while separating distinct errors', () => {
    const a = scientificIssueFingerprint({
      sceneId: 's1',
      sceneDigest: 'd1',
      category: 'scientific_inaccuracy',
      suspectedContent: '  الـسُّرْعَة  =  5 ',
      elementId: 'el-1',
      sourceUnitIds: ['u-2', 'u-1'],
    });
    const b = scientificIssueFingerprint({
      sceneId: 's1',
      sceneDigest: 'd1',
      category: 'scientific_inaccuracy',
      suspectedContent: 'الـسرعة = 5',
      elementId: 'el-1',
      sourceUnitIds: ['u-1', 'u-2'],
    });
    expect(a).toBe(b);
  });

  it('20. Finding 1: real initial-generation option set renders the SCI-02 section in the slide-actions system prompt', async () => {
    let capturedSystem = '';
    await generateSceneActions(
      BASE_OUTLINE,
      BASE_CONTENT,
      async (system) => {
        capturedSystem = system;
        return JSON.stringify([
          { type: 'action', name: 'spotlight', params: { elementId: 'el-eq' } },
          { type: 'text', content: 'نشرح المعادلة بالتفصيل.' },
        ]);
      },
      {
        ctx: {
          pageIndex: 1,
          totalPages: 3,
          allTitles: ['معدل التفاعل', 'العوامل المؤثرة', 'الخلاصة'],
          previousSpeeches: [],
        },
        agents: [],
        languageDirective: 'Arabic',
        learnerFirst: true,
        sourceUnits: [{ id: 'u-1', title: 'السرعة', text: 'متوسط سرعة التفاعل = Δ[A] / Δt' }],
        scientificIssueReporting: true,
        onScientificIssueReports: () => {},
      },
    );

    expect(capturedSystem).toContain('## Scientific Issue Reporting');
    expect(capturedSystem).toContain('"type": "scientific_issue_report"');
  });

  it('21. Finding 2: g5.v12 with an inconclusive report raises a gate warning (never refuses), and Submit + Approve pass after valid acceptance', async () => {
    const scene = makeSlideScene('scene-1', 'محتوى غير محسوم');
    const { queryable } = createFakeReportDb([{ id: 'ver-v12', tenantId: 't-1' }], {
      'stage-1': [scene],
    });
    const persisted = await persistScientificIssueReports(
      queryable,
      {
        tenantId: 't-1',
        versionId: 'ver-v12',
        stageId: 'stage-1',
        sceneId: scene.id,
        sceneDigest: sceneEditDigest(scene),
        originPath: 'initial_generation',
      },
      [
        {
          category: 'unit_or_value_error',
          suspectedContent: 'SECRET_SUSPECTED_CONTENT_MUST_NOT_LEAK',
          proposedCorrection: 'K = 4.5',
          explanation: 'قيمة مشكوك فيها.',
          sourceUnitIds: ['u-missing'],
        },
      ],
    );
    await reconcileScientificIssueReportsAfterReview(queryable, {
      tenantId: 't-1',
      versionId: 'ver-v12',
      reviewId: 'rev-1',
      reports: persisted,
      findings: [],
      scenes: [scene],
      reviewedUnitIds: new Set(['u-1']),
      bookTruncated: true,
    });

    // Does NOT refuse with UNVERIFIED_SCIENTIFIC_ISSUE_REPORTS.
    await expect(
      refuseUnverifiedScientificIssueReports(queryable as unknown as ConnectableQueryable, {
        tenantId: 't-1',
        versionId: 'ver-v12',
        stageId: 'stage-1',
        scenes: [scene],
      }),
    ).resolves.toBeUndefined();

    const v12Version = {
      id: 'ver-v12',
      tenantId: 't-1',
      currentStageId: 'stage-1',
      teachingModel: { key: 'g5', version: 'g5.v12' },
    } as unknown as TeachingPackageVersion;

    const warnings = await resolveVersionWarnings(queryable, v12Version);
    const submitWarning = warnings.find((w) => w.gate === 'submit');
    const approveWarning = warnings.find((w) => w.gate === 'approve');
    expect(submitWarning).toBeDefined();
    expect(approveWarning).toBeDefined();
    expect(submitWarning!.code).toBe(SCIENTIFIC_ISSUE_REPORT_INCONCLUSIVE_WARNING_CODE);
    expect(submitWarning!.message).toContain('Slide 1');
    expect(submitWarning!.message).toContain('عنوان الشريحة');
    expect(submitWarning!.message).toContain('unit_or_value_error');
    expect(JSON.stringify(submitWarning)).not.toContain('SECRET_SUSPECTED_CONTENT_MUST_NOT_LEAK');

    // Without acceptance, Submit raises WARNING_ACCEPTANCE_REQUIRED (not UNVERIFIED_SCIENTIFIC_ISSUE_REPORTS).
    await expect(refuseUnacceptedGateWarnings(queryable, 'submit', v12Version)).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof TeachingPackageError && err.code === 'WARNING_ACCEPTANCE_REQUIRED',
    );

    // With valid acceptances, both Submit and Approve pass cleanly.
    await expect(
      refuseUnacceptedGateWarnings(queryable, 'submit', v12Version, [
        {
          acceptanceId: 'acc-sub-1',
          code: submitWarning!.code,
          accepterRole: submitWarning!.accepterRole,
          scope: submitWarning!.scope,
        },
      ]),
    ).resolves.toBeUndefined();
    await expect(
      refuseUnacceptedGateWarnings(queryable, 'approve', v12Version, [
        {
          acceptanceId: 'acc-app-1',
          code: approveWarning!.code,
          accepterRole: approveWarning!.accepterRole,
          scope: approveWarning!.scope,
        },
      ]),
    ).resolves.toBeUndefined();
  });

  it('22. Finding 2: non-g5.v12 Teaching Model with an inconclusive report neither refuses nor warns on Submit or Approve', async () => {
    const scene = makeSlideScene('scene-1', 'محتوى غير محسوم');
    const { queryable } = createFakeReportDb([{ id: 'ver-v11', tenantId: 't-1' }], {
      'stage-1': [scene],
    });
    const persisted = await persistScientificIssueReports(
      queryable,
      {
        tenantId: 't-1',
        versionId: 'ver-v11',
        stageId: 'stage-1',
        sceneId: scene.id,
        sceneDigest: sceneEditDigest(scene),
        originPath: 'initial_generation',
      },
      [
        {
          category: 'scientific_inaccuracy',
          suspectedContent: 'محتوى غير محسوم',
          proposedCorrection: 'تصحيح',
          explanation: 'سبب',
        },
      ],
    );
    await reconcileScientificIssueReportsAfterReview(queryable, {
      tenantId: 't-1',
      versionId: 'ver-v11',
      reviewId: 'rev-1',
      reports: persisted,
      findings: [],
      scenes: [scene],
      reviewedUnitIds: new Set(),
      bookTruncated: true,
    });

    const v11Version = {
      id: 'ver-v11',
      tenantId: 't-1',
      currentStageId: 'stage-1',
      teachingModel: { key: 'g5', version: 'g5.v11' },
    } as unknown as TeachingPackageVersion;

    await expect(
      refuseUnverifiedScientificIssueReports(queryable as unknown as ConnectableQueryable, {
        tenantId: 't-1',
        versionId: 'ver-v11',
        stageId: 'stage-1',
        scenes: [scene],
      }),
    ).resolves.toBeUndefined();
    expect(await resolveVersionWarnings(queryable, v11Version)).toEqual([]);
    await expect(
      refuseUnacceptedGateWarnings(queryable, 'submit', v11Version),
    ).resolves.toBeUndefined();
    await expect(
      refuseUnacceptedGateWarnings(queryable, 'approve', v11Version),
    ).resolves.toBeUndefined();
  });

  it('23. Finding 2: pending_verification still refuses with 409, and unavailable review moves it to inconclusive', async () => {
    const scene = makeSlideScene('scene-1', 'محتوى لم يُراجع بعد');
    const { queryable } = createFakeReportDb([{ id: 'ver-1', tenantId: 't-1' }]);
    await persistScientificIssueReports(
      queryable,
      {
        tenantId: 't-1',
        versionId: 'ver-1',
        stageId: 'stage-1',
        sceneId: scene.id,
        sceneDigest: sceneEditDigest(scene),
        originPath: 'initial_generation',
      },
      [
        {
          category: 'scientific_inaccuracy',
          suspectedContent: 'محتوى لم يُراجع بعد',
          proposedCorrection: 'تصحيح',
          explanation: 'بلاغ قبل المراجعة.',
        },
      ],
    );

    // Still pending_verification → 409 refusal.
    await expect(
      refuseUnverifiedScientificIssueReports(queryable as unknown as ConnectableQueryable, {
        tenantId: 't-1',
        versionId: 'ver-1',
        stageId: 'stage-1',
        scenes: [scene],
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof TeachingPackageError &&
        err.code === 'UNVERIFIED_SCIENTIFIC_ISSUE_REPORTS' &&
        err.status === 409,
    );

    // Review ends unavailable → transitions pending_verification to inconclusive, so refusal clears.
    const moved = await markPendingReportsInconclusiveOnUnavailable(queryable, {
      tenantId: 't-1',
      versionId: 'ver-1',
      reviewId: 'rev-unavail',
      errorCode: 'REVIEW_ATTEMPTS_EXHAUSTED',
    });
    expect(moved).toBe(1);
    await expect(
      refuseUnverifiedScientificIssueReports(queryable as unknown as ConnectableQueryable, {
        tenantId: 't-1',
        versionId: 'ver-1',
        stageId: 'stage-1',
        scenes: [scene],
      }),
    ).resolves.toBeUndefined();
  });

  it('24. Finding 2: inconclusiveScientificIssueReportsSource reads through context.scenes() only and never calls getOwnerScopedDocumentStore', async () => {
    const scene = makeSlideScene('scene-1', 'محتوى');
    const { queryable } = createFakeReportDb([{ id: 'ver-1', tenantId: 't-1' }]);
    const persisted = await persistScientificIssueReports(
      queryable,
      {
        tenantId: 't-1',
        versionId: 'ver-1',
        stageId: 'stage-1',
        sceneId: scene.id,
        sceneDigest: sceneEditDigest(scene),
        originPath: 'initial_generation',
      },
      [
        {
          category: 'other',
          suspectedContent: 'محتوى',
          proposedCorrection: 'تصحيح',
          explanation: 'سبب',
        },
      ],
    );
    await reconcileScientificIssueReportsAfterReview(queryable, {
      tenantId: 't-1',
      versionId: 'ver-1',
      reviewId: 'rev-1',
      reports: persisted,
      findings: [],
      scenes: [scene],
      reviewedUnitIds: new Set(),
      bookTruncated: true,
    });

    const docStoreSpy = vi.spyOn(ownerScopedDocs, 'getOwnerScopedDocumentStore');
    const scenesFn = vi.fn(async () => [scene]);
    const warnings = await inconclusiveScientificIssueReportsSource({
      gate: 'approve',
      version: {
        id: 'ver-1',
        tenantId: 't-1',
        currentStageId: 'stage-1',
        teachingModel: { key: 'g5', version: 'g5.v12' },
      } as unknown as TeachingPackageVersion,
      queryable,
      scenes: scenesFn,
    });

    expect(scenesFn).toHaveBeenCalledTimes(1);
    expect(docStoreSpy).not.toHaveBeenCalled();
    expect(warnings).toHaveLength(1);
    docStoreSpy.mockRestore();
  });

  it('25. Gap 1: flagged/refix run settles only the slides it actually reviewed and leaves slide B untouched', async () => {
    const db = new PGlite();
    await db.waitReady;
    const pgPool = {
      query: (sql: string, params?: unknown[]) => db.query(sql, params),
      async connect() {
        return {
          query: (sql: string, params?: unknown[]) => db.query(sql, params),
          release() {},
        };
      },
      async end() {
        await db.close();
      },
    };
    const qp = pgPool as unknown as Queryable;
    const cp = pgPool as unknown as ConnectableQueryable;
    try {
      await ensureDocumentSchema(qp);
      await ensureStageMetaSchema(qp);
      await ensureTeachingPackageSchema(qp);

      await qp.query(
        `INSERT INTO document_stages (id, name, data, created_at, updated_at)
         VALUES ('stage-1', 'Test stage', '{}'::jsonb, 1, 1)`,
        [],
      );
      await qp.query(
        `INSERT INTO stage_meta (stage_id, owner_id)
         VALUES ('stage-1', 'teaching-package')`,
        [],
      );

      const sceneA = makeSlideScene('scene-a', 'محتوى الشريحة أ');
      const sceneB = makeSlideScene('scene-b', 'محتوى الشريحة ب');
      await insertVersion(qp, {
        id: 'ver-flagged',
        aggregate: { tenantId: 't-1', learningItem: { type: 'lesson', id: '301' } },
        version: 1,
        status: 'draft',
        currentStageId: 'stage-1',
        currentAttemptId: 'att-1',
        teachingModel: { key: 'g5', version: 'g5.v12' },
        now: 1,
      });
      await insertAttempt(qp, {
        id: 'att-1',
        aggregate: { tenantId: 't-1', learningItem: { type: 'lesson', id: '301' } },
        versionId: 'ver-flagged',
        kind: 'initial',
        status: 'succeeded',
        requestedByActorRef: 'system:test',
        teachingModel: { key: 'g5', version: 'g5.v12' },
        inputSnapshot: { lessonTitle: 'كيمياء' } as never,
        now: 1,
      });
      await upsertContentUnits(qp, {
        tenantId: 't-1',
        attemptId: 'att-1',
        units: [
          {
            unitId: 'u-1',
            orderIndex: 1,
            role: 'concept',
            title: 'وحدة',
            normalizedText: 'نص الكتاب الصحيح',
          },
        ],
      });

      // Seed a flagged/refix review whose `reviewedAt` is ALREADY non-null (first review done).
      await insertQueuedReview(qp, {
        id: 'tpr-flagged-1',
        aggregate: { tenantId: 't-1', learningItem: { type: 'lesson', id: '301' } },
        versionId: 'ver-flagged',
        attemptId: 'att-1',
        stageId: 'stage-1',
        subjectCode: 'CHEMISTRY',
        now: 10,
      });
      await claimReview(qp, 'tpr-flagged-1', { workerId: 'seed', now: 11, leaseMs: 1 });
      await saveReviewProgress(
        qp,
        'tpr-flagged-1',
        'seed',
        {
          reviewedAt: 20,
          findings: [makeFinding({ id: 'f-a', targetId: sceneA.id })],
        },
        20,
      );
      await qp.query(
        `UPDATE teaching_package_reviews SET status = 'queued', lease_owner = NULL, lease_until = NULL WHERE id = 'tpr-flagged-1'`,
        [],
      );

      // Persist pending reports on BOTH slide A and slide B.
      await persistScientificIssueReports(
        qp,
        {
          tenantId: 't-1',
          versionId: 'ver-flagged',
          stageId: 'stage-1',
          sceneId: sceneA.id,
          sceneDigest: sceneEditDigest(sceneA),
          originPath: 'full_regeneration',
          now: 50,
        },
        [
          {
            category: 'scientific_inaccuracy',
            suspectedContent: 'محتوى الشريحة أ',
            proposedCorrection: 'تصحيح أ',
            explanation: 'بلاغ على أ.',
            sourceUnitIds: ['u-1'],
          },
        ],
      );
      await persistScientificIssueReports(
        qp,
        {
          tenantId: 't-1',
          versionId: 'ver-flagged',
          stageId: 'stage-1',
          sceneId: sceneB.id,
          sceneDigest: sceneEditDigest(sceneB),
          originPath: 'full_regeneration',
          now: 50,
        },
        [
          {
            category: 'scientific_inaccuracy',
            suspectedContent: 'محتوى الشريحة ب',
            proposedCorrection: 'تصحيح ب',
            explanation: 'بلاغ على ب.',
            sourceUnitIds: ['u-1'],
          },
        ],
      );

      const receivedCandidateSceneIds: string[] = [];
      await runPackageReview('tpr-flagged-1', {
        pool: cp,
        workerId: 'w-refix',
        loadScenes: async () => [sceneA, sceneB],
        readStageRev: async () => 1,
        callReviewer: async (req) => {
          for (const c of req.candidateReports ?? []) receivedCandidateSceneIds.push(c.sceneId);
          return {
            answer: { summary: 'الشريحة أ سليمة الآن.', findings: [] },
            call: { provider: 'openai', modelString: 'openai:mock', usage: null },
          };
        },
        fixLoop: async (ctx) => {
          // Flagged run reviews ONLY slide A, never slide B.
          await ctx.callReviewer({
            review: ctx.review,
            units: ctx.units,
            slides: ctx.slides.filter((s) => s.id === sceneA.id),
            focusIds: new Set([sceneA.id]),
          });
          return {
            findings: ctx.findings.map((f) => ({ ...f, status: 'fixed' as const })),
            fixes: [],
            seenScenes: ctx.scenes,
          };
        },
      });

      expect(receivedCandidateSceneIds).toEqual([sceneA.id]);
      const reports = await listScientificIssueReportsForVersion(qp, {
        tenantId: 't-1',
        versionId: 'ver-flagged',
      });
      const reportA = reports.find((r) => r.sceneId === sceneA.id)!;
      const reportB = reports.find((r) => r.sceneId === sceneB.id)!;
      expect(reportA.status).toBe('rejected');
      expect(reportB.status).toBe('pending_verification');
    } finally {
      await pgPool.end();
    }
  });

  it('26. Gap 1: narration-only change alters reviewInputDigest and post-review pending report marks finished review stale', async () => {
    const before = makeSlideScene('scene-1', 'نص ثابت', 'شرح قديم');
    const after = makeSlideScene('scene-1', 'نص ثابت', 'شرح جديد مختلف');
    expect(reviewInputDigest([after])).not.toBe(reviewInputDigest([before]));

    const { queryable } = createFakeReportDb([{ id: 'ver-1', tenantId: 't-1' }], {
      'stage-1': [before],
    });
    await persistScientificIssueReports(
      queryable,
      {
        tenantId: 't-1',
        versionId: 'ver-1',
        stageId: 'stage-1',
        sceneId: before.id,
        sceneDigest: sceneEditDigest(before),
        originPath: 'narration_regeneration',
        now: 500,
      },
      [
        {
          category: 'scientific_inaccuracy',
          suspectedContent: 'نص ثابت',
          proposedCorrection: 'نص مصحح',
          explanation: 'بلاغ بعد المراجعة.',
        },
      ],
    );

    const stale = await isReviewStaleOn(
      queryable,
      {
        status: 'passed',
        reviewedStageRev: 1,
        reviewedStageDigest: reviewInputDigest([before]),
        reviewedAt: 100,
      },
      1,
      { id: 'ver-1', tenantId: 't-1', currentStageId: 'stage-1' },
    );
    expect(stale).toBe(true);
  });

  it('27. Round 3 Fix 1: version with no review and no producing attempt stores report as inconclusive; g5.v12 warns and passes after acceptance', async () => {
    const db = new PGlite();
    await db.waitReady;
    const pgPool = {
      query: (sql: string, params?: unknown[]) => db.query(sql, params),
      async connect() {
        return {
          query: (sql: string, params?: unknown[]) => db.query(sql, params),
          release() {},
        };
      },
      async end() {
        await db.close();
      },
    };
    const qp = pgPool as unknown as Queryable;
    try {
      await ensureDocumentSchema(qp);
      await ensureStageMetaSchema(qp);
      await ensureTeachingPackageSchema(qp);

      const scene = makeSlideScene('scene-1', 'محتوى بدون مراجعة');
      await qp.query(
        `INSERT INTO document_stages (id, name, data, created_at, updated_at)
         VALUES ('stage-1', 'Stage', '{}'::jsonb, 1, 1)`,
        [],
      );
      await qp.query(
        `INSERT INTO document_scenes (id, stage_id, scene_order, data)
         VALUES ('scene-1', 'stage-1', 1, $1::jsonb)`,
        [JSON.stringify(scene)],
      );
      await qp.query(
        `INSERT INTO stage_meta (stage_id, owner_id) VALUES ('stage-1', 'teaching-package')`,
        [],
      );
      await insertVersion(qp, {
        id: 'ver-noreview-v12',
        aggregate: { tenantId: 't-1', learningItem: { type: 'lesson', id: '401' } },
        version: 1,
        status: 'draft',
        currentStageId: 'stage-1',
        currentAttemptId: null,
        teachingModel: { key: 'g5', version: 'g5.v12' },
        now: 1,
      });

      expect(
        await versionCanBeReviewed(qp, { tenantId: 't-1', versionId: 'ver-noreview-v12' }),
      ).toBe(false);

      const stored = await persistScientificIssueReports(
        qp,
        {
          tenantId: 't-1',
          versionId: 'ver-noreview-v12',
          stageId: 'stage-1',
          sceneId: scene.id,
          sceneDigest: sceneEditDigest(scene),
          originPath: 'full_regeneration',
          now: 50,
        },
        [
          {
            category: 'scientific_inaccuracy',
            suspectedContent: 'محتوى بدون مراجعة',
            proposedCorrection: 'تصحيح',
            explanation: 'بلاغ على نسخة بلا مراجعة.',
          },
        ],
      );

      expect(stored).toHaveLength(1);
      expect(stored[0]!.status).toBe('inconclusive');
      expect(stored[0]!.verificationNote).toBe(NO_REVIEW_POSSIBLE_VERIFICATION_NOTE);

      // Does NOT refuse with 409 UNVERIFIED_SCIENTIFIC_ISSUE_REPORTS.
      await expect(
        refuseUnverifiedScientificIssueReports(qp, {
          tenantId: 't-1',
          versionId: 'ver-noreview-v12',
          stageId: 'stage-1',
          scenes: [scene],
        }),
      ).resolves.toBeUndefined();

      // g5.v12 returns the gate warning, and Submit passes after valid acceptance.
      const v12Version = {
        id: 'ver-noreview-v12',
        tenantId: 't-1',
        currentStageId: 'stage-1',
        teachingModel: { key: 'g5', version: 'g5.v12' },
      } as unknown as TeachingPackageVersion;
      const warnings = await resolveVersionWarnings(qp, v12Version);
      const submitWarning = warnings.find((w) => w.gate === 'submit');
      expect(submitWarning?.code).toBe(SCIENTIFIC_ISSUE_REPORT_INCONCLUSIVE_WARNING_CODE);
      await expect(
        refuseUnacceptedGateWarnings(qp, 'submit', v12Version, [
          {
            acceptanceId: 'acc-1',
            code: submitWarning!.code,
            accepterRole: submitWarning!.accepterRole,
            scope: submitWarning!.scope,
          },
        ]),
      ).resolves.toBeUndefined();
    } finally {
      await pgPool.end();
    }
  });

  it('28. Round 3 Fix 1: same unreviewable version on non-g5.v12 stores inconclusive and Submit passes with no warning', async () => {
    const db = new PGlite();
    await db.waitReady;
    const pgPool = {
      query: (sql: string, params?: unknown[]) => db.query(sql, params),
      async end() {
        await db.close();
      },
    };
    const qp = pgPool as unknown as Queryable;
    try {
      await ensureDocumentSchema(qp);
      await ensureStageMetaSchema(qp);
      await ensureTeachingPackageSchema(qp);

      const scene = makeSlideScene('scene-1', 'محتوى قديم');
      await qp.query(
        `INSERT INTO document_stages (id, name, data, created_at, updated_at)
         VALUES ('stage-1', 'Stage', '{}'::jsonb, 1, 1)`,
        [],
      );
      await qp.query(
        `INSERT INTO document_scenes (id, stage_id, scene_order, data)
         VALUES ('scene-1', 'stage-1', 1, $1::jsonb)`,
        [JSON.stringify(scene)],
      );
      await qp.query(
        `INSERT INTO stage_meta (stage_id, owner_id) VALUES ('stage-1', 'teaching-package')`,
        [],
      );
      await insertVersion(qp, {
        id: 'ver-noreview-v11',
        aggregate: { tenantId: 't-1', learningItem: { type: 'lesson', id: '402' } },
        version: 1,
        status: 'draft',
        currentStageId: 'stage-1',
        currentAttemptId: null,
        teachingModel: { key: 'g5', version: 'g5.v11' },
        now: 1,
      });

      const stored = await persistScientificIssueReports(
        qp,
        {
          tenantId: 't-1',
          versionId: 'ver-noreview-v11',
          stageId: 'stage-1',
          sceneId: scene.id,
          sceneDigest: sceneEditDigest(scene),
          originPath: 'full_regeneration',
          now: 50,
        },
        [
          {
            category: 'other',
            suspectedContent: 'محتوى قديم',
            proposedCorrection: 'تصحيح',
            explanation: 'بلاغ على نسخة v11 بلا مراجعة.',
          },
        ],
      );
      expect(stored[0]!.status).toBe('inconclusive');

      const v11Version = {
        id: 'ver-noreview-v11',
        tenantId: 't-1',
        currentStageId: 'stage-1',
        teachingModel: { key: 'g5', version: 'g5.v11' },
      } as unknown as TeachingPackageVersion;
      await expect(
        refuseUnverifiedScientificIssueReports(qp, {
          tenantId: 't-1',
          versionId: 'ver-noreview-v11',
          stageId: 'stage-1',
          scenes: [scene],
        }),
      ).resolves.toBeUndefined();
      expect(await resolveVersionWarnings(qp, v11Version)).toEqual([]);
      await expect(refuseUnacceptedGateWarnings(qp, 'submit', v11Version)).resolves.toBeUndefined();
    } finally {
      await pgPool.end();
    }
  });

  it('29. Round 3 Fix 1: version with a review row still stores new reports as pending_verification', async () => {
    const db = new PGlite();
    await db.waitReady;
    const pgPool = {
      query: (sql: string, params?: unknown[]) => db.query(sql, params),
      async end() {
        await db.close();
      },
    };
    const qp = pgPool as unknown as Queryable;
    try {
      await ensureDocumentSchema(qp);
      await ensureStageMetaSchema(qp);
      await ensureTeachingPackageSchema(qp);

      const scene = makeSlideScene('scene-1', 'محتوى بمراجعة');
      await qp.query(
        `INSERT INTO document_stages (id, name, data, created_at, updated_at)
         VALUES ('stage-1', 'Stage', '{}'::jsonb, 1, 1)`,
        [],
      );
      await qp.query(
        `INSERT INTO stage_meta (stage_id, owner_id) VALUES ('stage-1', 'teaching-package')`,
        [],
      );
      await insertVersion(qp, {
        id: 'ver-with-review',
        aggregate: { tenantId: 't-1', learningItem: { type: 'lesson', id: '403' } },
        version: 1,
        status: 'draft',
        currentStageId: 'stage-1',
        currentAttemptId: 'att-403',
        teachingModel: { key: 'g5', version: 'g5.v12' },
        now: 1,
      });
      await insertQueuedReview(qp, {
        id: 'tpr-403',
        aggregate: { tenantId: 't-1', learningItem: { type: 'lesson', id: '403' } },
        versionId: 'ver-with-review',
        attemptId: 'att-403',
        stageId: 'stage-1',
        subjectCode: 'CHEMISTRY',
        now: 2,
      });

      expect(
        await versionCanBeReviewed(qp, { tenantId: 't-1', versionId: 'ver-with-review' }),
      ).toBe(true);
      const stored = await persistScientificIssueReports(
        qp,
        {
          tenantId: 't-1',
          versionId: 'ver-with-review',
          stageId: 'stage-1',
          sceneId: scene.id,
          sceneDigest: sceneEditDigest(scene),
          originPath: 'initial_generation',
          now: 50,
        },
        [
          {
            category: 'scientific_inaccuracy',
            suspectedContent: 'محتوى بمراجعة',
            proposedCorrection: 'تصحيح',
            explanation: 'بلاغ على نسخة لها مراجعة.',
          },
        ],
      );
      expect(stored[0]!.status).toBe('pending_verification');
    } finally {
      await pgPool.end();
    }
  });

  it('30. Round 3 Fix 1: when versionCanBeReviewed throws, report defaults to pending_verification and persistence succeeds', async () => {
    const { queryable } = createFakeReportDb([{ id: 'ver-1', tenantId: 't-1' }]);
    const scene = makeSlideScene('scene-1', 'نص');
    const stored = await persistScientificIssueReports(
      queryable,
      {
        tenantId: 't-1',
        versionId: 'ver-1',
        stageId: 'stage-1',
        sceneId: scene.id,
        sceneDigest: sceneEditDigest(scene),
        originPath: 'initial_generation',
        canVersionBeReviewed: async () => {
          throw new Error('DB read glitch');
        },
      },
      [
        {
          category: 'other',
          suspectedContent: 'نص',
          proposedCorrection: 'تصحيح',
          explanation: 'سبب',
        },
      ],
    );
    expect(stored).toHaveLength(1);
    expect(stored[0]!.status).toBe('pending_verification');
  });

  it('31. Round 3 Fix 2: auto-fix report emitted before a later focused check is sent to reviewer and reconciled', async () => {
    const db = new PGlite();
    await db.waitReady;
    const pgPool = {
      query: (sql: string, params?: unknown[]) => db.query(sql, params),
      async connect() {
        return {
          query: (sql: string, params?: unknown[]) => db.query(sql, params),
          release() {},
        };
      },
      async end() {
        await db.close();
      },
    };
    const qp = pgPool as unknown as Queryable;
    const cp = pgPool as unknown as ConnectableQueryable;
    try {
      await ensureDocumentSchema(qp);
      await ensureStageMetaSchema(qp);
      await ensureTeachingPackageSchema(qp);

      const sceneA = makeSlideScene('scene-a', 'محتوى الشريحة أ');
      await qp.query(
        `INSERT INTO document_stages (id, name, data, created_at, updated_at)
         VALUES ('stage-1', 'Stage', '{}'::jsonb, 1, 1)`,
        [],
      );
      await qp.query(
        `INSERT INTO stage_meta (stage_id, owner_id) VALUES ('stage-1', 'teaching-package')`,
        [],
      );
      await insertVersion(qp, {
        id: 'ver-af1',
        aggregate: { tenantId: 't-1', learningItem: { type: 'lesson', id: '404' } },
        version: 1,
        status: 'draft',
        currentStageId: 'stage-1',
        currentAttemptId: 'att-404',
        teachingModel: { key: 'g5', version: 'g5.v12' },
        now: 1,
      });
      await insertAttempt(qp, {
        id: 'att-404',
        aggregate: { tenantId: 't-1', learningItem: { type: 'lesson', id: '404' } },
        versionId: 'ver-af1',
        kind: 'initial',
        status: 'succeeded',
        requestedByActorRef: 'system:test',
        teachingModel: { key: 'g5', version: 'g5.v12' },
        inputSnapshot: { lessonTitle: 'كيمياء' } as never,
        now: 1,
      });
      await upsertContentUnits(qp, {
        tenantId: 't-1',
        attemptId: 'att-404',
        units: [
          {
            unitId: 'u-1',
            orderIndex: 1,
            role: 'concept',
            title: 'وحدة',
            normalizedText: 'نص الكتاب الصحيح',
          },
        ],
      });
      await insertQueuedReview(qp, {
        id: 'tpr-af1',
        aggregate: { tenantId: 't-1', learningItem: { type: 'lesson', id: '404' } },
        versionId: 'ver-af1',
        attemptId: 'att-404',
        stageId: 'stage-1',
        subjectCode: 'CHEMISTRY',
        now: 10,
      });
      await claimReview(qp, 'tpr-af1', { workerId: 'seed', now: 11, leaseMs: 1 });
      await saveReviewProgress(
        qp,
        'tpr-af1',
        'seed',
        { reviewedAt: 20, findings: [makeFinding({ id: 'f-a', targetId: sceneA.id })] },
        20,
      );
      await qp.query(
        `UPDATE teaching_package_reviews SET status = 'queued', lease_owner = NULL, lease_until = NULL WHERE id = 'tpr-af1'`,
        [],
      );

      let emittedReportId = '';
      const sentIds: string[] = [];
      await runPackageReview('tpr-af1', {
        pool: cp,
        workerId: 'w-af1',
        loadScenes: async () => [sceneA],
        readStageRev: async () => 1,
        callReviewer: async (req) => {
          for (const c of req.candidateReports ?? []) sentIds.push(c.id);
          return {
            answer: { summary: 'الشريحة أ سليمة.', findings: [] },
            call: { provider: 'openai', modelString: 'openai:mock', usage: null },
          };
        },
        fixLoop: async (ctx) => {
          // Auto-fix emits a NEW report after the review run started, BEFORE the focused check.
          const created = await persistScientificIssueReports(
            qp,
            {
              tenantId: 't-1',
              versionId: 'ver-af1',
              stageId: 'stage-1',
              sceneId: sceneA.id,
              sceneDigest: sceneEditDigest(sceneA),
              originPath: 'auto_fix',
              now: 60,
            },
            [
              {
                category: 'scientific_inaccuracy',
                suspectedContent: 'محتوى الشريحة أ',
                proposedCorrection: 'تصحيح جديد',
                explanation: 'بلاغ أثناء auto_fix قبل الفحص.',
                sourceUnitIds: ['u-1'],
              },
            ],
          );
          emittedReportId = created[0]!.id;

          // Later focused check runs on sceneA → must reload and send `emittedReportId`.
          await ctx.callReviewer({
            review: ctx.review,
            units: ctx.units,
            slides: ctx.slides,
            focusIds: new Set([sceneA.id]),
          });
          return {
            findings: ctx.findings.map((f) => ({ ...f, status: 'fixed' as const })),
            fixes: [],
            seenScenes: ctx.scenes,
          };
        },
      });

      expect(sentIds).toContain(emittedReportId);
      const reports = await listScientificIssueReportsForVersion(qp, {
        tenantId: 't-1',
        versionId: 'ver-af1',
      });
      expect(reports).toHaveLength(1);
      expect(reports[0]!.status).toBe('rejected');
    } finally {
      await pgPool.end();
    }
  });

  it('32. Round 3 Fix 2: auto-fix report emitted with no later focused check stays pending_verification (not rejected) and Submit returns PACKAGE_REVIEW_STALE', async () => {
    const db = new PGlite();
    await db.waitReady;
    const pgPool = {
      query: (sql: string, params?: unknown[]) => db.query(sql, params),
      async connect() {
        return {
          query: (sql: string, params?: unknown[]) => db.query(sql, params),
          release() {},
        };
      },
      async end() {
        await db.close();
      },
    };
    const qp = pgPool as unknown as Queryable;
    const cp = pgPool as unknown as ConnectableQueryable;
    try {
      await ensureDocumentSchema(qp);
      await ensureStageMetaSchema(qp);
      await ensureTeachingPackageSchema(qp);

      const sceneA = makeSlideScene('scene-a', 'محتوى الشريحة أ');
      await qp.query(
        `INSERT INTO document_stages (id, name, data, created_at, updated_at)
         VALUES ('stage-1', 'Stage', '{}'::jsonb, 1, 1)`,
        [],
      );
      await qp.query(
        `INSERT INTO document_scenes (id, stage_id, scene_order, data)
         VALUES ('scene-a', 'stage-1', 1, $1::jsonb)`,
        [JSON.stringify(sceneA)],
      );
      await qp.query(
        `INSERT INTO stage_meta (stage_id, owner_id) VALUES ('stage-1', 'teaching-package')`,
        [],
      );
      await insertVersion(qp, {
        id: 'ver-af2',
        aggregate: { tenantId: 't-1', learningItem: { type: 'lesson', id: '405' } },
        version: 1,
        status: 'draft',
        currentStageId: 'stage-1',
        currentAttemptId: 'att-405',
        teachingModel: { key: 'g5', version: 'g5.v12' },
        now: 1,
      });
      await insertAttempt(qp, {
        id: 'att-405',
        aggregate: { tenantId: 't-1', learningItem: { type: 'lesson', id: '405' } },
        versionId: 'ver-af2',
        kind: 'initial',
        status: 'succeeded',
        requestedByActorRef: 'system:test',
        teachingModel: { key: 'g5', version: 'g5.v12' },
        inputSnapshot: { lessonTitle: 'كيمياء' } as never,
        now: 1,
      });
      await upsertContentUnits(qp, {
        tenantId: 't-1',
        attemptId: 'att-405',
        units: [
          {
            unitId: 'u-1',
            orderIndex: 1,
            role: 'concept',
            title: 'وحدة',
            normalizedText: 'نص الكتاب الصحيح',
          },
        ],
      });
      await insertQueuedReview(qp, {
        id: 'tpr-af2',
        aggregate: { tenantId: 't-1', learningItem: { type: 'lesson', id: '405' } },
        versionId: 'ver-af2',
        attemptId: 'att-405',
        stageId: 'stage-1',
        subjectCode: 'CHEMISTRY',
        now: 10,
      });
      await claimReview(qp, 'tpr-af2', { workerId: 'seed', now: 11, leaseMs: 1 });
      await saveReviewProgress(
        qp,
        'tpr-af2',
        'seed',
        {
          reviewedAt: 20,
          findings: [makeFinding({ id: 'f-a', targetId: sceneA.id })],
          reviewBaseline: {
            digest: reviewInputDigest([sceneA]),
            sequence: [sceneA.id],
            slides: { [sceneA.id]: 'x' },
          },
        },
        20,
      );
      await qp.query(
        `UPDATE teaching_package_reviews SET status = 'queued', lease_owner = NULL, lease_until = NULL WHERE id = 'tpr-af2'`,
        [],
      );

      // Run-start candidate on sceneA (must still settle).
      const runStartReport = await persistScientificIssueReports(
        qp,
        {
          tenantId: 't-1',
          versionId: 'ver-af2',
          stageId: 'stage-1',
          sceneId: sceneA.id,
          sceneDigest: sceneEditDigest(sceneA),
          originPath: 'initial_generation',
          now: 15,
        },
        [
          {
            category: 'unit_or_value_error',
            suspectedContent: 'بلاغ أولي',
            proposedCorrection: 'تصحيح أولي',
            explanation: 'بلاغ قبل بداية المراجعة.',
            sourceUnitIds: ['u-1'],
          },
        ],
      );

      let unseenAutoFixReportId = '';
      await runPackageReview('tpr-af2', {
        pool: cp,
        workerId: 'w-af2',
        loadScenes: async () => [sceneA],
        readStageRev: async () => 1,
        callReviewer: async () => ({
          answer: { summary: 'الشريحة أ سليمة.', findings: [] },
          call: { provider: 'openai', modelString: 'openai:mock', usage: null },
        }),
        fixLoop: async (ctx) => {
          // Focused check runs FIRST (sees runStartReport only).
          await ctx.callReviewer({
            review: ctx.review,
            units: ctx.units,
            slides: ctx.slides,
            focusIds: new Set([sceneA.id]),
          });
          // Then an auto-fix emits a NEW report AFTER the last focused check (never seen by reviewer).
          const unseen = await persistScientificIssueReports(
            qp,
            {
              tenantId: 't-1',
              versionId: 'ver-af2',
              stageId: 'stage-1',
              sceneId: sceneA.id,
              sceneDigest: sceneEditDigest(sceneA),
              originPath: 'auto_fix',
              now: 90,
            },
            [
              {
                category: 'formula_or_calculation_error',
                suspectedContent: 'معادلة لم يرها المراجع',
                proposedCorrection: 'معادلة مصححة',
                explanation: 'بلاغ بعد آخر فحص.',
                sourceUnitIds: ['u-1'],
              },
            ],
          );
          unseenAutoFixReportId = unseen[0]!.id;
          return {
            findings: ctx.findings.map((f) => ({ ...f, status: 'fixed' as const })),
            fixes: [],
            seenScenes: ctx.scenes,
          };
        },
      });

      const reports = await listScientificIssueReportsForVersion(qp, {
        tenantId: 't-1',
        versionId: 'ver-af2',
      });
      const rStart = reports.find((r) => r.id === runStartReport[0]!.id)!;
      const rUnseen = reports.find((r) => r.id === unseenAutoFixReportId)!;
      // Run-start candidate settled as rejected; unseen auto-fix report stayed pending_verification.
      expect(rStart.status).toBe('rejected');
      expect(rUnseen.status).toBe('pending_verification');

      // Submit sees PACKAGE_REVIEW_STALE so the next review settles the unseen report.
      await expect(
        refuseStaleReview(
          qp,
          { id: 'ver-af2', tenantId: 't-1', currentStageId: 'stage-1', status: 'draft' },
          1,
        ),
      ).rejects.toMatchObject({ code: 'PACKAGE_REVIEW_STALE' });
    } finally {
      await pgPool.end();
    }
  });
});
