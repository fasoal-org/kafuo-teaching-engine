/**
 * GTP fix-plan V1.1 C1, lead ruling 1 (a) (6 Dec 2026; g5.v16 content only): attempt before
 * reveal. A held scene delivers its ONE bound activity (the K5 proof) in learner form — no
 * key, binding or explanation — and the grader accepts that activity only, never returning
 * its explanation (the released scene brings the solution). End to end against a REAL
 * detector context (book units + guide answers, as `readStageReleaseContext` builds it):
 * delivery → grade → no explanation before release → the backend writes its proof row for a
 * verified attempt on the proof activity → `independent_attempt` released → the scene whole.
 * The backend's release read is a stub that keeps proof rows like the backend (K5).
 */
import { describe, expect, it } from 'vitest';

import {
  detectSceneAttemptBoundary,
  expectedAnswersFromTeacherGuide,
} from '@/lib/server/teaching-package/attempt-boundary';
import { withholdScene } from '@/lib/server/teaching-package/attempt-release';
import type { BindableGuideItem } from '@/lib/server/teaching-package/activity-key-authority';
import { learnerActivityAction } from '@/lib/delivery/interactive-compatibility';
import {
  applyLearnerAttemptHold,
  guideAnswersByUnit,
  stageHeldSet,
  type StageReleaseContext,
} from '@/lib/server/teaching-package/learner-attempt-hold';
import { gradeActivityInScenes } from '@/lib/server/teaching-package/learner-activity';
import type {
  ActivityReleaseEntry,
  ActivityReleasesRequest,
} from '@/lib/server/tutor/kafuo-integration-client';

const ITEM = '1A) أوجد طول ضلع المربع الذي محيطه 48 سم.';
const SECRET = 'نقسم المحيط على 4 فيكون الضلع 12 سم';
const GUIDE = {
  items: [
    {
      contentUnitId: 'u-1',
      status: 'approved',
      answer: { type: 'number' as const, value: 12, unit: 'سم' },
    },
  ],
};

const context = (): StageReleaseContext => ({
  detector: {
    units: [{ contentUnitId: 'u-1', element: 'try_it', text: ITEM }],
    expectedAnswers: expectedAnswersFromTeacherGuide(GUIDE),
  },
  subjectCode: 'MATH',
  unitTexts: new Map([['u-1', ITEM]]),
  guideAnswers: guideAnswersByUnit(GUIDE),
});

const guideItems: BindableGuideItem[] = [
  {
    contentUnitId: 'u-1',
    number: 1,
    letter: 'A',
    display: '1A',
    answer: { type: 'number', value: 12, unit: 'سم' },
    questionText: ITEM,
  },
];

const PROOF = {
  id: 'act-proof',
  type: 'activity',
  pattern: 'independent_application',
  prompt: 'حل السؤال 1A: ما طول ضلع المربع؟',
  inputType: 'numeric',
  evaluation: 'deterministic',
  key: { kind: 'numeric', value: '12', unit: 'سم' },
  authority: { source: 'guide_item', unitId: 'u-1', number: 1, letter: 'A' },
  help: { hint: 'تذكّر أن للمربع أربعة أضلاع متساوية', explanation: SECRET },
};
const OTHER = {
  id: 'act-other',
  type: 'activity',
  pattern: 'understanding_check',
  prompt: 'كم ضلعًا للمربع؟',
  inputType: 'free_text',
  evaluation: 'ack',
};

const scene = (actions: unknown[]) => ({
  id: 'scene-1',
  type: 'slide',
  title: 'تطبيق مستقل',
  order: 1,
  // C1 lead ruling (6 Dec, independent_attempt derived): no scene flag; the class comes
  // from the bound proof activity's pattern (`independent_application`). Was:
  // `independentAttempt: true` (a development-only flag nothing in the TE ever set).
  sourceContentUnitIds: ['u-1'],
  content: {
    type: 'slide',
    canvas: { elements: [{ id: 'el-item', type: 'text', content: `<p>${ITEM}</p>` }] },
  },
  actions,
});

const STORED = scene([
  { id: 's-read', type: 'speech', text: 'نقرأ السؤال: أوجد طول ضلع المربع الذي محيطه 48 سم.' },
  PROOF,
  OTHER,
  { id: 's-cue', type: 'speech', text: 'جرّب تحل بنفسك قبل ما نشوف الحل.' },
  { id: 's-sol', type: 'speech', text: SECRET },
]);
const SCENES = [STORED];
const SCOPE = { tenantId: 't-1', learningItemId: 'li-1', studentRef: 'st-1' } as never;

/** The backend side (K5), stubbed: a proof row only for a verified attempt on the proof. */
function backend() {
  const proofs = new Set<string>();
  const requests: ActivityReleasesRequest[] = [];
  return {
    proofs,
    requests,
    record(activityId: string, status: string) {
      if (status === 'correct') proofs.add(activityId);
    },
    releases: async (request: ActivityReleasesRequest): Promise<ActivityReleaseEntry[]> => {
      requests.push(request);
      return request.activities
        .filter((entry) => entry.proofActivityId && proofs.has(entry.proofActivityId))
        .map((entry) => ({
          sceneId: entry.sceneId,
          activityId: entry.activityId,
          reason: 'verified_attempt' as const,
        }));
    },
  };
}

async function deliver(server: ReturnType<typeof backend>) {
  const out = await applyLearnerAttemptHold(
    {
      body: { scenes: SCENES },
      stageId: 'stage-1',
      versionId: 'v-1',
      tenantId: 't-1',
      scope: SCOPE,
      capable: true,
    },
    { context: async () => context(), releases: server.releases },
  );
  return {
    scene: (out.body as { scenes: Array<Record<string, unknown>> }).scenes[0]!,
    held: out.heldSceneIds,
  };
}

const activitiesOf = (delivered: Record<string, unknown>) =>
  (delivered.actions as Array<Record<string, unknown>>).filter(
    (action) => action.type === 'activity',
  );

describe('C1 ruling 1 (a): a held independent attempt is answered before its reveal', () => {
  it('the real detector context holds the scene as an independent attempt with its proof', () => {
    const detection = detectSceneAttemptBoundary(SCENES as never, 0, context().detector);
    // Changed expectation (labelled): the reason names the proof's pattern, not a flag.
    expect(detection.reasons).toContain('independent_application_proof');
    expect(detection.reasons).not.toContain('independent_attempt_flag');
    expect(detection.boundaryClass).not.toBe('not-applicable');
    const set = stageHeldSet(SCENES as never, context());
    expect(set.held).toHaveLength(1);
    expect(set.held[0]).toMatchObject({
      activityClass: 'independent_attempt',
      proofActivityId: 'act-proof',
    });
  });

  it('end to end: delivered keyless → graded, no explanation → proof row → released whole', async () => {
    const server = backend();
    // 1. Delivery before any attempt: held; the bound activity only, in learner form.
    const before = await deliver(server);
    expect(before.held).toEqual(['scene-1']);
    expect((before.scene.attemptBoundary as { activityClass: string }).activityClass).toBe(
      'independent_attempt',
    );
    const delivered = activitiesOf(before.scene);
    expect(delivered.map((action) => action.id)).toEqual(['act-proof']);
    expect(delivered[0]).toEqual(learnerActivityAction(PROOF));
    expect(delivered[0]).not.toHaveProperty('key');
    expect(delivered[0]).not.toHaveProperty('authority');
    expect(delivered[0]!.expectedUnit).toBe('سم');
    expect(JSON.stringify(before.scene)).not.toContain(SECRET);
    // Its stored place among the kept (pre-release) actions; nothing held is delivered.
    expect((before.scene.actions as Array<{ id: string }>).map((action) => action.id)).toEqual([
      's-read',
      'act-proof',
      's-cue',
    ]);
    // The release read names the proof (K5).
    expect(server.requests[0]!.activities[0]).toMatchObject({ proofActivityId: 'act-proof' });

    // 2. A wrong answer: graded wrong, no explanation, no proof row, still held.
    const wrong = gradeActivityInScenes(
      SCENES as never,
      'scene-1',
      'act-proof',
      '10 سم',
      true,
      context().detector,
      { guideItems },
    );
    expect(wrong.result.status).toBe('incorrect');
    expect(wrong).not.toHaveProperty('explanation');
    server.record('act-proof', wrong.result.status);
    expect((await deliver(server)).held).toEqual(['scene-1']);

    // 3. A verified attempt: correct, still no explanation (reveal asked), proof row written.
    const right = gradeActivityInScenes(
      SCENES as never,
      'scene-1',
      'act-proof',
      '12 سم',
      true,
      context().detector,
      { guideItems },
    );
    expect(right.result.status).toBe('correct');
    expect(right).not.toHaveProperty('explanation');
    server.record('act-proof', right.result.status);
    expect(server.proofs.has('act-proof')).toBe(true);

    // 4. Released: the scene comes back whole (its solution included).
    const after = await deliver(server);
    expect(after.held).toEqual([]);
    expect(after.scene).toBe(STORED);
    expect(JSON.stringify(after.scene)).toContain(SECRET);
  });

  it('any other activity of the held scene stays unknown to the grader', () => {
    expect(() =>
      gradeActivityInScenes(
        SCENES as never,
        'scene-1',
        'act-other',
        'أربعة',
        false,
        context().detector,
        {
          guideItems,
        },
      ),
    ).toThrow(/no such activity/);
  });

  it('a held scene without a bound activity is withheld exactly as before (pinned no-op)', () => {
    const unbound = scene([
      { id: 's-read', type: 'speech', text: 'نقرأ السؤال: أوجد طول ضلع المربع الذي محيطه 48 سم.' },
      { ...PROOF, authority: undefined },
      { id: 's-cue', type: 'speech', text: 'جرّب تحل بنفسك قبل ما نشوف الحل.' },
      { id: 's-sol', type: 'speech', text: SECRET },
    ]);
    const set = stageHeldSet([unbound] as never, context());
    expect(set.held[0]!.proofActivityId).toBeUndefined();
    const withheld = withholdScene(unbound, set.held[0]!, { itemsCard: ITEM, releaseEvents: [] });
    expect(activitiesOf(withheld as never)).toEqual([]);
    expect(() =>
      gradeActivityInScenes(
        [unbound] as never,
        'scene-1',
        'act-proof',
        '12 سم',
        false,
        context().detector,
        {
          guideItems,
        },
      ),
    ).toThrow(/no such activity/);
  });

  it('independent_attempt is derived only from the proof pattern (lead ruling, 6 Dec)', () => {
    // The same held try with its proof as an understanding check: a slide try, not independent.
    const check = scene([
      { id: 's-read', type: 'speech', text: 'نقرأ السؤال: أوجد طول ضلع المربع الذي محيطه 48 سم.' },
      { ...PROOF, pattern: 'understanding_check' },
      { id: 's-cue', type: 'speech', text: 'جرّب تحل بنفسك قبل ما نشوف الحل.' },
      { id: 's-sol', type: 'speech', text: SECRET },
    ]);
    const checkSet = stageHeldSet([check] as never, context());
    expect(checkSet.held[0]).toMatchObject({
      activityClass: 'slide_try',
      proofActivityId: 'act-proof',
    });
    // An independent_application that is NOT a bound proof (no authority) derives nothing.
    const unboundIndependent = scene([
      { id: 's-read', type: 'speech', text: 'نقرأ السؤال: أوجد طول ضلع المربع الذي محيطه 48 سم.' },
      { ...PROOF, authority: undefined },
      { id: 's-cue', type: 'speech', text: 'جرّب تحل بنفسك قبل ما نشوف الحل.' },
      { id: 's-sol', type: 'speech', text: SECRET },
    ]);
    expect(stageHeldSet([unboundIndependent] as never, context()).held[0]!.activityClass).toBe(
      'slide_try',
    );
    // The removed development flag no longer makes any slide a candidate on its own.
    const flagOnly = {
      id: 'scene-9',
      type: 'slide',
      title: 'شرح',
      order: 1,
      independentAttempt: true,
      content: { type: 'slide', canvas: { elements: [] } },
      actions: [{ id: 's-1', type: 'speech', text: 'نشرح الفكرة.' }],
    };
    expect(detectSceneAttemptBoundary([flagOnly] as never, 0, {}).candidate).toBe('none');
  });

  // The grader reads "held" exactly as the delivery does (the union of the structural and the
  // book-map runs, `resolveHeldSet`): a scene only the structural run holds (a worked example
  // after an attempt quiz that cites no unit) is held for the learner, so its activities are
  // never graded with their explanation. Was: the grader read the book-map run alone.
  it('a scene held only by the structural run never reveals an explanation', () => {
    const solution = {
      id: 'scene-2',
      type: 'slide',
      title: 'الحل',
      order: 2,
      content: { type: 'slide', contentRole: 'worked_example', canvas: { elements: [] } },
      actions: [
        { id: 's-1', type: 'speech', text: 'نحسب معًا.' },
        {
          ...PROOF,
          id: 'act-calc',
          prompt: 'احسب 48 ÷ 4',
          key: { kind: 'numeric', value: '12' },
          authority: { source: 'calculation' },
        },
        { id: 's-2', type: 'speech', text: SECRET },
      ],
    };
    const stage = [{ id: 'quiz-1', type: 'quiz', outlineId: 'o1-attempt', order: 1 }, solution];
    const set = stageHeldSet(stage as never, context());
    expect(set.held.map((activity) => activity.sceneId)).toEqual(['scene-2']);
    expect(() =>
      gradeActivityInScenes(stage as never, 'scene-2', 'act-calc', '12', true, context().detector),
    ).toThrow(/no such activity/);
  });
});
