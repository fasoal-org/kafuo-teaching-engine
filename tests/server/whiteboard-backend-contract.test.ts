/**
 * The learner checkpoint/advance contract with the real Backend (review finding B1).
 *
 * `responses.json` holds the exact bytes the Backend's own router returned; its `source` names
 * the revision, the files and the command. The Backend was given `engine-outline.json` and
 * `requests.json`, which this file proves are still what the Engine produces. So a change on
 * this side that breaks the contract fails here; a change on the Backend needs a new capture.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type { Action, SpeechAction } from '@openmaic/dsl';
import { beforeEach, describe, expect, it } from 'vitest';

import { sha256Hex } from '@/lib/server/speech/delivery-instructions';
import { projectOutlineScenes } from '@/lib/server/teaching-package/approved-outline';
import {
  PUBLISHED_AUDIENCE,
  type VerifiedEditorGrant,
} from '@/lib/server/teaching-package/editor-grant';
import {
  deriveNativeEpisodeProgressMetadata,
  verifyNativeSentenceCursor,
} from '@/lib/server/teaching-package/whiteboard-episode/progress-metadata';
import {
  KafuoIntegrationClient,
  KafuoIntegrationError,
  learnerCheckpointOf,
  type LearnerAccessCheckRequest,
  type LearnerCheckpoint,
  type LearnerNativeAdvanceRequest,
  type LearnerNativeSentenceCheckpoint,
} from '@/lib/server/tutor/kafuo-integration-client';
import {
  readLearnerNativeSentenceCheckpoint,
  readLearnerNativeStepCheckpoint,
} from '@/lib/server/tutor/learner-access';
import type { AppScene } from '@/lib/types/stage';
import { makeSlideScene } from '@/tests/agent-runtime/_stage-fixtures';

const FIXTURES = resolve(__dirname, '../fixtures/whiteboard-backend-contract');
const BASE = 'https://kafuo.test/api/v2/integrations/teaching-engine';
/** Test values shared with the capture; neither exists outside it. */
const SECRET = 'fixture-contract-secret';
const NOW_MS = 1_800_000_000_123;
const LEARNER_REF = 'kaAnsrPneKnqcJ-ALfERbuGjozA_c_vD';
const STAGE = 'stage-contract';
const VERSION = 'tpv-contract';
const REVISION = 8;

// --- the lesson: a learner pause after step 1, a timed pause after step 2 ----------------------

function speech(id: string, sentences: { id: string; text: string }[]): SpeechAction {
  const text = sentences.map((sentence) => sentence.text).join(' ');
  const durationMs = 400 * sentences.length;
  const digest = sha256Hex(text);
  return {
    id,
    type: 'speech',
    text,
    audioId: `audio-${id}`,
    audioProvenance: {
      fingerprint: 'fixture',
      policyVersion: null,
      originalDigest: digest,
      providerId: 'local',
      modelId: 'recorded',
      voice: 'local',
      speed: 1,
      preparedDigest: digest,
      segments: sentences.length,
      originalChars: text.length,
      preparedChars: text.length,
      responseFormat: 'wav',
      warningCount: 0,
      generatedAt: '2026-12-09T00:00:00.000Z',
      reason: 'initial',
      measuredDurationMs: durationMs,
      episodeSegmentMap: {
        durationMs,
        segments: sentences.map(({ id: sentenceId }, index) => ({
          startMs: 400 * index,
          endMs: 400 * (index + 1),
          sentenceIds: [sentenceId],
        })),
      },
    },
  };
}

const STEPS = [
  [
    { id: 'sentence-1', text: 'The board shows the expression.' },
    { id: 'sentence-2', text: 'It has two terms.' },
  ],
  [{ id: 'sentence-3', text: 'We join the terms.' }],
  [{ id: 'sentence-4', text: 'The result is on the board.' }],
];
const ACTIONS: Action[] = [
  speech('say-1', STEPS[0]!),
  { type: 'pause', id: 'pause-learner', purpose: 'thinking', resume: 'learner' },
  speech('say-2', STEPS[1]!),
  {
    type: 'pause',
    id: 'pause-timed',
    purpose: 'observation',
    resume: 'auto',
    durationMs: 1000,
  },
  speech('say-3', STEPS[2]!),
];

function board(title = 'Contract board'): Extract<AppScene, { type: 'whiteboard-episode' }> {
  return {
    id: 'scene-board',
    stageId: STAGE,
    order: 2,
    title: 'Board',
    outlineId: 'episode-contract',
    type: 'whiteboard-episode',
    content: {
      type: 'whiteboard-episode',
      formatVersion: 1,
      program: {
        episodeId: 'episode-contract',
        title,
        lang: 'en',
        steps: STEPS.map((sentences, index) => ({
          id: `step-${index + 1}`,
          title: `Step ${index + 1}`,
          say: sentences.map(({ text }) => text).join(' '),
          sentences,
          ops: [{ op: 'write', id: `ink-${index + 1}`, x: 10, y: 20 + 40 * index, text: 'x' }],
        })),
      },
    },
    actions: ACTIONS,
  };
}

const metadataOf = (scene: AppScene, revision = REVISION) =>
  deriveNativeEpisodeProgressMetadata(scene, {
    stageId: STAGE,
    stageRevision: revision,
    submittedStageRevision: revision,
    sentenceContinuation: true,
  })!;

/** The outline body the Backend reads; without the revision pin it carries no proof. */
function engineOutline(pinned: boolean) {
  const scenes = [
    makeSlideScene('scene-intro', STAGE, 1, 'Intro'),
    board(),
    makeSlideScene('scene-after', STAGE, 3, 'After'),
  ];
  return {
    versionId: VERSION,
    stageId: STAGE,
    teachingModel: { key: 'g5', version: 'g5.v16' },
    objectiveRefs: ['5'],
    flowStages: [],
    scenes: projectOutlineScenes(
      scenes,
      pinned
        ? { stageId: STAGE, stageRevision: REVISION, submittedStageRevision: REVISION }
        : undefined,
    ),
  };
}

// --- the calls the Engine makes ----------------------------------------------------------------

const ITEM = {
  tenantId: '1',
  studentRef: 'student-contract',
  learningItemId: '18',
  learningItemType: 'lesson',
  versionId: VERSION,
};
const read = (kind: LearnerCheckpoint['kind']): LearnerAccessCheckRequest => ({
  ...ITEM,
  checkpoint: { kind, stageId: STAGE, learnerRef: LEARNER_REF },
});
const move = (
  expectedVersion: number,
  idempotencyKey: string,
  activeHoldActionId: string | null,
  extra: Partial<LearnerNativeAdvanceRequest> = {},
): LearnerNativeAdvanceRequest => ({
  tenantId: ITEM.tenantId,
  learningItemId: ITEM.learningItemId,
  versionId: VERSION,
  studentRef: ITEM.studentRef,
  sceneId: 'scene-board',
  stageId: STAGE,
  learnerRef: LEARNER_REF,
  expectedVersion,
  idempotencyKey,
  activeHoldActionId,
  ...extra,
});

const READS = {
  'read-access-only': { ...ITEM },
  'read-scene': read('scene-v1'),
  'read-step': read('native-step-v1'),
  'read-sentence': read('native-step-v2'),
  'read-other-session': {
    ...ITEM,
    checkpoint: { kind: 'native-step-v2', stageId: STAGE, learnerRef: 'z'.repeat(32) },
  },
} satisfies Record<string, LearnerAccessCheckRequest>;
const ADVANCES = {
  advance: move(7, 'key-1', null),
  'advance-stale': move(7, 'key-stale', null),
  'advance-without-hold': move(8, 'key-no-hold', null),
  'advance-other-session': move(8, 'key-other', 'pause-learner', { learnerRef: 'z'.repeat(32) }),
  'advance-past-hold': move(8, 'key-2', 'pause-learner'),
  'pause-arrive': move(9, 'key-3', 'pause-timed', { autoPause: 'arrive' }),
  'pause-resume': move(9, 'key-4', 'pause-timed', { autoPause: 'resume' }),
  'pause-resume-due': move(9, 'key-5', 'pause-timed', { autoPause: 'resume' }),
} satisfies Record<string, LearnerNativeAdvanceRequest>;
type ReadName = keyof typeof READS;
type AdvanceName = keyof typeof ADVANCES;

interface Sent {
  path: string;
  timestamp: string;
  signature: string;
  body: string;
}

function clientFor(answer: () => Response, sent: Sent[] = []) {
  return new KafuoIntegrationClient({
    baseUrl: BASE,
    secret: SECRET,
    now: () => NOW_MS,
    fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      sent.push({
        path: String(url).slice(BASE.length),
        timestamp: headers['X-Teaching-Engine-Timestamp']!,
        signature: headers['X-Teaching-Engine-Signature']!,
        body: String(init?.body),
      });
      return answer();
    }) as typeof fetch,
  });
}

async function outgoing(): Promise<Record<string, Sent>> {
  const all: Record<string, Sent> = {};
  for (const name of [...Object.keys(READS), ...Object.keys(ADVANCES)]) {
    const sent: Sent[] = [];
    const client = clientFor(() => new Response(null, { status: 503 }), sent);
    await (
      name in READS
        ? client.checkLearnerAccess(READS[name as ReadName])
        : client.advanceLearnerNativeEpisode(ADVANCES[name as AdvanceName])
    ).catch(() => undefined);
    all[name] = sent[0]!;
  }
  return all;
}

// --- the captured answers ----------------------------------------------------------------------

interface Captured {
  request: string;
  status: number;
  body: string;
}
const fixture = (name: string) => JSON.parse(readFileSync(resolve(FIXTURES, name), 'utf8'));
const captured = (): Record<string, Captured> => fixture('responses.json').responses;

const answered = ({ status, body }: Captured) =>
  clientFor(() => new Response(body, { status, headers: { 'content-type': 'application/json' } }));

function readAnswer(name: string) {
  const answer = captured()[name]!;
  return answered(answer).checkLearnerAccess(READS[answer.request as ReadName]);
}
function advanceAnswer(name: string) {
  const answer = captured()[name]!;
  return answered(answer).advanceLearnerNativeEpisode(ADVANCES[answer.request as AdvanceName]);
}

/** The captured bytes with one proof field changed or, for `undefined`, removed. */
function altered(name: string, field: string, value: unknown): Captured {
  const answer = captured()[name]!;
  const body = JSON.parse(answer.body);
  expect(body.checkpoint.nativeEpisode).toHaveProperty(field);
  body.checkpoint.nativeEpisode[field] = value;
  return { ...answer, body: JSON.stringify(body) };
}

const GRANT: VerifiedEditorGrant = {
  tenantId: ITEM.tenantId,
  versionId: VERSION,
  stageId: STAGE,
  capability: 'read',
  learnerKey: 'learner-key',
  exp: NOW_MS + 60_000,
  purpose: 'learner',
  audience: PUBLISHED_AUDIENCE,
  teachingModelVersion: 'g5.v16',
  learnerRef: LEARNER_REF,
  student: { studentRef: ITEM.studentRef } as VerifiedEditorGrant['student'],
};
/** What the document and media routes call before they compare the proof with the saved board. */
const routeRead = (answer: Captured) =>
  readLearnerNativeSentenceCheckpoint(GRANT, ITEM, {
    client: answered(answer),
    configured: true,
  });

const AT_SENTENCE_2 = {
  kind: 'native-step-v2',
  versionId: VERSION,
  stageId: STAGE,
  currentSceneId: 'scene-board',
  previousSceneIds: ['scene-intro'],
  nativeEpisode: {
    episodeId: 'episode-contract',
    stageRevision: REVISION,
    programDigest: metadataOf(board()).programDigest,
    lastVisibleStepId: 'step-1',
    lastVisibleSentenceId: 'sentence-2',
    activeHoldActionId: 'pause-learner',
    cursorVersion: 8,
    activePauseResume: 'learner',
  },
} satisfies LearnerNativeSentenceCheckpoint;

/** The refusals below mean something only while the same grant and board admit the real answer. */
async function expectRealAnswerAdmitted() {
  const proof = await routeRead(captured()['sentence-after-advance']!);
  expect(proof).toEqual(AT_SENTENCE_2);
  expect(verifyNativeSentenceCursor(metadataOf(board()), proof!.nativeEpisode)).toEqual({
    lastVisibleSentenceId: 'sentence-2',
    activeHoldActionId: 'pause-learner',
  });
}

const asJson = (value: unknown) => JSON.parse(JSON.stringify(value));

describe('what the Engine sends is what the Backend was given', () => {
  it('keeps the outline and the exact bytes of every signed request', async () => {
    const outlines = { withProof: engineOutline(true), withoutProof: engineOutline(false) };
    expect(outlines.withProof.scenes[1]!.nativeEpisode?.sentenceHolds).toHaveLength(2);
    expect(outlines.withoutProof.scenes[1]).not.toHaveProperty('nativeEpisode');
    expect(asJson(outlines)).toStrictEqual(fixture('engine-outline.json'));
    // Each signed body is one string in the file, so this compares its exact bytes.
    expect(asJson(await outgoing())).toStrictEqual(fixture('requests.json'));
  });
});

describe('the client accepts what the Backend returns', () => {
  it('reads the position before the first step', async () => {
    const result = await readAnswer('sentence-before-start');
    expect(result).toMatchObject({
      allowed: true,
      checkpoint: {
        nativeEpisode: {
          stageRevision: REVISION,
          programDigest: metadataOf(board()).programDigest,
          lastVisibleStepId: null,
          lastVisibleSentenceId: null,
          activeHoldActionId: null,
          cursorVersion: 7,
        },
      },
    });
  });

  it('accepts an advance, and the same position for its retry and the next read', async () => {
    expect(await advanceAnswer('advance')).toEqual(AT_SENTENCE_2);
    expect(captured()['advance-retry']).toEqual(captured().advance);
    expect(await advanceAnswer('advance-retry')).toEqual(AT_SENTENCE_2);
    expect(await readAnswer('sentence-after-advance')).toEqual({
      allowed: true,
      checkpoint: AT_SENTENCE_2,
    });
  });

  it('accepts the step proof, the scene proof and a reply without a checkpoint', async () => {
    const { lastVisibleStepId, episodeId, stageRevision, programDigest } =
      AT_SENTENCE_2.nativeEpisode;
    expect(await readAnswer('step-after-advance')).toEqual({
      allowed: true,
      checkpoint: {
        ...AT_SENTENCE_2,
        kind: 'native-step-v1',
        nativeEpisode: { episodeId, stageRevision, programDigest, lastVisibleStepId },
      },
    });
    expect(await readAnswer('scene-after-advance')).toMatchObject({
      allowed: true,
      checkpoint: { kind: 'scene-v1', currentSceneId: 'scene-board' },
    });
    expect(await readAnswer('access-only')).toEqual({ allowed: true });
  });

  it('accepts passing the learner pause and the timed pause at its own version', async () => {
    expect((await advanceAnswer('advance-past-hold')).nativeEpisode).toMatchObject({
      lastVisibleStepId: 'step-2',
      lastVisibleSentenceId: 'sentence-3',
      activeHoldActionId: 'pause-timed',
      cursorVersion: 9,
      autoPauseRemainingMs: null,
    });
    expect((await advanceAnswer('pause-arrive')).nativeEpisode).toMatchObject({
      cursorVersion: 9,
      autoPauseRemainingMs: 1000,
    });
    expect((await advanceAnswer('pause-resume-early')).nativeEpisode).toMatchObject({
      cursorVersion: 9,
      autoPauseRemainingMs: 400,
    });
    expect((await advanceAnswer('pause-resume-due')).nativeEpisode).toMatchObject({
      lastVisibleSentenceId: 'sentence-4',
      activeHoldActionId: null,
      cursorVersion: 10,
    });
  });

  it(
    'matches the saved board: the document and media check admits the real position',
    expectRealAnswerAdmitted,
  );
});

describe('a refusal from the Backend stays a refusal', () => {
  beforeEach(expectRealAnswerAdmitted);

  it.each([
    ['advance-stale', 'teaching_session_stale_version'],
    ['advance-without-hold', 'teaching_transition_not_allowed'],
    ['advance-other-session', 'teaching_transition_not_allowed'],
    ['no-proof-advance', 'teaching_transition_not_allowed'],
  ])('%s', async (name, code) => {
    const error = await advanceAnswer(name).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(KafuoIntegrationError);
    expect(error).toMatchObject({ status: 409, code });
  });

  it.each(['other-session', 'no-proof-sentence', 'no-proof-step'])(
    '%s has no position',
    async (name) => {
      expect(await readAnswer(name)).toEqual({ allowed: false, reason: 'academic_unavailable' });
      expect(await routeRead(captured()[name]!)).toBeNull();
    },
  );
});

describe('a missing or different proof is refused', () => {
  beforeEach(expectRealAnswerAdmitted);

  it('reads no native position from an allowed answer that carries none', async () => {
    for (const name of ['access-only', 'scene-after-advance', 'no-proof-scene']) {
      const answer = captured()[name]!;
      expect(JSON.parse(answer.body).allowed).toBe(true);
      expect(await routeRead(answer)).toBeNull();
      expect(
        await readLearnerNativeStepCheckpoint(GRANT, ITEM, {
          client: answered(answer),
          configured: true,
        }),
      ).toBeNull();
      await expect(
        answered(answer).advanceLearnerNativeEpisode(ADVANCES.advance),
      ).rejects.toBeInstanceOf(KafuoIntegrationError);
    }
  });

  it.each(['stageRevision', 'programDigest', 'lastVisibleStepId'])(
    'refuses the advance and the read when %s is missing',
    async (field) => {
      await expect(
        answered(altered('advance', field, undefined)).advanceLearnerNativeEpisode(
          ADVANCES.advance,
        ),
      ).rejects.toBeInstanceOf(KafuoIntegrationError);
      expect(await routeRead(altered('sentence-after-advance', field, undefined))).toBeNull();
    },
  );

  // The client cannot know the saved board, so a well-formed but different value is refused by
  // the check the document and media routes make against that board.
  it.each([
    ['stage revision', 'stageRevision', REVISION + 1],
    ['program digest', 'programDigest', 'f'.repeat(64)],
    ['last visible step (another step)', 'lastVisibleStepId', 'step-2'],
    ['last visible step (unknown)', 'lastVisibleStepId', 'step-9'],
  ])('refuses a wrong %s', async (_label, field, value) => {
    const proof = await routeRead(altered('sentence-after-advance', field, value));
    expect(proof!.nativeEpisode).toEqual({ ...AT_SENTENCE_2.nativeEpisode, [field]: value });
    expect(verifyNativeSentenceCursor(metadataOf(board()), proof!.nativeEpisode)).toBeNull();
  });

  // An advance answer is not compared with the saved board. It carries no lesson content; the
  // document read that follows it does, and that read is refused.
  it.each([
    ['stage revision', 'stageRevision', REVISION + 1],
    ['program digest', 'programDigest', 'f'.repeat(64)],
    ['last visible step', 'lastVisibleStepId', 'step-2'],
  ])('leaves a wrong %s in an advance answer to the next read', async (_label, field, value) => {
    const moved = await answered(altered('advance', field, value)).advanceLearnerNativeEpisode(
      ADVANCES.advance,
    );
    expect(moved.nativeEpisode).toEqual({ ...AT_SENTENCE_2.nativeEpisode, [field]: value });
    expect(verifyNativeSentenceCursor(metadataOf(board()), moved.nativeEpisode)).toBeNull();
  });

  it('refuses a last visible step of none beside a visible sentence', async () => {
    const answer = altered('sentence-after-advance', 'lastVisibleStepId', null);
    expect(await routeRead(answer)).toBeNull();
  });

  it('refuses the unchanged real answer once the saved board is another revision or program', async () => {
    const { nativeEpisode } = (await routeRead(captured()['sentence-after-advance']!))!;
    expect(verifyNativeSentenceCursor(metadataOf(board(), REVISION + 1), nativeEpisode)).toBeNull();
    expect(verifyNativeSentenceCursor(metadataOf(board('Edited')), nativeEpisode)).toBeNull();
  });

  it('refuses the real answer for another stage, version or scene', async () => {
    const { checkpoint } = JSON.parse(captured().advance!.body);
    expect(learnerCheckpointOf(checkpoint, STAGE, VERSION, 'native-step-v2')).toEqual(
      AT_SENTENCE_2,
    );
    expect(learnerCheckpointOf(checkpoint, 'other', VERSION, 'native-step-v2')).toBeNull();
    expect(learnerCheckpointOf(checkpoint, STAGE, 'other', 'native-step-v2')).toBeNull();
    await expect(
      answered(captured().advance!).advanceLearnerNativeEpisode({
        ...ADVANCES.advance,
        sceneId: 'scene-after',
      }),
    ).rejects.toBeInstanceOf(KafuoIntegrationError);
  });
});
