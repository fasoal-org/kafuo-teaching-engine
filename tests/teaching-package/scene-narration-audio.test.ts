import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ConnectableQueryable } from '@openmaic/storage/server/reference';

import type { AppStage } from '@/lib/document-store/persistence-types';
import {
  buildSceneAlignmentBaseline,
  deriveSceneAlignment,
} from '@/lib/server/teaching-package/alignment';
import {
  NARRATION_MISSING_ISSUE_CODE,
  issuesAfterAudioRepair,
  issuesAfterNarrationRepair,
  narrationMissing,
} from '@/lib/server/teaching-package/narration-audio-issue';
import { markNarrationAudioGaps } from '@/lib/server/classroom-generation';
import {
  regenerateSceneNarrationAudio,
  type NarrationAudioDeps,
} from '@/lib/server/teaching-package/scene-narration-audio';
import type { SpeechAction } from '@/lib/types/action';
import type { AppScene, Scene } from '@/lib/types/stage';
import { whiteboardEpisodeScene } from '../fixtures/whiteboard-episode/episode-scene';

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const versionState = {
  status: 'draft' as string,
  teachingModel: undefined as { key: string; version: string } | undefined,
};
vi.mock('@/lib/persistence/teaching-package', () => ({
  readVersionById: vi.fn(async () => ({
    id: 'tpv-1',
    tenantId: 't-1',
    currentStageId: 'stage-1',
    status: versionState.status,
    ...(versionState.teachingModel ? { teachingModel: versionState.teachingModel } : {}),
  })),
}));

const storeState: { live: { scene: AppScene; rev: number } | null; running: string[] } = {
  live: null,
  running: [],
};
vi.mock('@/lib/server/teaching-package/scene-regeneration-store', () => ({
  readLiveScene: vi.fn(async () => storeState.live),
  listRunningSceneRegenerations: vi.fn(async () =>
    storeState.running.map((sceneId) => ({ sceneId, regenerationId: `tsr-${sceneId}` })),
  ),
}));

/**
 * scene-narration-audio-regeneration-plan §4: the reviewer's audio repair of
 * one Scene. Synthesis, the Stage read and the fenced write are seams; the
 * version / running-regeneration / live-Scene reads are module mocks.
 */

const GRANT = { tenantId: 't-1', versionId: 'tpv-1', stageId: 'stage-1', learnerKey: 'k' };
const AUDIO_ISSUE = {
  code: 'NARRATION_AUDIO_FAILED',
  message:
    'narration audio could not be generated for 1 of 1 spoken line(s); students will not hear the teacher voice there',
};
const stage = {
  id: 'stage-1',
  name: 'قصة مادتين',
  language: 'ar',
  subjectCode: 'CHEMISTRY',
  createdAt: 1,
  updatedAt: 1,
} as unknown as AppStage;

function quiz(actions: unknown[], extra: Record<string, unknown> = {}): AppScene {
  const scene = {
    id: 'scene-q',
    stageId: 'stage-1',
    outlineId: 'scene_8',
    order: 8,
    title: 'تحقق من فهم تطور CFCs',
    type: 'quiz',
    createdAt: 1,
    updatedAt: 1,
    content: {
      type: 'quiz',
      questions: [{ id: 'q1', type: 'short_answer', question: 'اشرح', hasAnswer: false }],
    },
    actions,
    teachingSkills: {
      primary: { skillId: 'feynman-learning', version: 'v1' },
      classification: 'instructional',
    },
    generationIssues: [AUDIO_ISSUE],
    ...extra,
  } as unknown as AppScene;
  const baseline = buildSceneAlignmentBaseline(scene, { origin: 'generation', now: 5 });
  return { ...scene, alignmentBaseline: baseline! };
}

const line = (id: string, audio?: string) => ({
  id,
  type: 'speech',
  text: `جملة ${id}`,
  ...(audio ? { audioId: audio, audioUrl: audio } : {}),
});

/** Voices the first `count` lines without audio (all when undefined). */
function synthesizer(count?: number) {
  return vi.fn(async (input: { scene: Scene }) => {
    let generated = 0;
    for (const action of input.scene.actions ?? []) {
      const speech = action as SpeechAction & { audioUrl?: string };
      if (speech.type !== 'speech' || speech.audioId) continue;
      if (count !== undefined && generated >= count) continue;
      const ref = `/api/classroom-media/stage-1/audio/tts-${speech.id}-abc.mp3`;
      speech.audioId = ref;
      speech.audioUrl = ref;
      speech.audioProvenance = {
        fingerprint: 'fp1:x',
        policyVersion: null,
        originalDigest: 'd',
        responseFormat: 'mp3',
        providerId: 'cartesia-tts',
        modelId: 'sonic-3.6',
        voice: 'reem',
        speed: 1,
        preparedDigest: 'd',
        segments: 1,
        preparedChars: 5,
        originalChars: 5,
        warningCount: 0,
        generatedAt: '2026-10-04T00:00:00.000Z',
        reason: 'initial',
      };
      generated += 1;
    }
    return { available: true, changed: generated > 0, generated, skipped: 0, failed: [] };
  });
}

function deps(overrides: Partial<NarrationAudioDeps> = {}) {
  const writes: Array<{ target: { baseRev: number }; scene: AppScene }> = [];
  const value: NarrationAudioDeps = {
    pool: {} as ConnectableQueryable,
    now: () => 99,
    loadStage: async () => stage,
    writeScene: async (_pool, target, scene) => {
      writes.push({ target, scene });
      return target.baseRev + 1;
    },
    ...overrides,
  };
  return { value, writes };
}

beforeEach(() => {
  versionState.status = 'draft';
  versionState.teachingModel = undefined;
  storeState.running = [];
  storeState.live = null;
});

describe('regenerateSceneNarrationAudio', () => {
  it.each([false, true])(
    'refuses native audio repair before the Stage read, including with audio=%s',
    async (hasAudio) => {
      const scene = whiteboardEpisodeScene('native', GRANT.stageId, 1);
      if (hasAudio)
        scene.actions![0] = {
          ...scene.actions![0]!,
          type: 'speech',
          text: 'نكتب المعادلة الأولى.',
          audioId: 'already-voiced',
        };
      const before = structuredClone(scene);
      storeState.live = { scene, rev: 7 };
      const synthesize = synthesizer();
      const loadStage = vi.fn(async () => stage);
      const { value, writes } = deps({ synthesize, loadStage });
      await expect(regenerateSceneNarrationAudio(GRANT, scene.id, value)).rejects.toMatchObject({
        code: 'SCENE_TYPE_NOT_EDITABLE',
      });
      expect(loadStage).not.toHaveBeenCalled();
      expect(synthesize).not.toHaveBeenCalled();
      expect(writes).toEqual([]);
      expect(storeState.live).toEqual({ scene: before, rev: 7 });
    },
  );

  it('voices the missing line with the package storage rule, removes the mark and keeps the scene aligned', async () => {
    const pre = quiz([{ ...line('a1'), audioInvalidated: true }]);
    storeState.live = { scene: pre, rev: 7 };
    const synthesize = synthesizer();
    const { value, writes } = deps({ synthesize });

    const result = await regenerateSceneNarrationAudio(GRANT, 'scene-q', value);

    expect(synthesize).toHaveBeenCalledTimes(1);
    expect(synthesize.mock.calls[0]![0]).toMatchObject({
      force: false,
      persist: { kind: 'audio-dir' },
      transientAttempts: 2,
      entry: 'batch',
      stage: { subjectCode: 'CHEMISTRY', language: 'ar' },
    });
    expect(writes).toHaveLength(1);
    expect(writes[0]!.target).toMatchObject({ stageId: 'stage-1', sceneId: 'scene-q', baseRev: 7 });
    expect(result).toMatchObject({ generated: 1, missing: 0, rev: 8 });
    const speech = result.scene.actions![0] as SpeechAction & { audioUrl?: string };
    expect(speech.audioId).toBe('/api/classroom-media/stage-1/audio/tts-a1-abc.mp3');
    expect(speech.audioUrl).toBe(speech.audioId);
    expect(speech.audioInvalidated).toBeUndefined();
    expect(result.scene.generationIssues).toBeUndefined();
    // Text and content untouched; the live scene object was never mutated.
    expect(speech.text).toBe('جملة a1');
    expect(result.scene.content).toEqual(pre.content);
    expect((pre.actions![0] as SpeechAction).audioId).toBeUndefined();
    // Only audio changed: the generation baseline is carried forward.
    expect(deriveSceneAlignment(result.scene)).toMatchObject({ state: 'current', aligned: true });
    expect(result.scene.alignmentBaseline).toMatchObject({
      origin: 'generation',
      establishedAt: 5,
    });
  });

  it('a partial result is saved and the mark keeps the new count', async () => {
    storeState.live = {
      scene: quiz([line('a1'), line('a2'), line('a3', '/api/classroom-media/stage-1/audio/x.mp3')]),
      rev: 3,
    };
    const { value, writes } = deps({ synthesize: synthesizer(1) });
    const result = await regenerateSceneNarrationAudio(GRANT, 'scene-q', value);
    expect(writes).toHaveLength(1);
    expect(result).toMatchObject({ generated: 1, missing: 1 });
    expect(result.scene.generationIssues).toEqual([
      {
        code: 'NARRATION_AUDIO_FAILED',
        message:
          'narration audio could not be generated for 1 of 3 spoken line(s); students will not hear the teacher voice there',
      },
    ]);
  });

  it('keeps the other issues of the scene', async () => {
    const other = { code: 'SPEECH_REGISTER_NONCOMPLIANT', message: 'register' };
    storeState.live = {
      scene: quiz([line('a1')], { generationIssues: [other, AUDIO_ISSUE] }),
      rev: 1,
    };
    const { value } = deps({ synthesize: synthesizer() });
    const result = await regenerateSceneNarrationAudio(GRANT, 'scene-q', value);
    expect(result.scene.generationIssues).toEqual([other]);
  });

  it('nothing voiced → NARRATION_AUDIO_GENERATION_FAILED and nothing written', async () => {
    storeState.live = { scene: quiz([line('a1')]), rev: 1 };
    const { value, writes } = deps({ synthesize: synthesizer(0) });
    await expect(regenerateSceneNarrationAudio(GRANT, 'scene-q', value)).rejects.toMatchObject({
      code: 'NARRATION_AUDIO_GENERATION_FAILED',
      status: 502,
    });
    expect(writes).toHaveLength(0);
  });

  it('a provider error → NARRATION_AUDIO_GENERATION_FAILED and nothing written', async () => {
    storeState.live = { scene: quiz([line('a1')]), rev: 1 };
    const synthesize = vi.fn(async () => {
      throw new Error('timeout');
    });
    const { value, writes } = deps({ synthesize });
    await expect(regenerateSceneNarrationAudio(GRANT, 'scene-q', value)).rejects.toMatchObject({
      code: 'NARRATION_AUDIO_GENERATION_FAILED',
    });
    expect(writes).toHaveLength(0);
  });

  it('an unavailable subject route → NARRATION_AUDIO_UNAVAILABLE and nothing written', async () => {
    storeState.live = { scene: quiz([line('a1')]), rev: 1 };
    const synthesize = vi.fn(async () => ({
      available: false,
      changed: false,
      generated: 0,
      skipped: 0,
      failed: [],
    }));
    const { value, writes } = deps({ synthesize });
    await expect(regenerateSceneNarrationAudio(GRANT, 'scene-q', value)).rejects.toMatchObject({
      code: 'NARRATION_AUDIO_UNAVAILABLE',
      status: 503,
    });
    expect(writes).toHaveLength(0);
  });

  it("hands the Stage's frozen configured route to synthesis, so a repaired slide keeps the lesson voice", async () => {
    storeState.live = { scene: quiz([line('a1')]), rev: 1 };
    const ttsRoute = {
      routeId: 'configured',
      providerId: 'cartesia-tts',
      modelId: 'sonic-3.6',
      voiceId: '92f27ee5-d8b9-4c0a-a0c2-f401f6ab0a72',
      language: 'ar',
      settingKey: 'teaching_tts.route.CHEMISTRY',
    };
    const synthesize = synthesizer();
    const { value } = deps({
      synthesize,
      loadStage: async () => ({ ...stage, ttsRoute }) as unknown as AppStage,
    });
    await regenerateSceneNarrationAudio(GRANT, 'scene-q', value);
    expect(synthesize.mock.calls[0]![0]).toMatchObject({ stage: { ttsRoute } });
    // A Stage without one passes no route at all (the default table).
    const legacy = synthesizer();
    storeState.live = { scene: quiz([line('a1')]), rev: 1 };
    await regenerateSceneNarrationAudio(GRANT, 'scene-q', deps({ synthesize: legacy }).value);
    expect(legacy.mock.calls[0]![0]).not.toHaveProperty('stage.ttsRoute');
  });

  it('GT-10: a re-voice of a g5.v16 package records measured durations as full generation does; pinned versions do not', async () => {
    const asked = async (teachingModel?: { key: string; version: string }) => {
      versionState.teachingModel = teachingModel;
      storeState.live = { scene: quiz([line('a1')]), rev: 1 };
      const synthesize = synthesizer();
      await regenerateSceneNarrationAudio(GRANT, 'scene-q', deps({ synthesize }).value);
      return (synthesize.mock.calls[0]![0] as { recordMeasuredDuration?: boolean })
        .recordMeasuredDuration;
    };
    expect(await asked({ key: 'g5', version: 'g5.v16' })).toBe(true);
    expect(await asked({ key: 'g5', version: 'g5.v15' })).toBeUndefined();
    expect(await asked()).toBeUndefined();
  });

  it('LOW-1: a reviewer run signal reaches synthesis; aborted, nothing is written (absent, exactly as before)', async () => {
    storeState.live = { scene: quiz([line('a1')]), rev: 1 };
    const controller = new AbortController();
    const inner = synthesizer();
    const synthesize = vi.fn(async (input: Parameters<typeof inner>[0]) => {
      const summary = await inner(input);
      controller.abort(); // the review run is evicted while the audio is made
      return summary;
    });
    const { value, writes } = deps({ synthesize: synthesize as never, signal: controller.signal });
    await expect(regenerateSceneNarrationAudio(GRANT, 'scene-q', value)).rejects.toMatchObject({
      code: 'ABORTED',
    });
    expect(synthesize.mock.calls[0]![0]).toMatchObject({ signal: controller.signal });
    expect(writes).toHaveLength(0);
    // The editor's own audio repair passes no signal and writes as before.
    storeState.live = { scene: quiz([line('a1')]), rev: 1 };
    const editor = synthesizer();
    const plain = deps({ synthesize: editor });
    await regenerateSceneNarrationAudio(GRANT, 'scene-q', plain.value);
    expect(editor.mock.calls[0]![0]).not.toHaveProperty('signal');
    expect(plain.writes).toHaveLength(1);
  });

  it('LOW-4: synthesis that throws because the run was evicted reports ABORTED, not a generation failure', async () => {
    storeState.live = { scene: quiz([line('a1')]), rev: 1 };
    const controller = new AbortController();
    const synthesize = vi.fn(async () => {
      controller.abort();
      throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    });
    const { value, writes } = deps({ synthesize, signal: controller.signal });
    await expect(regenerateSceneNarrationAudio(GRANT, 'scene-q', value)).rejects.toMatchObject({
      code: 'ABORTED',
    });
    expect(writes).toHaveLength(0);
    // Without a signal, the same throw keeps today's code.
    storeState.live = { scene: quiz([line('a1')]), rev: 1 };
    const failing = vi.fn(async () => {
      throw new Error('timeout');
    });
    await expect(
      regenerateSceneNarrationAudio(GRANT, 'scene-q', deps({ synthesize: failing }).value),
    ).rejects.toMatchObject({ code: 'NARRATION_AUDIO_GENERATION_FAILED' });
  });

  it('refuses while a regeneration of the same scene is running, before any synthesis', async () => {
    storeState.live = { scene: quiz([line('a1')]), rev: 1 };
    storeState.running = ['scene-q'];
    const synthesize = synthesizer();
    const { value } = deps({ synthesize });
    await expect(regenerateSceneNarrationAudio(GRANT, 'scene-q', value)).rejects.toMatchObject({
      code: 'SCENE_REGENERATION_IN_PROGRESS',
    });
    expect(synthesize).not.toHaveBeenCalled();
  });

  it('refuses a version that is not editable, before any synthesis', async () => {
    versionState.status = 'approved';
    storeState.live = { scene: quiz([line('a1')]), rev: 1 };
    const synthesize = synthesizer();
    const { value } = deps({ synthesize });
    await expect(regenerateSceneNarrationAudio(GRANT, 'scene-q', value)).rejects.toMatchObject({
      code: 'STAGE_LOCKED',
    });
    expect(synthesize).not.toHaveBeenCalled();
  });

  it('an unknown scene → SCENE_NOT_FOUND', async () => {
    const { value } = deps({ synthesize: synthesizer() });
    await expect(regenerateSceneNarrationAudio(GRANT, 'nope', value)).rejects.toMatchObject({
      code: 'SCENE_NOT_FOUND',
    });
  });

  it('a revision conflict at the write surfaces as-is', async () => {
    storeState.live = { scene: quiz([line('a1')]), rev: 1 };
    const { TeachingPackageError } = await import('@/lib/server/teaching-package/errors');
    const { value } = deps({
      synthesize: synthesizer(),
      writeScene: async () => {
        throw new TeachingPackageError('SCENE_REVISION_CONFLICT', 'changed elsewhere');
      },
    });
    await expect(regenerateSceneNarrationAudio(GRANT, 'scene-q', value)).rejects.toMatchObject({
      code: 'SCENE_REVISION_CONFLICT',
      status: 409,
    });
  });

  it('a scene already stale stays stale (its baseline is never carried forward)', async () => {
    const aligned = quiz([line('a1')]);
    const edited = { ...aligned, title: 'عنوان عدّله المراجع' } as AppScene;
    expect(deriveSceneAlignment(edited).aligned).toBe(false);
    storeState.live = { scene: edited, rev: 1 };
    const { value } = deps({ synthesize: synthesizer() });
    const result = await regenerateSceneNarrationAudio(GRANT, 'scene-q', value);
    expect(result.scene.alignmentBaseline).toEqual(aligned.alignmentBaseline);
    expect(deriveSceneAlignment(result.scene)).toMatchObject({ state: 'stale' });
  });

  it('every line already voiced and the mark still present → only the mark is removed', async () => {
    storeState.live = {
      scene: quiz([line('a1', '/api/classroom-media/stage-1/audio/x.mp3')]),
      rev: 4,
    };
    const { value, writes } = deps({ synthesize: synthesizer() });
    const result = await regenerateSceneNarrationAudio(GRANT, 'scene-q', value);
    expect(writes).toHaveLength(1);
    expect(result).toMatchObject({ generated: 0, missing: 0 });
    expect(result.scene.generationIssues).toBeUndefined();
  });

  it('nothing missing and no mark → nothing written', async () => {
    storeState.live = {
      scene: quiz([line('a1', '/api/classroom-media/stage-1/audio/x.mp3')], {
        generationIssues: undefined,
      }),
      rev: 4,
    };
    const { value, writes } = deps({ synthesize: synthesizer() });
    const result = await regenerateSceneNarrationAudio(GRANT, 'scene-q', value);
    expect(writes).toHaveLength(0);
    expect(result.rev).toBe(4);
  });
});

describe('issuesAfterAudioRepair', () => {
  it('removes the audio mark when nothing is missing and drops an empty list', () => {
    expect(issuesAfterAudioRepair([AUDIO_ISSUE], { spoken: 2, missing: 0 })).toBeUndefined();
  });
});

describe('NARRATION_MISSING (21 Nov 2026)', () => {
  const slideOf = (id: string, actions: unknown[]) =>
    ({ id, type: 'slide', title: 'شريحة', actions }) as unknown as Scene;
  const speech = (text: string | null, audioId?: string) =>
    ({ type: 'speech', text, ...(audioId ? { audioId } : {}) }) as unknown as SpeechAction;

  it('a narrated slide with no spoken line at all is marked; a quiz scene is not', () => {
    const silent = slideOf('silent', []);
    const quiz = { id: 'quiz', type: 'quiz', title: 'اختبار', actions: [] } as unknown as Scene;
    const voiced = slideOf('voiced', [speech('جملة', 'audio-1')]);
    type Issues = ReadonlyArray<{ code: string; message: string }> | undefined;
    const written: Array<[string, Issues]> = [];
    const tracked = (scene: Scene) => {
      let issues: Issues;
      return {
        scene,
        read: () => issues,
        write(value: Issues) {
          issues = value;
          written.push([scene.id, value]);
        },
      };
    };
    const trackedScenes = [silent, quiz, voiced].map(tracked);
    const store = {
      getState: () => ({
        scenes: trackedScenes.map((entry) => ({
          ...entry.scene,
          get generationIssues() {
            return entry.read();
          },
          set generationIssues(value: Issues) {
            entry.write(value);
          },
        })),
      }),
    };
    markNarrationAudioGaps(store as never, [silent, quiz, voiced]);

    // Only the silent slide is marked; the quiz and the voiced slide are not.
    expect(written).toHaveLength(1);
    expect(written[0]![0]).toBe('silent');
    expect(written[0]![1]!.map((issue) => issue.code)).toEqual([NARRATION_MISSING_ISSUE_CODE]);
  });

  it('narrationMissing: a slide without a spoken line; not a quiz, not a voiced slide', () => {
    expect(narrationMissing(slideOf('a', []))).toBe(true);
    expect(narrationMissing(slideOf('b', [speech(null)]))).toBe(true);
    expect(narrationMissing({ id: 'c', type: 'quiz', actions: [] } as never)).toBe(false);
    expect(narrationMissing(slideOf('d', [speech('نص')]))).toBe(false);
  });

  it('issuesAfterNarrationRepair clears NARRATION_MISSING once the scene speaks, and keeps it otherwise', () => {
    const marked = [{ code: NARRATION_MISSING_ISSUE_CODE, message: 'silent' }];
    expect(issuesAfterNarrationRepair(marked, slideOf('a', [speech('نص', 'a1')]))).toBeUndefined();
    const kept = issuesAfterNarrationRepair(marked, slideOf('b', []));
    expect(kept!.map((issue) => issue.code)).toEqual([NARRATION_MISSING_ISSUE_CODE]);
    // The audio mark still round-trips beside it.
    const both = issuesAfterNarrationRepair([], slideOf('c', [speech('نص')]));
    expect(both!.map((issue) => issue.code)).toEqual(['NARRATION_AUDIO_FAILED']);
  });
});
