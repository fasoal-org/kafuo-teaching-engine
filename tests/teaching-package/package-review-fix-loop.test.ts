import { describe, expect, it, vi } from 'vitest';

import type { AppScene } from '@/lib/types/stage';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import {
  createPackageReviewFixLoop,
  fixIdempotencyKey,
  fixInstruction,
  fixRetryIdempotencyKey,
  PACKAGE_REVIEWER_ACTOR,
  REVIEWER_REGENERATION_LEASE_MAX_SECONDS,
  worseningFindings,
} from '@/lib/server/teaching-package/package-review-fix-loop';
import {
  generationIssueFindings,
  REVIEW_LEASE_MS,
  reviewStatusOf,
} from '@/lib/server/teaching-package/package-review';
import {
  DEFAULT_SCENE_REGENERATION_LEASE_SECONDS,
  sceneRegenerationLeaseSeconds,
} from '@/lib/server/teaching-package/scene-regeneration-store';
import { reviewSlidesOf } from '@/lib/server/teaching-package/package-review-input';
import { intentFindingGate } from '@/lib/server/teaching-package/package-review-freshness';
import { seedRefixFindings } from '@/lib/server/teaching-package/package-review-refix';
import {
  packageReviewWire,
  type PackageReview,
  type StoredFinding,
} from '@/lib/server/teaching-package/package-review-store';

/**
 * The reviewer's fix loop (ai-reviewer-layer plan D-1, §4.4) with fakes for
 * the regeneration, the narration audio, the version and the reviewer: no
 * model, no TTS, no database.
 */

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

function slide(
  id: string,
  order: number,
  text: string,
  extra: Record<string, unknown> = {},
): AppScene {
  return {
    id,
    stageId: 'stage-1',
    title: `شريحة ${order}`,
    order,
    type: 'slide',
    content: { type: 'slide', canvas: { elements: [{ id: 'e', type: 'text', content: text }] } },
    actions: [{ id: 'a', type: 'speech', text: `شرح ${text}` }],
    ...extra,
  } as unknown as AppScene;
}

const REVIEW: PackageReview = {
  id: 'tpr-abc',
  tenantId: 't-1',
  learningItem: { type: 'lesson', id: '429' },
  versionId: 'tpv-1',
  attemptId: 'tpa-1',
  stageId: 'stage-1',
  subjectCode: 'MATH',
  status: 'running',
  provider: 'anthropic',
  model: 'anthropic:claude-opus-5-5',
  summary: 's',
  findings: [],
  fixes: [],
  errorCode: null,
  inputTokens: null,
  outputTokens: null,
  costUsd: null,
  bookTruncated: false,
  runAttempts: 1,
  leaseOwner: 'w',
  leaseUntil: 1,
  reviewedAt: 1,
  reviewedStageRev: null,
  reviewedStageDigest: null,
  reviewBaseline: null,
  createdAt: 1,
  startedAt: 1,
  completedAt: null,
};

function finding(id: string, targetId: string, check: StoredFinding['check']): StoredFinding {
  return {
    id,
    targetId,
    targetTitle: '',
    targetOrder: null,
    check,
    severity: 'high',
    bookEvidence: { quote: 'q', unitId: null },
    whatIsWrong: 'خطأ',
    fixNote: `صحح ${id}`,
    status: 'open',
    teacherReason: null,
  };
}

function setup(options: {
  scenes: AppScene[];
  findings: StoredFinding[];
  regenerate?: ReturnType<typeof vi.fn>;
  regenerateAudio?: ReturnType<typeof vi.fn>;
  versionStatus?: string;
  liveScenes?: Map<string, AppScene>;
  rereview?: (focus: string, focusText: string) => Array<Record<string, unknown>>;
  /** g5.v10 (quality plan W2). */
  learnerFirst?: boolean;
  restore?: ReturnType<typeof vi.fn>;
  /** The call log, shared with a test's own fakes. */
  order?: string[];
  /** RV-5: the route that served each re-review (default: Opus). */
  servedBy?: (focus: string) => { provider: 'anthropic' | 'openai'; modelString: string };
}) {
  const order: string[] = options.order ?? [];
  const regenerated = new Map<string, AppScene>();
  const regenerate =
    options.regenerate ??
    vi.fn(async (_grant, sceneId: string) => {
      order.push(`regenerate:${sceneId}`);
      const base = options.scenes.find((scene) => scene.id === sceneId)!;
      const next = slide(sceneId, base.order, 'مصحح');
      regenerated.set(sceneId, next);
      return {
        status: 200,
        body: {
          regenerationId: `tpsr-${sceneId}`,
          status: 'succeeded',
          replayed: false,
          sceneId,
          scene: next,
          resultSceneRev: 2,
          current: { rev: 2, scene: next },
        },
      };
    });
  const regenerateAudio =
    options.regenerateAudio ??
    vi.fn(async (_grant, sceneId: string) => {
      order.push(`audio:${sceneId}`);
      return { sceneId, scene: regenerated.get(sceneId)!, rev: 3, generated: 1, missing: 0 };
    });
  const callReviewer = vi.fn(
    async (request: {
      focusIds?: Set<string>;
      slides: Array<{ id: string; visibleText: string }>;
    }) => {
      const focus = [...(request.focusIds ?? [])][0]!;
      order.push(`rereview:${focus}`);
      const focusText = request.slides.find((s) => s.id === focus)?.visibleText ?? '';
      return {
        answer: {
          summary: 's',
          findings: (options.rereview?.(focus, focusText) ?? []) as never,
        },
        call: {
          ...(options.servedBy?.(focus) ?? {
            provider: 'anthropic' as const,
            modelString: 'anthropic:claude-opus-5-5',
          }),
          usage: null,
        },
      };
    },
  );
  const recordProgress = vi.fn(async () => {});
  const loop = createPackageReviewFixLoop({
    regenerate: regenerate as never,
    regenerateAudio: regenerateAudio as never,
    ...(options.restore ? { restore: options.restore as never } : {}),
    readVersion: (async () => ({
      id: 'tpv-1',
      tenantId: 't-1',
      status: options.versionStatus ?? 'draft',
      currentStageId: 'stage-1',
    })) as never,
    readScene: async (_pool, _stage, sceneId) => {
      const scene =
        options.liveScenes?.get(sceneId) ?? options.scenes.find((s) => s.id === sceneId);
      return scene ? { rev: 1, scene } : null;
    },
  });
  const run = () =>
    loop({
      pool: {} as never,
      review: REVIEW,
      units: [{ id: 'book', title: null, role: null, text: 'نص الكتاب' }],
      slides: reviewSlidesOf(options.scenes),
      scenes: options.scenes,
      findings: options.findings,
      ...(options.learnerFirst ? { learnerFirst: true as const } : {}),
      heartbeat: async () => true,
      callReviewer: callReviewer as never,
      recordProgress,
      now: () => 1,
    });
  return { run, regenerate, regenerateAudio, callReviewer, recordProgress, order };
}

/**
 * W2's regeneration fake: the first fix writes «مصحح», the retry (key `-w`) writes
 * «مصحح ثان»; every call is logged with its key and instruction.
 */
/** The last slide each fake regeneration made (the fake narration audio voices it). */
const LAST_REGENERATED = new Map<string, AppScene>();

function regenerateByKey(order: string[], scenes: AppScene[]) {
  return vi.fn(async (_grant, sceneId: string, request: { idempotencyKey: string }) => {
    const retry = request.idempotencyKey.endsWith('-w');
    order.push(`regenerate:${sceneId}${retry ? ':retry' : ''}`);
    const base = scenes.find((scene) => scene.id === sceneId)!;
    const next = slide(sceneId, base.order, retry ? 'مصحح ثان' : 'مصحح');
    LAST_REGENERATED.set(sceneId, next);
    return {
      status: 200,
      body: {
        regenerationId: `tpsr-${sceneId}${retry ? '-w' : ''}`,
        status: 'succeeded',
        replayed: false,
        sceneId,
        scene: next,
        resultSceneRev: 2,
        current: { rev: 2, scene: next },
      },
    };
  });
}

const worse = (focus: string, check = 'S6', severity = 'high') => ({
  targetId: focus,
  check,
  severity,
  bookEvidence: { quote: 'q', unitId: null },
  whatIsWrong: 'الأوقات تُقرأ ثمانية وثلاثين',
  fixNote: 'اقرأ الوقت الثامنة والنصف',
});

describe('package review fix loop (D-1)', () => {
  const scenes = [slide('s1', 1, 'أ'), slide('s2', 2, 'ب'), slide('s3', 3, 'ج')];

  it('fixed: one regeneration per slide under the system actor, audio AFTER it, then a re-review of that slide with its neighbours', async () => {
    const { run, regenerate, callReviewer, order } = setup({
      scenes,
      findings: [finding('f1', 's2', 'S2'), finding('f2', 's2', 'S4')],
    });
    const result = await run();
    expect(order).toEqual(['regenerate:s2', 'audio:s2', 'rereview:s2']);
    expect(regenerate).toHaveBeenCalledTimes(1);
    const [grant, sceneId, request, deps] = regenerate.mock.calls[0]!;
    expect(grant).toMatchObject({ tenantId: 't-1', versionId: 'tpv-1', stageId: 'stage-1' });
    expect(sceneId).toBe('s2');
    expect(request.instruction).toContain('(S2) صحح f1');
    expect(request.instruction).toContain('(S4) صحح f2');
    expect(request.idempotencyKey).toBe(fixIdempotencyKey('tpr-abc', 's2'));
    expect(deps.actor).toEqual({ actorRef: PACKAGE_REVIEWER_ACTOR, sessionRef: null });
    const [rereview] = callReviewer.mock.calls[0]!;
    expect(rereview.slides.map((s: { id: string }) => s.id)).toEqual(['s1', 's2', 's3']);
    expect(rereview.slides[1].visibleText).toBe('مصحح');
    expect(result.findings.map((f) => [f.id, f.status, f.teacherReason])).toEqual([
      ['f1', 'fixed', null],
      ['f2', 'fixed', null],
    ]);
    expect(result.fixes).toEqual([
      expect.objectContaining({
        sceneId: 's2',
        findingIds: ['f1', 'f2'],
        outcome: 'fixed',
        code: null,
      }),
    ]);
  });

  it('still wrong after the one regeneration: the finding stays open (STILL_WRONG) and the new error is added; no second regeneration', async () => {
    const { run, regenerate } = setup({
      scenes,
      findings: [finding('f1', 's1', 'S2')],
      rereview: (focus) => [
        {
          targetId: focus,
          check: 'S2',
          severity: 'high',
          bookEvidence: { quote: 'q', unitId: null },
          whatIsWrong: 'ما زال الناتج خطأ',
          fixNote: 'n',
        },
      ],
    });
    const result = await run();
    expect(regenerate).toHaveBeenCalledTimes(1);
    expect(result.findings.map((f) => [f.id, f.status, f.teacherReason])).toEqual([
      ['f1', 'open', 'STILL_WRONG'],
      ['r-1-1', 'open', 'STILL_WRONG'],
    ]);
    expect(result.fixes[0]).toMatchObject({ outcome: 'still_wrong' });
  });

  it('a second run (flagged-slide regeneration) never reuses an id an earlier run added', async () => {
    const { run } = setup({
      scenes,
      // The newest copy an earlier run added, reset to be tried again.
      findings: [finding('r-1-1', 's1', 'S2')],
      rereview: (focus) => [
        {
          targetId: focus,
          check: 'S2',
          severity: 'high',
          bookEvidence: { quote: 'q', unitId: null },
          whatIsWrong: 'ما زال الناتج خطأ',
          fixNote: 'n',
        },
      ],
    });
    const result = await run();
    const ids = result.findings.map((f) => f.id);
    expect(ids).toEqual(['r-1-1', 'r-1-1-2']);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('refused: a regeneration refused by an invariant or sacred-text protection goes to the teacher, the loop goes on', async () => {
    const regenerate = vi.fn(async (_grant, sceneId: string) => {
      if (sceneId === 's1') {
        throw new TeachingPackageError('SACRED_TEXT_ALTERED', 'sacred text protected');
      }
      const next = slide(sceneId, 3, 'مصحح');
      return {
        status: 200,
        body: {
          regenerationId: 'r',
          status: 'succeeded',
          replayed: false,
          sceneId,
          scene: next,
          resultSceneRev: 2,
          current: { rev: 2, scene: next },
        },
      };
    });
    const regenerateAudio = vi.fn(async (_grant, sceneId: string) => ({
      sceneId,
      scene: slide(sceneId, 3, 'مصحح'),
      rev: 3,
      generated: 1,
      missing: 0,
    }));
    const { run } = setup({
      scenes,
      findings: [finding('f1', 's1', 'S1'), finding('f2', 's3', 'S3')],
      regenerate,
      regenerateAudio,
    });
    const result = await run();
    expect(regenerate).toHaveBeenCalledTimes(2);
    expect(result.findings.map((f) => [f.id, f.status, f.teacherReason])).toEqual([
      ['f1', 'open', 'REGENERATION_REFUSED'],
      ['f2', 'fixed', null],
    ]);
    expect(result.fixes[0]).toMatchObject({
      sceneId: 's1',
      outcome: 'refused',
      code: 'SACRED_TEXT_ALTERED',
    });
  });

  it('S5 and a bank quiz never reach a regeneration', async () => {
    const bank = {
      ...slide('bank', 4, 'x'),
      type: 'quiz',
      questionSource: 'bank',
      content: { type: 'quiz', questions: [] },
    } as unknown as AppScene;
    const { run, regenerate } = setup({
      scenes: [...scenes, bank],
      findings: [finding('f1', '', 'S5'), finding('f2', 'bank', 'Q1')],
    });
    const result = await run();
    expect(regenerate).not.toHaveBeenCalled();
    expect(result.findings.map((f) => f.teacherReason)).toEqual([
      'S5_TEACHER_ONLY',
      'BANK_QUIZ_NOT_REGENERABLE',
    ]);
  });

  it('revision changed: a slide edited since the review stops the loop before any paid call; the rest stays open', async () => {
    const { run, regenerate, callReviewer } = setup({
      scenes,
      findings: [finding('f1', 's1', 'S1'), finding('f2', 's2', 'S1')],
      liveScenes: new Map([['s1', slide('s1', 1, 'عدّله المعلم')]]),
    });
    const result = await run();
    expect(regenerate).not.toHaveBeenCalled();
    expect(callReviewer).not.toHaveBeenCalled();
    expect(result.findings.map((f) => [f.status, f.teacherReason])).toEqual([
      ['open', 'VERSION_CHANGED'],
      ['open', 'VERSION_CHANGED'],
    ]);
  });

  it('the version is no longer draft (submitted, approved) → stop cleanly, nothing regenerated', async () => {
    const { run, regenerate } = setup({
      scenes,
      findings: [finding('f1', 's1', 'S1')],
      versionStatus: 'in_review',
    });
    const result = await run();
    expect(regenerate).not.toHaveBeenCalled();
    expect(result.findings[0]).toMatchObject({ status: 'open', teacherReason: 'VERSION_CHANGED' });
  });

  it('D-5: a narration audio failure keeps the content fix but the finding stays open (NARRATION_AUDIO_FAILED)', async () => {
    const { run } = setup({
      scenes,
      findings: [finding('f1', 's1', 'S4')],
      regenerateAudio: vi.fn(async () => {
        throw new TeachingPackageError('NARRATION_AUDIO_UNAVAILABLE', 'voice down');
      }),
    });
    const result = await run();
    expect(result.findings[0]).toMatchObject({
      status: 'open',
      teacherReason: 'NARRATION_AUDIO_FAILED',
    });
    expect(reviewStatusOf(result.findings)).toBe('needs_teacher');
    expect(result.fixes[0]).toMatchObject({
      outcome: 'fixed',
      code: 'NARRATION_AUDIO_UNAVAILABLE',
    });
  });

  it('review LOW: a person’s edit made during the narration audio is never judged or stamped as the fix', async () => {
    const { run, callReviewer } = setup({
      scenes,
      findings: [finding('f1', 's1', 'S4')],
      // The voiced slide the store re-reads holds more than audio: someone edited it.
      regenerateAudio: vi.fn(async (_grant, sceneId: string) => ({
        sceneId,
        scene: slide(sceneId, 1, 'عدّله المعلم'),
        rev: 3,
        generated: 1,
        missing: 0,
      })),
    });
    const result = await run();
    expect(callReviewer).not.toHaveBeenCalled();
    expect(result.findings[0]).toMatchObject({ status: 'open', teacherReason: 'VERSION_CHANGED' });
    expect(result.findings[0]!.sceneDigest).toBeUndefined();
    expect(result.fixes[0]).toMatchObject({
      outcome: 'stopped',
      code: 'VERSION_CHANGED',
      regenerationId: 'tpsr-s1',
    });
    // Its audio only differs: the voiced slide is the fix, judged and stamped as before.
    const voiced = setup({
      scenes,
      findings: [finding('f1', 's1', 'S4')],
      regenerateAudio: vi.fn(async (_grant, sceneId: string) => {
        const made = slide(sceneId, 1, 'مصحح');
        return {
          sceneId,
          scene: {
            ...made,
            actions: (made.actions ?? []).map((action) => ({ ...action, audioId: 'tts-9' })),
          },
          rev: 3,
          generated: 1,
          missing: 0,
        };
      }),
    });
    expect((await voiced.run()).findings[0]).toMatchObject({ status: 'fixed' });
  });

  it('D-5: partial narration audio also keeps the finding open', async () => {
    const regenerated = slide('s1', 1, 'مصحح');
    const { run } = setup({
      scenes,
      findings: [finding('f1', 's1', 'S1')],
      regenerateAudio: vi.fn(async () => ({
        sceneId: 's1',
        scene: regenerated,
        rev: 3,
        generated: 1,
        missing: 2,
      })),
    });
    const result = await run();
    expect(result.findings[0]).toMatchObject({
      status: 'open',
      teacherReason: 'NARRATION_AUDIO_FAILED',
    });
    expect(result.fixes[0]).toMatchObject({ outcome: 'fixed', code: 'NARRATION_AUDIO_PARTIAL' });
  });

  it('L-2: a re-review that fails leaves the finding REREVIEW_UNAVAILABLE, never STILL_WRONG', async () => {
    const { run, regenerate } = setup({
      scenes,
      findings: [finding('f1', 's2', 'S2')],
      rereview: () => {
        throw new Error('both reviewer routes failed');
      },
    });
    const result = await run();
    expect(regenerate).toHaveBeenCalledTimes(1);
    expect(result.findings.map((f) => [f.id, f.status, f.teacherReason])).toEqual([
      ['f1', 'open', 'REREVIEW_UNAVAILABLE'],
    ]);
    expect(result.fixes[0]).toMatchObject({ code: 'REREVIEW_UNAVAILABLE' });
  });

  it('LOW-2: a failed re-review after an audio failure keeps the audio code on the fix row', async () => {
    const { run } = setup({
      scenes,
      findings: [finding('f1', 's2', 'S2')],
      regenerateAudio: vi.fn(async () => {
        throw new TeachingPackageError('NARRATION_AUDIO_UNAVAILABLE', 'voice down');
      }),
      rereview: () => {
        throw new Error('both reviewer routes failed');
      },
    });
    const result = await run();
    expect(result.findings[0]).toMatchObject({
      status: 'open',
      teacherReason: 'REREVIEW_UNAVAILABLE',
    });
    expect(result.fixes[0]).toMatchObject({
      outcome: 'still_wrong',
      code: 'NARRATION_AUDIO_UNAVAILABLE',
    });
  });

  it('L-2: a re-review with only a different error closes the original as fixed and adds the new one open', async () => {
    const { run } = setup({
      scenes,
      findings: [finding('f1', 's2', 'S2'), finding('f2', 's2', 'S4')],
      rereview: (focus) => [
        {
          targetId: focus,
          check: 'S2',
          severity: 'high',
          bookEvidence: { quote: 'q', unitId: null },
          whatIsWrong: 'ما زال الناتج خطأ',
          fixNote: 'n',
        },
        {
          targetId: focus,
          check: 'S3',
          severity: 'medium',
          bookEvidence: { quote: 'q', unitId: null },
          whatIsWrong: 'رقم جديد مختلف عن الكتاب',
          fixNote: 'n',
        },
      ],
    });
    const result = await run();
    // RV-4: f2 is HIGH and the re-check still reports a HIGH error on its slide.
    expect(result.findings.map((f) => [f.id, f.check, f.status, f.teacherReason])).toEqual([
      ['f1', 'S2', 'open', 'STILL_WRONG'],
      ['f2', 'S4', 'open', 'STILL_WRONG'],
      ['r-2-1', 'S2', 'open', 'STILL_WRONG'],
      ['r-2-2', 'S3', 'open', 'NOT_ATTEMPTED'],
    ]);
    expect(result.fixes[0]).toMatchObject({ outcome: 'still_wrong' });

    const onlyDifferent = setup({
      scenes,
      findings: [finding('f1', 's2', 'S2')],
      rereview: (focus) => [
        {
          targetId: focus,
          check: 'S4',
          severity: 'low',
          bookEvidence: { quote: 'q', unitId: null },
          whatIsWrong: 'كلمة إنجليزية',
          fixNote: 'n',
        },
      ],
    });
    const closed = await onlyDifferent.run();
    expect(closed.findings.map((f) => [f.id, f.check, f.status, f.teacherReason])).toEqual([
      ['f1', 'S2', 'fixed', null],
      ['r-2-1', 'S4', 'open', 'NOT_ATTEMPTED'],
    ]);
    expect(closed.fixes[0]).toMatchObject({ outcome: 'fixed' });
    expect(reviewStatusOf(closed.findings)).toBe('needs_teacher');
  });

  describe('RV-4: a HIGH finding is closed only by a re-check that shows its slide clean', () => {
    const relabelled = (focus: string, severity: string) => ({
      targetId: focus,
      check: 'S3',
      severity,
      bookEvidence: { quote: 'q', unitId: null },
      whatIsWrong: 'الناتج ما زال يخالف الكتاب',
      fixNote: 'n',
    });

    it('a "fixed" HIGH finding stays open when the re-check reports the error under another check', async () => {
      const { run, regenerate } = setup({
        scenes,
        findings: [finding('f1', 's2', 'S2')],
        rereview: (focus) => [relabelled(focus, 'high')],
      });
      const result = await run();
      expect(regenerate).toHaveBeenCalledTimes(1);
      expect(result.findings.map((f) => [f.id, f.check, f.status, f.teacherReason])).toEqual([
        ['f1', 'S2', 'open', 'STILL_WRONG'],
        ['r-2-1', 'S3', 'open', 'NOT_ATTEMPTED'],
      ]);
      expect(result.fixes[0]).toMatchObject({ outcome: 'still_wrong' });
      expect(reviewStatusOf(result.findings)).toBe('needs_teacher');
    });

    it('a medium finding keeps L-2: another check at HIGH does not hold it, its own check does', async () => {
      const medium = { ...finding('f1', 's2', 'S2'), severity: 'medium' as const };
      const { run } = setup({
        scenes,
        findings: [medium],
        rereview: (focus) => [relabelled(focus, 'high')],
      });
      const result = await run();
      expect(result.findings.map((f) => [f.id, f.status, f.teacherReason])).toEqual([
        ['f1', 'fixed', null],
        ['r-2-1', 'open', 'NOT_ATTEMPTED'],
      ]);
    });

    it('a HIGH finding closes when the re-check reports only a lower error of another check', async () => {
      const { run } = setup({
        scenes,
        findings: [finding('f1', 's2', 'S2')],
        rereview: (focus) => [relabelled(focus, 'medium')],
      });
      const result = await run();
      expect(result.findings.map((f) => [f.id, f.status])).toEqual([
        ['f1', 'fixed'],
        ['r-2-1', 'open'],
      ]);
    });

    it('GTP V1.1 F4-review M1: a recheck-only removal (advisory) is no G1 and costs no regeneration; a mixed removal still does', async () => {
      const marked = (code: string) => [
        scenes[0]!,
        slide('s2', 2, 'ب', { generationIssues: [{ code, message: 'm' }] }),
        scenes[2]!,
      ];
      const noted = marked('ACTIVITY_RECHECK_DROPPED');
      const quiet = setup({
        scenes: noted,
        findings: generationIssueFindings(noted, reviewSlidesOf(noted)),
        rereview: () => [],
      });
      await quiet.run();
      expect(quiet.regenerate).toHaveBeenCalledTimes(0);

      const mixed = marked('ACTIVITY_GATE_STRIPPED');
      const findings = generationIssueFindings(mixed, reviewSlidesOf(mixed));
      expect(findings.map((f) => [f.check, f.targetId])).toEqual([['G1', 's2']]);
      const loud = setup({ scenes: mixed, findings, rereview: () => [] });
      await loud.run();
      expect(loud.regenerate).toHaveBeenCalledTimes(1);
    });

    it('a G1 finding is decided by the live scene (its code re-check), not by other HIGH errors', async () => {
      const broken = slide('s2', 2, 'ب', {
        generationIssues: [{ code: 'NARRATION_MISSING', message: 'm' }],
      });
      const { run } = setup({
        scenes: [scenes[0]!, broken, scenes[2]!],
        findings: [{ ...finding('i1', 's2', 'G1') }],
        rereview: (focus) => [relabelled(focus, 'high')],
      });
      const result = await run();
      expect(result.findings.map((f) => [f.id, f.check, f.status])).toEqual([
        ['i1', 'G1', 'fixed'],
        ['r-2-1', 'S3', 'open'],
      ]);
    });

    it('GTP V1.1 D2 follow-up: an open AP1 is regenerated once with its fix note (no manual edit), then closes', async () => {
      const ap1 = { ...finding('f1', 's2', 'AP1'), fixNote: 'أجب عن سؤال الكرة' };
      const { run, regenerate } = setup({ scenes, findings: [ap1], rereview: () => [] });
      const result = await run();
      expect(regenerate).toHaveBeenCalledTimes(1);
      expect((regenerate.mock.calls[0] as unknown[])[2] as { instruction: string }).toMatchObject({
        instruction: expect.stringContaining('أجب عن سؤال الكرة'),
      });
      expect(result.findings.map((f) => [f.id, f.check, f.status, f.teacherReason])).toEqual([
        ['f1', 'AP1', 'fixed', null],
      ]);
    });

    it('GTP V1.1 D2-rereview minor 5: only a regeneration for the intent’s own finding (AP1/AP4, or the G1 of an intent mark) is an intent fix', async () => {
      const depsOf = async (findings: StoredFinding[], slides = scenes) => {
        const { run, regenerate } = setup({ scenes: slides, findings, rereview: () => [] });
        await run();
        return (regenerate.mock.calls[0] as unknown[])[3] as Record<string, unknown>;
      };
      expect(await depsOf([finding('f1', 's2', 'AP1')])).toMatchObject({
        originPath: 'auto_fix',
        intentFix: true,
      });
      expect(await depsOf([finding('f1', 's2', 'AP4')])).toMatchObject({ intentFix: true });
      expect(await depsOf([finding('f1', 's2', 'S1')])).not.toHaveProperty('intentFix');
      const marked = slide('s2', 2, 'ب', {
        generationIssues: [{ code: 'INTENT_DROPPED', message: 'T1' }],
      });
      const placeholder = slide('s2', 2, 'ب', {
        generationIssues: [{ code: 'NARRATION_MISSING', message: 'm' }],
      });
      expect(
        await depsOf([finding('i1', 's2', 'G1')], [scenes[0]!, marked, scenes[2]!]),
      ).toMatchObject({ intentFix: true });
      expect(
        await depsOf([finding('i1', 's2', 'G1')], [scenes[0]!, placeholder, scenes[2]!]),
      ).not.toHaveProperty('intentFix');
    });

    it('GTP V1.1 D2-review B1: a refused AP4 (VERSION_CHANGED) is cleared by one press: seeded, regenerated, fixed', async () => {
      const stored = { ...finding('f1', 's2', 'AP4'), teacherReason: 'VERSION_CHANGED' as const };
      const slides = reviewSlidesOf(scenes);
      expect(intentFindingGate(stored, [], slides)).toBe('refuse');
      const seed = seedRefixFindings([stored], slides);
      expect(seed.sceneIds).toEqual(['s2']);
      const { run, regenerate } = setup({ scenes, findings: seed.findings, rereview: () => [] });
      const result = await run();
      expect(regenerate).toHaveBeenCalledTimes(1);
      expect(result.findings[0]).toMatchObject({ id: 'f1', status: 'fixed' });
    });

    it('GTP V1.1 D2 follow-up: an AP1 the re-review reports again stays open as STILL_WRONG', async () => {
      const { run, regenerate } = setup({
        scenes,
        findings: [finding('f1', 's2', 'AP1')],
        rereview: (focus) => [{ ...relabelled(focus, 'high'), check: 'AP1' }],
      });
      const result = await run();
      expect(regenerate).toHaveBeenCalledTimes(1);
      expect(result.findings[0]).toMatchObject({
        check: 'AP1',
        status: 'open',
        teacherReason: 'STILL_WRONG',
      });
    });

    it('GTP V1.1 D2-review B2 (m3): an AP1 fix that drops the tagged question does not read fixed; it goes to the warning path', async () => {
      // The fix loop's own regeneration writes the after-fix note (origin auto_fix).
      const dropped = { code: 'INTENT_DROPPED_AFTER_FIX', message: 'Q1' };
      const next = slide('s2', 2, 'مصحح', { generationIssues: [dropped] });
      const regenerateAudio = vi.fn(async (_grant, sceneId: string) => ({
        sceneId,
        scene: next,
        rev: 3,
        generated: 1,
        missing: 0,
      }));
      const regenerate = vi.fn(async (_grant, sceneId: string) => {
        return {
          status: 200,
          body: {
            regenerationId: `tpsr-${sceneId}`,
            status: 'succeeded',
            replayed: false,
            sceneId,
            scene: next,
            resultSceneRev: 2,
            current: { rev: 2, scene: next },
          },
        };
      });
      const { run } = setup({
        scenes,
        findings: [finding('f1', 's2', 'AP1')],
        regenerate,
        regenerateAudio,
        rereview: () => [],
      });
      const result = await run();
      // The re-review is silent, but the regenerated slide no longer voices the question:
      // the AP1 stays open after its one regeneration, and the gate warns (never refuses).
      expect(result.findings[0]).toMatchObject({
        check: 'AP1',
        status: 'open',
        teacherReason: 'STILL_WRONG',
      });
      expect(result.fixes.map((fix) => fix.outcome)).toEqual(['still_wrong']);
      expect(regenerate).toHaveBeenCalledTimes(1);
      expect(intentFindingGate(result.findings[0]!, result.fixes, reviewSlidesOf([next]))).toBe(
        'warn',
      );
    });

    it('GTP V1.1 D2-review B2 (m3): on a slide marked BEFORE the fix, only the G1 stays open; a cleared S1 reads fixed', async () => {
      const marked = slide('s2', 2, 'ب', {
        generationIssues: [{ code: 'INTENT_DROPPED', message: 'T1' }],
      });
      const next = slide('s2', 2, 'مصحح', {
        generationIssues: [{ code: 'INTENT_DROPPED_AFTER_FIX', message: 'T1' }],
      });
      const regenerate = vi.fn(async (_grant, sceneId: string) => ({
        status: 200,
        body: {
          regenerationId: `tpsr-${sceneId}`,
          status: 'succeeded',
          replayed: false,
          sceneId,
          scene: next,
          resultSceneRev: 2,
          current: { rev: 2, scene: next },
        },
      }));
      const regenerateAudio = vi.fn(async (_grant, sceneId: string) => ({
        sceneId,
        scene: next,
        rev: 3,
        generated: 1,
        missing: 0,
      }));
      const { run } = setup({
        scenes: [scenes[0]!, marked, scenes[2]!],
        findings: [finding('i1', 's2', 'G1'), finding('f1', 's2', 'S1')],
        regenerate,
        regenerateAudio,
        rereview: () => [],
      });
      const result = await run();
      expect(regenerate).toHaveBeenCalledTimes(1);
      // EXPECTATION CHANGED by the D2-rereview minor 2 ruling: the regenerated slide's only
      // issue is the advisory note, which is no kept generation issue (`isAdvisorySceneIssue`),
      // so the G1 closes too -- no press pays again for it; the note's gate warning is the
      // exit. (Before: G1 open STILL_WRONG, fix still_wrong.)
      expect(result.findings.map((f) => [f.id, f.check, f.status, f.teacherReason])).toEqual([
        ['i1', 'G1', 'fixed', null],
        ['f1', 'S1', 'fixed', null],
      ]);
      expect(result.fixes.map((fix) => fix.outcome)).toEqual(['fixed']);
      // A blocking mark the regeneration keeps (any non-advisory code) still holds the G1.
    });

    it('GTP V1.1 D2-review B2 (m3): the blocking mark a regeneration writes keeps the AP1 open too', async () => {
      const next = slide('s2', 2, 'مصحح', {
        generationIssues: [{ code: 'INTENT_DROPPED', message: 'Q1' }],
      });
      const regenerate = vi.fn(async (_grant, sceneId: string) => ({
        status: 200,
        body: {
          regenerationId: `tpsr-${sceneId}`,
          status: 'succeeded',
          replayed: false,
          sceneId,
          scene: next,
          resultSceneRev: 2,
          current: { rev: 2, scene: next },
        },
      }));
      const regenerateAudio = vi.fn(async (_grant, sceneId: string) => ({
        sceneId,
        scene: next,
        rev: 3,
        generated: 1,
        missing: 0,
      }));
      const { run } = setup({
        scenes,
        findings: [finding('f1', 's2', 'AP1')],
        regenerate,
        regenerateAudio,
        rereview: () => [],
      });
      const result = await run();
      expect(result.findings[0]).toMatchObject({ status: 'open', teacherReason: 'STILL_WRONG' });
    });

    it('GTP V1.1 D2: a G1 whose one regeneration still drops a tagged intent stays open, no second regeneration', async () => {
      const dropped = { code: 'INTENT_DROPPED', message: 'T1' };
      const broken = slide('s2', 2, 'ب', { generationIssues: [dropped] });
      const regenerate = vi.fn(async (_grant, sceneId: string) => {
        const next = slide(sceneId, 2, 'مصحح', { generationIssues: [dropped] });
        return {
          status: 200,
          body: {
            regenerationId: `tpsr-${sceneId}`,
            status: 'succeeded',
            replayed: false,
            sceneId,
            scene: next,
            resultSceneRev: 2,
            current: { rev: 2, scene: next },
          },
        };
      });
      const { run } = setup({
        scenes: [scenes[0]!, broken, scenes[2]!],
        findings: [{ ...finding('i1', 's2', 'G1') }],
        regenerate,
        rereview: () => [],
      });
      const result = await run();
      expect(regenerate).toHaveBeenCalledTimes(1);
      expect(result.findings.map((f) => [f.id, f.check, f.status, f.teacherReason])).toEqual([
        ['i1', 'G1', 'open', 'STILL_WRONG'],
      ]);
    });

    it('an error already open on the slide outside this fix never holds a fixed finding open', async () => {
      // s2's teacher-only S5 (HIGH) stays open; the re-check reports it again, and only it.
      const { run } = setup({
        scenes,
        findings: [finding('f1', 's2', 'S2'), finding('f9', 's2', 'S5')],
        rereview: (focus) => [{ ...relabelled(focus, 'high'), check: 'S5' }],
      });
      const result = await run();
      expect(result.findings.map((f) => [f.id, f.check, f.status, f.teacherReason])).toEqual([
        ['f1', 'S2', 'fixed', null],
        ['f9', 'S5', 'open', 'S5_TEACHER_ONLY'],
      ]);
    });

    it('a failed re-check records what the finding waits for, on the finding itself', async () => {
      const failing = () => {
        throw new Error('both reviewer routes failed');
      };
      const plain = await setup({
        scenes,
        findings: [finding('f1', 's2', 'S2')],
        rereview: failing,
      }).run();
      expect(plain.findings[0]).toMatchObject({
        teacherReason: 'REREVIEW_UNAVAILABLE',
        heldFor: 'recheck',
      });
      // Its narration audio failed too: the next press regenerates it (audio included).
      const silent = await setup({
        scenes,
        findings: [finding('f1', 's2', 'S2')],
        rereview: failing,
        regenerateAudio: vi.fn(async () => {
          throw new Error('tts down');
        }),
      }).run();
      expect(silent.findings[0]).toMatchObject({
        teacherReason: 'REREVIEW_UNAVAILABLE',
        heldFor: 'audio',
      });
    });

    it('no re-check, no closure: a failed re-review keeps every HIGH finding open', async () => {
      const { run } = setup({
        scenes,
        findings: [finding('f1', 's2', 'S2'), finding('f2', 's2', 'S1')],
        rereview: () => {
          throw new Error('unusable output on both routes');
        },
      });
      const result = await run();
      expect(result.findings.every((f) => f.status === 'open')).toBe(true);
      expect(result.findings.map((f) => f.teacherReason)).toEqual([
        'REREVIEW_UNAVAILABLE',
        'REREVIEW_UNAVAILABLE',
      ]);
    });
  });

  describe('RV-5: the served reviewer model of each re-check is on its fix entry', () => {
    it('names the route that served the re-review (Sol here), not the first review’s', async () => {
      const { run } = setup({
        scenes,
        findings: [finding('f1', 's1', 'S2'), finding('f2', 's3', 'S2')],
        servedBy: (focus) =>
          focus === 's3'
            ? { provider: 'openai', modelString: 'openai:gpt-6-sol' }
            : { provider: 'anthropic', modelString: 'anthropic:claude-opus-5-5' },
      });
      const result = await run();
      expect(result.fixes.map((fix) => [fix.sceneId, fix.reviewProvider, fix.reviewModel])).toEqual(
        [
          ['s1', 'anthropic', 'anthropic:claude-opus-5-5'],
          ['s3', 'openai', 'openai:gpt-6-sol'],
        ],
      );
    });

    it('a fix whose re-review never answered names no model', async () => {
      const { run } = setup({
        scenes,
        findings: [finding('f1', 's2', 'S2')],
        rereview: () => {
          throw new Error('both reviewer routes failed');
        },
      });
      const result = await run();
      expect(result.fixes[0]).toMatchObject({ reviewModel: null, reviewProvider: null });
    });

    it('stays off the signed read model (contract §4.1 unchanged)', () => {
      const wire = packageReviewWire({
        ...REVIEW,
        fixes: [
          {
            sceneId: 's1',
            findingIds: ['f1'],
            outcome: 'fixed',
            code: null,
            regenerationId: 'tpsr-s1',
            reviewModel: 'openai:gpt-6-sol',
            reviewProvider: 'openai',
          },
        ],
      });
      expect(wire.fixes).toEqual([
        { sceneId: 's1', findingIds: ['f1'], outcome: 'fixed', code: null },
      ]);
    });
  });

  it('L-3: a re-review sees a neighbour regenerated earlier in the same loop in its new form', async () => {
    const { run, callReviewer } = setup({
      scenes,
      findings: [finding('f1', 's1', 'S1'), finding('f2', 's2', 'S1')],
    });
    await run();
    expect(callReviewer).toHaveBeenCalledTimes(2);
    const [second] = callReviewer.mock.calls[1]!;
    expect(second.slides.map((s: { id: string }) => s.id)).toEqual(['s1', 's2', 's3']);
    expect(second.slides.map((s: { visibleText: string }) => s.visibleText)).toEqual([
      'مصحح',
      'مصحح',
      'ج',
    ]);
  });

  it('LOW-5: a re-review that reports an S5 already open on the slide adds no duplicate', async () => {
    const { run } = setup({
      scenes,
      findings: [finding('f1', 's2', 'S2'), finding('f2', 's2', 'S5')],
      rereview: (focus) => [
        {
          targetId: focus,
          check: 'S5',
          severity: 'medium',
          bookEvidence: { quote: 'q', unitId: null },
          whatIsWrong: 'جزء من الدرس خارج ترتيبه',
          fixNote: 'n',
        },
      ],
    });
    const result = await run();
    expect(result.findings.map((f) => [f.id, f.check, f.status, f.teacherReason])).toEqual([
      ['f1', 'S2', 'fixed', null],
      ['f2', 'S5', 'open', 'S5_TEACHER_ONLY'],
    ]);
  });

  it('LOW-4: a run that loses its lease during the regeneration never pays for the narration audio', async () => {
    const { regenerate, regenerateAudio, callReviewer } = setup({
      scenes,
      findings: [finding('f1', 's1', 'S1'), finding('f2', 's2', 'S1')],
    });
    // The lease is kept before the regeneration, then lost (another worker took over).
    const beats = [true, false];
    const loop = createPackageReviewFixLoop({
      regenerate: regenerate as never,
      regenerateAudio: regenerateAudio as never,
      readVersion: (async () => ({
        id: 'tpv-1',
        tenantId: 't-1',
        status: 'draft',
        currentStageId: 'stage-1',
      })) as never,
      readScene: async (_pool, _stage, sceneId) => {
        const scene = scenes.find((s) => s.id === sceneId);
        return scene ? { rev: 1, scene } : null;
      },
    });
    const result = await loop({
      pool: {} as never,
      review: REVIEW,
      units: [{ id: 'book', title: null, role: null, text: 'نص الكتاب' }],
      slides: reviewSlidesOf(scenes),
      scenes,
      findings: [finding('f1', 's1', 'S1'), finding('f2', 's2', 'S1')],
      heartbeat: async () => beats.shift() ?? false,
      callReviewer: callReviewer as never,
      recordProgress: vi.fn(async () => {}),
      now: () => 1,
    });
    expect(regenerate).toHaveBeenCalledTimes(1);
    expect(regenerateAudio).not.toHaveBeenCalled();
    expect(callReviewer).not.toHaveBeenCalled();
    expect(result.findings.map((f) => [f.id, f.status, f.teacherReason])).toEqual([
      ['f1', 'open', 'VERSION_CHANGED'],
      ['f2', 'open', 'VERSION_CHANGED'],
    ]);
  });

  it('HIGH-1: a stall in the guard reads that loses the lease never reaches the paid regeneration', async () => {
    const { regenerate, regenerateAudio, callReviewer } = setup({
      scenes,
      findings: [finding('f1', 's1', 'S1')],
    });
    // The lease is ours until the scene read stalls past it.
    let leaseLost = false;
    const loop = createPackageReviewFixLoop({
      regenerate: regenerate as never,
      regenerateAudio: regenerateAudio as never,
      readVersion: (async () => ({
        id: 'tpv-1',
        tenantId: 't-1',
        status: 'draft',
        currentStageId: 'stage-1',
      })) as never,
      readScene: async (_pool, _stage, sceneId) => {
        leaseLost = true; // a long stall: the lease lapsed and was revoked meanwhile
        const scene = scenes.find((s) => s.id === sceneId);
        return scene ? { rev: 1, scene } : null;
      },
    });
    const heartbeat = vi.fn(async () => !leaseLost);
    const result = await loop({
      pool: {} as never,
      review: REVIEW,
      units: [{ id: 'book', title: null, role: null, text: 'نص الكتاب' }],
      slides: reviewSlidesOf(scenes),
      scenes,
      findings: [finding('f1', 's1', 'S1')],
      heartbeat,
      callReviewer: callReviewer as never,
      recordProgress: vi.fn(async () => {}),
      now: () => 1,
    });
    expect(heartbeat).toHaveBeenCalledTimes(1);
    expect(regenerate).not.toHaveBeenCalled();
    expect(regenerateAudio).not.toHaveBeenCalled();
    expect(result.findings[0]).toMatchObject({ status: 'open', teacherReason: 'VERSION_CHANGED' });
  });

  it('L-3: a lease check that throws after a paid regeneration is an audio failure; the fix row keeps its regenerationId', async () => {
    const { regenerate, regenerateAudio, callReviewer } = setup({
      scenes,
      findings: [finding('f1', 's1', 'S1')],
    });
    const loop = createPackageReviewFixLoop({
      regenerate: regenerate as never,
      regenerateAudio: regenerateAudio as never,
      readVersion: (async () => ({
        id: 'tpv-1',
        tenantId: 't-1',
        status: 'draft',
        currentStageId: 'stage-1',
      })) as never,
      readScene: async (_pool, _stage, sceneId) => {
        const scene = scenes.find((s) => s.id === sceneId);
        return scene ? { rev: 1, scene } : null;
      },
    });
    // Before the regeneration: kept. After it: the check throws. Before the re-review: kept.
    const beats: Array<() => boolean> = [
      () => true,
      () => {
        throw new Error('database blip');
      },
      () => true,
    ];
    const result = await loop({
      pool: {} as never,
      review: REVIEW,
      units: [{ id: 'book', title: null, role: null, text: 'نص الكتاب' }],
      slides: reviewSlidesOf(scenes),
      scenes,
      findings: [finding('f1', 's1', 'S1')],
      heartbeat: async () => (beats.shift() ?? (() => false))(),
      callReviewer: callReviewer as never,
      recordProgress: vi.fn(async () => {}),
      now: () => 1,
    });
    expect(regenerate).toHaveBeenCalledTimes(1);
    expect(regenerateAudio).not.toHaveBeenCalled();
    expect(callReviewer).toHaveBeenCalledTimes(1);
    expect(result.findings[0]).toMatchObject({
      status: 'open',
      teacherReason: 'NARRATION_AUDIO_FAILED',
    });
    expect(result.fixes).toEqual([
      expect.objectContaining({
        sceneId: 's1',
        outcome: 'fixed',
        code: 'NARRATION_AUDIO_FAILED',
        regenerationId: 'tpsr-s1',
      }),
    ]);
  });

  it('LOW-1: the run signal reaches the paid regeneration and the TTS; without one, neither gets a signal', async () => {
    const withSignal = setup({ scenes, findings: [finding('f1', 's1', 'S1')] });
    const controller = new AbortController();
    const loop = createPackageReviewFixLoop({
      regenerate: withSignal.regenerate as never,
      regenerateAudio: withSignal.regenerateAudio as never,
      readVersion: (async () => ({
        id: 'tpv-1',
        tenantId: 't-1',
        status: 'draft',
        currentStageId: 'stage-1',
      })) as never,
      readScene: async (_pool, _stage, sceneId) => {
        const scene = scenes.find((s) => s.id === sceneId);
        return scene ? { rev: 1, scene } : null;
      },
    });
    await loop({
      pool: {} as never,
      review: REVIEW,
      units: [{ id: 'book', title: null, role: null, text: 'نص الكتاب' }],
      slides: reviewSlidesOf(scenes),
      scenes,
      findings: [finding('f1', 's1', 'S1')],
      heartbeat: async () => true,
      callReviewer: withSignal.callReviewer as never,
      recordProgress: vi.fn(async () => {}),
      now: () => 1,
      signal: controller.signal,
    });
    expect(withSignal.regenerate.mock.calls[0]![3]).toMatchObject({ signal: controller.signal });
    expect(withSignal.regenerateAudio.mock.calls[0]![2]).toMatchObject({
      signal: controller.signal,
    });
    const plain = setup({ scenes, findings: [finding('f1', 's1', 'S1')] });
    await plain.run();
    expect(plain.regenerate.mock.calls[0]![3]).not.toHaveProperty('signal');
    expect(plain.regenerateAudio.mock.calls[0]![2]).not.toHaveProperty('signal');
  });

  describe('MEDIUM-1 (D-13): a regeneration an evicted run left uncommitted', () => {
    const abortedReplay = () =>
      new TeachingPackageError(
        'ABORTED',
        'this regeneration failed (ABORTED); nothing was written',
        {
          regenerationId: 'tsr-old',
          failureCode: 'ABORTED',
          replayed: true,
        },
      );
    const succeeded = (sceneId: string) => {
      const next = slide(sceneId, 1, 'مصحح');
      return {
        status: 200,
        body: {
          regenerationId: 'tsr-retry',
          status: 'succeeded',
          replayed: false,
          sceneId,
          scene: next,
          resultSceneRev: 2,
          current: { rev: 2, scene: next },
        },
      };
    };

    it('is fixed automatically on resume through the ONE derived key', async () => {
      const base = fixIdempotencyKey('tpr-abc', 's1');
      const regenerate = vi.fn(
        async (_grant: unknown, sceneId: string, request: { idempotencyKey: string }) => {
          if (request.idempotencyKey === base) throw abortedReplay();
          return succeeded(sceneId);
        },
      );
      const regenerateAudio = vi.fn(async (_grant: unknown, sceneId: string) => ({
        sceneId,
        scene: slide(sceneId, 1, 'مصحح'),
        rev: 3,
        generated: 1,
        missing: 0,
      }));
      const { run } = setup({
        scenes,
        findings: [finding('f1', 's1', 'S1')],
        regenerate,
        regenerateAudio,
      });
      const result = await run();
      expect(regenerate.mock.calls.map((call) => call[2].idempotencyKey)).toEqual([
        base,
        fixRetryIdempotencyKey('tpr-abc', 's1'),
      ]);
      expect(result.findings[0]).toMatchObject({ status: 'fixed', teacherReason: null });
      expect(result.fixes[0]).toMatchObject({ outcome: 'fixed', regenerationId: 'tsr-retry' });
    });

    it('a second ABORTED goes to the teacher, with no third regeneration', async () => {
      const regenerate = vi.fn(async () => {
        throw abortedReplay();
      });
      const { run } = setup({ scenes, findings: [finding('f1', 's1', 'S1')], regenerate });
      const result = await run();
      expect(regenerate).toHaveBeenCalledTimes(2);
      expect(result.findings[0]).toMatchObject({
        status: 'open',
        teacherReason: 'REGENERATION_REFUSED',
      });
      expect(result.fixes[0]).toMatchObject({ outcome: 'refused', code: 'ABORTED' });
    });

    it('MEDIUM: a key reclaimed as LEASE_EXPIRED, or a late commit refused (REGENERATION_LEASE_LOST), is retried once too', async () => {
      for (const failureCode of ['LEASE_EXPIRED', 'REGENERATION_LEASE_LOST']) {
        const base = fixIdempotencyKey('tpr-abc', 's1');
        const regenerate = vi.fn(
          async (_grant: unknown, sceneId: string, request: { idempotencyKey: string }) => {
            if (request.idempotencyKey === base) {
              throw new TeachingPackageError('REGENERATION_LEASE_LOST', 'lease lost', {
                regenerationId: 'tsr-old',
                failureCode,
                replayed: true,
              });
            }
            return succeeded(sceneId);
          },
        );
        const regenerateAudio = vi.fn(async (_grant: unknown, sceneId: string) => ({
          sceneId,
          scene: slide(sceneId, 1, 'مصحح'),
          rev: 3,
          generated: 1,
          missing: 0,
        }));
        const { run } = setup({
          scenes,
          findings: [finding('f1', 's1', 'S1')],
          regenerate,
          regenerateAudio,
        });
        const result = await run();
        expect(regenerate).toHaveBeenCalledTimes(2);
        expect(result.findings[0]).toMatchObject({ status: 'fixed' });
      }
      // A FRESH lease loss (this run's own, not a replay) is never retried.
      const fresh = vi.fn(async () => {
        throw new TeachingPackageError('REGENERATION_LEASE_LOST', 'lease lost');
      });
      const { run } = setup({ scenes, findings: [finding('f1', 's1', 'S1')], regenerate: fresh });
      await run();
      expect(fresh).toHaveBeenCalledTimes(1);
    });

    it('LOW: the lease is renewed right before the paid retry; lost → stop, no retry', async () => {
      const regenerate = vi.fn(async () => {
        throw abortedReplay();
      });
      const { regenerateAudio, callReviewer } = setup({ scenes, findings: [] });
      const beats = [true, false];
      const loop = createPackageReviewFixLoop({
        regenerate: regenerate as never,
        regenerateAudio: regenerateAudio as never,
        readVersion: (async () => ({
          id: 'tpv-1',
          tenantId: 't-1',
          status: 'draft',
          currentStageId: 'stage-1',
        })) as never,
        readScene: async (_pool, _stage, sceneId) => {
          const scene = scenes.find((s) => s.id === sceneId);
          return scene ? { rev: 1, scene } : null;
        },
      });
      const heartbeat = vi.fn(async () => beats.shift() ?? false);
      const result = await loop({
        pool: {} as never,
        review: REVIEW,
        units: [{ id: 'book', title: null, role: null, text: 'نص الكتاب' }],
        slides: reviewSlidesOf(scenes),
        scenes,
        findings: [finding('f1', 's1', 'S1')],
        heartbeat,
        callReviewer: callReviewer as never,
        recordProgress: vi.fn(async () => {}),
        now: () => 1,
      });
      expect(heartbeat).toHaveBeenCalledTimes(2);
      expect(regenerate).toHaveBeenCalledTimes(1);
      expect(result.findings[0]).toMatchObject({
        status: 'open',
        teacherReason: 'VERSION_CHANGED',
      });
    });

    it('any other refusal is not retried', async () => {
      const regenerate = vi.fn(async () => {
        throw new TeachingPackageError('SACRED_TEXT_ALTERED', 'sacred text protected');
      });
      const { run } = setup({ scenes, findings: [finding('f1', 's1', 'S1')], regenerate });
      await run();
      expect(regenerate).toHaveBeenCalledTimes(1);
    });

    it('the derived key stays within the key rules', () => {
      const long = fixRetryIdempotencyKey('tpr-'.padEnd(120, 'x'), 'scene/with spaces');
      expect(long).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
      expect(long.endsWith('-r')).toBe(true);
      expect(fixRetryIdempotencyKey('tpr-abc', 's1')).toBe(
        `${fixIdempotencyKey('tpr-abc', 's1')}-r`,
      );
    });
  });

  it('LOW-3: the slide regeneration lease stays below the review lease (an evicted run’s T2 can never commit after a resume)', () => {
    expect(DEFAULT_SCENE_REGENERATION_LEASE_SECONDS * 1000).toBeLessThan(REVIEW_LEASE_MS);
    // What the service uses when SCENE_REGENERATION_LEASE_SECONDS is not set.
    const saved = process.env.SCENE_REGENERATION_LEASE_SECONDS;
    delete process.env.SCENE_REGENERATION_LEASE_SECONDS;
    try {
      expect(sceneRegenerationLeaseSeconds() * 1000).toBeLessThan(REVIEW_LEASE_MS);
    } finally {
      if (saved !== undefined) process.env.SCENE_REGENERATION_LEASE_SECONDS = saved;
    }
  });

  it('LOW-1: even with SCENE_REGENERATION_LEASE_SECONDS=99999, the lease the fix loop passes stays below the review lease', async () => {
    vi.stubEnv('SCENE_REGENERATION_LEASE_SECONDS', '99999');
    try {
      expect(sceneRegenerationLeaseSeconds()).toBe(99_999); // the editor's lease: unclamped
      const { run, regenerate } = setup({ scenes, findings: [finding('f1', 's1', 'S1')] });
      await run();
      const passed = (regenerate.mock.calls[0]![3] as { leaseSeconds?: number }).leaseSeconds;
      expect(passed).toBe(REVIEWER_REGENERATION_LEASE_MAX_SECONDS);
      expect(passed! * 1000).toBeLessThan(REVIEW_LEASE_MS);
    } finally {
      vi.unstubAllEnvs();
    }
    // Unset: the default lease, already below the cap.
    const { run, regenerate } = setup({ scenes, findings: [finding('f1', 's1', 'S1')] });
    await run();
    expect((regenerate.mock.calls[0]![3] as { leaseSeconds?: number }).leaseSeconds).toBe(
      Math.min(sceneRegenerationLeaseSeconds(), REVIEWER_REGENERATION_LEASE_MAX_SECONDS),
    );
  });

  it('instruction and key stay within the regeneration limits', () => {
    const long = Array.from({ length: 40 }, (_, i) => ({
      ...finding(`f${i}`, 's1', 'S1'),
      fixNote: 'x'.repeat(200),
    }));
    expect(fixInstruction(long).length).toBeLessThanOrEqual(2000);
    expect(fixInstruction([finding('f', 's', 'S1')]).length).toBeGreaterThanOrEqual(10);
    const key = fixIdempotencyKey('tpr-Ab_9', 'scene/with spaces');
    expect(key).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
  });
});

describe('g5.v10 quality plan W2: a fix never leaves a slide worse', () => {
  const scenes = [slide('s1', 1, 'أ'), slide('s2', 2, 'ب'), slide('s3', 3, 'ج')];
  const lowS6 = (): StoredFinding => ({ ...finding('f1', 's2', 'S6'), severity: 'low' });
  // The voiced slide is the regenerated one with its audio references (review LOW: any
  // other difference would be a person's edit made during the audio).
  const audioOf = (order: string[]) =>
    vi.fn(async (_grant, sceneId: string) => {
      order.push(`audio:${sceneId}`);
      const made = LAST_REGENERATED.get(sceneId)!;
      const voiced = {
        ...made,
        actions: (made.actions ?? []).map((action) => ({ ...action, audioId: 'tts-1' })),
      } as AppScene;
      return { sceneId, scene: voiced, rev: 3, generated: 1, missing: 0 };
    });

  it('worse, then fixed on the one retry: restored first, the retry carries «لا تفعل», audio only for the kept slide', async () => {
    const order: string[] = [];
    const regenerate = regenerateByKey(order, scenes);
    const restore = vi.fn(async (_pool, _grant, id: string) => {
      order.push(`restore:${id}`);
      return { scene: scenes[1]! };
    });
    const { run, callReviewer } = setup({
      scenes,
      findings: [lowS6()],
      learnerFirst: true,
      order,
      regenerate,
      regenerateAudio: audioOf(order),
      restore,
      // The first fix misreads the times (item 208's f1); the retry is clean.
      rereview: (focus, text) => (text === 'مصحح' ? [worse(focus)] : []),
    });
    const result = await run();
    expect(order).toEqual([
      'regenerate:s2',
      'rereview:s2',
      'restore:tpsr-s2',
      'regenerate:s2:retry',
      'rereview:s2',
      'audio:s2',
    ]);
    expect(callReviewer).toHaveBeenCalledTimes(2);
    const retry = regenerate.mock.calls[1]![2] as { instruction: string; idempotencyKey: string };
    expect(retry.idempotencyKey).toBe(`${fixIdempotencyKey('tpr-abc', 's2')}-w`);
    expect(retry.instruction).toContain('(S6) صحح f1');
    expect(retry.instruction).toContain('لا تفعل ذلك مرة أخرى');
    expect(retry.instruction).toContain('الأوقات تُقرأ ثمانية وثلاثين');
    expect(result.findings.map((f) => [f.id, f.status, f.teacherReason])).toEqual([
      ['f1', 'fixed', null],
    ]);
    expect(result.fixes).toEqual([
      expect.objectContaining({ outcome: 'fixed', regenerationId: 'tpsr-s2-w', code: null }),
    ]);
  });

  it('worse twice: the slide the review read is restored, no TTS is paid, the finding stays open', async () => {
    const order: string[] = [];
    const restore = vi.fn(async (_pool, _grant, id: string) => {
      order.push(`restore:${id}`);
      return { scene: scenes[1]! };
    });
    const regenerateAudio = audioOf(order);
    const { run } = setup({
      scenes,
      findings: [{ ...finding('f1', 's2', 'S1'), severity: 'medium' }],
      learnerFirst: true,
      order,
      regenerate: regenerateByKey(order, scenes),
      regenerateAudio,
      restore,
      // Both attempts bring in a wrong method (item 208's f15).
      rereview: (focus) => [worse(focus, 'S2')],
    });
    const result = await run();
    expect(order).toEqual([
      'regenerate:s2',
      'rereview:s2',
      'restore:tpsr-s2',
      'regenerate:s2:retry',
      'rereview:s2',
      'restore:tpsr-s2-w',
    ]);
    expect(regenerateAudio).not.toHaveBeenCalled();
    expect(result.findings.map((f) => [f.id, f.status, f.teacherReason])).toEqual([
      ['f1', 'open', 'STILL_WRONG'],
    ]);
    expect(result.fixes).toEqual([
      expect.objectContaining({
        outcome: 'still_wrong',
        code: 'FIX_ROLLED_BACK',
        regenerationId: 'tpsr-s2-w',
      }),
    ]);
  });

  it('review MED-3: a resumed run whose fix was already restored goes straight to the retry', async () => {
    const order: string[] = [];
    const base = regenerateByKey(order, scenes);
    // Key 1 replays: the evicted run restored the slide (live rev 3 ≠ its result rev 2).
    const regenerate = vi.fn(
      async (grant, sceneId: string, request: { idempotencyKey: string }) => {
        const answer = await base(grant, sceneId, request);
        if (request.idempotencyKey.endsWith('-w')) return answer;
        return {
          ...answer,
          body: {
            ...answer.body,
            replayed: true,
            current: { rev: 3, scene: scenes[1]! },
          },
        };
      },
    );
    const restore = vi.fn();
    const { run, callReviewer } = setup({
      scenes,
      findings: [lowS6()],
      learnerFirst: true,
      order,
      regenerate,
      regenerateAudio: audioOf(order),
      restore,
      rereview: () => [],
    });
    const result = await run();
    expect(order).toEqual(['regenerate:s2', 'regenerate:s2:retry', 'rereview:s2', 'audio:s2']);
    expect(callReviewer).toHaveBeenCalledTimes(1);
    expect(restore).not.toHaveBeenCalled();
    expect(result.fixes).toEqual([
      expect.objectContaining({ outcome: 'fixed', regenerationId: 'tpsr-s2-w' }),
    ]);
  });

  it('the same check at the same severity is still wrong, not worse: no restore', async () => {
    const order: string[] = [];
    const restore = vi.fn();
    const { run } = setup({
      scenes,
      findings: [finding('f1', 's2', 'S2')],
      learnerFirst: true,
      order,
      regenerate: regenerateByKey(order, scenes),
      regenerateAudio: audioOf(order),
      restore,
      rereview: (focus) => [worse(focus, 'S2')],
    });
    const result = await run();
    expect(restore).not.toHaveBeenCalled();
    expect(order).toEqual(['regenerate:s2', 'rereview:s2', 'audio:s2']);
    expect(result.findings.map((f) => [f.id, f.teacherReason])).toEqual([
      ['f1', 'STILL_WRONG'],
      ['r-2-1', 'STILL_WRONG'],
    ]);
  });

  it('v1 (not learner-first) keeps the old flow: no restore, audio before the one re-review', async () => {
    const order: string[] = [];
    const restore = vi.fn();
    const { run } = setup({
      scenes,
      findings: [lowS6()],
      order,
      regenerate: regenerateByKey(order, scenes),
      regenerateAudio: audioOf(order),
      restore,
      rereview: (focus) => [worse(focus)],
    });
    await run();
    expect(restore).not.toHaveBeenCalled();
    expect(order).toEqual(['regenerate:s2', 'audio:s2', 'rereview:s2']);
  });

  it('worseningFindings: a new High/S2/S6 or a higher severity of the fixed check; never an error already open', () => {
    const fixed = [{ ...finding('f1', 's2', 'S6'), severity: 'low' as const }];
    const none = new Set<string>();
    const of = (check: string, severity: string) => worse('s2', check, severity) as never;
    expect(worseningFindings([of('S6', 'high')], fixed, none)).toHaveLength(1);
    expect(worseningFindings([of('S6', 'low')], fixed, none)).toHaveLength(0);
    expect(worseningFindings([of('S2', 'low')], fixed, none)).toHaveLength(1);
    expect(worseningFindings([of('S1', 'high')], fixed, none)).toHaveLength(1);
    expect(worseningFindings([of('S1', 'medium')], fixed, none)).toHaveLength(0);
    expect(worseningFindings([of('S2', 'high')], fixed, new Set(['S2']))).toHaveLength(0);
  });
});

describe('W6: g5.v13 S8 repair ladder', () => {
  it('follows the exact 5-step ladder: W1 re-check -> relink -> narration -> full -> insert (<20) / admin (>=20)', async () => {
    const { chooseS8RepairAction } =
      await import('@/lib/server/teaching-package/package-review-fix-loop');
    const { LESSON_OVER_BUDGET } = await import('@/lib/server/teaching-package/lesson-budget');
    const unitText = 'تُقدّر كمية غاز الأوزون الطبيعية بنحو 300 دوبسون (DU) في الغلاف الجوي.';
    const makeScene = (id: string, units: string[], speech: string) =>
      ({
        id,
        order: 1,
        type: 'slide',
        title: 'الأوزون',
        sourceContentUnitIds: units,
        content: { type: 'slide', contentRole: 'explanation', elements: [] },
        actions: [{ type: 'speech', text: speech }],
      }) as unknown as AppScene;

    // 1. Covered in narration via W1 Arabic number-word normalisation on same unit -> already_covered
    const s1Covered = makeScene('s1', ['u1'], 'تبلغ الكمية الطبيعية ثلاثمئة وحدة دوبسون.');
    expect(
      chooseS8RepairAction({
        unitId: 'u1',
        factText: '300 دوبسون (DU)',
        unitText,
        samePartScenes: [s1Covered],
        totalSceneCount: 15,
      }),
    ).toMatchObject({ step: 'already_covered', sceneId: 's1' });

    // 2. Covered on a fitting scene citing sibling unit -> relink_source
    const s2Sibling = makeScene('s2', ['u2'], 'تبلغ الكمية الطبيعية ثلاثمئة وحدة دوبسون.');
    expect(
      chooseS8RepairAction({
        unitId: 'u1',
        factText: '300 دوبسون (DU)',
        unitText,
        samePartScenes: [s2Sibling],
        totalSceneCount: 15,
      }),
    ).toEqual({ step: 'relink_source', targetSceneId: 's2', unitId: 'u1' });

    // 3. Source is right, fact missing in speech only -> regenerate_narration
    const s3Missing = makeScene('s3', ['u1'], 'طبقة الأوزون تحمي الأرض.');
    expect(
      chooseS8RepairAction({
        unitId: 'u1',
        factText: '300 دوبسون (DU)',
        unitText,
        samePartScenes: [s3Missing],
        totalSceneCount: 15,
      }),
    ).toEqual({ step: 'regenerate_narration', targetSceneId: 's3' });

    // 4. Visual required / quiz-cited fact -> regenerate_full
    expect(
      chooseS8RepairAction({
        unitId: 'u1',
        factText: '300 دوبسون (DU)',
        unitText,
        samePartScenes: [s3Missing],
        totalSceneCount: 15,
        visualRequired: true,
      }),
    ).toEqual({ step: 'regenerate_full', targetSceneId: 's3', reason: 'VISUAL_REQUIRED' });
    expect(
      chooseS8RepairAction({
        unitId: 'u1',
        factText: '300 دوبسون (DU)',
        unitText,
        samePartScenes: [s3Missing],
        totalSceneCount: 15,
        quizCitedFact: true,
      }),
    ).toEqual({ step: 'regenerate_full', targetSceneId: 's3', reason: 'QUIZ_CITED_FACT' });

    // 5a. No fitting scene & below 20 -> insert_slide
    expect(
      chooseS8RepairAction({
        unitId: 'u1',
        factText: '300 دوبسون (DU)',
        unitText,
        samePartScenes: [],
        totalSceneCount: 19,
      }),
    ).toEqual({ step: 'insert_slide', unitId: 'u1' });

    // 5b. No fitting scene & at 20 -> record_for_admin (LESSON_OVER_BUDGET)
    expect(
      chooseS8RepairAction({
        unitId: 'u1',
        factText: '300 دوبسون (DU)',
        unitText,
        samePartScenes: [],
        totalSceneCount: 20,
      }),
    ).toMatchObject({ step: 'record_for_admin', code: LESSON_OVER_BUDGET });
  });

  it('F1: relink_source runs contentUnitChange add on target scene, re-checks, and never calls insertSlide', async () => {
    const unitText = 'تُقدّر كمية غاز الأوزون الطبيعية بنحو 300 دوبسون (DU) في الغلاف الجوي.';
    const s1 = {
      id: 's1',
      order: 1,
      type: 'slide',
      title: 'الأوزون',
      sourceContentUnitIds: ['u2'],
      content: { type: 'slide', contentRole: 'explanation', elements: [] },
      actions: [{ type: 'speech', text: 'تبلغ الكمية الطبيعية ثلاثمئة وحدة دوبسون.' }],
    } as unknown as AppScene;
    let relinkedScene: AppScene = s1;
    const insertSlide = vi.fn();
    const regenerate = vi.fn(
      async (_grant, _sceneId, req: { contentUnitChange?: { op: string; unitId: string } }) => {
        if (req.contentUnitChange?.op === 'add') {
          relinkedScene = {
            ...s1,
            sourceContentUnitIds: ['u2', req.contentUnitChange.unitId],
          } as AppScene;
        }
        return { status: 200, body: { regenerationId: 'reg-relink' } };
      },
    );
    const loop = createPackageReviewFixLoop({
      regenerate: regenerate as never,
      insertSlide: insertSlide as never,
      regenerateAudio: vi.fn(async () => ({ ok: true })) as never,
      readVersion: (async () => ({
        id: 'tpv-1',
        tenantId: 't-1',
        status: 'draft',
        currentStageId: 'stage-1',
        teachingModel: { key: 'g5', version: 'g5.v13' },
      })) as never,
      readScene: async () => ({ rev: 2, scene: relinkedScene }),
    });
    const orphanFinding = {
      ...finding('f-s8', 'missing-target', 'S8'),
      bookEvidence: { unitId: 'u1', quote: '300 دوبسون (DU)' },
      factOf: {
        unitId: 'u1',
        groupIndex: 0,
        kind: 'number',
        fact: '300 دوبسون (DU)',
        sentence: unitText,
      },
    };
    const result = await loop({
      pool: {} as never,
      review: REVIEW,
      units: [{ id: 'u1', title: null, role: null, text: unitText }],
      slides: reviewSlidesOf([s1]),
      scenes: [s1],
      findings: [orphanFinding],
      factParts: new Map([
        ['u1', 0],
        ['u2', 0],
      ]),
      heartbeat: async () => true,
      callReviewer: vi.fn(async () => ({ findings: [], call: {} })) as never,
      recordProgress: vi.fn(async () => {}),
      now: () => 1,
    });
    expect(insertSlide).not.toHaveBeenCalled();
    expect(regenerate).toHaveBeenCalledTimes(1);
    expect(regenerate.mock.calls[0]![2]).toMatchObject({
      contentUnitChange: { op: 'add', unitId: 'u1' },
    });
    expect(result.findings[0]?.status).toBe('fixed');
    expect(result.fixes.some((fx) => fx.code === 'RELINKED_SOURCE' && fx.outcome === 'fixed')).toBe(
      true,
    );
  });

  it('F1: regenerate_narration routes to target scene with mode=narration and never calls insertSlide', async () => {
    const unitText = 'تُقدّر كمية غاز الأوزون الطبيعية بنحو 300 دوبسون (DU) في الغلاف الجوي.';
    const s1 = {
      id: 's1',
      order: 1,
      type: 'slide',
      title: 'الأوزون',
      sourceContentUnitIds: ['u1'],
      content: { type: 'slide', contentRole: 'explanation', elements: [] },
      actions: [{ type: 'speech', text: 'طبقة الأوزون تحمي الأرض.' }],
    } as unknown as AppScene;
    const insertSlide = vi.fn();
    const regenerate = vi.fn(
      async (_grant: unknown, _sceneId: unknown, body: Record<string, unknown>) => ({
        status: 200,
        body: { regenerationId: 'reg-nar', scene: s1, received: body },
      }),
    );
    const loop = createPackageReviewFixLoop({
      regenerate: regenerate as never,
      insertSlide: insertSlide as never,
      regenerateAudio: vi.fn(async () => ({ ok: true })) as never,
      readVersion: (async () => ({
        id: 'tpv-1',
        tenantId: 't-1',
        status: 'draft',
        currentStageId: 'stage-1',
        teachingModel: { key: 'g5', version: 'g5.v13' },
      })) as never,
      readScene: async () => ({ rev: 1, scene: s1 }),
    });
    const orphanFinding = {
      ...finding('f-s8-nar', 'missing-target', 'S8'),
      bookEvidence: { unitId: 'u1', quote: '300 دوبسون (DU)' },
      factOf: {
        unitId: 'u1',
        groupIndex: 0,
        kind: 'number',
        fact: '300 دوبسون (DU)',
        sentence: unitText,
      },
    };
    await loop({
      pool: {} as never,
      review: REVIEW,
      units: [{ id: 'u1', title: null, role: null, text: unitText }],
      slides: reviewSlidesOf([s1]),
      scenes: [s1],
      findings: [orphanFinding],
      factParts: new Map([
        ['u1', 0],
        ['u2', 0],
      ]),
      heartbeat: async () => true,
      callReviewer: vi.fn(async () => ({ findings: [], call: {} })) as never,
      recordProgress: vi.fn(async () => {}),
      now: () => 1,
    });
    expect(insertSlide).not.toHaveBeenCalled();
    expect(regenerate).toHaveBeenCalledTimes(1);
    const narCallBody = regenerate.mock.calls[0]![2] as { mode?: string; instruction?: string };
    expect(narCallBody).toMatchObject({ mode: 'narration' });
    expect(narCallBody.instruction).toContain(orphanFinding.fixNote);
  });

  it('F1: regenerate_full routes to target scene without mode=narration when VISUAL_REQUIRED, and never calls insertSlide', async () => {
    const unitText = 'تُقدّر كمية غاز الأوزون الطبيعية بنحو 300 دوبسون (DU) في الغلاف الجوي.';
    const s1 = {
      id: 's1',
      order: 1,
      type: 'slide',
      title: 'الأوزون',
      sourceContentUnitIds: ['u1'],
      content: { type: 'slide', contentRole: 'explanation', elements: [] },
      actions: [{ type: 'speech', text: 'طبقة الأوزون تحمي الأرض.' }],
    } as unknown as AppScene;
    const insertSlide = vi.fn();
    const regenerate = vi.fn(
      async (_grant: unknown, _sceneId: unknown, body: Record<string, unknown>) => ({
        status: 200,
        body: { regenerationId: 'reg-full', scene: s1, received: body },
      }),
    );
    const loop = createPackageReviewFixLoop({
      regenerate: regenerate as never,
      insertSlide: insertSlide as never,
      regenerateAudio: vi.fn(async () => ({ ok: true })) as never,
      readVersion: (async () => ({
        id: 'tpv-1',
        tenantId: 't-1',
        status: 'draft',
        currentStageId: 'stage-1',
        teachingModel: { key: 'g5', version: 'g5.v13' },
      })) as never,
      readScene: async () => ({ rev: 1, scene: s1 }),
    });
    const orphanFinding = {
      ...finding('f-s8-vis', 'missing-target', 'S8'),
      whatIsWrong: 'VISUAL_REQUIRED: missing diagram for 300 DU',
      fixNote: 'أضف قيمة 300 دوبسون (DU) على الشريحة بوضوح',
      bookEvidence: { unitId: 'u1', quote: '300 دوبسون (DU)' },
      factOf: {
        unitId: 'u1',
        groupIndex: 0,
        kind: 'number',
        fact: '300 دوبسون (DU)',
        sentence: unitText,
      },
    };
    await loop({
      pool: {} as never,
      review: REVIEW,
      units: [{ id: 'u1', title: null, role: null, text: unitText }],
      slides: reviewSlidesOf([s1]),
      scenes: [s1],
      findings: [orphanFinding],
      factParts: new Map([
        ['u1', 0],
        ['u2', 0],
      ]),
      heartbeat: async () => true,
      callReviewer: vi.fn(async () => ({ findings: [], call: {} })) as never,
      recordProgress: vi.fn(async () => {}),
      now: () => 1,
    });
    expect(insertSlide).not.toHaveBeenCalled();
    expect(regenerate).toHaveBeenCalledTimes(1);
    const fullCallBody = regenerate.mock.calls[0]![2] as { mode?: string; instruction?: string };
    expect(fullCallBody).not.toHaveProperty('mode');
    expect(fullCallBody.instruction).toContain('أضف قيمة 300 دوبسون (DU) على الشريحة بوضوح');
  });

  it('F1: v12 keeps the original S8 insert path unchanged', async () => {
    const unitText = 'تُقدّر كمية غاز الأوزون الطبيعية بنحو 300 دوبسون (DU) في الغلاف الجوي.';
    const s1 = {
      id: 's1',
      order: 1,
      type: 'slide',
      title: 'الأوزون',
      sourceContentUnitIds: ['u1'],
      content: { type: 'slide', contentRole: 'explanation', elements: [] },
      actions: [{ type: 'speech', text: 'طبقة الأوزون تحمي الأرض.' }],
    } as unknown as AppScene;
    const insertSlide = vi.fn(async () => ({
      ok: false as const,
      code: 'REFUSED',
      message: 'test stop',
    }));
    const regenerate = vi.fn();
    const loop = createPackageReviewFixLoop({
      regenerate: regenerate as never,
      insertSlide: insertSlide as never,
      regenerateAudio: vi.fn(async () => ({ ok: true })) as never,
      readVersion: (async () => ({
        id: 'tpv-1',
        tenantId: 't-1',
        status: 'draft',
        currentStageId: 'stage-1',
        teachingModel: { key: 'g5', version: 'g5.v12' },
      })) as never,
      readScene: async () => ({ rev: 1, scene: s1 }),
    });
    const orphanFinding = {
      ...finding('f-s8-v12', 'missing-target', 'S8'),
      bookEvidence: { unitId: 'u1', quote: '300 دوبسون (DU)' },
      factOf: {
        unitId: 'u1',
        groupIndex: 0,
        kind: 'number',
        fact: '300 دوبسون (DU)',
        sentence: unitText,
      },
    };
    await loop({
      pool: {} as never,
      review: REVIEW,
      units: [{ id: 'u1', title: null, role: null, text: unitText }],
      slides: reviewSlidesOf([s1]),
      scenes: [s1],
      findings: [orphanFinding],
      factParts: new Map([
        ['u1', 0],
        ['u2', 0],
      ]),
      heartbeat: async () => true,
      callReviewer: vi.fn(async () => ({ findings: [], call: {} })) as never,
      recordProgress: vi.fn(async () => {}),
      now: () => 1,
    });
    // On v12, orphan S8 goes directly to insertSlide (old behaviour untouched)
    expect(insertSlide).toHaveBeenCalledTimes(1);
    expect(regenerate).not.toHaveBeenCalled();
  });

  it('F2: a fact said on a scene of another book part (or on cover/summary/check-solution) does not close the finding', async () => {
    const unitText = 'تُقدّر كمية غاز الأوزون الطبيعية بنحو 300 دوبسون (DU) في الغلاف الجوي.';
    const otherPartScene = {
      id: 's-other-part',
      order: 1,
      type: 'slide',
      title: 'جزء آخر',
      sourceContentUnitIds: ['u2'],
      content: { type: 'slide', contentRole: 'explanation', elements: [] },
      actions: [{ type: 'speech', text: 'تبلغ الكمية الطبيعية ثلاثمئة وحدة دوبسون.' }],
    } as unknown as AppScene;
    const summarySceneSamePart = {
      id: 's-summary',
      order: 2,
      type: 'slide',
      title: 'ملخص',
      sourceContentUnitIds: ['u1'],
      content: { type: 'slide', contentRole: 'summary', elements: [] },
      actions: [{ type: 'speech', text: 'الكمية الطبيعية 300 دوبسون (DU).' }],
    } as unknown as AppScene;
    const attemptQuiz = {
      id: 'q-attempt',
      outlineId: 's-sol-attempt',
      order: 3,
      type: 'quiz',
      title: 'جرّب بنفسك',
      sourceContentUnitIds: ['u1'],
      content: { type: 'quiz', questions: [] },
      actions: [],
    } as unknown as AppScene;
    const checkSolutionSamePart = {
      id: 's-sol',
      order: 4,
      type: 'slide',
      title: 'حل التحقق',
      sourceContentUnitIds: ['u1'],
      content: { type: 'slide', contentRole: 'worked_example', elements: [] },
      actions: [{ type: 'speech', text: 'الكمية الطبيعية 300 دوبسون (DU).' }],
    } as unknown as AppScene;

    const allScenes = [otherPartScene, summarySceneSamePart, attemptQuiz, checkSolutionSamePart];
    const insertSlide = vi.fn(async () => ({
      ok: false as const,
      code: 'REFUSED',
      message: 'reached insert as expected',
    }));
    const loop = createPackageReviewFixLoop({
      regenerate: vi.fn() as never,
      insertSlide: insertSlide as never,
      regenerateAudio: vi.fn(async () => ({ ok: true })) as never,
      readVersion: (async () => ({
        id: 'tpv-1',
        tenantId: 't-1',
        status: 'draft',
        currentStageId: 'stage-1',
        teachingModel: { key: 'g5', version: 'g5.v13' },
      })) as never,
      readScene: async () => null,
    });
    const orphanFinding = {
      ...finding('f-s8-cross-part', 'missing-target', 'S8'),
      bookEvidence: { unitId: 'u1', quote: '300 دوبسون (DU)' },
      factOf: {
        unitId: 'u1',
        groupIndex: 0,
        kind: 'number',
        fact: '300 دوبسون (DU)',
        sentence: unitText,
      },
    };
    const result = await loop({
      pool: {} as never,
      review: REVIEW,
      units: [{ id: 'u1', title: null, role: null, text: unitText }],
      slides: reviewSlidesOf(allScenes),
      scenes: allScenes,
      findings: [orphanFinding],
      factParts: new Map([
        ['u1', 0],
        ['u2', 1],
      ]),
      heartbeat: async () => true,
      callReviewer: vi.fn(async () => ({ findings: [], call: {} })) as never,
      recordProgress: vi.fn(async () => {}),
      now: () => 1,
    });
    // Must NOT be closed as ALREADY_COVERED or relinked from part 1 / summary / check-solution
    expect(result.findings[0]?.status).toBe('open');
    expect(result.fixes.some((fx) => fx.code === 'ALREADY_COVERED')).toBe(false);
    expect(insertSlide).toHaveBeenCalledTimes(1);
  });
});
