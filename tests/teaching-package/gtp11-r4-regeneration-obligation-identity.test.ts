/**
 * GTP final closure (fix pass, round 4 · third independent review, finding 1), g5.v16 only:
 * "editor save, then Regenerate slide" must keep a required-assessment obligation by WHAT IT
 * COVERS, as the editor path does since round 3 — never by a count.
 *
 * A slide holds two required assessments (book items 1A and 1B). An editor save that drops
 * 1A's stores the mark listing `[1A]`. Regeneration used to read "the persisted list, then
 * the stored activities beyond its length", so 1B's stored assessment was not an obligation
 * of the regenerated slide: a narration carrying only 1A came out clean and 1B was gone.
 *
 * The real `regenerateOneScene` with a stubbed model; the mark is the one the real editor
 * derivation (`enforceSceneAuthority`, `save`) stores.
 */
import { describe, expect, it, vi } from 'vitest';

import type { Action } from '@openmaic/dsl';
import type { SceneOutline } from '@openmaic/generation';

import type { AppDocumentOutline, AppStage } from '@/lib/document-store/persistence-types';
import {
  ACTIVITY_AUTHORITY_MISSING_CODE,
  activityGateFor,
} from '@/lib/server/teaching-package/activity-generation-gate';
import {
  enforceSceneAuthority,
  type AuthorityScene,
  type SceneAuthorityInputs,
} from '@/lib/server/teaching-package/assessment-authority';
import {
  guideAnswerContextOf,
  guideAnswerGuardFor,
} from '@/lib/server/teaching-package/guide-answer-context';
import { regenerateOneScene } from '@/lib/server/teaching-package/regenerate-one-scene';
import type { AppScene } from '@/lib/types/stage';

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const V16 = { key: 'g5', version: 'g5.v16' };
const STAGE_ID = 'stage-r4';
const stage = {
  id: STAGE_ID,
  name: 'Stage R4',
  createdAt: 1,
  updatedAt: 1,
  language: 'ar',
  subjectCode: 'PHYSICS',
} as unknown as AppStage;

const outline = {
  id: 'o1',
  type: 'slide',
  title: 'تطبيق مستقل',
  description: 'تطبيق مستقل على المربع',
  keyPoints: ['محيط المربع'],
  order: 1,
  slideType: 'content',
  contentRole: 'check_understanding',
  sourceContentUnitIds: ['u-1'],
} as unknown as SceneOutline;

const outlineSnapshot = {
  outlines: [outline],
  createdAt: 1,
  updatedAt: 1,
} as unknown as AppDocumentOutline;

const guideAnswers = guideAnswerContextOf({
  teachingModel: V16,
  snapshot: {
    bookStructure: {
      templateVersionId: '3',
      rules: [],
      units: [
        {
          contentUnitId: 'u-1',
          kind: 'UNDERSTANDING_CHECK',
          element: 'try_it' as const,
          required: true,
          partIndex: 1,
        },
      ],
    },
    teacherGuide: {
      guideId: 'tg-r4',
      items: [
        {
          contentUnitId: 'u-1',
          label: '1A',
          status: 'approved',
          answer: { type: 'number', value: 12, unit: 'سم' },
        },
        {
          contentUnitId: 'u-1',
          label: '1B',
          status: 'approved',
          answer: { type: 'number', value: 20, unit: 'سم' },
        },
      ],
    },
  } as never,
  units: [
    {
      unitId: 'u-1',
      normalizedText:
        '1A) أوجد طول ضلع المربع الذي محيطه 48 سم.\n1B) أوجد محيط المربع الذي طول ضلعه 5 سم.',
    },
  ] as never,
  language: 'ar',
})!;

const speech = { id: 's1', type: 'speech', text: 'نطبّق على سؤالين من الكتاب.' } as Action;

const R1 = {
  id: 'act-1a',
  type: 'activity',
  pattern: 'independent_application',
  prompt: 'حل السؤال 1A: ما طول ضلع المربع؟',
  inputType: 'numeric',
  evaluation: 'deterministic',
  key: { kind: 'numeric', value: '12', unit: 'سم' },
  authority: { source: 'guide_item', unitId: 'u-1', number: 1, letter: 'A' },
} as unknown as Action;

const R2 = {
  id: 'act-1b',
  type: 'activity',
  pattern: 'independent_application',
  prompt: 'حل السؤال 1B: ما محيط المربع؟',
  inputType: 'numeric',
  evaluation: 'deterministic',
  key: { kind: 'numeric', value: '20', unit: 'سم' },
  authority: { source: 'guide_item', unitId: 'u-1', number: 1, letter: 'B' },
} as unknown as Action;

const sceneWith = (actions: Action[]): AppScene =>
  ({
    id: 's1',
    stageId: STAGE_ID,
    outlineId: 'o1',
    order: 1,
    title: 'تطبيق مستقل',
    type: 'slide',
    createdAt: 1,
    updatedAt: 1,
    sourceContentUnitIds: ['u-1'],
    content: {
      type: 'slide',
      contentRole: 'explanation',
      contentKind: 'concept',
      canvas: { id: 'c1', type: 'content', elements: [], viewportSize: 1000 },
    },
    actions,
  }) as unknown as AppScene;

/** The slide's own bindable guide items, as the regeneration gate and the editor fence read them. */
const bindable =
  activityGateFor(V16, 'PHYSICS', guideAnswerGuardFor(guideAnswers, [outline]), outline)
    ?.bindableItems ?? [];

const inputs: SceneAuthorityInputs = {
  teachingModel: V16,
  subjectCode: 'PHYSICS',
  bindable: () => bindable,
  outline: { sourceContentUnitIds: ['u-1'] },
};

/** What the editor route stores for a save of `written` over `stored`. */
const editorSave = (stored: AppScene, written: AppScene): AppScene =>
  enforceSceneAuthority(
    stored as unknown as AuthorityScene,
    written as unknown as AuthorityScene,
    inputs,
    'save',
  ).scene as unknown as AppScene;

/** What Submit / Approve derive from the persisted slide. */
const openAtSubmit = (scene: AppScene) =>
  enforceSceneAuthority(
    scene as unknown as AuthorityScene,
    scene as unknown as AuthorityScene,
    inputs,
    'check',
  ).unsatisfied.map((obligation) => obligation.taskIdentity);

const regenerate = async (scene: AppScene, modelActions: Action[]) => {
  const generateActions = vi.fn(async () => modelActions);
  const result = await regenerateOneScene({
    scene,
    scenes: [scene],
    stage,
    outlineSnapshot,
    instruction: 'Clarify wording',
    teachingModel: V16,
    guideAnswers,
    governed: {
      flowContext: {
        teachingModelKey: 'g5',
        teachingModelVersion: 'g5.v16',
        stageKey: 'outcome_check_understanding',
        flowIndex: 2,
        instructions: 'Check independent application.',
      } as never,
      resolvedSkills: [],
      teachingModel: V16,
    },
    aiCallFor: () => async () => '',
    registerPolicy: null,
    refuseFallbackActions: true,
    narrationOnly: true,
    generateActions: generateActions as never,
    now: () => 42,
  });
  if (!result.ok) throw new Error(JSON.stringify(result));
  return { scene: result.scene as AppScene, calls: generateActions.mock.calls.length };
};

const missingMark = (scene: AppScene) =>
  (scene.generationIssues ?? []).find((issue) => issue.code === ACTIVITY_AUTHORITY_MISSING_CODE);

const openIdentities = (scene: AppScene) =>
  (missingMark(scene)?.requiredObligations ?? []).map((entry) => entry.taskIdentity).sort();

describe('round 4: regeneration keeps required-assessment obligations by identity (g5.v16)', () => {
  it('control: both book items are bound, verified assessments of the slide', () => {
    expect(bindable.map((item) => item.display).sort()).toEqual(['1A', '1B']);
    expect(openAtSubmit(sceneWith([speech, R1, R2]))).toEqual([]);
  });

  it('editor save [R2], then a regeneration that carries only 1A: the 1B obligation stays', async () => {
    const stored = sceneWith([speech, R1, R2]);
    const saved = editorSave(stored, sceneWith([speech, R2]));
    expect(openIdentities(saved)).toEqual(['guide_item:u-1:1:A']);

    const { scene, calls } = await regenerate(saved, [speech, R1]);

    // One re-ask at most (the model is asked again once, never twice).
    expect(calls).toBeLessThanOrEqual(2);
    expect(missingMark(scene)).toBeDefined();
    expect(openIdentities(scene)).toEqual(['guide_item:u-1:1:B']);
    // What Submit reads from the regenerated slide: still held.
    expect(openAtSubmit(scene)).toEqual(['guide_item:u-1:1:B']);
  });

  it('untouched [R1, R2], then a regeneration that carries only one of them: the other stays', async () => {
    const onlyA = await regenerate(sceneWith([speech, R1, R2]), [speech, R1]);
    expect.soft(openIdentities(onlyA.scene)).toEqual(['guide_item:u-1:1:B']);
    expect.soft(openAtSubmit(onlyA.scene)).toEqual(['guide_item:u-1:1:B']);

    // The mark must name the item that is really gone: a mark naming the one still there is
    // answered by it, and Submit would read the slide as clean.
    const onlyB = await regenerate(sceneWith([speech, R1, R2]), [speech, R2]);
    expect.soft(openIdentities(onlyB.scene)).toEqual(['guide_item:u-1:1:A']);
    expect.soft(openAtSubmit(onlyB.scene)).toEqual(['guide_item:u-1:1:A']);
  });

  it('editor save [R2], then a regeneration that carries both: nothing is open (a valid repair clears)', async () => {
    const saved = editorSave(sceneWith([speech, R1, R2]), sceneWith([speech, R2]));

    const { scene, calls } = await regenerate(saved, [speech, R1, R2]);

    expect(calls).toBe(1);
    expect(missingMark(scene)).toBeUndefined();
    expect(openAtSubmit(scene)).toEqual([]);
  });
});
