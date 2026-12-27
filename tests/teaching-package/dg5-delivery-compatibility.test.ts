/**
 * GTP DG5 delivery compatibility (AD-6) and answer protection:
 * - `pause` / `activity` reach a learner only with `pause_v1` / `activity_v1`;
 * - typed quiz questions reach a learner as themselves only with `typed_answer_v1`, else
 *   downgraded to a type the old client renders, and the server grader (stored type) then
 *   grades what the client showed — no phantom `unanswered`;
 * - an activity's key and explanation never reach ANY learner (allowlist);
 * - a held scene never carries a pause or an activity; a Stage carrying them is new content
 *   (condition 2); pinned versions never keep them at generation;
 * - existing documents are delivered as the SAME object (byte identity);
 * - the activity grader refuses a scene that may be held.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

import {
  ACTIVITY_CAPABILITY,
  PAUSE_CAPABILITY,
  TYPED_ANSWER_CAPABILITY,
  learnerActivityAction,
} from '@/lib/delivery/interactive-compatibility';
import {
  carriesDevelopmentVisualActions,
  projectDeliveryFor,
  VISUAL_DELIVERY_COMPATIBILITY,
} from '@/lib/delivery/visual-action-compatibility';
import { detectAttemptBoundaries } from '@/lib/server/teaching-package/attempt-boundary';
import { heldActivitiesOf, withholdScene } from '@/lib/server/teaching-package/attempt-release';
import { screenDevelopmentVisualActions } from '@/lib/server/teaching-package/development-visual-actions';
import { gradeActivityInScenes } from '@/lib/server/teaching-package/learner-activity';
import { gradeQuizQuestions } from '@/lib/server/teaching-package/learner-quiz';
import { sanitizeLearnerDelivery } from '@/lib/server/teaching-package/learner-quiz-delivery';
import type { QuizQuestion } from '@/lib/types/stage';

const SECRET_EXPLANATION = 'الحل: ٢ + ٣ = ٥ لأن';

const ACTIVITY = {
  id: 'act-1',
  type: 'activity',
  pattern: 'understanding_check',
  prompt: 'كم ناتج ٢ + ٣؟',
  inputType: 'numeric',
  evaluation: 'deterministic',
  key: { kind: 'numeric', value: '5', unit: 'cm' },
  timer: { durationMs: 30_000, extensionMs: 15_000 },
  help: { hint: 'اجمع', help: 'ابدأ من ٢', explanation: SECRET_EXPLANATION },
};
const PAUSE = { id: 'p-1', type: 'pause', purpose: 'thinking', resume: 'auto', durationMs: 3000 };

function slide(actions: unknown[]) {
  return {
    id: 'scene-1',
    type: 'slide',
    title: 'الجمع',
    content: { type: 'slide', canvas: { elements: [{ id: 'el-1', type: 'text' }] } },
    actions,
  };
}

const TYPED: QuizQuestion[] = [
  { id: 'n', type: 'numeric', question: 'احسب', answer: ['3.5'], numeric: { unit: 'm' } },
  { id: 'e', type: 'math_expression', question: 'بسّط', answer: ['2(x+2)'] },
  { id: 't', type: 'true_false', question: '٤ عدد زوجي', answer: ['true'] },
];
const quiz = (questions: QuizQuestion[]) => ({
  id: 'scene-q',
  type: 'quiz',
  title: 'اختبار',
  content: { type: 'quiz', questions },
  actions: [],
});

const NONE = new Set<string>();
const ALL = new Set([PAUSE_CAPABILITY, ACTIVITY_CAPABILITY, TYPED_ANSWER_CAPABILITY]);

describe('the DG4 list is unchanged; DG5 entries are applied after it', () => {
  it('VISUAL_DELIVERY_COMPATIBILITY names the five DG4 entries plus the E1 until field', () => {
    // EXPECTATION CHANGED (GTP fix-plan V1.1 E1): the five DG4 entries plus the mark `until`
    // field (DSL 0.11.9); still no DG5 entry in this list.
    expect(VISUAL_DELIVERY_COMPATIBILITY).toHaveLength(6);
    expect(VISUAL_DELIVERY_COMPATIBILITY[5]).toMatchObject({ field: 'until' });
    expect(VISUAL_DELIVERY_COMPATIBILITY.map((entry) => entry.capability)).not.toContain(
      PAUSE_CAPABILITY,
    );
  });
});

describe('pause / activity delivery', () => {
  const document = { scenes: [slide([PAUSE, { id: 's', type: 'speech', text: 'x' }, ACTIVITY])] };

  it('a client declaring nothing receives neither (today’s document)', () => {
    const out = projectDeliveryFor(document, NONE) as typeof document;
    expect(out.scenes[0]!.actions.map((a) => (a as { type: string }).type)).toEqual(['speech']);
  });

  it('each capability unlocks exactly its own action', () => {
    const pauseOnly = projectDeliveryFor(document, new Set([PAUSE_CAPABILITY])) as typeof document;
    expect(pauseOnly.scenes[0]!.actions.map((a) => (a as { type: string }).type)).toEqual([
      'pause',
      'speech',
    ]);
    const all = projectDeliveryFor(document, ALL);
    expect(all).toBe(document);
  });

  it('a document without DG5 additions is the SAME object for every client', () => {
    const plain = { scenes: [slide([{ id: 's', type: 'speech', text: 'x' }]), quiz([])] };
    expect(projectDeliveryFor(plain, NONE)).toBe(plain);
    expect(projectDeliveryFor(plain, ALL)).toBe(plain);
  });

  it('the activity key and explanation never reach a learner, whatever it declares', () => {
    const delivered = sanitizeLearnerDelivery(projectDeliveryFor(document, ALL));
    const text = JSON.stringify(delivered);
    expect(text).not.toContain(SECRET_EXPLANATION);
    expect(text).not.toContain('"key"');
    const activity = (delivered as typeof document).scenes[0]!.actions[2] as Record<
      string,
      unknown
    >;
    expect(activity).toEqual({
      type: 'activity',
      id: 'act-1',
      pattern: 'understanding_check',
      prompt: 'كم ناتج ٢ + ٣؟',
      inputType: 'numeric',
      evaluation: 'deterministic',
      timer: { durationMs: 30_000, extensionMs: 15_000 },
      help: { hint: 'اجمع', help: 'ابدأ من ٢' },
      expectedUnit: 'cm',
    });
    expect(learnerActivityAction({ ...ACTIVITY, injected: 'x' })).not.toHaveProperty('injected');
  });
});

describe('typed quiz questions (WP3) for capable and legacy clients', () => {
  it('a capable learner receives the typed types, keys stripped, unit shown', () => {
    const delivered = sanitizeLearnerDelivery(projectDeliveryFor(quiz(TYPED), ALL)) as {
      content: { questions: Array<Record<string, unknown>> };
    };
    expect(delivered.content.questions).toEqual([
      { id: 'n', type: 'numeric', question: 'احسب', unit: 'm' },
      { id: 'e', type: 'math_expression', question: 'بسّط' },
      { id: 't', type: 'true_false', question: '٤ عدد زوجي' },
    ]);
  });

  it('a legacy learner receives short answer / single choice it can render', () => {
    const delivered = sanitizeLearnerDelivery(projectDeliveryFor(quiz(TYPED), NONE)) as {
      content: { questions: Array<Record<string, unknown>> };
    };
    expect(delivered.content.questions).toEqual([
      { id: 'n', type: 'short_answer', question: 'احسب' },
      { id: 'e', type: 'short_answer', question: 'بسّط' },
      {
        id: 't',
        type: 'single',
        question: '٤ عدد زوجي',
        options: [
          { label: 'صح', value: 'true' },
          { label: 'خطأ', value: 'false' },
        ],
      },
    ]);
  });

  it('what the legacy client submits is graded by the stored type: no phantom unanswered', () => {
    const graded = gradeQuizQuestions(TYPED, { n: ['3.5 m'], e: ['2x+4'], t: ['true'] }, false);
    expect(graded.results.map((r) => r.status)).toEqual(['correct', 'correct', 'correct']);
    expect(graded).toMatchObject({ earned: 3, possible: 3, pendingPossible: 0 });
  });

  it('existing quiz questions are untouched by the projection (same object)', () => {
    const legacy = quiz([
      {
        id: 'c',
        type: 'single',
        question: 'q',
        options: [{ label: 'a', value: 'A' }],
        answer: ['A'],
      },
    ]);
    expect(projectDeliveryFor({ scenes: [legacy] }, NONE)).toEqual({ scenes: [legacy] });
    expect(
      (projectDeliveryFor({ scenes: [legacy] }, NONE) as { scenes: unknown[] }).scenes[0],
    ).toBe(legacy);
  });
});

describe('generation screen, condition 2 and the hold', () => {
  it('a pinned version never keeps a model-invented pause or activity', () => {
    const scene = slide([PAUSE, { id: 's', type: 'speech', text: 'x' }, ACTIVITY]);
    for (const version of ['g5.v14', 'g5.v15', null]) {
      const screened = screenDevelopmentVisualActions(scene, { version });
      expect(screened.actions.map((a) => (a as { type: string }).type)).toEqual(['speech']);
    }
    // g5.v16, the development version (owner batch e-22), keeps them.
    expect(screenDevelopmentVisualActions(scene, { version: 'g5.v16' })).toBe(scene);
    const plain = slide([{ id: 's', type: 'speech', text: 'x' }]);
    expect(screenDevelopmentVisualActions(plain, { version: 'g5.v14' })).toBe(plain);
  });

  it('a Stage carrying a pause or an activity is new content (condition 2)', () => {
    expect(carriesDevelopmentVisualActions([slide([PAUSE])])).toBe(true);
    expect(carriesDevelopmentVisualActions([slide([ACTIVITY])])).toBe(true);
    expect(carriesDevelopmentVisualActions([slide([{ id: 's', type: 'speech', text: 'x' }])])).toBe(
      false,
    );
  });

  it('a held scene carries no pause and no activity, whatever was authored', () => {
    const ITEM = '1) اكتب معادلة المستقيم الذي ميله 2 ومقطعه 3.';
    const scene = {
      id: 'scene-check',
      type: 'slide',
      order: 2,
      title: 'تحقق: الميل والمقطع',
      sourceContentUnitIds: ['u-check'],
      content: {
        type: 'slide',
        contentRole: 'worked_example',
        canvas: {
          elements: [
            {
              id: 'el-item',
              type: 'text',
              content: `<p>${ITEM}</p>`,
              left: 0,
              top: 0,
              width: 9,
              height: 9,
            },
            {
              id: 'el-solution',
              type: 'latex',
              latex: 'y=2x+3',
              left: 0,
              top: 20,
              width: 9,
              height: 9,
            },
          ],
        },
      },
      actions: [
        {
          id: 's-read',
          type: 'speech',
          text: 'السؤال: اكتب معادلة المستقيم الذي ميله اثنين ومقطعه ثلاثة.',
        },
        { ...PAUSE, id: 'p-pre' },
        { ...ACTIVITY, id: 'act-pre' },
        { id: 's-cue', type: 'speech', text: 'وقف الفيديو الحين وجرّب تحل بنفسك.' },
        { id: 's-sol', type: 'speech', text: 'نعوّض الميل والمقطع.' },
      ],
    };
    const [held] = heldActivitiesOf(
      detectAttemptBoundaries(
        [scene] as never,
        {
          units: [{ contentUnitId: 'u-check', element: 'try_it', text: ITEM }],
        } as never,
      ),
    );
    expect(held).toBeDefined();
    const withheld = withholdScene(scene, held!, { itemsCard: ITEM, releaseEvents: [] });
    const types = (withheld.actions as Array<{ type: string }>).map((action) => action.type);
    expect(types).not.toContain('pause');
    expect(types).not.toContain('activity');
    expect(JSON.stringify(withheld)).not.toContain(SECRET_EXPLANATION);
  });
});

describe('WP4-T3 server activity grader (pure part)', () => {
  // GT-05 challenge 2 (fixture correction): the grader re-checks key authority. The shared
  // fixture's key carries a unit («5 cm») a unitless calculation («٢ + ٣») cannot back, so
  // it has none; the graded fixture keys the calculation's own value («5»).
  // GTP fix-plan V1.1 C2 (fixture, labelled): plus the gate's stored calculation binding;
  // the grader reads the binding and fails closed without it.
  const GRADED = {
    ...ACTIVITY,
    key: { kind: 'numeric', value: '5' },
    authority: { source: 'calculation' },
  };
  const scenes = [slide([{ id: 's', type: 'speech', text: 'نجمع' }, GRADED])];

  it('grades against the stored key; reveal adds the explanation only after a response', () => {
    const graded = gradeActivityInScenes(scenes as never, 'scene-1', 'act-1', '٥ cm', true);
    expect(graded.result).toEqual({ status: 'correct', code: 'MATCH', evidenceClass: 'formative' });
    expect(graded.explanation).toBe(SECRET_EXPLANATION);
    const blank = gradeActivityInScenes(scenes as never, 'scene-1', 'act-1', null, true);
    expect(blank.result.status).toBe('unanswered');
    // GTP fix-plan V1.1 D1-review Minor 5 (EXPECTATION CHANGED, labelled; was: no explanation
    // for a blank): plan row "Blank, timeout: offer the explanation" — on a non-held scene a
    // blank of an activity with its authority gets the explanation with reveal (the panel
    // offers it). A held scene still never does.
    expect(blank.explanation).toBe(SECRET_EXPLANATION);
    expect(
      gradeActivityInScenes(scenes as never, 'scene-1', 'act-1', '6', false),
    ).not.toHaveProperty('explanation');
  });

  it('uses the hold context: a check that only the book map reveals is refused too', () => {
    const ITEM = '1) احسب ميل المستقيم المار بالنقطتين.';
    const checkScene = {
      ...slide([{ id: 's-read', type: 'speech', text: 'نقرأ السؤال مع بعض.' }, GRADED]),
      sourceContentUnitIds: ['u-check'],
      content: {
        type: 'slide',
        contentRole: 'worked_example',
        canvas: { elements: [{ id: 'el-1', type: 'text', content: `<p>${ITEM}</p>` }] },
      },
    };
    const context = { units: [{ contentUnitId: 'u-check', element: 'try_it', text: ITEM }] };
    // Context-free, the scene is not a candidate (graded) …
    expect(
      gradeActivityInScenes([checkScene] as never, 'scene-1', 'act-1', '5', false).result.status,
    ).toBe('correct');
    // … with the hold's context it is. GTP fix-plan V1.1 C1 lead ruling 1 (a) (changed
    // expectation, labelled): its ONE bound activity (the K5 proof, here the calculation
    // binding) is delivered and graded — attempt before reveal — with no explanation even
    // when reveal is asked. Was: refused as ACTIVITY_NOT_FOUND.
    const held = gradeActivityInScenes(
      [checkScene] as never,
      'scene-1',
      'act-1',
      '5',
      true,
      context as never,
    );
    expect(held.result.status).toBe('correct');
    expect(held).not.toHaveProperty('explanation');
    // An unbound activity of the same held scene is still refused (unchanged).
    const unboundScene = {
      ...checkScene,
      actions: [
        { id: 's-read', type: 'speech', text: 'نقرأ السؤال مع بعض.' },
        { ...GRADED, authority: undefined },
      ],
    };
    expect(() =>
      gradeActivityInScenes(
        [unboundScene] as never,
        'scene-1',
        'act-1',
        '5',
        true,
        context as never,
      ),
    ).toThrow(/no such activity/);
  });

  // GTP fix-plan V1.1 C1 (K7, changed expectation): the context's model answer is the guide
  // answer of the item the activity's stored binding names, with `guideAnswerKind`; the
  // generated `help.explanation` is never sent. Was: an unbound activity sent its
  // `help.explanation` as the model answer.
  it('DG5 T3 + C1: a bound graded response kept for review carries the guide answer, capped', () => {
    const GUIDE = 'لأن التبخر يحتاج طاقة حرارية';
    const binding = { source: 'guide_item', unitId: 'u-1', number: 3 };
    const guideItem = (text: string) => ({
      contentUnitId: 'u-1',
      number: 3,
      letter: null,
      display: '3',
      modelAnswer: { kind: 'possible' as const, text },
      // C-review M1 (changed fixture, labelled): an open answer binds only by restating the
      // item's own text, so the item carries it. Was: '' (bound by the «السؤال 3» citation).
      questionText: 'لماذا يجف الماء في الشمس أسرع؟',
    });
    const evidence = (text = GUIDE) => ({ guideItems: [guideItem(text)] });
    const open = {
      id: 'act-open',
      type: 'activity',
      pattern: 'reasoning_challenge',
      prompt: 'السؤال 3: لماذا يجف الماء في الشمس أسرع؟',
      inputType: 'free_text',
      evaluation: 'graded',
      help: { hint: 'فكّر في الحرارة', explanation: 'شرح مولَّد' },
      authority: binding,
    };
    const openScenes = [slide([{ id: 's', type: 'speech', text: 'سؤال' }, open])];
    const graded = gradeActivityInScenes(
      openScenes as never,
      'scene-1',
      'act-open',
      'حرارة',
      false,
      {},
      evidence(),
    );
    expect(graded.result.status).toBe('pending_review');
    expect(graded.gradingContext).toEqual({
      kind: 'activity_open',
      questionText: 'السؤال 3: لماذا يجف الماء في الشمس أسرع؟',
      modelAnswer: GUIDE,
      guideAnswerKind: 'possible',
    });
    // Blank: unanswered, no context (nothing to grade).
    expect(
      gradeActivityInScenes(
        openScenes as never,
        'scene-1',
        'act-open',
        null,
        false,
        {},
        evidence(),
      ),
    ).not.toHaveProperty('gradingContext');
    // No binding (help explanation only): no context.
    const bare = [slide([{ ...open, authority: undefined }])];
    expect(
      gradeActivityInScenes(bare as never, 'scene-1', 'act-open', 'x', false, {}, evidence()),
    ).not.toHaveProperty('gradingContext');
    // Capped at 4000 characters each.
    // C-review M1 (labelled): the long prompt restates the item too.
    const long = [
      slide([{ ...open, prompt: `لماذا يجف الماء في الشمس أسرع؟ ${'س'.repeat(1000)}` }]),
    ];
    const context = gradeActivityInScenes(
      long as never,
      'scene-1',
      'act-open',
      'x',
      false,
      {},
      evidence('ج'.repeat(5000)),
    ).gradingContext!;
    expect(context.modelAnswer).toHaveLength(4000);
    // A deterministic or an ack activity never carries it.
    expect(
      gradeActivityInScenes(scenes as never, 'scene-1', 'act-1', '٥ cm', true),
    ).not.toHaveProperty('gradingContext');
    const ack = [slide([{ ...open, pattern: 'reflection', evaluation: 'ack' }])];
    expect(
      gradeActivityInScenes(ack as never, 'scene-1', 'act-open', 'x', false),
    ).not.toHaveProperty('gradingContext');
  });

  it('refuses an unknown activity and a scene that may be held (no existence leak)', () => {
    expect(() => gradeActivityInScenes(scenes as never, 'scene-1', 'nope', '5', false)).toThrow(
      /no such activity/,
    );
    const cueScene = slide([
      { id: 's-read', type: 'speech', text: 'حل المسألة.' },
      ACTIVITY,
      { id: 's-cue', type: 'speech', text: 'وقف الفيديو الحين وجرّب تحل بنفسك قبل ما نشوف الحل.' },
      { id: 's-sol', type: 'speech', text: 'الحل خمسة.' },
    ]);
    expect(() => gradeActivityInScenes([cueScene] as never, 'scene-1', 'act-1', '5', true)).toThrow(
      /no such activity/,
    );
  });
});

it('protects derived board arithmetic without altering the stored key or ordinary exercises', () => {
  const action = {
    id: 'wb-check-' + 'a'.repeat(24) + '-1',
    inputType: 'numeric',
    pattern: 'independent_application',
    key: { value: 'private' },
    prompt: 'احسب 136÷ 8',
  };
  for (const prompt of ['احسب 136÷ 8', 'احسب 131-23-90', 'أوجد القياسين. برر خطوات حلك.']) {
    const out = learnerActivityAction({ ...action, prompt });
    expect(out.prompt).toContain('التصحيح الآلي');
    expect(out.prompt).not.toMatch(/136|131/u);
    expect(out).not.toHaveProperty('key');
    expect(learnerActivityAction(out)).toEqual(out);
  }
  expect(action.key.value).toBe('private');
  expect(learnerActivityAction({ ...action, id: 'regular' }).prompt).toBe(action.prompt);
  expect(learnerActivityAction({ ...action, pattern: 'other' }).prompt).toBe(action.prompt);
});
