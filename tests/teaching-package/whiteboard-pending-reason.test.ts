import { it, expect } from 'vitest';
import { WhiteboardWriterError } from '@openmaic/generation';
import {
  boardCorrectionCode,
  recoverInkCue,
} from '@/lib/server/teaching-package/whiteboard-episode/board-correction';
import { GUIDED_REASONS } from '@/lib/server/teaching-package/whiteboard-episode/guided-board-authoring';
import { LINK_REASONS } from '@/lib/server/teaching-package/whiteboard-episode/board-links';
import { PEN_REASONS } from '@/lib/server/teaching-package/whiteboard-episode/pen-targets';
import { pendingBoardNote } from '@/lib/i18n/whiteboard-partial-ar';
import { BOARD_PLAN_REASONS } from '@/lib/server/teaching-package/whiteboard-episode/layout-engine';
import {
  boardPlanIssue,
  describeRejection,
} from '@/lib/server/teaching-package/whiteboard-episode/writer-repair';
import type { TeachingModelUnavailableError } from '@/lib/server/teaching-model/execute';
import {
  boardPlanCode,
  boardResumeRequirements,
  exhaustedWriterReason,
  pausedBoardFailure,
  recordPausedBoard,
  pendingBoardMessage,
} from '@/lib/server/teaching-package/whiteboard-episode/pending-reason';
import { buildCorrectionView } from '@/lib/server/teaching-package/outline-correction';

it('repairs only a unique ordinary ink cue without moving the gesture', () => {
  const raw = (op: string, phrase: string, gesture: string) =>
    JSON.stringify({
      program: {
        steps: [
          {
            sentences: [{ id: 's', text: 'نكتب الميل ثم نشير إلى الميل' }],
            ops: [
              { op, cue: { text: phrase, sentenceId: 'missing' } },
              { op: gesture, cue: { text: 'نشير', sentenceId: 's' } },
            ],
          },
        ],
      },
    });
  for (const pen of ['mark', 'laser']) {
    const input = raw('write', 'نكتب', pen);
    expect(recoverInkCue(input)).toBe(input.replace('missing', 's'));
    for (const unchanged of [
      raw(pen, 'نكتب', pen),
      raw('write', 'الميل', pen),
      raw('write', 'غير موجود', pen),
      'broken',
    ])
      expect(recoverInkCue(unchanged)).toBe(unchanged);
  }
});
it('keeps local board defects actionable without disclosing parser text', () => {
  for (const [reason, code] of [
    [LINK_REASONS.source, 'WB_SOURCE_LINK'],
    [GUIDED_REASONS.extend, 'WB_EXTEND_TARGET'],
    [GUIDED_REASONS.inline, 'WB_INLINE_MATH'],
    [PEN_REASONS.target, 'WB_PEN_TARGET'],
    ['cue invalid', 'WB_CUE_TIMING'],
  ] as const) {
    expect(
      boardCorrectionCode(
        new WhiteboardWriterError('WHITEBOARD_WRITER_INVALID_PROGRAM', '/x', reason),
      ),
    ).toBe(code);
    const note = pendingBoardMessage('المشهد يحتاج إصلاحًا (' + code + ')');
    expect(note).not.toEqual(pendingBoardNote('unknown'));
    expect(JSON.stringify(note)).not.toContain(reason);
    expect(boardCorrectionCode(new Error(reason))).toBeUndefined();
  }
});
it('isolates only verified scene outcomes and keeps service failures global', () => {
  const failure = (outcomes: string[]) =>
    Object.assign(new Error('private'), {
      attemptIds: outcomes.map((_, i) => String(i)),
      outcomes: outcomes.map((outcome) => ({ outcome, role: 'primary' })),
    }) as TeachingModelUnavailableError;
  for (const cause of [
    'provider_error',
    'rate_limited',
    'provider_credit_exhausted',
    'aborted',
    'budget_assertion_failed',
  ]) {
    expect(exhaustedWriterReason(failure([cause, 'timeout']))).toBeUndefined();
    expect(exhaustedWriterReason(failure([cause, 'unusable_output']))).toBeUndefined();
  }
  expect(exhaustedWriterReason(failure([]))).toBeUndefined();
  const cut = failure(['unusable_output', 'unusable_output']);
  cut.outcomes[0]!.interrupted = true;
  expect(exhaustedWriterReason(cut)).toBe('WHITEBOARD_WRITER_INVALID_JSON');
  cut.outcomes[1]!.interrupted = true;
  Object.assign(cut, { retryable: true });
  recordPausedBoard(cut, 'cut');
  expect(pausedBoardFailure(cut, [{ id: 'cut' }])?.code).toBe('WB_WRITER_INTERRUPTED');
  expect(pendingBoardMessage('المشهد يحتاج إصلاحًا (' + exhaustedWriterReason(cut) + ')')).toBe(
    pendingBoardNote('interrupted'),
  );
  expect(pendingBoardMessage('المشهد يحتاج إصلاحًا (WB_WRITER_PAUSED)')).toBe(
    pendingBoardNote('transient'),
  );
  const stopped = pendingBoardMessage('المشهد يحتاج إصلاحًا (WB_WRITER_PAUSED_SILENCE)');
  expect(stopped).toContain('لمشهدين');
  expect(stopped).toContain('الناقصة فقط');
  for (const [outcome, reason] of [
    ['safety_refused', 'refusal'],
    ['request_rejected', 'invalidRequest'],
    ['empty_output', 'empty'],
    ['timeout', 'deadline'],
  ] as const) {
    const code = exhaustedWriterReason(failure([outcome]));
    expect(pendingBoardMessage('المشهد يحتاج إصلاحًا (' + code + ')')).toBe(
      pendingBoardNote(reason),
    );
  }
});
it.each(Object.entries(BOARD_PLAN_REASONS))(
  'tells staff where the planner stopped and why: %s',
  (reason, message) => {
    const error = new WhiteboardWriterError(
      'WHITEBOARD_WRITER_INVALID_PROGRAM',
      '/program/steps/1/ops/2/rows/0/1',
      message,
    );
    expect(describeRejection(error).reason).toBe(message);
    const issue = boardPlanIssue(error)!;
    expect(issue).toEqual({ reason, step: 2, operation: 3 });
    const template = (code: string) => 'الأجزاء المطلوب استكمالها 4، 5 (' + code + ')';
    const note = pendingBoardMessage(template(boardPlanCode({ ...issue, part: 4 })));
    expect(note).toContain('الأجزاء الناقصة 4، 5');
    expect(note).toContain('الجزء 4، الخطوة 2، العملية 3: ');
    expect(note).toContain('مدفوع عند التوليد');
    expect(note).not.toMatch(/[A-Za-z_]/);
    // The planner may name no step at all.
    const lost = pendingBoardMessage(template(boardPlanCode({ reason: issue.reason })));
    expect(lost).toContain('تعذّر ترتيب السبورة: ');
    expect(lost).not.toMatch(/الخطوة|[A-Za-z_]/);
  },
);
it('keeps an unknown planner code private', () => {
  expect(pendingBoardMessage('المشهد يحتاج إصلاحًا (WB_PLAN_SECRET_S1_O1)')).toBe(
    pendingBoardNote('unknown'),
  );
});
it('distinguishes a worker clock fault from a spent job window on both correction paths', () => {
  for (const message of [
    'المشهد يحتاج إصلاحًا (WB_WRITER_CLOCK)',
    'تعذّر الاستكمال مؤقتًا. أعد المحاولة من المشاهد المحفوظة (WB_WRITER_CLOCK)',
  ]) {
    expect(pendingBoardMessage(message)).toContain('مزامنة الساعات');
    expect(pendingBoardMessage(message)).not.toMatch(/٤٥|المتبقي|WB_WRITER/);
  }
  expect(pendingBoardMessage('المشهد يحتاج إصلاحًا (WB_WRITER_TIME)')).toContain('٤٥');
});
it.each([
  'deadline',
  'idle',
  'interrupted',
  'transient',
  'empty',
  'structure',
  'field',
  'tooLarge',
  'invalidRequest',
  'refusal',
  'image',
  'unavailable',
  'jobTime',
  'cost',
  'cancelled',
  'ownership',
  'storage',
  'outage',
  'predecessor',
  'expired',
  'unknown',
] as const)('offers only available actions for %s', (cause) => {
  const note = pendingBoardNote(cause);
  expect(note).toMatch(/[ء-ي]/);
  expect(note).not.toMatch(/اكتب المشهد|قسّم|أعد محاولة المشهد|[A-Z_]/);
  if (note.includes('استكمل الدرس')) expect(note).toContain('مدفوع عند التوليد');
  if (cause === 'jobTime') {
    expect(note).toContain('الاستكمال اليدوي');
    expect(note).toContain('٤٥ دقيقة');
    expect(note).toContain('استكمل الدرس (مدفوع عند التوليد)');
  }
  if (['refusal', 'image', 'tooLarge', 'invalidRequest'].includes(cause))
    expect(note).toContain('احفظها');
  if (['cost', 'unavailable'].includes(cause)) {
    expect(note).toContain('المشرف العام');
    expect(note).not.toContain('استكمل الدرس');
  }
});
it.each([
  ['الأجزاء المطلوب استكمالها 2، 4 (WHITEBOARD_WRITER_INVALID_JSON)', 'الأجزاء الناقصة 2، 4'],
  ['تعذّر قياس المشهد المحفوظ (WB_TEX_PARSE_FAILED)', 'معادلة'],
  ['المشهد المحفوظ يحتاج إصلاحًا (WHITEBOARD_REFERENCE_NOT_LIVE)', 'عنصر غير ظاهر'],
  ['المشهد يحتاج إصلاحًا (WHITEBOARD_WRITER_UNAPPROVED_IMAGE)', 'الصور المعتمدة'],
  ['ينتظر اكتمال مشهد سابق يعتمد عليه.', 'مشهد سابق'],
  ['تعذّر الاستكمال مؤقتًا. أعد المحاولة من المشاهد المحفوظة (SECRET)', 'توقّف الاستكمال'],
  ['المشهد يحتاج إصلاحًا (SECRET)', 'لم يتضح السبب'],
  ['المشهد يحتاج إصلاحًا (WHITEBOARD_GEOMETRY_INVALID)', 'بأبعاده'],
  ['المشهد يحتاج إصلاحًا (WHITEBOARD_OBJECT_ID_INVALID)', 'تمييز'],
  ['https://private', 'لم يتضح السبب'],
])('projects only closed checkpoint information %s', (input, part) => {
  const note = pendingBoardMessage(input);
  expect(note).toContain(part);
  expect(note).not.toMatch(/[A-Za-z_]/);
});
it.each([
  ['rate_limited', 'حدّ الطلبات'],
  ['empty_output', 'لم يصل محتوى'],
  ['provider_credit_exhausted', 'رصيد'],
  ['timeout', 'انتهت المهلة'],
] as const)('links the last %s only to its original scene', (outcome, arabic) => {
  const failure = Object.assign(new Error('private'), {
    retryable: true,
    outcomes: [
      { role: 'primary', outcome: 'timeout' },
      { role: 'fallback', outcome },
    ],
  }) as TeachingModelUnavailableError;
  recordPausedBoard(failure, 'second');
  recordPausedBoard(failure, 'first');
  expect(pausedBoardFailure(failure, [{ id: 'second' }, { id: 'second' }])).toBeUndefined();
  const board = pausedBoardFailure(failure, [{ id: 'first' }, { id: 'second' }]);
  expect(board?.outlineId).toBe('second');
  const message = pendingBoardMessage(
    'تعذّر الاستكمال مؤقتًا. أعد المحاولة من المشاهد المحفوظة (' + board!.code + ')',
    'الأجزاء المطلوب استكمالها 2، 4 (WHITEBOARD_WRITER_INVALID_JSON)',
  );
  expect(message).toContain(arabic);
  expect(message).toContain('الأجزاء الناقصة 2، 4');
  expect(message).not.toMatch(/[A-Za-z_]/);
  expect(JSON.stringify(failure)).not.toContain('second');
});

it('keeps private codes and saved speech intact while exposing the same action in both staff views', () => {
  const attempt = {
    id: 'attempt',
    status: 'awaiting_admin_correction',
    teachingModel: null,
    inputSnapshot: {},
  };
  const message = 'المشهد يحتاج إصلاحًا (WHITEBOARD_WRITER_INVALID_PROGRAM)';
  const checkpoint = {
    phase: 'scenes',
    state: 'awaiting',
    revision: 1,
    pendingOutlineIds: ['pending'],
    outlines: [{ id: 'pending', type: 'whiteboard-episode', title: 'لوحة' }],
    diagnostics: [
      {
        code: 'WHITEBOARD_PARTIAL',
        outlineId: 'pending',
        outlineIndex: 0,
        disposition: 'admin_correctable',
        field: 'scene',
        message,
      },
    ],
    repairs: [],
    editLog: [],
    sourceRefs: {
      sourceImages: [],
      contentUnits: [],
      partialWhiteboard: [
        { outlineId: 'pending', pending: true, notes: [message], speech: ['saved'] },
        { outlineId: 'done', pending: false, notes: ['keep'] },
      ],
    },
  };
  const before = structuredClone(checkpoint);
  const view = buildCorrectionView(
    attempt as unknown as Parameters<typeof buildCorrectionView>[0],
    checkpoint as unknown as Parameters<typeof buildCorrectionView>[1],
    [],
  );
  expect(view.canResume).toBe(true);
  expect(view.blockingIssues[0]?.message).toBe(pendingBoardNote('field'));
  expect(view.partialWhiteboard?.[0]).toMatchObject({
    notes: [pendingBoardNote('field')],
    speech: ['saved'],
  });
  expect(view.partialWhiteboard?.[1]?.notes).toEqual(['keep']);
  expect(checkpoint).toEqual(before);
  const project = () =>
    buildCorrectionView(
      attempt as unknown as Parameters<typeof buildCorrectionView>[0],
      checkpoint as unknown as Parameters<typeof buildCorrectionView>[1],
      [],
    );
  checkpoint.diagnostics[0]!.message = 'تعذّر الاستكمال مؤقتًا. (SECRET)';
  checkpoint.sourceRefs.partialWhiteboard[0]!.notes = [
    'الأجزاء المطلوب استكمالها 2، 4 (WHITEBOARD_WRITER_INVALID_JSON)',
  ];
  expect(project().partialWhiteboard?.[0]?.notes).toEqual([pendingBoardNote('paused', [2, 4])]);
  checkpoint.pendingOutlineIds = [];
  checkpoint.state = 'resumed';
  Reflect.deleteProperty(checkpoint.sourceRefs, 'partialWhiteboard');
  expect(project().blockingIssues[0]!.message).toBe(pendingBoardNote('paused'));
  Reflect.deleteProperty(checkpoint.diagnostics[0]!, 'outlineId');
  expect(JSON.stringify(project().blockingIssues)).not.toContain('SECRET');
});

it.each(['math-board-36', 'math-board-37', 'math-board-38', 'math-board-39'])('retries only a practice pair with resolved V3 evidence for %s', (profile) => {
  const checkpoint = {
    outlines: [
      { id: 'a-attempt', type: 'quiz' },
      { id: 'a', type: 'whiteboard-episode' },
    ],
    pendingOutlineIds: ['a-attempt', 'a'],
    sourceRefs: {
      partialWhiteboard: ['a-attempt', 'a'].map((outlineId) => ({
        outlineId,
        pending: true,
        notes: ['المشهد يحتاج إصلاحًا (WB_SOURCE_REVIEW)'],
      })),
    },
  } as unknown as Parameters<typeof boardResumeRequirements>[0];
  const source = { digest: 'd', pendingUnitIds: [], pendingTaskIds: [], figures: [] };
  const requirements = (changes: object, owner = 'attempt') =>
    boardResumeRequirements(checkpoint, {
      inputSnapshot: {
        whiteboardInstructionProfile: profile,
        mathPlannerPromptVersion: 'whiteboard-math-lesson-planner-v3',
        mathSourceReview: { ...source, ...changes },
        mathPlannerCounts: { origins: { inserted: { 'a-attempt': owner }, planned: ['a'] } },
      },
    } as unknown as Parameters<typeof boardResumeRequirements>[1]);
  expect(requirements({})).toEqual({});
  expect(requirements({}, 'person').sourceReviewRequired).toBe(true);
  expect(requirements({ pendingUnitIds: ['u'] }).sourceReviewRequired).toBe(true);
  expect(requirements({ pendingTaskIds: ['task'] }).sourceReviewRequired).toBe(true);
  expect(requirements({ figures: [{ unitId: 'u' }] }).sourceReviewRequired).toBe(true);
  expect(boardResumeRequirements(checkpoint).sourceReviewRequired).toBe(true);
  checkpoint.pendingOutlineIds = ['a-attempt'];
  expect(requirements({}).sourceReviewRequired).toBe(true);
  checkpoint.pendingOutlineIds = null;
  expect(requirements({}).sourceReviewRequired).toBe(true);
});
