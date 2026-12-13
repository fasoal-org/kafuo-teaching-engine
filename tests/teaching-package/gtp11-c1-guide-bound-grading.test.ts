/**
 * GTP fix-plan V1.1 C1 (contract K7): grading only through a binding (g5.v16 only).
 * - An open written answer (`graded`) is gradable only when it is bound (C2 `authority`) to
 *   a teacher-guide item with a written model answer (`proof` | `possible`, never a
 *   `figure`) that its prompt cites or restates. The gate keeps such an activity graded and
 *   writes the canonical binding; an unbound one stays unauthoritative.
 * - At grade time the backend's grading context carries THAT item's guide answer as
 *   `modelAnswer` and `guideAnswerKind`; never the generated `help.explanation`. An unbound
 *   `graded` activity sends no context at all (the backend keeps it pending review).
 * Pure: stubs only, no model call.
 */
import { describe, expect, it } from 'vitest';

import type { Action, ActivityAction } from '@openmaic/dsl';

import { activityGateFor } from '@/lib/server/teaching-package/activity-generation-gate';
import {
  verifyActivityBinding,
  type BindableGuideItem,
} from '@/lib/server/teaching-package/activity-key-authority';
import { LESSON_BUDGET_V16_TEACHING_MODEL } from '@/lib/server/teaching-package/book-coverage';
import type { GuideAnswerGuard } from '@/lib/server/teaching-package/guide-answer-guard';
import { gradeActivityInScenes } from '@/lib/server/teaching-package/learner-activity';
import type { SceneOutline } from '@/lib/types/generation';

const V16 = { key: LESSON_BUDGET_V16_TEACHING_MODEL.key, version: 'g5.v16' };
const slide = { id: 'o1', type: 'slide', title: 'T', order: 1 } as unknown as SceneOutline;
const GUIDE_PROOF = 'بما أن الزاويتين متقابلتان بالرأس فهما متطابقتان.';

const proofItem = (over: Partial<BindableGuideItem> = {}): BindableGuideItem => ({
  contentUnitId: 'u-1',
  number: 3,
  letter: null,
  display: '3',
  modelAnswer: { kind: 'proof', text: GUIDE_PROOF },
  questionText: 'برهن أن الزاويتين المتقابلتين بالرأس متطابقتان',
  ...over,
});

const openActivity = (over: Record<string, unknown> = {}): ActivityAction =>
  ({
    id: 'a1',
    type: 'activity',
    pattern: 'reasoning_challenge',
    // C-review M1 (changed fixture, labelled): an open answer binds only by restating the
    // item's own text. Was: 'اكتب برهان السؤال 3 بخطواته.' (a citation alone).
    prompt: 'السؤال 3: برهن أن الزاويتين المتقابلتين بالرأس متطابقتان',
    inputType: 'free_text',
    evaluation: 'graded',
    help: { explanation: 'شرح مولَّد لا يُرسل للمصحح' },
    authority: { source: 'guide_item', item: '3' },
    ...over,
  }) as unknown as ActivityAction;

const guardOf = (items: BindableGuideItem[]) =>
  ({
    planOf: (id: string) =>
      id === 'o1'
        ? {
            role: 'try',
            modelAnswers: items.map((entry) => ({ ...entry, label: entry.display })),
          }
        : undefined,
    checkNarration: () => [],
    itemQuestionText: (resolved: { display: string }) =>
      items.find((entry) => entry.display === resolved.display)?.questionText ?? '',
  }) as unknown as GuideAnswerGuard;

describe('C1 verifyActivityBinding: an open written answer bound to a guide model answer', () => {
  it('binds a proof or possible item the prompt restates (C-review M1: a citation alone does not)', () => {
    expect(
      verifyActivityBinding(openActivity({ prompt: 'اكتب برهان السؤال 3 بخطواته.' }), [
        proofItem(),
      ]),
    ).toBeNull();
    expect(verifyActivityBinding(openActivity(), [proofItem()])).toMatchObject({
      authority: 'teacher_guide',
      binding: { source: 'guide_item', unitId: 'u-1', number: 3 },
    });
    const possible = proofItem({ modelAnswer: { kind: 'possible', text: 'إجابة ممكنة' } });
    expect(verifyActivityBinding(openActivity(), [possible])).not.toBeNull();
  });

  it('never a figure, an unnamed item, a keyed-only item or no binding', () => {
    const figure = proofItem({
      modelAnswer: {
        kind: 'figure',
        image: { checksumSha256: 'x', mimeType: 'image/png', sizeBytes: 1 },
      },
    });
    expect(verifyActivityBinding(openActivity(), [figure])).toBeNull();
    expect(
      verifyActivityBinding(openActivity({ prompt: 'اكتب برهانًا بخطواته.' }), [proofItem()]),
    ).toBeNull();
    expect(
      verifyActivityBinding(openActivity(), [
        proofItem({ modelAnswer: undefined, answer: { type: 'text', value: 'x' } }),
      ]),
    ).toBeNull();
    expect(verifyActivityBinding(openActivity({ authority: undefined }), [proofItem()])).toBeNull();
  });
});

describe('C1 at the gate (g5.v16): a bound open answer stays graded', () => {
  it('no finding, the canonical binding written; an unbound one is unauthoritative', () => {
    const gate = activityGateFor(V16, 'PHYSICS', guardOf([proofItem()]), slide)!;
    const bound = openActivity();
    expect(gate.check([bound as Action])).toEqual([]);
    expect(bound.authority).toEqual({ source: 'guide_item', unitId: 'u-1', number: 3 });
    const unbound = openActivity({ authority: undefined });
    expect(gate.check([unbound as Action]).map((finding) => finding.code)).toEqual([
      'ACTIVITY_GRADED_UNAUTHORITATIVE',
    ]);
  });
});

describe('C1 at grade time (K7): the bound guide answer, never help.explanation', () => {
  const sceneWith = (act: ActivityAction) =>
    [
      {
        id: 'scene-1',
        type: 'slide',
        title: 'T',
        sourceContentUnitIds: ['u-1'],
        content: { type: 'slide', canvas: { elements: [{ id: 'el', type: 'text' }] } },
        actions: [{ id: 's', type: 'speech', text: 'نص' }, act],
      },
    ] as never;
  const canonical = { source: 'guide_item', unitId: 'u-1', number: 3 };
  const grade = (act: ActivityAction) =>
    gradeActivityInScenes(
      sceneWith(act),
      'scene-1',
      'a1',
      'برهاني',
      false,
      {},
      {
        guideItems: [proofItem()],
      },
    );

  it('a bound proof item: modelAnswer = the guide proof, guideAnswerKind = proof', () => {
    const graded = grade(openActivity({ authority: canonical }));
    expect(graded.result.status).toBe('pending_review');
    expect(graded.gradingContext).toEqual({
      kind: 'activity_open',
      // C-review M1 (changed with the fixture prompt, labelled).
      questionText: 'السؤال 3: برهن أن الزاويتين المتقابلتين بالرأس متطابقتان',
      modelAnswer: GUIDE_PROOF,
      guideAnswerKind: 'proof',
    });
  });

  it('an unbound or forged graded activity sends no grading context', () => {
    expect(grade(openActivity({ authority: undefined })).gradingContext).toBeUndefined();
    expect(
      grade(openActivity({ authority: { ...canonical, number: 4 } })).gradingContext,
    ).toBeUndefined();
  });
});

// GTP fix-plan V1.1 C1: a true/false activity is bound to a guide `bool` item only when its
// statement RESTATES the book's own statement (no added or dropped negation): citing the
// item's label is not enough (an altered statement would flip the answer).
describe('C1 true/false: bound to a guide bool item that the statement restates', () => {
  const STATEMENT = 'الزاويتان المتقابلتان بالرأس متطابقتان دائما';
  const boolItem = (value: boolean): BindableGuideItem => ({
    contentUnitId: 'u-1',
    number: 2,
    letter: null,
    display: '2',
    answer: { type: 'bool', value },
    questionText: STATEMENT,
  });
  const tf = (over: Record<string, unknown> = {}): ActivityAction =>
    ({
      id: 'a1',
      type: 'activity',
      pattern: 'understanding_check',
      prompt: `صح أم خطأ: ${STATEMENT}`,
      inputType: 'true_false',
      evaluation: 'deterministic',
      key: { kind: 'true_false', value: true },
      authority: { source: 'guide_item', item: '2' },
      ...over,
    }) as unknown as ActivityAction;

  it('a restated statement whose key is the guide value is teacher_guide authority', () => {
    expect(verifyActivityBinding(tf(), [boolItem(true)])).toMatchObject({
      authority: 'teacher_guide',
      binding: { source: 'guide_item', unitId: 'u-1', number: 2 },
    });
  });

  it('cited but not restated, negation flipped, another value or no binding: none', () => {
    expect(
      verifyActivityBinding(tf({ prompt: 'السؤال 2: الزاويتان متكاملتان دائما' }), [
        boolItem(true),
      ]),
    ).toBeNull();
    expect(
      verifyActivityBinding(tf({ prompt: `صح أم خطأ: ليس ${STATEMENT}` }), [boolItem(true)]),
    ).toBeNull();
    expect(verifyActivityBinding(tf(), [boolItem(false)])).toBeNull();
    expect(verifyActivityBinding(tf({ authority: undefined }), [boolItem(true)])).toBeNull();
  });

  it('grades through the stored binding', () => {
    const scenes = [
      {
        id: 'scene-1',
        type: 'slide',
        title: 'T',
        sourceContentUnitIds: ['u-1'],
        content: { type: 'slide', canvas: { elements: [{ id: 'el', type: 'text' }] } },
        actions: [
          { id: 's', type: 'speech', text: 'نص' },
          tf({ authority: { source: 'guide_item', unitId: 'u-1', number: 2 } }),
        ],
      },
    ] as never;
    const status = (response: string) =>
      gradeActivityInScenes(
        scenes,
        'scene-1',
        'a1',
        response,
        false,
        {},
        {
          guideItems: [boolItem(true)],
        },
      ).result.status;
    expect(status('true')).toBe('correct');
    expect(status('false')).toBe('incorrect');
  });
});
