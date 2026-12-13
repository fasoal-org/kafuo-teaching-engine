/**
 * GTP DG5 T4 (R-286, D-6, D-7): the held-answer reply guard. A reply about a held scene
 * stating its guide answer (a number, a text, an announced choice, a stated truth value) is
 * caught; a given already in the book text, a question, and an unheld scene are not. Help
 * sets the guard only for a held anchor; Pi buffers a guarded request's replies and emits
 * them unchanged when clean; a legacy Pi request gets no guard and makes no read.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const piMocks = vi.hoisted(() => ({ grants: [] as unknown[], resolveHelpAnchor: vi.fn() }));
vi.mock('@/lib/server/teaching-package/editor-grant', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/teaching-package/editor-grant')>()),
  readEditorGrants: () => piMocks.grants,
}));
vi.mock('@/lib/server/tutor/help-service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/tutor/help-service')>()),
  resolveHelpAnchor: piMocks.resolveHelpAnchor,
}));

import { bufferHeldAnswerReplies } from '@/lib/chat/pi/held-answer-buffer';
import {
  guideAnswersByUnit,
  heldAnswersOfScene,
} from '@/lib/server/teaching-package/learner-attempt-hold';
import { prepareHelpTurn } from '@/lib/server/tutor/help-service';
import {
  HELD_ANSWER_REPLY_AR,
  HELD_ANSWER_REPLY_EN,
  heldAnswerReply,
  heldAnswerReplyGuard,
  heldAnswersOf,
  heldAnswerViolation,
  rememberHeldAnswers,
  type HeldAnswer,
} from '@/lib/server/tutor/held-answer-guard';
import { resolvePiReplyGuard } from '@/lib/server/tutor/pi-held-answer';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import type { StatelessEvent } from '@/lib/types/chat';

const NUMBER: HeldAnswer = { answer: { type: 'number', value: 12 }, bookText: '3، 6، 9، ...' };
const TEXT: HeldAnswer = { answer: { type: 'text', value: 'شوال' } };
const CHOICE: HeldAnswer = { answer: { type: 'choice', value: 'ب' } };
const TRUE: HeldAnswer = { answer: { type: 'bool', value: true } };

describe('heldAnswerViolation', () => {
  it('a stated number is caught; a given in the book text and a nearby number are not', () => {
    expect(heldAnswerViolation('الحد التالي هو 12.', [NUMBER])).toBe(true);
    expect(heldAnswerViolation('الحد التالي هو اثنا عشر.', [NUMBER])).toBe(true);
    expect(heldAnswerViolation('لاحظ أن الفرق بين 3 و 6 ثابت.', [NUMBER])).toBe(false);
    expect(
      heldAnswerViolation('الحد التالي هو 9.', [
        { answer: { type: 'number', value: 9 }, bookText: '3، 6، 9' },
      ]),
    ).toBe(false);
  });

  it('a text answer announced is caught; a choice letter announced too; reading options is not', () => {
    expect(heldAnswerViolation('الجواب = شوال', [TEXT])).toBe(true);
    expect(heldAnswerViolation('الإجابة الصحيحة هي ب.', [CHOICE])).toBe(true);
    expect(heldAnswerViolation('الخيارات: أ، ب، ج. أيها تختار؟', [CHOICE])).toBe(false);
  });

  it('D-7: a stated truth value is caught; a question is not', () => {
    expect(heldAnswerViolation('العبارة صحيحة.', [TRUE])).toBe(true);
    expect(heldAnswerViolation('نعم، صحيح.', [TRUE])).toBe(true);
    expect(heldAnswerViolation('هل العبارة صحيحة أم خاطئة؟', [TRUE])).toBe(false);
    expect(heldAnswerViolation('العبارة خاطئة.', [TRUE])).toBe(false);
  });

  it('no answers or an empty reply never violate', () => {
    expect(heldAnswerViolation('الحد التالي هو 12.', [])).toBe(false);
    expect(heldAnswerViolation('  ', [NUMBER])).toBe(false);
  });

  it('the guard fails closed on an error; the fixed replies per language', () => {
    const broken = [
      {
        get answer(): never {
          throw new Error('boom');
        },
      },
    ] as unknown as HeldAnswer[];
    expect(heldAnswerReplyGuard(broken)('أي رد')).toBe(true);
    expect(heldAnswerReply('ar')).toBe(HELD_ANSWER_REPLY_AR);
    expect(heldAnswerReply('en')).toBe(HELD_ANSWER_REPLY_EN);
    // The fixed replies state no answer of their own.
    expect(heldAnswerViolation(HELD_ANSWER_REPLY_AR, [NUMBER, TEXT, CHOICE, TRUE])).toBe(false);
  });
});

describe('held answers of a scene (server-side only)', () => {
  it('reads approved and settled guide answers per unit, truth values included', () => {
    const answers = guideAnswersByUnit({
      items: [
        { contentUnitId: 'u1', status: 'approved', answer: { type: 'number', value: 12 } },
        { contentUnitId: 'u1', status: 'settled', answer: { type: 'bool', value: false } },
        { contentUnitId: 'u2', status: 'reference' },
        { contentUnitId: 'u3', status: 'rejected', answer: { type: 'text', value: 'x' } },
      ],
    });
    expect(answers).toEqual({
      u1: [
        { type: 'number', value: 12 },
        { type: 'bool', value: false },
      ],
    });
    expect(
      heldAnswersOfScene(
        { sourceContentUnitIds: ['u1', 'u9'] },
        { guideAnswers: answers, unitTexts: new Map([['u1', 'نص']]) },
      ),
    ).toEqual([
      { answer: { type: 'number', value: 12 }, bookText: 'نص' },
      { answer: { type: 'bool', value: false }, bookText: 'نص' },
    ]);
  });

  it('the anchor registry: only a remembered anchor has answers', () => {
    const anchor = {};
    expect(heldAnswersOf(anchor)).toBeUndefined();
    rememberHeldAnswers(anchor, [NUMBER]);
    expect(heldAnswersOf(anchor)).toEqual([NUMBER]);
    expect(heldAnswersOf(null)).toBeUndefined();
  });
});

describe('prepareHelpTurn sets the reply guard only for a held anchor', () => {
  const prepare = (anchor: object) =>
    prepareHelpTurn({ turnId: 't-1', history: [] } as never, {
      academic: {} as never,
      anchor: {
        ...anchor,
        scene: { id: 'scene-1' },
        sceneTitle: 'تحقق',
        sceneText: '3، 6، 9، ...',
        document: { stage: { name: 'درس' } },
      } as never,
      candidates: [],
      selection: {
        units: [],
        capped: false,
        droppedUnitIds: [],
        totalChars: 0,
        truncated: false,
      } as never,
      scope: { decision: 'scene', overlap: 1, keywordCount: 1 } as never,
      lineage: { status: 'own_attempt', resolvedAttemptId: null },
      stepRef: null,
      intentHint: null,
    });

  it('an unheld anchor (every legacy read): no guard', async () => {
    expect(await prepare({})).not.toHaveProperty('replyGuard');
  });

  it('a held anchor: the guard catches the answer and keeps a hint', async () => {
    const anchor = {
      scene: { id: 'scene-1' },
      sceneTitle: 'تحقق',
      sceneText: '3، 6، 9، ...',
      document: { stage: { name: 'درس' } },
    };
    rememberHeldAnswers(anchor, [NUMBER]);
    const prepared = await prepareHelpTurn({ turnId: 't-1', history: [] } as never, {
      academic: {} as never,
      anchor: anchor as never,
      candidates: [],
      selection: {
        units: [],
        capped: false,
        droppedUnitIds: [],
        totalChars: 0,
        truncated: false,
      } as never,
      scope: { decision: 'scene', overlap: 1, keywordCount: 1 } as never,
      lineage: { status: 'own_attempt', resolvedAttemptId: null },
      stepRef: null,
      intentHint: null,
    });
    expect(prepared.replyGuard?.('الحد التالي 12')).toBe(true);
    expect(prepared.replyGuard?.('كم نضيف كل مرة؟ لاحظ الفرق بين 3 و 6.')).toBe(false);
  });
});

describe('Pi (D-6): buffer-then-check', () => {
  const events = (): StatelessEvent[] => [
    { type: 'agent_start', data: { messageId: 'm1', agentId: 'a', agentName: 'A' } },
    { type: 'text_delta', data: { content: 'الحد التالي ', messageId: 'm1' } },
    {
      type: 'action',
      data: { actionId: 'x', actionName: 'spotlight', params: {}, agentId: 'a', messageId: 'm1' },
    },
    { type: 'text_delta', data: { content: 'هو 12.', messageId: 'm1' } },
    { type: 'agent_end', data: { messageId: 'm1', agentId: 'a' } },
  ];

  it('a clean reply is emitted unchanged, in order', async () => {
    const out: StatelessEvent[] = [];
    const buffer = bufferHeldAnswerReplies(
      async (event) => void out.push(event),
      () => false,
      HELD_ANSWER_REPLY_AR,
    );
    for (const event of events()) await buffer.send(event);
    await buffer.flush();
    expect(out).toEqual(events());
  });

  it('a reply stating the answer: its text becomes the fixed reply, other events kept', async () => {
    const out: StatelessEvent[] = [];
    const guard = heldAnswerReplyGuard([NUMBER]);
    const buffer = bufferHeldAnswerReplies(
      async (event) => void out.push(event),
      guard,
      HELD_ANSWER_REPLY_AR,
    );
    for (const event of events()) await buffer.send(event);
    expect(out.map((event) => event.type)).toEqual([
      'agent_start',
      'text_delta',
      'action',
      'agent_end',
    ]);
    expect(out[1]).toEqual({
      type: 'text_delta',
      data: { content: HELD_ANSWER_REPLY_AR, messageId: 'm1' },
    });
    expect(JSON.stringify(out)).not.toContain('12');
  });

  it('a turn that ends without agent_end is flushed checked', async () => {
    const out: StatelessEvent[] = [];
    const buffer = bufferHeldAnswerReplies(
      async (event) => void out.push(event),
      heldAnswerReplyGuard([NUMBER]),
      HELD_ANSWER_REPLY_AR,
    );
    await buffer.send({ type: 'text_delta', data: { content: 'هو 12' } });
    expect(out).toEqual([]);
    await buffer.flush();
    expect(out).toEqual([{ type: 'text_delta', data: { content: HELD_ANSWER_REPLY_AR } }]);
  });

  it('a legacy request (no capability, nothing new) gets no guard and makes no read', async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://stub');
    vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'svc');
    const resolveDeps = vi.fn();
    const guard = await resolvePiReplyGuard(
      new Headers(),
      {
        stage: { id: 'stage-1' },
        currentSceneId: 'scene-1',
        scenes: [{ id: 'scene-1', actions: [{ id: 's', type: 'speech', text: 'x' }] }],
      },
      resolveDeps,
    );
    expect(guard).toBeNull();
    expect(resolveDeps).not.toHaveBeenCalled();
    // Capable but without a learner grant cookie: no guard, no read either.
    const capable = await resolvePiReplyGuard(
      new Headers({ 'x-kafuo-client-capabilities': 'attempt_release_v1' }),
      { stage: { id: 'stage-1' }, currentSceneId: 'scene-1', scenes: [] },
      resolveDeps,
    );
    expect(capable).toBeNull();
    expect(resolveDeps).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });

  it('a learner grant on a current scene the client holds with the hold marker gets the guard', async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://stub');
    vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'svc');
    piMocks.grants = [
      {
        purpose: 'learner',
        tenantId: '7',
        versionId: 'tpv-1',
        stageId: 'stage-1',
        student: { studentRef: 'ref-1' },
      },
    ];
    const anchor = { sceneText: '3، 6، 9، ...' };
    rememberHeldAnswers(anchor, [NUMBER]);
    piMocks.resolveHelpAnchor.mockReset().mockResolvedValue(anchor);
    const resolveDeps = vi.fn(async () => ({ pool: {} }) as never);
    const guard = await resolvePiReplyGuard(
      new Headers(),
      {
        stage: { id: 'stage-1', language: 'ar' },
        currentSceneId: 'scene-check',
        scenes: [{ id: 'scene-check', actions: [], attemptBoundary: { state: 'held' } }],
      },
      resolveDeps,
    );
    expect(resolveDeps).toHaveBeenCalledTimes(1);
    expect(piMocks.resolveHelpAnchor.mock.calls[0]![2]).toMatchObject({
      versionId: 'tpv-1',
      stageId: 'stage-1',
      sceneId: 'scene-check',
      attemptReleaseCapable: true,
    });
    expect(guard?.language).toBe('ar');
    expect(guard?.check('الحد التالي 12')).toBe(true);
    expect(guard?.check('لاحظ الفرق بين 3 و 6.')).toBe(false);
    // The same request on a scene that comes back not held: no guard.
    piMocks.resolveHelpAnchor.mockResolvedValue({ sceneText: 'x' });
    expect(
      await resolvePiReplyGuard(
        new Headers(),
        {
          stage: { id: 'stage-1' },
          currentSceneId: 'scene-check',
          scenes: [{ id: 'scene-check', actions: [], attemptBoundary: { state: 'held' } }],
        },
        resolveDeps,
      ),
    ).toBeNull();
    piMocks.grants = [];
    vi.unstubAllEnvs();
  });

  // GTP final review fix 5: once a verified learner grant is on an enforcing request, any
  // failure fails closed (the fixed reply guard); only a true not-found leaves it unguarded.
  it('fix 5: a verified learner grant on a held scene fails closed on any error but NOT_FOUND', async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://stub');
    vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'svc');
    piMocks.grants = [
      {
        purpose: 'learner',
        tenantId: '7',
        versionId: 'tpv-1',
        stageId: 'stage-1',
        student: { studentRef: 'ref-1' },
      },
    ];
    const state = {
      stage: { id: 'stage-1', language: 'en' },
      currentSceneId: 'scene-check',
      scenes: [{ id: 'scene-check', actions: [], attemptBoundary: { state: 'held' } }],
    };
    const resolveDeps = vi.fn(async () => ({ pool: {} }) as never);
    // A generic failure of the anchor read (a backend, database or code error).
    piMocks.resolveHelpAnchor.mockReset().mockRejectedValue(new Error('backend down'));
    const generic = await resolvePiReplyGuard(new Headers(), state, resolveDeps);
    expect(generic?.language).toBe('en');
    expect(generic?.check('any reply at all')).toBe(true);
    // Another refusal of the Help surface fails closed too.
    piMocks.resolveHelpAnchor.mockRejectedValue(
      new TeachingPackageError('INVALID_TRANSITION', 'not approved'),
    );
    expect((await resolvePiReplyGuard(new Headers(), state, resolveDeps))?.check('x')).toBe(true);
    // The runtime deps themselves cannot be built: fail closed.
    const brokenDeps = vi.fn(async () => {
      throw new Error('no pool');
    });
    expect((await resolvePiReplyGuard(new Headers(), state, brokenDeps))?.check('x')).toBe(true);
    // A verified grant fails closed even when its anchor is missing.
    piMocks.resolveHelpAnchor.mockRejectedValue(new TeachingPackageError('NOT_FOUND', 'none'));
    expect((await resolvePiReplyGuard(new Headers(), state, resolveDeps))?.check('x')).toBe(true);
    // The legacy case is untouched: no capability, nothing new, no read, whatever would fail.
    piMocks.resolveHelpAnchor.mockReset().mockRejectedValue(new Error('backend down'));
    const legacyDeps = vi.fn();
    expect(
      await resolvePiReplyGuard(
        new Headers(),
        {
          stage: { id: 'stage-1' },
          currentSceneId: 'scene-1',
          scenes: [{ id: 'scene-1', actions: [{ id: 's', type: 'speech', text: 'x' }] }],
        },
        legacyDeps,
      ),
    ).toBeNull();
    expect(legacyDeps).not.toHaveBeenCalled();
    expect(piMocks.resolveHelpAnchor).not.toHaveBeenCalled();
    piMocks.grants = [];
    vi.unstubAllEnvs();
  });
});
