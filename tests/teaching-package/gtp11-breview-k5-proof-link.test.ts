/**
 * GTP fix-plan V1.1 B-review Major 1 (Phase C step 7, contract K5): the release read sends
 * `proofActivityId` for each in-slide held activity, so a verified in-slide attempt can open
 * it (K5 fails closed without it).
 * - The link (TE lead definition): the ONE graded or deterministic `activity` of the held
 *   activity's own stored scene that carries a C2 binding the TE grades by (`guide_item` or
 *   `calculation`). None when there are zero or several, when it is `ack`, unbound or
 *   bank-bound.
 * - Never on `exercise_solution` (the backend answers 422, which would fail the whole read).
 * Pure: stubs only.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

import {
  proofActivityIdOf,
  type HeldActivity,
  type HeldActivityClass,
} from '@/lib/server/teaching-package/attempt-release';
import { readReleased, stageHeldSet } from '@/lib/server/teaching-package/learner-attempt-hold';

const GUIDE = { source: 'guide_item', unitId: 'u-check', number: 1 };
const act = (over: Record<string, unknown> = {}) => ({
  id: 'act-1',
  type: 'activity',
  pattern: 'understanding_check',
  prompt: 'حل السؤال 1',
  inputType: 'numeric',
  evaluation: 'deterministic',
  key: { kind: 'numeric', value: '5' },
  authority: GUIDE,
  ...over,
});
const sceneWith = (...actions: object[]) => ({
  id: 's',
  actions: [{ id: 'sp', type: 'speech', text: 'نص' }, ...actions],
});

describe('B-review M1: proofActivityIdOf (the one bound in-slide activity of the scene)', () => {
  it('a guide-item or calculation bound graded/deterministic activity is the proof', () => {
    expect(proofActivityIdOf(sceneWith(act()))).toBe('act-1');
    expect(proofActivityIdOf(sceneWith(act({ authority: { source: 'calculation' } })))).toBe(
      'act-1',
    );
    expect(
      proofActivityIdOf(
        sceneWith(act({ evaluation: 'graded', inputType: 'text', key: undefined })),
      ),
    ).toBe('act-1');
  });

  it('none: no activity, ack, unbound, bank-bound, two candidates, or a bad id', () => {
    expect(proofActivityIdOf(sceneWith())).toBeNull();
    expect(proofActivityIdOf(sceneWith(act({ evaluation: 'ack' })))).toBeNull();
    expect(proofActivityIdOf(sceneWith(act({ authority: undefined })))).toBeNull();
    expect(
      proofActivityIdOf(
        sceneWith(act({ authority: { source: 'bank', questionId: 3, rowVersion: 1 } })),
      ),
    ).toBeNull();
    expect(proofActivityIdOf(sceneWith(act(), act({ id: 'act-2' })))).toBeNull();
    expect(proofActivityIdOf(sceneWith(act({ id: '' })))).toBeNull();
    expect(proofActivityIdOf(sceneWith(act({ id: 'x'.repeat(201) })))).toBeNull();
    // An ack activity beside the bound one does not make it ambiguous.
    expect(proofActivityIdOf(sceneWith(act(), act({ id: 'act-2', evaluation: 'ack' })))).toBe(
      'act-1',
    );
  });
});

const ITEM = '1) اكتب معادلة المستقيم الذي ميله 2 ومقطعه 3.';
const checkScene = (extra: object[]) => ({
  id: 'scene-check',
  type: 'slide',
  order: 2,
  title: 'تحقق',
  sourceContentUnitIds: ['u-check'],
  content: {
    type: 'slide',
    contentRole: 'worked_example',
    canvas: {
      elements: [
        { id: 'el-item', type: 'text', content: `<p>${ITEM}</p>` },
        { id: 'el-solution', type: 'latex', latex: 'y=2x+3' },
      ],
    },
  },
  actions: [
    { id: 'sp-item', type: 'spotlight', elementId: 'el-item' },
    { id: 's-read', type: 'speech', text: 'السؤال: اكتب معادلة المستقيم.' },
    { id: 's-cue', type: 'speech', text: 'وقف الفيديو الحين وجرّب تحل بنفسك.' },
    ...extra,
    { id: 'sp-sol', type: 'spotlight', elementId: 'el-solution' },
    { id: 's-sol', type: 'speech', text: 'نعوّض الميل والمقطع.' },
  ],
});
const attemptQuiz = {
  id: 'scene-attempt',
  type: 'quiz',
  order: 3,
  outlineId: 'sol-attempt',
  sourceContentUnitIds: ['u-ex'],
  content: { type: 'quiz', questions: [{ id: 'q1', question: 'اكتب المعادلة.' }] },
  actions: [],
};
const solutionScene = {
  id: 'scene-sol',
  type: 'slide',
  order: 4,
  outlineId: 'sol',
  title: 'حل التمرين ٤',
  sourceContentUnitIds: ['u-ex'],
  content: { type: 'slide', contentRole: 'worked_example', canvas: { elements: [] } },
  actions: [{ id: 'x1', type: 'speech', text: 'الحل: واي يساوي خمسة.' }, act({ id: 'sol-act' })],
};
const CONTEXT = {
  detector: {
    units: [
      { contentUnitId: 'u-check', element: 'try_it', text: ITEM },
      { contentUnitId: 'u-ex', element: 'exercise', text: '4) اكتب المعادلة.' },
    ],
  },
  subjectCode: 'MATH',
  unitTexts: new Map([
    ['u-check', ITEM],
    ['u-ex', '4) اكتب المعادلة.'],
  ]),
};

describe('B-review M1: stageHeldSet links each in-slide held activity to its proof', () => {
  it('the check links its scene’s bound activity; the exercise solution never links', () => {
    const set = stageHeldSet(
      [checkScene([act()]), attemptQuiz, solutionScene] as never,
      CONTEXT as never,
      null,
    );
    const byClass = new Map(set.held.map((a) => [a.activityClass, a] as const));
    expect(byClass.get('one_slide_check')?.proofActivityId).toBe('act-1');
    expect(byClass.get('exercise_solution')).toBeDefined();
    expect(byClass.get('exercise_solution')?.proofActivityId).toBeUndefined();
  });

  it('an unbound (pre-C2) activity gives no link: fail closed, show solution unchanged', () => {
    const set = stageHeldSet(
      [checkScene([act({ authority: undefined })])] as never,
      CONTEXT as never,
      null,
    );
    const check = set.held.find((a) => a.activityClass === 'one_slide_check');
    expect(check).toBeDefined();
    expect(check?.proofActivityId).toBeUndefined();
  });
});

describe('B-review M1: readReleased sends proofActivityId on in-slide entries only', () => {
  const heldOf = (activityClass: HeldActivityClass, proof?: string): HeldActivity =>
    ({
      sceneId: `scene-${activityClass}`,
      activityId: `${activityClass}:scene-${activityClass}`,
      activityClass,
      ...(proof ? { proofActivityId: proof } : {}),
      detection: {},
    }) as unknown as HeldActivity;

  it('one_slide_check, slide_try and independent_attempt carry it; exercise_solution never', async () => {
    const releases = vi.fn(async () => []);
    await readReleased(
      [
        heldOf('one_slide_check', 'a-check'),
        heldOf('slide_try', 'a-try'),
        heldOf('independent_attempt', 'a-ind'),
        heldOf('exercise_solution', 'a-sol'),
        heldOf('independent_attempt'),
      ],
      {
        scope: { tenantId: 't', learningItemId: 'li', studentRef: 'st' } as never,
        versionId: 'v',
      },
      { releases } as never,
      'MATH',
    );
    const body = (releases.mock.calls[0] as unknown as [{ activities: object[] }])[0];
    expect(body.activities).toEqual([
      expect.objectContaining({ activityClass: 'one_slide_check', proofActivityId: 'a-check' }),
      expect.objectContaining({ activityClass: 'slide_try', proofActivityId: 'a-try' }),
      expect.objectContaining({ activityClass: 'independent_attempt', proofActivityId: 'a-ind' }),
      expect.not.objectContaining({ proofActivityId: expect.anything() }),
      expect.not.objectContaining({ proofActivityId: expect.anything() }),
    ]);
  });
});
