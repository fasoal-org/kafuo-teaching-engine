import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import enUS from '@/lib/i18n/locales/en-US.json';
import arSA from '@/lib/i18n/locales/ar-SA.json';
import deDE from '@/lib/i18n/locales/de-DE.json';
import esMX from '@/lib/i18n/locales/es-MX.json';
import frFR from '@/lib/i18n/locales/fr-FR.json';
import jaJP from '@/lib/i18n/locales/ja-JP.json';
import koKR from '@/lib/i18n/locales/ko-KR.json';
import ptBR from '@/lib/i18n/locales/pt-BR.json';
import ruRU from '@/lib/i18n/locales/ru-RU.json';
import viVN from '@/lib/i18n/locales/vi-VN.json';
import zhCN from '@/lib/i18n/locales/zh-CN.json';
import zhTW from '@/lib/i18n/locales/zh-TW.json';
import { bankAnswersPayload, isBankAnswerComplete, type BankQuestion } from '@/lib/quiz/bank-quiz';
import { clearLearnerAudienceCacheForTests } from '@/lib/server/teaching-package/learner-audience';

/**
 * W6 one question source: `GET|POST /api/stages/:id/bank-quiz`. The grant is
 * the only scope; the body's tenant / student fields are ignored; the browser
 * never sees a key.
 */

const mocks = vi.hoisted(() => ({
  resolveRegenerationGrant: vi.fn(),
  readVersionById: vi.fn(),
  readLiveScene: vi.fn(),
  evaluateLearnerGrantAccess: vi.fn(),
  quizQuestions: vi.fn(),
  quizGrades: vi.fn(),
}));

vi.mock('@/lib/server/teaching-package/regeneration-grant', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/teaching-package/regeneration-grant')>()),
  resolveRegenerationGrant: mocks.resolveRegenerationGrant,
}));
// A-review M1 (harness addition): the pinned version row, read for the learner audience check.
const versionModel = vi.hoisted(() => ({ readVersion: vi.fn() }));
vi.mock('@/lib/persistence/teaching-package', () => ({
  readVersionById: mocks.readVersionById,
  readVersion: versionModel.readVersion,
}));
vi.mock('@/lib/server/teaching-package/scene-regeneration-store', () => ({
  readLiveScene: mocks.readLiveScene,
}));
vi.mock('@/lib/server/tutor/learner-access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/tutor/learner-access')>()),
  evaluateLearnerGrantAccess: mocks.evaluateLearnerGrantAccess,
}));
vi.mock('@/lib/server/tutor/kafuo-integration-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/tutor/kafuo-integration-client')>()),
  getKafuoIntegrationClient: () => ({
    quizQuestions: mocks.quizQuestions,
    quizGrades: mocks.quizGrades,
  }),
}));

const STAGE = 'stage-1';
const params = { params: Promise.resolve({ id: STAGE }) };

function learnerGrant() {
  return {
    tenantId: '7',
    versionId: 'tpv-AAAAAAAAAAAA',
    stageId: STAGE,
    capability: 'read',
    learnerKey: 'lk',
    exp: 0,
    purpose: 'learner',
    student: {
      studentRef: 'ref-abcdefghijklmnop',
      academic: {},
      subject: {},
      entitlements: { help: true },
    },
  };
}

function editorGrant(purpose: 'edit' | 'preview' = 'edit') {
  return { ...learnerGrant(), purpose, learnerKey: undefined, student: undefined };
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.resolveRegenerationGrant.mockResolvedValue({
    ok: true,
    value: { grant: learnerGrant(), pool: {} },
  });
  mocks.readVersionById.mockResolvedValue({ tenantId: '7', learningItem: { id: '306' } });
  mocks.readLiveScene.mockResolvedValue({
    scene: { id: 'scene-check', type: 'quiz', questionSource: 'bank' },
    rev: 1,
  });
  mocks.evaluateLearnerGrantAccess.mockResolvedValue({ kind: 'allowed', scope: null });
  clearLearnerAudienceCacheForTests();
  versionModel.readVersion.mockReset().mockResolvedValue(pinned('g5.v15'));
});

function pinned(teachingModelVersion: string) {
  return {
    id: 'tpv-AAAAAAAAAAAA',
    tenantId: '7',
    status: 'approved',
    teachingModel: { key: 'g5', version: teachingModelVersion },
  };
}

// GTP fix-plan V1.1 A-review M1 (A1a, owner ruling S-1): a bank quiz of a g5.v16 version is
// served to a learner grant only with the signed staff-preview audience; any other learner
// reads it like an absent anchor (404) before any Kafuo call; a version-read fault is a
// retryable 503, never an admission. Pinned versions and authoring grants: unchanged.
describe('A-review M1: bank quiz learner audience (g5.v16 = staff preview only)', () => {
  const get = async () => {
    const { GET } = await import('@/app/api/stages/[id]/bank-quiz/route');
    return GET(
      new NextRequest(`http://te.test/api/stages/${STAGE}/bank-quiz?sceneId=scene-check`),
      params,
    );
  };
  const post = async () => {
    const { POST } = await import('@/app/api/stages/[id]/bank-quiz/route');
    return POST(
      new NextRequest(`http://te.test/api/stages/${STAGE}/bank-quiz`, {
        method: 'POST',
        body: JSON.stringify({ sceneId: 'scene-check', answers: { 'bank:1': 'A' } }),
      }),
      params,
    );
  };

  it('a real learner on g5.v16 is 404 on GET and POST; Kafuo is never called', async () => {
    versionModel.readVersion.mockResolvedValue(pinned('g5.v16'));
    expect((await get()).status).toBe(404);
    expect((await post()).status).toBe(404);
    expect(mocks.quizQuestions).not.toHaveBeenCalled();
    expect(mocks.quizGrades).not.toHaveBeenCalled();
  });

  it('a staff-preview learner on g5.v16 is served', async () => {
    versionModel.readVersion.mockResolvedValue(pinned('g5.v16'));
    mocks.resolveRegenerationGrant.mockResolvedValue({
      ok: true,
      value: { grant: { ...learnerGrant(), audience: 'staff_preview' }, pool: {} },
    });
    mocks.quizQuestions.mockResolvedValue({ status: 'ready', questions: [] });
    expect((await get()).status).toBe(200);
  });

  it('a version-read fault is a retryable 503, never an admission', async () => {
    versionModel.readVersion.mockRejectedValue(new Error('db down'));
    const response = await get();
    expect(response.status).toBe(503);
    expect(mocks.quizQuestions).not.toHaveBeenCalled();
  });

  it('authoring grants and pinned versions are unchanged (no version read for authoring)', async () => {
    versionModel.readVersion.mockResolvedValue(pinned('g5.v16'));
    mocks.resolveRegenerationGrant.mockResolvedValue({
      ok: true,
      value: { grant: editorGrant('preview'), pool: {} },
    });
    mocks.quizQuestions.mockResolvedValue({ status: 'ready', questions: [] });
    expect((await get()).status).toBe(200);
    expect(versionModel.readVersion).not.toHaveBeenCalled();
  });
});

describe('bank quiz route', () => {
  it('GET reads with the grant scope and returns the projection', async () => {
    mocks.quizQuestions.mockResolvedValue({ status: 'pending_approval', questions: [] });
    const { GET } = await import('@/app/api/stages/[id]/bank-quiz/route');
    const response = await GET(
      new NextRequest(`http://te.test/api/stages/${STAGE}/bank-quiz?sceneId=scene-check`),
      params,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    await expect(response.json()).resolves.toEqual({ status: 'pending_approval', questions: [] });
    expect(mocks.quizQuestions).toHaveBeenCalledWith({
      tenantId: '7',
      learningItemId: '306',
      versionId: 'tpv-AAAAAAAAAAAA',
      sceneId: 'scene-check',
      studentRef: 'ref-abcdefghijklmnop',
    });
  });

  it('GET without a sceneId is 400', async () => {
    const { GET } = await import('@/app/api/stages/[id]/bank-quiz/route');
    const response = await GET(
      new NextRequest(`http://te.test/api/stages/${STAGE}/bank-quiz`),
      params,
    );
    expect(response.status).toBe(400);
  });

  it.each(['edit', 'preview'])(
    'GET for a %s grant Kafuo refuses with 404 teaching_stage_scope_mismatch is 200 preview_unapproved',
    async (purpose) => {
      const { KafuoIntegrationError } = await import('@/lib/server/tutor/kafuo-integration-client');
      mocks.resolveRegenerationGrant.mockResolvedValue({
        ok: true,
        value: { grant: editorGrant(purpose as 'edit' | 'preview'), pool: {} },
      });
      // An older version after a regeneration: Kafuo will never serve it questions.
      mocks.quizQuestions.mockRejectedValue(
        new KafuoIntegrationError('scope mismatch', 404, 'teaching_stage_scope_mismatch'),
      );
      const { GET } = await import('@/app/api/stages/[id]/bank-quiz/route');
      const response = await GET(
        new NextRequest(`http://te.test/api/stages/${STAGE}/bank-quiz?sceneId=scene-check`),
        params,
      );
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        status: 'preview_unapproved',
        questions: [],
      });
    },
  );

  it('GET for a learner grant with the same refusal still gets the error', async () => {
    const { KafuoIntegrationError } = await import('@/lib/server/tutor/kafuo-integration-client');
    mocks.quizQuestions.mockRejectedValue(
      new KafuoIntegrationError('scope mismatch', 404, 'teaching_stage_scope_mismatch'),
    );
    const { GET } = await import('@/app/api/stages/[id]/bank-quiz/route');
    const response = await GET(
      new NextRequest(`http://te.test/api/stages/${STAGE}/bank-quiz?sceneId=scene-check`),
      params,
    );
    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'BANK_QUIZ_REFUSED' },
    });
  });

  it('GET for an editor grant with another Kafuo 404 is still the refusal', async () => {
    const { KafuoIntegrationError } = await import('@/lib/server/tutor/kafuo-integration-client');
    mocks.resolveRegenerationGrant.mockResolvedValue({
      ok: true,
      value: { grant: editorGrant(), pool: {} },
    });
    mocks.quizQuestions.mockRejectedValue(new KafuoIntegrationError('nope', 404, 'other_reason'));
    const { GET } = await import('@/app/api/stages/[id]/bank-quiz/route');
    const response = await GET(
      new NextRequest(`http://te.test/api/stages/${STAGE}/bank-quiz?sceneId=scene-check`),
      params,
    );
    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'BANK_QUIZ_REFUSED' },
    });
  });

  it('GET with no grant answers the resolver’s 404', async () => {
    mocks.resolveRegenerationGrant.mockResolvedValue({
      ok: false,
      response: new Response('Not found', { status: 404 }),
    });
    const { GET } = await import('@/app/api/stages/[id]/bank-quiz/route');
    const response = await GET(
      new NextRequest(`http://te.test/api/stages/${STAGE}/bank-quiz?sceneId=scene-check`),
      params,
    );
    expect(response.status).toBe(404);
    expect(mocks.quizQuestions).not.toHaveBeenCalled();
  });

  it('POST grades; body tenant/student fields never reach Kafuo', async () => {
    mocks.quizGrades.mockResolvedValue({ results: [], earned: 0, possible: 1, pendingPossible: 0 });
    const { POST } = await import('@/app/api/stages/[id]/bank-quiz/route');
    const response = await POST(
      new NextRequest(`http://te.test/api/stages/${STAGE}/bank-quiz`, {
        method: 'POST',
        body: JSON.stringify({
          sceneId: 'scene-check',
          answers: { 'bank:1': 'A' },
          tenantId: '999',
          studentRef: 'forged',
          // GTP fix-plan V1.1 B-review minor 6 (changed input): a learner post now carries the
          // Stage grant's own learnerKey, as the bank quiz view sends it.
          learnerKey: 'lk',
        }),
      }),
      params,
    );
    expect(response.status).toBe(200);
    expect(mocks.quizGrades).toHaveBeenCalledWith(
      {
        tenantId: '7',
        learningItemId: '306',
        versionId: 'tpv-AAAAAAAAAAAA',
        sceneId: 'scene-check',
        studentRef: 'ref-abcdefghijklmnop',
      },
      { 'bank:1': 'A' },
    );
  });

  it('POST for a revoked learner is refused before Kafuo grades', async () => {
    mocks.evaluateLearnerGrantAccess.mockResolvedValue({
      kind: 'denied',
      reason: 'lesson_not_acquired',
    });
    const { POST } = await import('@/app/api/stages/[id]/bank-quiz/route');
    const response = await POST(
      new NextRequest(`http://te.test/api/stages/${STAGE}/bank-quiz`, {
        method: 'POST',
        body: JSON.stringify({ sceneId: 'scene-check', answers: { 'bank:1': 'A' } }),
      }),
      params,
    );
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'LEARNER_ACCESS_REVOKED' },
    });
    expect(mocks.quizGrades).not.toHaveBeenCalled();
  });
});

// GTP fix-plan V1.1 B-review minor 6: the bank quiz POST carries the Stage learner grant's
// own learnerKey (bound at mount, B2); a learner post with a missing or different key is
// refused 409 `learner_changed` and Kafuo never grades it. Authoring grants: unchanged.
describe('B-review minor 6: the bank quiz POST carries and checks learnerKey', () => {
  const post = async (extra: Record<string, unknown>) => {
    const { POST } = await import('@/app/api/stages/[id]/bank-quiz/route');
    return POST(
      new NextRequest(`http://te.test/api/stages/${STAGE}/bank-quiz`, {
        method: 'POST',
        body: JSON.stringify({ sceneId: 'scene-check', answers: { 'bank:1': 'A' }, ...extra }),
      }),
      params,
    );
  };

  it('a g5.v16 learner post with a missing or another key is 409 learner_changed; nothing graded', async () => {
    versionModel.readVersion.mockResolvedValue(pinned('g5.v16'));
    mocks.resolveRegenerationGrant.mockResolvedValue({
      ok: true,
      value: { grant: { ...learnerGrant(), audience: 'staff_preview' }, pool: {} },
    });
    mocks.quizGrades.mockResolvedValue({ results: [], earned: 0, possible: 1, pendingPossible: 0 });
    for (const extra of [{}, { learnerKey: 'other' }, { learnerKey: 7 }]) {
      const response = await post(extra);
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: 'learner_changed' },
      });
    }
    expect(mocks.quizGrades).not.toHaveBeenCalled();
    expect((await post({ learnerKey: 'lk' })).status).toBe(200);
  });

  // B-review minor 6 scoping: like the B2 routes, the check is g5.v16 only. A pinned version's
  // learner (a page still on older JS, or a submit before stage-meta answered) grades as before.
  it('a pinned-version learner post without a learnerKey still grades', async () => {
    mocks.quizGrades.mockResolvedValue({ results: [], earned: 0, possible: 1, pendingPossible: 0 });
    expect((await post({})).status).toBe(200);
    expect((await post({ learnerKey: 'other' })).status).toBe(200);
    expect(mocks.quizGrades).toHaveBeenCalledTimes(2);
  });

  it('an authoring grant needs no learnerKey', async () => {
    mocks.resolveRegenerationGrant.mockResolvedValue({
      ok: true,
      value: { grant: editorGrant('preview'), pool: {} },
    });
    mocks.quizGrades.mockResolvedValue({ results: [], earned: 0, possible: 1, pendingPossible: 0 });
    expect((await post({})).status).toBe(200);
  });

  it('the browser helper sends the bound learnerKey', async () => {
    const { submitBankAnswers } = await import('@/lib/quiz/bank-quiz');
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ results: [] }), { status: 200 }),
    );
    await submitBankAnswers(STAGE, 'scene-check', { 'bank:1': 'A' }, fetchImpl, 'lk');
    const init = (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(JSON.parse(String(init.body))).toMatchObject({ learnerKey: 'lk' });
  });
});

describe('bank quiz browser helpers', () => {
  const question = (questionType: BankQuestion['questionType']): BankQuestion => ({
    id: `bank:${questionType}`,
    questionType,
    text: 'Q',
    choices: [],
    assets: [],
    points: 1,
  });

  it('a multiple answer needs a non-empty list; the others a non-blank string', () => {
    expect(isBankAnswerComplete(question('multiple_answer'), ['A'])).toBe(true);
    expect(isBankAnswerComplete(question('multiple_answer'), [])).toBe(false);
    expect(isBankAnswerComplete(question('single_choice'), 'A')).toBe(true);
    expect(isBankAnswerComplete(question('short_answer'), '   ')).toBe(false);
    expect(isBankAnswerComplete(question('true_false'), undefined)).toBe(false);
  });

  it('sends only answered questions in the per-type shape', () => {
    const questions = [
      question('single_choice'),
      question('multiple_answer'),
      question('short_answer'),
    ];
    expect(
      bankAnswersPayload(questions, {
        'bank:single_choice': 'B',
        'bank:multiple_answer': [],
        'bank:short_answer': '  forty two ',
      }),
    ).toEqual({ 'bank:single_choice': 'B', 'bank:short_answer': 'forty two' });
  });
});

describe('bank quiz locale keys', () => {
  const keys = [
    'bankPending',
    'bankUnavailable',
    'bankUnreachable',
    'previewUnapproved',
    'sessionExpired',
    'gradingUnavailable',
    'trueFalse',
    'questionOf',
    'next',
    'previous',
  ];
  const locales = { enUS, arSA, deDE, esMX, frFR, jaJP, koKR, ptBR, ruRU, viVN, zhCN, zhTW };

  it.each(Object.entries(locales))('%s has every bank quiz key', (_code, locale) => {
    const quiz = (locale as { quiz: Record<string, unknown> }).quiz;
    for (const key of keys) {
      expect(typeof quiz[key], key).toBe('string');
      expect((quiz[key] as string).length, key).toBeGreaterThan(0);
    }
    expect(quiz.questionOf).toContain('{{current}}');
    expect(quiz.questionOf).toContain('{{total}}');
  });

  // Review 21 Nov 2026: the view is shared with learners, so the wording names neither the
  // preview nor the package version, and there is no reopen button (a reload cannot renew
  // a grant) — hence no `reopen` text.
  const previewWord: Record<string, RegExp> = {
    enUS: /preview|package/i,
    arSA: /المعاينة|الحزمة/,
    deDE: /Vorschau|Paket/i,
    esMX: /vista previa|paquete/i,
    frFR: /aperçu|paquet/i,
    jaJP: /プレビュー|パッケージ/,
    koKR: /미리보기|패키지/,
    ptBR: /pré-visualização|pacote/i,
    ruRU: /предпросмотр|пакет/i,
    viVN: /xem trước|gói/i,
    zhCN: /预览|软件包/,
    zhTW: /預覽|套件/,
  };
  it.each(Object.entries(locales))('%s words sessionExpired for learners too', (code, locale) => {
    const quiz = (locale as { quiz: Record<string, unknown> }).quiz;
    expect(quiz.sessionExpired as string).not.toMatch(previewWord[code]!);
    expect(quiz.reopen).toBeUndefined();
  });

  it('ar-SA and en-US say the session ended or the lesson changed', () => {
    expect(arSA.quiz.sessionExpired).toBe('انتهت الجلسة أو تغيّر الدرس. افتح الدرس من جديد.');
    expect(enUS.quiz.sessionExpired).toBe(
      'The session ended or the lesson changed. Open the lesson again.',
    );
  });
});
