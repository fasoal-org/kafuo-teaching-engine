/**
 * The scene outline of an APPROVED (or pinned, now superseded) Teaching Package version,
 * read by Kafuo's runner: approved/superseded only, tenant/item scoped, structure only,
 * scenes in order.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  projectOutlineScenes,
  readApprovedOutline,
  readApprovedQuizzes,
} from '@/lib/server/teaching-package/approved-outline';
import { clearStageReleaseContextCache } from '@/lib/server/teaching-package/learner-attempt-hold';
import type { AppScene } from '@/lib/types/stage';
import type { AppDocumentOutline } from '@/lib/document-store/persistence-types';
import type { TeachingPackageVersion } from '@/lib/types/teaching-package';
import { makeSlideScene } from '../agent-runtime/_stage-fixtures';
import { whiteboardEpisodeScene } from '../fixtures/whiteboard-episode/episode-scene';

const mocks = vi.hoisted(() => ({
  readVersion: vi.fn(),
  readRetainedVersionContext: vi.fn(),
  readAllContentUnitsForVersion: vi.fn(),
  loadDocument: vi.fn(),
}));

vi.mock('@/lib/persistence/teaching-package', () => ({
  readVersion: mocks.readVersion,
  readRetainedVersionContext: mocks.readRetainedVersionContext,
  readAllContentUnitsForVersion: mocks.readAllContentUnitsForVersion,
}));
vi.mock('@/lib/server/agent-runtime/owner-scoped-documents', () => ({
  getOwnerScopedDocumentStore: async () => ({ loadDocument: mocks.loadDocument }),
}));

const G5_V3 = { key: 'g5', version: 'g5.v3' };

function slide(id: string, order: number, key: string, flowIndex: number, role?: string) {
  const base = makeSlideScene(id, 'stage-1', order, `title ${id}`) as AppScene;
  const content = base.content as Record<string, unknown>;
  if (role) content.contentRole = role;
  return {
    ...base,
    teachingStage: { key, flowIndex },
    actions: [{ id: `${id}-a`, type: 'speech', text: 'hi' }],
  } as unknown as AppScene;
}

function scenes(): AppScene[] {
  const quiz = {
    ...(makeSlideScene('q1', 'stage-1', 4, 'check') as AppScene),
    content: { type: 'quiz', questions: [{ id: 'x', answer: ['A'] }] },
    teachingStage: { key: 'outcome_check_understanding', flowIndex: 4 },
    actions: [],
  } as unknown as AppScene;
  return [
    quiz,
    slide('s2', 2, 'outcome_visual_explanations', 2, 'explanation'),
    slide('s1', 1, 'lesson_opener', 0),
    slide('s3', 3, 'outcome_worked_examples', 3, 'worked_example'),
  ];
}

function version(overrides: Partial<TeachingPackageVersion> = {}): TeachingPackageVersion {
  return {
    id: 'tpv-approved0001',
    tenantId: '7',
    learningItem: { type: 'lesson', id: '123' },
    version: 1,
    status: 'approved',
    currentStageId: 'stage-1',
    currentAttemptId: null,
    teachingModel: G5_V3,
    predecessorVersionId: null,
    supersededByVersionId: null,
    submittedStageRev: 1,
    createdAt: 0,
    updatedAt: 0,
    submittedAt: 0,
    approvedAt: 0,
    supersededAt: null,
    discardedAt: null,
    ...overrides,
  };
}

const REQUEST = {
  versionId: 'tpv-approved0001',
  tenantId: '7',
  learningItem: { type: 'lesson' as const, id: '123' },
};

describe('projectOutlineScenes', () => {
  it('sorts by order and projects structure only', () => {
    const outline = projectOutlineScenes(scenes());
    expect(outline.map((s) => s.sceneId)).toEqual(['s1', 's2', 's3', 'q1']);
    expect(outline[1]).toEqual({
      sceneId: 's2',
      order: 2,
      type: 'slide',
      title: 'title s2',
      stageKey: 'outcome_visual_explanations',
      flowIndex: 2,
      contentRole: 'explanation',
      hasNarration: true,
    });
    expect(outline[3]).toMatchObject({ type: 'quiz', contentRole: null, hasNarration: false });
    expect(JSON.stringify(outline)).not.toContain('answer');
  });

  it('projects only explicit earlier quiz links on a qualified native revision', () => {
    const quiz = {
      ...scenes()[0]!,
      type: 'quiz',
      outlineId: 'quiz-outline',
    } as AppScene;
    const native = whiteboardEpisodeScene('native', 'stage-1', 5);
    if (native.type !== 'whiteboard-episode') throw new Error('Expected native scene');
    native.outlineId = native.content.program.episodeId;
    const plan: AppDocumentOutline['outlines'] = [
      {
        id: 'quiz-outline',
        type: 'quiz',
        order: 4,
        title: 'Check',
        description: '',
        keyPoints: [],
      },
      {
        id: native.outlineId,
        type: 'whiteboard-episode',
        order: 5,
        title: native.title,
        description: '',
        keyPoints: [],
        prerequisiteQuizOutlineIds: ['quiz-outline'],
      },
    ];
    const pin = { stageId: 'stage-1', stageRevision: 7, submittedStageRevision: 7 };

    expect(projectOutlineScenes([quiz, native], pin, plan)[1]?.nativeEpisode).toMatchObject({
      stageRevision: 7,
      prerequisiteQuizSceneIds: [quiz.id],
    });
    expect(projectOutlineScenes([quiz, native], pin)[1]?.nativeEpisode).not.toHaveProperty(
      'prerequisiteQuizSceneIds',
    );
    expect(
      projectOutlineScenes([quiz, native], { ...pin, stageRevision: 8 }, plan)[1]?.nativeEpisode,
    ).toBeUndefined();
    expect(
      projectOutlineScenes([{ ...quiz, stageId: 'other' }, native], pin, plan)[1]?.nativeEpisode,
    ).toBeUndefined();
    expect(
      projectOutlineScenes([{ ...quiz, order: 6 }, native], pin, plan).find(
        ({ sceneId }) => sceneId === native.id,
      )?.nativeEpisode,
    ).toBeUndefined();
  });
});

describe('readApprovedOutline', () => {
  beforeEach(() => {
    mocks.readVersion.mockReset();
    mocks.loadDocument.mockReset();
    mocks.readRetainedVersionContext.mockReset();
    clearStageReleaseContextCache();
    mocks.readAllContentUnitsForVersion.mockResolvedValue({ lineageStatus: 'exact', units: [] });
    mocks.loadDocument.mockResolvedValue({ scenes: scenes() });
    mocks.readRetainedVersionContext.mockResolvedValue({
      inputSnapshot: {
        learningObjectives: [{ objectiveRef: '67' }, { objectiveRef: '68' }],
        teachingFlow: [{ stage: 'lesson_opener' }, { stage: 'lesson_learning_map' }],
      },
    });
  });

  it('names the held activities of each scene, and says when it does not know them', async () => {
    const held = {
      ...slide('s2', 2, 'outcome_visual_explanations', 2, 'worked_example'),
      actions: [
        { id: 'ask', type: 'speech', text: 'السؤال: كم ناتج سبعة زائد خمسة؟' },
        { id: 'try', type: 'speech', text: 'وقف الفيديو الحين وجرّب تحل بنفسك.' },
        { id: 'tell', type: 'speech', text: 'الناتج اثنا عشر.' },
      ],
    } as unknown as AppScene;
    const read = async (model: string, subjectCode = 'MATH') => {
      mocks.readVersion.mockResolvedValue(
        version({ id: 'v-' + model, teachingModel: { key: 'g5', version: model } }),
      );
      const plain = scenes().filter(({ id }) => id !== 's2');
      mocks.loadDocument.mockResolvedValue({ stage: { subjectCode }, scenes: [...plain, held] });
      const { scenes: out } = await readApprovedOutline({} as never, REQUEST);
      return Object.fromEntries(out.map((scene) => [scene.sceneId, scene.heldActivityIds]));
    };
    const known = await read('g5.v16');
    expect(known.s2).toEqual([expect.stringMatching(/^(slide_try|one_slide_check):s2$/)]);
    expect([known.s1, known.s3, known.q1]).toEqual([[], [], []]);
    // An older pinned package holds nothing, as in its own delivery.
    expect((await read('g5.v3')).s2).toEqual([]);
    // What cannot be read is not said to be free.
    clearStageReleaseContextCache();
    mocks.readAllContentUnitsForVersion.mockRejectedValue(new Error('lost'));
    expect((await read('g5.v16')).s2).toBeUndefined();
  });

  it('returns the retained objectives and flow with the ordered scenes', async () => {
    mocks.readVersion.mockResolvedValue(version());
    const result = await readApprovedOutline({} as never, REQUEST);
    expect(mocks.readVersion).toHaveBeenCalledWith({}, 'tpv-approved0001', { tenantId: '7' });
    expect(result.stageId).toBe('stage-1');
    expect(result.objectiveRefs).toEqual(['67', '68']);
    expect(result.flowStages).toEqual(['lesson_opener', 'lesson_learning_map']);
    expect(result.scenes).toHaveLength(4);
  });

  it('answers for a superseded version, so a published item keeps its pinned outline', async () => {
    mocks.readVersion.mockResolvedValue(
      version({ status: 'superseded', supersededByVersionId: 'tpv-approved0002', supersededAt: 1 }),
    );
    const result = await readApprovedOutline({} as never, REQUEST);
    expect(result.versionId).toBe('tpv-approved0001');
    expect(result.stageId).toBe('stage-1');
    expect(result.objectiveRefs).toEqual(['67', '68']);
    expect(mocks.loadDocument).toHaveBeenCalledWith('stage-1');
  });

  it.each(['draft', 'in_review', 'rejected', 'discarded'] as const)(
    'refuses a %s version and never reads its stage',
    async (status) => {
      mocks.readVersion.mockResolvedValue(version({ status }));
      await expect(readApprovedOutline({} as never, REQUEST)).rejects.toMatchObject({
        code: 'TEACHING_PACKAGE_NOT_APPROVED',
      });
      expect(mocks.loadDocument).not.toHaveBeenCalled();
    },
  );

  it('refuses another learning item', async () => {
    mocks.readVersion.mockResolvedValue(version({ learningItem: { type: 'lesson', id: '999' } }));
    await expect(readApprovedOutline({} as never, REQUEST)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('refuses a stage that is not live', async () => {
    mocks.readVersion.mockResolvedValue(version());
    mocks.loadDocument.mockResolvedValue(null);
    await expect(readApprovedOutline({} as never, REQUEST)).rejects.toMatchObject({
      code: 'STAGE_NOT_LIVE',
    });
  });
});

describe('readApprovedQuizzes (Backend saves the reviewed check questions)', () => {
  beforeEach(() => {
    mocks.readVersion.mockReset();
    mocks.loadDocument.mockReset();
  });

  it('returns the quiz Scenes only, with their keys, in order', async () => {
    const placeholder = {
      ...(makeSlideScene('q0', 'stage-1', 2, 'bank') as AppScene),
      content: { type: 'quiz', questions: [] },
      questionSource: 'bank',
      teachingStage: { key: 'outcome_check_understanding', flowIndex: 2 },
    } as unknown as AppScene;
    const quiz = {
      ...(makeSlideScene('q1', 'stage-1', 5, 'check') as AppScene),
      content: {
        type: 'quiz',
        questions: [
          {
            id: 'q_1',
            type: 'single',
            question: 'Which?',
            options: [
              { value: 'A', label: 'one' },
              { value: 'B', label: 'two' },
            ],
            answer: ['B'],
            analysis: 'because',
            points: 2,
          },
          { type: 'single', question: 'no id' },
        ],
      },
      teachingStage: { key: 'outcome_check_understanding', flowIndex: 4 },
    } as unknown as AppScene;
    mocks.readVersion.mockResolvedValue(version());
    mocks.loadDocument.mockResolvedValue({
      scenes: [quiz, slide('s1', 1, 'lesson_opener', 0), placeholder],
    });

    const result = await readApprovedQuizzes({} as never, REQUEST);

    expect(result).toEqual({
      versionId: 'tpv-approved0001',
      stageId: 'stage-1',
      scenes: [
        {
          sceneId: 'q0',
          order: 2,
          stageKey: 'outcome_check_understanding',
          flowIndex: 2,
          questionSource: 'bank',
          questions: [],
        },
        {
          sceneId: 'q1',
          order: 5,
          stageKey: 'outcome_check_understanding',
          flowIndex: 4,
          questionSource: null,
          questions: [
            {
              id: 'q_1',
              type: 'single',
              question: 'Which?',
              options: [
                { value: 'A', label: 'one' },
                { value: 'B', label: 'two' },
              ],
              answer: ['B'],
              analysis: 'because',
              points: 2,
            },
          ],
        },
      ],
    });
  });

  it.each(['draft', 'in_review'] as const)('refuses a %s version', async (status) => {
    mocks.readVersion.mockResolvedValue(version({ status }));
    await expect(readApprovedQuizzes({} as never, REQUEST)).rejects.toMatchObject({
      code: 'TEACHING_PACKAGE_NOT_APPROVED',
    });
    expect(mocks.loadDocument).not.toHaveBeenCalled();
  });
});
