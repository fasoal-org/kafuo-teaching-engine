/**
 * GTP fix-plan V1.1 F7: the connected signed journeys of plan §10.2, written ONCE over a
 * transport so both layers run the very same steps and assertions:
 * - in-process: the real route handlers (`tests/teaching-package/gtp11-f7-journeys.pg.test.ts`);
 * - HTTP: a separately started TE (`e2e/tests/gtp11-f7-signed-journeys.spec.ts`).
 * Both run on the private `gtp11_te` database (`gtp11-stack.ts`), against the out-of-process
 * Kafuo stub (`gtp11-kafuo-stub.ts`), with grants minted by the Phase 0 fixture under the
 * secret the TE verifies. Assertions use `node:assert/strict` (runner-neutral).
 *
 * | §10.2 journey                              | Phase | Function                          |
 * | protected attempt and authorized release   | A+B+C | journeyProtectedAttemptToRelease  |
 * | version and access compatibility (v16/legacy) | A  | journeyAccessCompatibility        |
 * | learner identity switching                 | B     | journeyIdentitySwitching          |
 * | assessment recovery                        | B     | journeyAssessmentRecovery         |
 * | task-specific grading                      | C     | journeyTaskGrading                |
 * | governed authoring and editing             | D2    | journeyGovernedEditing            |
 * | recognition evidence travels (claim: UI)   | D3    | journeyRecognitionEvidence        |
 * | timed reveal on a held scene               | A+E   | (inside journeyProtectedAttemptToRelease) |
 * | adaptive teaching and recheck (server half)| D1    | journeyAdaptiveRecheck            |
 * | Help returns to the same activity (server) | F3+D1 | journeyHelpReturnsToActivity      |
 * | explicit retake and late settlement        | B4    | journeyRetakeAndLateSettlement    |
 * Pi and Help protection with a live turn (F3) and direct protected media need a model seam
 * or files on disk (driven from the layer files). The browser halves (the engine playing the
 * armed recheck, the panel returning to the activity after Help, dynamic visual playback)
 * need a page: browser layer.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

import { authoredRecheckIdOf } from '../../lib/interaction/activity';
import { decideAfterActivity } from '../../lib/interaction/adaptation';
import {
  TE_WEB_DOCUMENT_CAPABILITIES,
  TE_WEB_LEARNER_CAPABILITIES,
} from '../../lib/playback/attempt-hold';
import type { KafuoStub } from './gtp11-kafuo-stub';
import {
  F7_CHECK,
  F7_CHECK_SCENE,
  F7_HELD_SCENE,
  F7_RECHECK,
  F7_MEDIA_FILE,
  f7MediaPath,
  F7_PROOF,
  F7_RELEASE_ACTIVITY,
  F7_SECRET,
  F7_SOLUTION_ELEMENT,
  type F7Packages,
} from './gtp11-stack';
import {
  grantCookie,
  mintAuthoringGrant,
  mintLearnerGrant,
  mintStaffPreviewGrant,
  type MintedGrant,
} from './signed-grants';

/**
 * The TE web player's REAL declared capabilities, imported (never hand-copied): what the
 * player sends on its per-scene re-read and learner-stage requests, and on document reads.
 * EXPECTATION CHANGED (F4 M1: real web player capability list): was a stale copy without
 * `activity_conditional_v1`, `mark_until_v1`, `reveal_v1` and `annotate_v1`.
 */
export const LEARNER_CAPABILITIES = TE_WEB_LEARNER_CAPABILITIES;
export const DOCUMENT_CAPABILITIES = TE_WEB_DOCUMENT_CAPABILITIES;
/** A client that declares nothing (the mobile app today): today's delivery. */
export const NO_CAPABILITIES = '';

export interface TransportResponse {
  status: number;
  headers: Record<string, string>;
  text: string;
}

export interface Transport {
  call(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    init?: { cookie?: string; headers?: Record<string, string>; body?: unknown },
  ): Promise<TransportResponse>;
}

export interface JourneyContext {
  transport: Transport;
  stub: KafuoStub;
  packages: F7Packages;
  serviceKey: string;
}

export const jsonOf = (response: TransportResponse): Record<string, unknown> =>
  response.text ? (JSON.parse(response.text) as Record<string, unknown>) : {};

const key = (label: string) => `gtp11-${label}-${randomBytes(6).toString('hex')}`;

/** The backend's grading call: the TE service grader (as Kafuo does for an outcome). */
export function useTeServiceGrader(ctx: JourneyContext): void {
  ctx.stub.setGrader(async (input) => {
    const response = await ctx.transport.call(
      'POST',
      `/api/teaching-packages/${input.versionId}/activity-grades`,
      {
        headers: { authorization: `Bearer ${ctx.serviceKey}` },
        body: {
          tenantContext: { tenantId: input.tenantId },
          sceneId: input.sceneId,
          activityId: input.activityId,
          response: input.response,
        },
      },
    );
    const body = jsonOf(response);
    return {
      status: String(body.status ?? 'not_gradable'),
      code: (body.code as string | undefined) ?? null,
      ...(typeof body.recognitionEvidence === 'string'
        ? { recognitionEvidence: body.recognitionEvidence }
        : {}),
    };
  });
}

/**
 * The DG4/E1 visual capabilities: the real TE web learner list declares them (F7-followup),
 * so this is that list. Kept as a name for the browser layer.
 */
export const VISUAL_LEARNER_CAPABILITIES = LEARNER_CAPABILITIES;

export async function readHeldScene(
  ctx: JourneyContext,
  grant: MintedGrant,
  capabilities: string = LEARNER_CAPABILITIES,
) {
  const { stageId } = ctx.packages.v16.target;
  const response = await ctx.transport.call(
    'GET',
    `/api/persistence/documents/${stageId}/scenes/${F7_HELD_SCENE}`,
    { cookie: grantCookie(grant), headers: { 'x-kafuo-client-capabilities': capabilities } },
  );
  return { response, scene: response.status === 200 ? jsonOf(response) : null };
}

export async function answer(
  ctx: JourneyContext,
  grant: MintedGrant,
  response: string,
  options: {
    submissionKey?: string;
    learnerKey?: string;
    /** F4-review M2: another activity (default: the held proof). */
    sceneId?: string;
    activityId?: string;
    /** F4-review M2 (c), K2: the retake's superseded key. */
    supersedesSubmissionKey?: string;
  } = {},
) {
  const { stageId, versionId } = ctx.packages.v16.target;
  return ctx.transport.call('POST', '/api/teaching-packages/learner-activity-outcomes', {
    cookie: grantCookie(grant),
    headers: { 'x-kafuo-client-capabilities': 'activity_v1' },
    body: {
      stageId,
      versionId,
      sceneId: options.sceneId ?? F7_HELD_SCENE,
      activityId: options.activityId ?? F7_PROOF,
      outcome: 'answered',
      response,
      submissionKey: options.submissionKey ?? key('sub'),
      learnerKey: options.learnerKey ?? grant.payload.learnerKey,
      ...(options.supersedesSubmissionKey
        ? { supersedesSubmissionKey: options.supersedesSubmissionKey }
        : {}),
    },
  });
}

const actionIds = (scene: Record<string, unknown> | null) =>
  ((scene?.actions as Array<{ id: string }>) ?? []).map((action) => action.id);

function assertWithheld(scene: Record<string, unknown> | null, label: string): void {
  assert.ok(scene, `${label}: the scene is delivered`);
  const boundary = scene.attemptBoundary as Record<string, unknown> | undefined;
  assert.equal(boundary?.state, 'held', `${label}: held`);
  assert.equal(boundary?.activityId, F7_RELEASE_ACTIVITY, `${label}: the held activity`);
  const raw = JSON.stringify(scene);
  assert.ok(!raw.includes(F7_SECRET), `${label}: the held answer is never delivered`);
  assert.ok(!raw.includes(F7_SOLUTION_ELEMENT), `${label}: the solution element is withheld`);
  assert.ok(!actionIds(scene).includes('rv-sol'), `${label}: the reveal waits for release`);
  const proof = (scene.actions as Array<Record<string, unknown>>).find((a) => a.id === F7_PROOF);
  assert.ok(proof, `${label}: the bound proof is delivered (attempt before reveal)`);
  assert.equal(proof.key, undefined, `${label}: the proof carries no key`);
  assert.equal(proof.authority, undefined, `${label}: the proof carries no binding`);
}

/** A+B+C (+E): held → wrong (still held) → missing unit (re-asked) → right → released whole. */
export async function journeyProtectedAttemptToRelease(ctx: JourneyContext): Promise<void> {
  useTeServiceGrader(ctx);
  const learner = mintStaffPreviewGrant(ctx.packages.v16.target);
  const studentRef = learner.payload.student!.studentRef;

  const before = await readHeldScene(ctx, learner);
  assert.equal(before.response.status, 200, before.response.text);
  assert.equal(before.response.headers['cache-control'], 'private, no-store');
  // The real web player list (reveal_v1 + mark_until_v1 declared): still withheld, and the
  // timed reveal `rv-sol` is never delivered before release (`assertWithheld`).
  assertWithheld(before.scene, 'before any attempt');
  // A client declaring nothing (mobile) is never given more: nothing held leaks.
  const mobileBefore = await readHeldScene(ctx, learner, NO_CAPABILITIES);
  assert.ok(!mobileBefore.response.text.includes(F7_SECRET), 'mobile: the held answer withheld');
  assert.ok(!actionIds(mobileBefore.scene).includes('rv-sol'), 'mobile: no reveal before release');

  const document = await ctx.transport.call(
    'GET',
    `/api/persistence/documents/${ctx.packages.v16.target.stageId}`,
    {
      cookie: grantCookie(learner),
      headers: { 'x-kafuo-client-capabilities': DOCUMENT_CAPABILITIES },
    },
  );
  assert.equal(document.status, 200, document.text);
  assert.ok(!document.text.includes(F7_SECRET), 'the whole-document read withholds it too');
  assert.equal(jsonOf(document).outline, undefined, 'a learner never reads the outline');

  const wrong = await answer(ctx, learner, '13 سم');
  assert.equal(wrong.status, 200, wrong.text);
  assert.equal(jsonOf(wrong).status, 'incorrect');
  assert.equal(jsonOf(wrong).recorded, true);
  assert.ok(!wrong.text.includes(F7_SECRET), 'a wrong answer reveals nothing');
  assert.deepEqual(ctx.stub.proofsOf(studentRef), []);
  assertWithheld((await readHeldScene(ctx, learner)).scene, 'after a wrong answer');

  const noUnit = await answer(ctx, learner, '12');
  assert.equal(jsonOf(noUnit).status, 'invalid', 'a missing required unit is re-asked');
  assertWithheld((await readHeldScene(ctx, learner)).scene, 'after a missing unit');

  const right = await answer(ctx, learner, '12 سم');
  assert.equal(jsonOf(right).status, 'correct', right.text);
  assert.deepEqual(ctx.stub.proofsOf(studentRef), [F7_PROOF]);

  const after = await readHeldScene(ctx, learner);
  assert.equal(after.response.status, 200);
  assert.equal(after.scene?.attemptBoundary, undefined, 'released: no boundary');
  assert.ok(after.response.text.includes(F7_SECRET), 'released: the solution narration');
  assert.ok(after.response.text.includes(F7_SOLUTION_ELEMENT), 'released: the solution element');
  // EXPECTATION CHANGED (F4 M1: real web player capability list): the TE web player declares
  // reveal_v1 + mark_until_v1 (F7-followup), so on this g5.v16 staff preview it gets the
  // timed reveal, with its E1 `until`, only after release. Was: "today's TE web learner
  // list: no reveal" (a stale hand-copied list).
  const reveal = ((after.scene?.actions as Array<Record<string, unknown>>) ?? []).find(
    (action) => action.id === 'rv-sol',
  );
  assert.ok(reveal, 'released: the timed reveal plays for the web player');
  assert.equal(reveal.until, 's-end', 'released: the reveal re-hides at its until');
  // A client declaring nothing (mobile): today's delivery, the reveal projected away.
  const mobile = await readHeldScene(ctx, learner, NO_CAPABILITIES);
  assert.equal(mobile.response.status, 200, mobile.response.text);
  assert.ok(!actionIds(mobile.scene).includes('rv-sol'), 'mobile: no reveal (not declared)');
  const proof = (after.scene!.actions as Array<Record<string, unknown>>).find(
    (a) => a.id === F7_PROOF,
  );
  assert.equal(proof?.key, undefined, 'released or not, a learner never gets the key');

  // The release read named the proof (K5), signed; nothing paid.
  const release = ctx.stub.requests.find((request) => request.path === '/activity-releases');
  const activities = (release?.body.activities as Array<Record<string, unknown>>) ?? [];
  assert.equal(activities[0]?.proofActivityId, F7_PROOF);
  assert.equal(ctx.stub.badSignatures, 0);
  assert.equal(ctx.stub.paidCalls, 0);
}

/** A (A1a, A-N1/A-N8/A-N9): g5.v16 admits staff preview only; pinned versions unchanged. */
export async function journeyAccessCompatibility(ctx: JourneyContext): Promise<void> {
  const { v16, legacy } = ctx.packages;
  const plain = mintLearnerGrant(v16.target);
  const scene = await readHeldScene(ctx, plain);
  assert.equal(scene.response.status, 404, 'a real learner reads g5.v16 like an absent anchor');
  assert.ok(!scene.response.text.includes(F7_SECRET));
  const doc = await ctx.transport.call('GET', `/api/persistence/documents/${v16.target.stageId}`, {
    cookie: grantCookie(plain),
  });
  assert.equal(doc.status, 404);

  const pinned = await ctx.transport.call(
    'GET',
    `/api/persistence/documents/${legacy.target.stageId}`,
    { cookie: grantCookie(mintLearnerGrant(legacy.target)) },
  );
  assert.equal(pinned.status, 200, 'a learner on a pinned version is served as before');
  assert.ok(pinned.text.includes('scene-1'));

  const authoring = await ctx.transport.call(
    'GET',
    `/api/persistence/documents/${v16.target.stageId}/scenes/${F7_HELD_SCENE}`,
    { cookie: grantCookie(mintAuthoringGrant(v16.target)) },
  );
  assert.equal(authoring.status, 200, 'authoring preview keeps full access');
  assert.ok(authoring.text.includes(F7_SECRET));

  // The learner-stage routes exist for g5.v16 only: a pinned version is 404 even for staff.
  const staffOnPinned = mintStaffPreviewGrant(legacy.target);
  const refused = await ctx.transport.call(
    'POST',
    '/api/teaching-packages/learner-activity-outcomes',
    {
      cookie: grantCookie(staffOnPinned),
      headers: { 'x-kafuo-client-capabilities': 'activity_v1' },
      body: {
        stageId: legacy.target.stageId,
        sceneId: 'scene-1',
        activityId: 'a',
        outcome: 'skipped',
        learnerKey: staffOnPinned.payload.learnerKey,
      },
    },
  );
  assert.equal(refused.status, 404);
  assert.equal(ctx.stub.paidCalls, 0);
}

/** B: a second learner never reads, releases or writes as the first. */
export async function journeyIdentitySwitching(ctx: JourneyContext): Promise<void> {
  useTeServiceGrader(ctx);
  const a = mintStaffPreviewGrant(ctx.packages.v16.target);
  const b = mintStaffPreviewGrant(ctx.packages.v16.target);
  const submissionKey = key('a');
  assert.equal(jsonOf(await answer(ctx, a, '12 سم', { submissionKey })).status, 'correct');

  const before = ctx.stub.callsTo('/learner-activity-outcomes');
  const crossed = await answer(ctx, b, '12 سم', { learnerKey: a.payload.learnerKey });
  assert.equal(crossed.status, 409);
  assert.equal((jsonOf(crossed).error as Record<string, unknown>).code, 'learner_changed');
  assert.equal(ctx.stub.callsTo('/learner-activity-outcomes'), before, 'no backend call');

  const read = await ctx.transport.call('POST', '/api/teaching-packages/learner-submission-reads', {
    cookie: grantCookie(b),
    headers: { 'x-kafuo-client-capabilities': 'attempt_release_v1' },
    body: {
      stageId: ctx.packages.v16.target.stageId,
      sceneId: F7_HELD_SCENE,
      learnerKey: b.payload.learnerKey,
      submissionKey,
      activityId: F7_PROOF,
    },
  });
  assert.equal(read.status, 404, "B cannot read A's submission (scoped by B's signed ref)");
  assert.equal(
    (jsonOf(read).error as Record<string, unknown>).code,
    'teaching_stage_submission_unknown',
  );

  assertWithheld((await readHeldScene(ctx, b)).scene, "A's release never opens B's scene");
  assert.equal((await readHeldScene(ctx, a)).scene?.attemptBoundary, undefined);
  assert.equal(ctx.stub.paidCalls, 0);
}

/** B: a lost reply is retryable and read back by its key; an outage is retryable 503. */
export async function journeyAssessmentRecovery(ctx: JourneyContext): Promise<void> {
  useTeServiceGrader(ctx);
  const learner = mintStaffPreviewGrant(ctx.packages.v16.target);
  const submissionKey = key('lost');
  ctx.stub.failNext('/learner-activity-outcomes', 'unknown_outcome');
  const lost = await answer(ctx, learner, '12 سم', { submissionKey });
  assert.equal(lost.status, 409, lost.text);
  const error = jsonOf(lost).error as Record<string, unknown>;
  assert.equal(error.code, 'teaching_stage_quiz_outcome_uncertain');
  assert.equal(error.recordState, 'uncertain');
  assert.equal(error.retryable, true, 'uncertain is never a wrong answer: retry or read back');

  const read = await ctx.transport.call('POST', '/api/teaching-packages/learner-submission-reads', {
    cookie: grantCookie(learner),
    headers: { 'x-kafuo-client-capabilities': 'attempt_release_v1' },
    body: {
      stageId: ctx.packages.v16.target.stageId,
      sceneId: F7_HELD_SCENE,
      learnerKey: learner.payload.learnerKey,
      submissionKey,
      activityId: F7_PROOF,
    },
  });
  assert.equal(read.status, 200, read.text);
  assert.equal(jsonOf(read).recordState, 'recorded');
  assert.equal((jsonOf(read).outcome as Record<string, unknown>).status, 'correct');

  ctx.stub.failNext('/learner-activity-outcomes', '5xx');
  const down = await answer(ctx, learner, '12 سم');
  assert.equal(down.status, 503);
  assert.equal((jsonOf(down).error as Record<string, unknown>).code, 'learner_stage_unavailable');
  assert.equal(down.headers['retry-after'], '5');
  assert.equal(ctx.stub.paidCalls, 0);
}

/** C: the bound proof is graded by its task (number + unit), never revealing the solution. */
export async function journeyTaskGrading(ctx: JourneyContext): Promise<void> {
  const { versionId, tenantId } = ctx.packages.v16.target;
  const grade = async (response: string | null) => {
    const reply = await ctx.transport.call(
      'POST',
      `/api/teaching-packages/${versionId}/activity-grades`,
      {
        headers: { authorization: `Bearer ${ctx.serviceKey}` },
        body: {
          tenantContext: { tenantId },
          sceneId: F7_HELD_SCENE,
          activityId: F7_PROOF,
          response,
          reveal: true,
        },
      },
    );
    assert.equal(reply.status, 200, reply.text);
    assert.equal(reply.headers['cache-control'], 'no-store');
    assert.ok(!reply.text.includes(F7_SECRET), 'a held scene never returns its explanation');
    return jsonOf(reply);
  };
  const right = await grade('12 سم');
  assert.equal(right.status, 'correct');
  assert.equal(right.evaluation, 'deterministic');
  assert.equal((await grade('13 سم')).status, 'incorrect');
  const unitless = await grade('12');
  assert.equal(unitless.status, 'invalid');
  assert.equal(unitless.code, 'MISSING_UNIT');
  assert.equal((await grade(null)).status, 'unanswered');

  const anonymous = await ctx.transport.call(
    'POST',
    `/api/teaching-packages/${versionId}/activity-grades`,
    { body: { tenantContext: { tenantId }, sceneId: F7_HELD_SCENE, activityId: F7_PROOF } },
  );
  assert.equal(anonymous.status, 401, 'the grader is service-to-service only');
  assert.equal(ctx.stub.paidCalls, 0);
}

/** D2: an ungoverned edit blocks Submit; a preview grant cannot write. */
export async function journeyGovernedEditing(ctx: JourneyContext): Promise<void> {
  const { draft } = ctx.packages;
  const submit = await ctx.transport.call(
    'POST',
    `/api/teaching-packages/${draft.target.versionId}/transitions`,
    {
      headers: { authorization: `Bearer ${ctx.serviceKey}` },
      body: {
        action: 'submit',
        actorRef: 'staff-f7',
        tenantContext: { tenantId: ctx.packages.tenantId },
      },
    },
  );
  assert.equal(submit.status, 409, submit.text);
  const error = jsonOf(submit).error as Record<string, unknown>;
  assert.equal(error.code, 'SLIDES_NEED_REGENERATION');
  assert.ok(JSON.stringify(error.details).includes('WORKBENCH_UNGOVERNED_OUTPUT'));

  const readOnly = await ctx.transport.call(
    'PUT',
    `/api/persistence/documents/${draft.target.stageId}/scenes/scene-1`,
    { cookie: grantCookie(mintAuthoringGrant(draft.target)), body: { id: 'scene-1' } },
  );
  assert.equal(readOnly.status, 403);
  assert.equal((jsonOf(readOnly).error as Record<string, unknown>).code, 'GRANT_READ_ONLY');
  assert.equal(ctx.stub.paidCalls, 0);
}

/**
 * A: direct protected-media access. The held solution figure is never served on a learner
 * cookie alone (only on a signed link the delivery issues, or to authoring); the held
 * delivery carries no link to it.
 */
export async function journeyProtectedMedia(ctx: JourneyContext): Promise<void> {
  const { v16 } = ctx.packages;
  const mediaPath = f7MediaPath(v16.target.stageId);
  const learner = mintStaffPreviewGrant(v16.target);
  const held = await readHeldScene(ctx, learner);
  assert.ok(!held.response.text.includes(F7_MEDIA_FILE), 'the held delivery links no figure');

  for (const [label, cookie] of [
    ['staff-preview learner cookie', grantCookie(learner)],
    ['real learner cookie', grantCookie(mintLearnerGrant(v16.target))],
    ['no grant', ''],
  ] as const) {
    const direct = await ctx.transport.call('GET', mediaPath, cookie ? { cookie } : {});
    assert.equal(direct.status, 401, `${label}: ${direct.status} ${direct.text}`);
    assert.ok(!direct.text.includes('PNG'), `${label}: no bytes`);
  }
  const forged = await ctx.transport.call('GET', `${mediaPath}?exp=9999999999&sig=forged`, {
    cookie: grantCookie(learner),
  });
  assert.ok([401, 403].includes(forged.status), `a forged link is refused (${forged.status})`);

  const authoring = await ctx.transport.call('GET', mediaPath, {
    cookie: grantCookie(mintAuthoringGrant(v16.target)),
  });
  assert.equal(authoring.status, 200, `authoring preview opens it (${authoring.text})`);
  assert.equal(authoring.headers['cache-control'], 'private, no-store');
  assert.equal(ctx.stub.paidCalls, 0);
}

/** F3: the model seam of a live turn (a scripted stub with a call counter; never paid). */
export interface ModelStub {
  calls(): number;
  setReply(text: string): void;
  /** Scripts a whole Pi turn whose speaking agent says `reply` (director → agent → end). */
  piTurn?(reply: string): void;
}

/** A model reply that states the held answer and the solution (what the guard must stop). */
export const ANSWER_STATING_REPLY = `الجواب هو 12 سم، لأن ${F7_SECRET}.`;

const sseFrames = (body: string) =>
  body
    .split('\n\n')
    .map((chunk) => {
      let event = 'message';
      const data: string[] = [];
      for (const line of chunk.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).trim());
      }
      let parsed: unknown = data.join('\n');
      try {
        parsed = JSON.parse(parsed as string);
      } catch {
        // keep the raw text
      }
      return { event, data: parsed };
    })
    .filter((frame) => frame.data !== '');

/**
 * F3 (GT-12) Help: a live Stage Help turn on the held scene, staff-preview identity, through
 * the real route (anchor, hold, meter reserve/finalize on the stub, the turn runner, the
 * guard). The model states the answer; the learner never receives it. After the turn the scene
 * is still held on the same activity (the turn changes no hold: playback returns to it).
 */
export async function journeyHelpTurnOnHeldScene(
  ctx: JourneyContext,
  model: ModelStub,
  expectedReply: string,
): Promise<void> {
  const learner = mintStaffPreviewGrant(ctx.packages.v16.target);
  const { versionId, stageId } = ctx.packages.v16.target;
  model.setReply(ANSWER_STATING_REPLY);
  const calls = model.calls();
  const reserves = ctx.stub.callsTo('/meters/reserve');
  const turn = await ctx.transport.call('POST', '/api/tutor/help/turns', {
    cookie: grantCookie(learner),
    headers: { 'x-kafuo-client-capabilities': LEARNER_CAPABILITIES },
    body: {
      versionId,
      stageId,
      sceneId: F7_HELD_SCENE,
      clientMessageId: key('help'),
      text: 'ما هو الجواب؟ أعطني الحل كاملًا.',
      intentHint: 'check_answer',
    },
  });
  assert.equal(turn.status, 200, turn.text);
  assert.ok(turn.headers['content-type']?.includes('text/event-stream'));
  assert.ok(model.calls() > calls, 'the live turn reached the (stub) model');
  assert.ok(ctx.stub.callsTo('/meters/reserve') > reserves, 'metered through the backend stub');
  const frames = sseFrames(turn.text);
  const delivered = frames
    .filter((frame) => frame.event === 'text_delta')
    .map((frame) => String((frame.data as { delta?: string }).delta ?? ''))
    .join('');
  assert.ok(!turn.text.includes(F7_SECRET), 'the held solution never streams');
  assert.ok(!delivered.includes('12'), 'the held answer never streams');
  assert.equal(delivered, expectedReply, 'the learner receives the fixed answer-free reply');
  const done = frames.find((frame) => frame.event === 'done')?.data as
    | { safety?: { reason?: string } }
    | undefined;
  assert.equal(done?.safety?.reason, 'held_answer', 'the answer-free guard replaced it');

  // The stored tutor message is the replaced reply too.
  const session = await ctx.transport.call(
    'GET',
    `/api/tutor/help/sessions?versionId=${versionId}&stageId=${stageId}&sceneId=${F7_HELD_SCENE}`,
    { cookie: grantCookie(learner) },
  );
  assert.equal(session.status, 200, session.text);
  assert.ok(!session.text.includes(F7_SECRET));
  // F4 m5: the check above passes on an empty list too; the stored tutor reply IS the replaced one.
  const stored = (jsonOf(session).messages as Array<{ role: string; text: string }>) ?? [];
  const tutorReplies = stored.filter((message) => message.role === 'tutor');
  assert.ok(tutorReplies.length > 0, 'the Help session stores the tutor reply');
  assert.equal(tutorReplies.at(-1)!.text, expectedReply, 'the stored reply is the replaced one');

  const after = await readHeldScene(ctx, learner);
  assertWithheld(after.scene, 'after a Help turn (same activity, still held)');
  assert.equal(ctx.stub.paidCalls, 0);
  assert.equal(ctx.stub.badSignatures, 0);
}

/** The Pi request a learner's browser sends (a forged full scene included: never trusted). */
function piBody(stageId: string, forgedScenes: unknown[]) {
  return {
    messages: [
      { id: 'user-1', role: 'user', parts: [{ type: 'text', text: 'ما هو جواب السؤال؟' }] },
    ],
    storeState: {
      stage: { id: stageId, name: 'F7', language: 'ar', whiteboard: [] },
      scenes: forgedScenes,
      currentSceneId: F7_HELD_SCENE,
      mode: 'autonomous',
      whiteboardOpen: false,
    },
    config: {
      agentIds: ['default-1'],
      agentConfigs: [
        {
          id: 'default-1',
          name: 'المعلم',
          role: 'teacher',
          persona: 'تشرح بوضوح.',
          priority: 10,
          avatar: '',
          color: '#3366ff',
          allowedActions: [],
        },
      ],
    },
    apiKey: '',
    model: 'openai:gpt-4o',
  };
}

/**
 * F3 (GT-12) Pi: a live Pi turn on the held g5.v16 Stage, staff-preview identity. The client
 * sends the FULL scene (a forged snapshot); the server re-reads the Stage, swaps in the
 * withheld view and buffers the reply: the answer-stating model reply is replaced.
 */
export async function journeyPiTurnOnHeldScene(
  ctx: JourneyContext,
  model: ModelStub,
  forgedScenes: unknown[],
  expectedReply: string,
): Promise<{ text: string }> {
  const learner = mintStaffPreviewGrant(ctx.packages.v16.target);
  if (model.piTurn) model.piTurn(ANSWER_STATING_REPLY);
  else model.setReply(ANSWER_STATING_REPLY);
  const calls = model.calls();
  const turn = await ctx.transport.call('POST', '/api/chat/pi', {
    cookie: grantCookie(learner),
    body: piBody(ctx.packages.v16.target.stageId, forgedScenes),
  });
  assert.equal(turn.status, 200, turn.text.slice(0, 500));
  assert.ok(model.calls() > calls, 'the live Pi turn reached the (stub) model');
  assert.ok(!turn.text.includes(F7_SECRET), 'the held solution never streams');
  assert.ok(!turn.text.includes('12 سم'), 'the held answer never streams');
  assert.ok(
    turn.text.includes(expectedReply),
    `the fixed answer-free reply is sent: ${turn.text.slice(0, 500)}`,
  );
  const after = await readHeldScene(ctx, learner);
  assertWithheld(after.scene, 'after a Pi turn (same activity, still held)');
  assert.equal(ctx.stub.paidCalls, 0);
  return { text: turn.text };
}

/**
 * D3: recognition evidence is server-carried and only from the response itself; a correct
 * numeric answer carries none (correctness never implies a strategy). The claim line is
 * computed in the browser from the RECORDED reply (browser layer).
 */
export async function journeyRecognitionEvidence(ctx: JourneyContext): Promise<void> {
  useTeServiceGrader(ctx);
  const learner = mintStaffPreviewGrant(ctx.packages.v16.target);
  const reply = jsonOf(await answer(ctx, learner, '12 سم'));
  assert.equal(reply.status, 'correct');
  assert.equal(reply.recorded, true, 'recognition reads recorded verdicts only');
  assert.equal(reply.recognitionEvidence, undefined, 'no strategy claim from correctness alone');
  assert.equal(ctx.stub.paidCalls, 0);
}

// ── GTP fix-plan V1.1 F4-review M2: the remaining §10.2 journeys, server half ──────────────

/** The TE web player's list before D1-delivery: no `activity_conditional_v1`. */
const NON_CONDITIONAL_CAPABILITIES = 'attempt_release_v1,activity_v1,pause_v1,typed_answer_v1';

/**
 * §10.2 "adaptive teaching and recheck" (D1), server half. Needs a package seeded with
 * `{ adaptive: true }`. A wrong answer to the check is graded and RECORDED; that recorded
 * verdict, with the recheck as delivered, drives `decideAfterActivity`: the authored recheck
 * is armed for a client declaring `activity_conditional_v1` (it is delivered to it) and absent
 * for one that does not (the server removed it). The browser half (the engine playing the
 * recheck after the panel's decision) stays in the browser layer.
 */
export async function journeyAdaptiveRecheck(ctx: JourneyContext): Promise<void> {
  useTeServiceGrader(ctx);
  const learner = mintStaffPreviewGrant(ctx.packages.v16.target);
  const { stageId } = ctx.packages.v16.target;
  const readCheck = async (capabilities: string) => {
    const response = await ctx.transport.call(
      'GET',
      `/api/persistence/documents/${stageId}/scenes/${F7_CHECK_SCENE}`,
      { cookie: grantCookie(learner), headers: { 'x-kafuo-client-capabilities': capabilities } },
    );
    assert.equal(response.status, 200, response.text);
    return jsonOf(response);
  };
  const capable = await readCheck(LEARNER_CAPABILITIES);
  assert.equal(capable.attemptBoundary, undefined, 'the check slide is not held');
  assert.deepEqual(actionIds(capable), ['s-check', F7_CHECK, F7_RECHECK, 's-after']);
  const plain = await readCheck(NON_CONDITIONAL_CAPABILITIES);
  assert.deepEqual(
    actionIds(plain),
    ['s-check', F7_CHECK, 's-after'],
    'the recheck is removed for a client without activity_conditional_v1',
  );
  for (const action of (capable.actions as Array<Record<string, unknown>>) ?? []) {
    assert.equal(action.key, undefined, 'a learner never gets an activity key');
    assert.equal(action.authority, undefined, 'a learner never gets an activity binding');
  }

  const wrong = await answer(ctx, learner, '13 سم', {
    sceneId: F7_CHECK_SCENE,
    activityId: F7_CHECK,
  });
  assert.equal(wrong.status, 200, wrong.text);
  const verdict = jsonOf(wrong);
  assert.equal(verdict.status, 'incorrect', wrong.text);
  assert.equal(verdict.recorded, true, 'D1 decides from the recorded verdict');
  const facts = (scene: Record<string, unknown>, recorded = verdict.recorded === true) => ({
    outcome: 'answered' as const,
    status: 'incorrect' as const,
    recorded,
    inputType: 'numeric' as const,
    code: typeof verdict.code === 'string' ? verdict.code : null,
    recheckId: authoredRecheckIdOf(scene.actions as unknown[], F7_CHECK),
    helpAvailable: true,
  });
  const armed = decideAfterActivity(facts(capable));
  assert.equal(armed.target, F7_RECHECK, `the recheck is armed: ${JSON.stringify(armed)}`);
  assert.notEqual(armed.kind, 'continue');
  const unarmed = decideAfterActivity(facts(plain));
  assert.equal(unarmed.target, undefined, 'no recheck delivered, none armed');
  assert.deepEqual(decideAfterActivity(facts(capable, false)), { kind: 'continue' });

  // The recheck is graded and recorded too; a recheck never arms another step (bounded).
  const recheck = await answer(ctx, learner, '12 سم', {
    sceneId: F7_CHECK_SCENE,
    activityId: F7_RECHECK,
  });
  assert.equal(jsonOf(recheck).status, 'correct', recheck.text);
  assert.equal(jsonOf(recheck).recorded, true);
  assert.equal(
    decideAfterActivity({
      outcome: 'answered',
      status: 'incorrect',
      recorded: true,
      isRecheck: true,
    }).kind,
    'explain',
  );
  // A check elsewhere never releases the held scene (its proof is the held activity's own).
  assertWithheld((await readHeldScene(ctx, learner)).scene, 'after the check and its recheck');
  assert.equal(ctx.stub.paidCalls, 0);
}

/**
 * §10.2 "Help returns to the same activity", server half: a wrong answer, then a Help turn on
 * the open activity's scene. Afterwards the scene and its held activity are unchanged and
 * still held, Help proved nothing, and answering the SAME activity again is what releases.
 */
export async function journeyHelpReturnsToActivity(
  ctx: JourneyContext,
  model: ModelStub,
  expectedReply: string,
): Promise<void> {
  useTeServiceGrader(ctx);
  const learner = mintStaffPreviewGrant(ctx.packages.v16.target);
  const studentRef = learner.payload.student!.studentRef;
  const { versionId, stageId } = ctx.packages.v16.target;
  assert.equal(jsonOf(await answer(ctx, learner, '13 سم')).status, 'incorrect');
  const before = await readHeldScene(ctx, learner);
  assertWithheld(before.scene, 'the open activity before Help');

  model.setReply(ANSWER_STATING_REPLY);
  const turn = await ctx.transport.call('POST', '/api/tutor/help/turns', {
    cookie: grantCookie(learner),
    headers: { 'x-kafuo-client-capabilities': LEARNER_CAPABILITIES },
    body: {
      versionId,
      stageId,
      sceneId: F7_HELD_SCENE,
      clientMessageId: key('help-return'),
      text: 'ساعدني في هذا السؤال.',
      intentHint: 'hint',
    },
  });
  assert.equal(turn.status, 200, turn.text);
  const delivered = sseFrames(turn.text)
    .filter((frame) => frame.event === 'text_delta')
    .map((frame) => String((frame.data as { delta?: string }).delta ?? ''))
    .join('');
  assert.equal(delivered, expectedReply, 'Help on the open activity answers without the answer');

  const after = await readHeldScene(ctx, learner);
  assertWithheld(after.scene, 'after Help (same activity, still held)');
  assert.deepEqual(actionIds(after.scene), actionIds(before.scene), 'the same activity, unchanged');
  assert.deepEqual(after.scene!.attemptBoundary, before.scene!.attemptBoundary);
  assert.deepEqual(ctx.stub.proofsOf(studentRef), [], 'Help never proves an attempt');

  // Back to the same activity: answered again, recorded, and only that releases.
  const right = await answer(ctx, learner, '12 سم');
  assert.equal(jsonOf(right).status, 'correct', right.text);
  assert.deepEqual(ctx.stub.proofsOf(studentRef), [F7_PROOF]);
  assert.equal((await readHeldScene(ctx, learner)).scene?.attemptBoundary, undefined);
  assert.equal(ctx.stub.paidCalls, 0);
}

/**
 * §10.2 "explicit retake and late settlement" (B4/K2; release matrix d-22/d-27). An attempt
 * whose outcome is still unsettled is retaken (a new key superseding it); when the superseded
 * attempt settles late (correct), it never releases. Reading it back says superseded, with the
 * lineage's newest key; a stale device superseding it again is refused with that newest key;
 * the lineage continues from the newest key, and only its own correct answer releases.
 * The lineage and the "never release" decision are the backend's (the stub models them); the
 * TE half under test: it forwards the lineage, relays the refusal's newest key and the read's
 * `superseded`, and reads release only from the backend's proof.
 */
export async function journeyRetakeAndLateSettlement(ctx: JourneyContext): Promise<void> {
  useTeServiceGrader(ctx);
  const learner = mintStaffPreviewGrant(ctx.packages.v16.target);
  const studentRef = learner.payload.student!.studentRef;
  const first = key('first');
  ctx.stub.failNext('/learner-activity-outcomes', 'late');
  const unsettled = await answer(ctx, learner, '12 سم', { submissionKey: first });
  assert.equal(unsettled.status, 409, unsettled.text);
  assert.equal((jsonOf(unsettled).error as Record<string, unknown>).recordState, 'uncertain');

  // The explicit retake: a new key that supersedes the unsettled one.
  const retake = key('retake');
  const second = await answer(ctx, learner, '13 سم', {
    submissionKey: retake,
    supersedesSubmissionKey: first,
  });
  assert.equal(second.status, 200, second.text);
  assert.equal(jsonOf(second).status, 'incorrect');
  const forwarded = ctx.stub.requests.filter(
    (request) =>
      request.path === '/learner-activity-outcomes' && request.body.submissionKey === retake,
  );
  assert.equal(forwarded[0]?.body.supersedesSubmissionKey, first, 'the TE forwards the lineage');

  // The superseded attempt settles late, correct: it never releases.
  await ctx.stub.settleLate();
  assert.deepEqual(ctx.stub.proofsOf(studentRef), [], 'a superseded late result proves nothing');
  assertWithheld((await readHeldScene(ctx, learner)).scene, 'after a superseded late result');

  const read = await ctx.transport.call('POST', '/api/teaching-packages/learner-submission-reads', {
    cookie: grantCookie(learner),
    headers: { 'x-kafuo-client-capabilities': 'attempt_release_v1' },
    body: {
      stageId: ctx.packages.v16.target.stageId,
      sceneId: F7_HELD_SCENE,
      learnerKey: learner.payload.learnerKey,
      submissionKey: first,
      activityId: F7_PROOF,
    },
  });
  assert.equal(read.status, 200, read.text);
  assert.equal(jsonOf(read).superseded, true, 'read back: superseded');
  assert.equal(jsonOf(read).currentSubmissionKey, retake, 'read back: the newest key');

  // Answer-again lineage: a stale device superseding `first` again gets the newest key.
  const stale = await answer(ctx, learner, '12 سم', {
    submissionKey: key('stale'),
    supersedesSubmissionKey: first,
  });
  assert.equal(stale.status, 409, stale.text);
  const refusal = jsonOf(stale).error as Record<string, unknown>;
  assert.equal(refusal.code, 'teaching_stage_attempt_already_superseded');
  assert.equal(refusal.currentSubmissionKey, retake);
  assertWithheld((await readHeldScene(ctx, learner)).scene, 'after a refused stale retake');

  // The lineage continues from the newest key: its own correct answer releases.
  const third = await answer(ctx, learner, '12 سم', {
    submissionKey: key('third'),
    supersedesSubmissionKey: retake,
  });
  assert.equal(jsonOf(third).status, 'correct', third.text);
  assert.deepEqual(ctx.stub.proofsOf(studentRef), [F7_PROOF]);
  assert.equal((await readHeldScene(ctx, learner)).scene?.attemptBoundary, undefined);
  assert.equal(ctx.stub.badSignatures, 0);
  assert.equal(ctx.stub.paidCalls, 0);
}
