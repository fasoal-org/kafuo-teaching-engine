import { randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { readStageFreshnessManifest } from '@openmaic/storage';
import { NextRequest } from 'next/server';
import {
  whiteboardSegmentMapIssues,
  type WhiteboardProgram,
  type WhiteboardProgramSentence,
} from '@openmaic/dsl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppStage } from '@/lib/document-store/persistence-types';
import { readSpeechConfig } from '@/lib/server/speech/config';
import { episodeSentenceTimeMap } from '@/lib/server/speech/episode-alignment';
import {
  prepareTeachingVoice,
  prepareEpisodeNarration,
} from '@/lib/server/speech/episode-narration';
import { prepareNarration } from '@/lib/server/speech/prepare';
import { planEpisodeSentenceSegments } from '@/lib/server/speech/narration-synthesis';
import { rewriteSavedWhiteboardSentence } from '@/lib/server/teaching-package/whiteboard-episode/narration-edit';
import { buildWhiteboardEpisodeTimeline } from '@/lib/server/teaching-package/whiteboard-episode/timeline';
import type { AppScene, Scene } from '@/lib/types/stage';
import type { LegacySpeechAction } from '@/lib/types/action';
import { makeDocument } from '../agent-runtime/_stage-fixtures';

const { generateTTS, startUsage, finishUsage } = vi.hoisted(() => ({
  generateTTS: vi.fn(),
  startUsage: vi.fn(async () => ({ id: 'observed-provider-call' })),
  finishUsage: vi.fn(async () => {}),
}));
vi.mock('@/lib/persistence/generation-usage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/persistence/generation-usage')>()),
  startGenerationUsage: startUsage,
  finishGenerationUsage: finishUsage,
}));
vi.mock('@/lib/audio/tts-providers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audio/tts-providers')>()),
  generateTTS,
}));
vi.mock('@/lib/server/usage-storage', () => ({ recordGenerationUsage: vi.fn() }));
vi.mock('@/lib/server/provider-config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/provider-config')>()),
  getServerTTSProviders: () => ({ 'openai-tts': { disabled: false } }),
  resolveTTSApiKey: () => 'test-key',
  resolveTTSBaseUrl: () => undefined,
  resolveTTSModel: () => 'gpt-4o-mini-tts',
}));

const input: Omit<Parameters<typeof prepareNarration>[0], 'text'> = {
  stage: { subjectCode: 'MATH', language: 'ar-SA' },
  config: readSpeechConfig({
    SCIENTIFIC_TTS_MODE: 'on',
    SCIENTIFIC_TTS_SUBJECTS: 'MATH',
    SATTS_ALLOW_EXPERIMENTAL: 'true',
    TTS_AR_PROVIDER: 'openai-tts',
    TTS_AR_MODEL: 'gpt-4o-mini-tts-2025-12-15',
    TTS_AR_VOICE: 'marin',
  }),
  fallback: { providerId: 'openai-tts', modelId: 'gpt-4o-mini-tts', voice: 'alloy', speed: 1 },
  governedCredentials: () => ({ available: true, apiKey: 'test-key' }),
  route: null,
};

function program(first: WhiteboardProgramSentence[], second: WhiteboardProgramSentence[]) {
  return {
    episodeId: 'episode-1',
    title: 'معادلة بسيطة',
    lang: 'ar-SA',
    steps: [first, [], second].map((sentences, index) => ({
      id: `step-${index + 1}`,
      title: `Step ${index + 1}`,
      say: sentences.map(({ text }) => text).join(' '),
      sentences,
      ops: [],
    })),
  } satisfies WhiteboardProgram;
}

describe('prepareEpisodeNarration', () => {
  it('preserves authored order and matches ordinary prepared text, fingerprints, and spans', async () => {
    const first = { id: 'authored-intro', text: 'نحسب \\frac{x^2}{2} الآن.' };
    const second = { id: 'authored-step', text: 'نربط النقطتين ثم نحسب x² + 1.' };
    const third = { id: 'authored-reprise', text: second.text };
    const episode = program([first, second], [third]);

    const prepared = await prepareEpisodeNarration(episode, input);
    expect(prepared.map(({ stepId, sentenceId }) => [stepId, sentenceId])).toEqual([
      ['step-1', first.id],
      ['step-1', second.id],
      ['step-3', third.id],
    ]);
    expect(prepared[0]!.plan.sentText).toContain('سين تربيع');
    expect(prepared[0]!.plan.sentText).not.toContain('\\frac');
    expect(prepared[1]!.plan.fingerprint).toBe(prepared[2]!.plan.fingerprint);

    for (const { sentenceId, context, plan } of prepared) {
      const authored = [first, second, third].find(({ id }) => id === sentenceId)!;
      const standalone = await prepareNarration({ ...input, text: authored.text });
      expect(context.originalText).toBe(authored.text);
      expect(plan.sentText).toBe(standalone.plan.sentText);
      expect(plan.fingerprint).toBe(standalone.plan.fingerprint);
      expect(plan.spans).toEqual(standalone.plan.spans);

      let lastEnd = 0;
      for (const span of plan.spans) {
        expect(span.prepared.start).toBe(lastEnd);
        expect(span.source.start).toBeGreaterThanOrEqual(0);
        expect(span.source.end).toBeLessThanOrEqual(authored.text.length);
        lastEnd = span.prepared.end;
      }
      expect(lastEnd).toBe(plan.sentText.length);
    }
  });

  it('keeps sentence identity through an edit and leaves the adjacent fingerprint intact', async () => {
    const first = { id: 'editable', text: 'نحسب x² + 1.' };
    const second = { id: 'unchanged', text: 'نقارن الناتج.' };
    const before = await prepareEpisodeNarration(program([first, second], []), input);
    const after = await prepareEpisodeNarration(
      program([{ ...first, text: 'نحسب x² + 2.' }, second], []),
      input,
    );

    expect(after.map(({ sentenceId }) => sentenceId)).toEqual([first.id, second.id]);
    expect(after[0]!.plan.fingerprint).not.toBe(before[0]!.plan.fingerprint);
    expect(after[1]).toEqual(before[1]);
  });

  it('refuses a delivery cue split across authored sentences', async () => {
    const episode = program(
      [{ id: 'part-1', text: 'Start here. [soft' }],
      [{ id: 'part-2', text: 'voice] Continue with the calculation.' }],
    );
    await expect(prepareEpisodeNarration(episode, input)).rejects.toThrow(
      'Remove delivery directions from the whiteboard episode narration before synthesis.',
    );
  });

  it('returns no speech for a silent program', async () => {
    expect(await prepareEpisodeNarration(program([], []), input)).toEqual([]);
  });

  it('splits an oversized sentence to existing provider limits with normalization off', async () => {
    const sentence = { id: 'long', text: 'word '.repeat(160).trimEnd() };
    const [prepared] = await prepareEpisodeNarration(program([sentence], []), {
      ...input,
      config: readSpeechConfig({ SCIENTIFIC_TTS_MODE: 'off' }),
    });
    const { plan } = planEpisodeSentenceSegments(prepared!);
    expect(plan.segments.length).toBeGreaterThan(1);
    expect(plan.segments.every(({ text }) => text.length <= 600)).toBe(true);
    expect(plan.segments.map(({ text }) => text).join(' ')).toBe(sentence.text);
  });
});

/** Synthetic 24 kHz mono WAV with a repeated marker and a controlled duration. */
function sentenceWav(marker: number, durationMs = 1): Uint8Array {
  const dataBytes = 48 * durationMs;
  const bytes = Buffer.alloc(44 + dataBytes);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(24_000, 24);
  bytes.writeUInt32LE(48_000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(dataBytes, 40);
  for (let offset = 44; offset < bytes.length; offset += 2) bytes.writeInt16LE(marker, offset);
  return bytes;
}

function heldEpisode(first = 'Look at the line.', after = 'The answer is four.'): Scene {
  const before = [first, 'Try this now.'];
  return {
    id: 'whiteboard-scene',
    stageId: 'lesson-1',
    title: 'Example',
    order: 1,
    type: 'whiteboard-episode',
    content: {
      type: 'whiteboard-episode',
      formatVersion: 1,
      program: program(
        before.map((text, index) => ({ id: `prompt-${index}`, text })),
        [{ id: 'solution', text: after }],
      ),
    },
    actions: [
      ...before.map((text, index) => ({ id: `intro-${index}`, type: 'speech' as const, text })),
      {
        id: 'attempt',
        type: 'activity',
        pattern: 'independent_application',
        prompt: 'Solve the problem.',
        inputType: 'free_text',
        evaluation: 'ack',
      },
      { id: 'answer', type: 'speech', text: after },
    ],
  };
}

function speechOf(scene: Scene): LegacySpeechAction[] {
  return (scene.actions ?? []).filter((action) => action.type === 'speech');
}

function editableEpisode(text: string, occurrence = 1): Scene {
  const scene = heldEpisode(text);
  if (scene.content.type !== 'whiteboard-episode') throw new Error('Expected an episode fixture');
  const [intro, , solution] = scene.content.program.steps;
  intro!.ops.push(
    {
      op: 'write',
      id: 'link-label',
      text: 'Link',
      x: 20,
      y: 40,
      cue: { sentenceId: 'prompt-0', text: 'link', occurrence },
    },
    {
      op: 'write',
      id: 'try-label',
      text: 'Try',
      x: 20,
      y: 90,
      cue: { sentenceId: 'prompt-1', text: 'Try' },
    },
  );
  solution!.ops.push({
    op: 'write',
    id: 'answer-label',
    text: 'Four',
    x: 20,
    y: 150,
    cue: { sentenceId: 'solution', text: 'answer' },
  });
  return scene;
}

function repairStage(stage: AppStage): AppStage {
  return {
    ...stage,
    teachingMode: 'whiteboard',
    language: 'en',
    ttsRoute: {
      routeId: 'configured',
      providerId: 'openai-tts',
      voiceId: 'alloy',
      modelId: 'gpt-4o-mini-tts',
      language: 'en',
      settingKey: 'teaching_tts.route.MATH',
    },
  };
}

function savedTimeMap(scene: Scene) {
  if (scene.content.type !== 'whiteboard-episode') throw new Error('Expected an episode fixture');
  return episodeSentenceTimeMap(
    scene.content,
    speechOf(scene).map(({ audioProvenance }) => audioProvenance?.episodeSegmentMap),
  );
}

describe('TC-04 episode narration assets', () => {
  let root: string;

  beforeEach(async () => {
    vi.resetModules();
    root = await mkdtemp(join(tmpdir(), 'whiteboard-audio-'));
    vi.stubEnv('OPENMAIC_CLASSROOMS_DIR', root);
    vi.stubEnv('SCIENTIFIC_TTS_MODE', 'off');
    vi.stubEnv('TTS_BATCH_START_GAP_MS', '0');
    startUsage.mockClear();
    finishUsage.mockClear();
    generateTTS.mockReset().mockImplementation(async (_config: unknown, text: string) => ({
      audio: sentenceWav(text.startsWith('The answer') ? 5_000 : text.charCodeAt(0)),
      format: 'wav',
    }));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  it('WB-ED03 repairs the exact signed draft from same-run cache and refuses held speech and stale revisions', async () => {
    vi.stubEnv('DATABASE_URL', `postgres://cached-repair-${randomUUID()}`);
    vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'whiteboard-repair-fixture-key');
    const [
      { generateTTSForClassroom },
      { getServerPersistenceProvider },
      { createOwnerBoundDocumentStore },
      { validateAppScene, validateAppStage },
      { insertVersion },
      { TEACHING_PACKAGE_STAGE_OWNER },
      { buildEditorGrantPayload, grantCookieValueForRedeem },
      { POST },
      { handlePersistenceRequest },
    ] = await Promise.all([
      import('@/lib/server/classroom-media-generation'),
      import('@/lib/persistence/server-provider'),
      import('@/lib/persistence/owner-bound-document-store'),
      import('@/lib/document-store/validators'),
      import('@/lib/persistence/teaching-package'),
      import('@/lib/server/teaching-package/owner'),
      import('@/lib/server/teaching-package/editor-grant'),
      import('@/app/api/stages/[id]/scenes/[sceneId]/narration-audio/route'),
      import('@/app/api/persistence/[...path]/route'),
    ]);
    const db = new PGlite();
    try {
      await db.waitReady;
      const query = db.query.bind(db);
      const pool = {
        query,
        connect: async () => ({ query, release() {} }),
        end: async () => {},
      } as never;
      await getServerPersistenceProvider(process.env.DATABASE_URL!, () => pool);
      const store = createOwnerBoundDocumentStore<AppScene, AppStage>({
        pool,
        ownerId: TEACHING_PACKAGE_STAGE_OWNER,
        validateScene: validateAppScene,
        validateStage: validateAppStage,
      });
      const original = heldEpisode();
      if (original.content.type !== 'whiteboard-episode')
        throw new Error('Missing episode fixture');
      original.outlineId = original.content.program.episodeId;
      const draft = makeDocument(original.stageId, 'Cached repair', [original]);
      draft.stage = repairStage(draft.stage);
      generateTTS.mockImplementation(async (_config: unknown, text: string) => ({
        audio: sentenceWav(text.charCodeAt(0), text === 'Try this now.' ? 2 : 1),
        format: 'wav',
      }));
      await generateTTSForClassroom([original], original.stageId, 'http://test', {
        stage: draft.stage,
      });
      const [before, held] = speechOf(original);
      await store.saveDocument(draft);
      await insertVersion(pool, {
        id: 'cached-repair-version',
        aggregate: {
          tenantId: 'teacher-tenant',
          learningItem: { type: 'lesson', id: 'cache-test' },
        },
        version: 1,
        status: 'draft',
        currentStageId: original.stageId,
        teachingMode: 'whiteboard',
        teachingModel: { key: 'g5', version: 'g5.v16' },
        now: 1,
      });
      const manifest = await readStageFreshnessManifest(original.stageId, pool);
      const edit = {
        stageRevision: manifest.rev,
        sceneRevision: manifest.scenes[0]!.rev,
        stepId: 'step-1',
        sentenceId: 'prompt-0',
        previousText: 'Look at the line.',
        text: 'Try this now.',
      };
      const token = buildEditorGrantPayload({
        tenantId: 'teacher-tenant',
        versionId: 'cached-repair-version',
        stageId: original.stageId,
        capability: 'write',
      }).token;
      const cookie = grantCookieValueForRedeem(new Headers(), token, original.stageId);
      const post = (text = edit.text, changes: Record<string, unknown> = {}) =>
        POST(
          new NextRequest(
            `http://test/api/stages/${original.stageId}/scenes/${original.id}/narration-audio`,
            {
              method: 'POST',
              headers: { cookie: `teaching_package_grant=${encodeURIComponent(cookie)}` },
              body: JSON.stringify({ ...edit, text, ...changes }),
            },
          ),
          { params: Promise.resolve({ id: original.stageId, sceneId: original.id }) },
        );

      generateTTS.mockClear();
      expect((await post('The answer is four.')).status).toBe(503);
      expect((await post('Inspect the line carefully.')).status).toBe(503);
      const originalPath = join(root, original.stageId, 'audio', basename(before!.audioUrl!));
      const originalBytes = await readFile(originalPath);
      const altered = Buffer.from(originalBytes);
      altered.writeInt16LE(7_000, 44);
      await writeFile(originalPath, altered);
      expect((await post()).status).toBe(503);
      await writeFile(originalPath, originalBytes);
      expect(await readStageFreshnessManifest(original.stageId, pool)).toEqual(manifest);
      expect(generateTTS).not.toHaveBeenCalled();

      const cached = heldEpisode(edit.text);
      await generateTTSForClassroom([cached], original.stageId, 'http://test', {
        stage: draft.stage,
      });
      const newFile = basename(speechOf(cached)[0]!.audioUrl!);
      const audioPath = join(root, original.stageId, 'audio', newFile);
      const expectedBytes = await readFile(audioPath);
      await rm(audioPath);
      generateTTS.mockClear();

      const response = await post();
      const result = await response.json();
      expect(response.status, JSON.stringify(result)).toBe(200);
      expect(result.rev).toBeGreaterThan(edit.sceneRevision);
      const [revised, sameHeld] = speechOf(result.scene);
      expect(revised?.audioUrl).not.toEqual(before?.audioUrl);
      expect(revised?.text).toBe('Try this now. Try this now.');
      expect(revised?.audioProvenance?.episodeSegmentMap?.segments).toEqual([
        { startMs: 0, endMs: 2, sentenceIds: ['prompt-0'] },
        { startMs: 2, endMs: 4, sentenceIds: ['prompt-1'] },
      ]);
      expect(sameHeld).toEqual(held);
      expect(await readFile(audioPath)).toEqual(expectedBytes);
      expect((await store.loadDocument(original.stageId))?.scenes[0]).toEqual(result.scene);

      const saved = await readStageFreshnessManifest(original.stageId, pool);
      const preview = (revision: number, run?: number) => {
        const query = new URLSearchParams({
          whiteboardAuthorPreview: '1',
          revision: String(revision),
        });
        if (run !== undefined) query.set('run', String(run));
        return handlePersistenceRequest(
          new Request(
            `http://test/api/persistence/documents/${original.stageId}/scenes/${original.id}?${query}`,
            {
              headers: { cookie: `teaching_package_grant=${encodeURIComponent(cookie)}` },
            },
          ),
          { poolFactory: () => pool as never },
        );
      };
      expect((await preview(manifest.rev)).status).toBe(404);
      const playback = await preview(saved.rev);
      expect(playback.status).toBe(200);
      const body = await playback.json();
      expect(body.run).toMatchObject({ audioId: revised?.audioUrl, canFinish: false });
      expect(body.participation.timeline.participation).toMatchObject([
        { kind: 'activity', runBoundary: 1, atMs: 4 },
      ]);
      const heldPath = new URL(held!.audioUrl!, 'http://test').pathname;
      expect(JSON.stringify(body)).not.toContain(heldPath);
      const continuation = await preview(saved.rev, 1);
      expect(continuation.status).toBe(200);
      expect(await continuation.json()).toMatchObject({ run: { audioId: heldPath } });
      expect((await post()).status).toBe(409);
      expect(generateTTS).not.toHaveBeenCalled();

      const generate = {
        allowSynthesis: true,
        stageRevision: saved.rev,
        sceneRevision: result.rev,
        previousText: edit.text,
      };
      expect((await post('The answer is four.', generate)).status).toBe(503);
      expect(generateTTS).not.toHaveBeenCalled();
      const fresh = await post('Inspect the line carefully.', generate);
      const freshResult = await fresh.json();
      expect(fresh.status, JSON.stringify(freshResult)).toBe(200);
      const [freshSpeech, untouched] = speechOf(freshResult.scene);
      expect(freshSpeech.text).toBe('Inspect the line carefully. Try this now.');
      expect(untouched).toEqual(held);
      expect(generateTTS.mock.calls.map(([, text]) => text)).toEqual([
        'Inspect the line carefully.',
      ]);
      const final = await readStageFreshnessManifest(original.stageId, pool);
      expect(await (await preview(final.rev)).json()).toMatchObject({
        run: { audioId: freshSpeech.audioUrl, canFinish: false },
        participation: { timeline: { participation: [{ kind: 'activity', runBoundary: 1 }] } },
      });
    } finally {
      await db.close();
    }
  });

  it('refuses sentence repair before synthesis when the saved cue would be detached', async () => {
    const [{ generateTTSForClassroom }, { rebuildCachedWhiteboardNarration }] = await Promise.all([
      import('@/lib/server/classroom-media-generation'),
      import('@/lib/server/teaching-package/whiteboard-episode/cached-narration-repair'),
    ]);
    const originalText = 'We link the first point.';
    const scene = editableEpisode(originalText);
    if (scene.type !== 'whiteboard-episode') throw new Error('Expected an episode fixture');
    const stage = repairStage(makeDocument(scene.stageId, 'Cued repair').stage);
    expect(
      await generateTTSForClassroom([scene], scene.stageId, 'http://test', { stage }),
    ).toMatchObject({ generated: 2, failed: 0 });
    const snapshot = async (directory: string) => {
      const dir = join(root, scene.stageId, directory);
      return Promise.all(
        (await readdir(dir)).sort().map(async (file) => [file, await readFile(join(dir, file))]),
      );
    };
    const cacheBefore = await snapshot('episode-sentence-audio');
    const audioBefore = await snapshot('audio');
    generateTTS.mockClear();
    startUsage.mockClear();

    await expect(
      rebuildCachedWhiteboardNarration(
        scene,
        stage,
        {
          stageRevision: 1,
          sceneRevision: 1,
          stepId: 'step-1',
          sentenceId: 'prompt-0',
          previousText: originalText,
          text: 'We join both points carefully.',
          allowSynthesis: true,
        },
        [],
      ),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });

    expect(generateTTS).not.toHaveBeenCalled();
    expect(startUsage).not.toHaveBeenCalled();
    expect(await snapshot('episode-sentence-audio')).toEqual(cacheBefore);
    expect(await snapshot('audio')).toEqual(audioBefore);
  });

  it('repairs narration on either side of a hold without resynthesizing the other run', async () => {
    const [{ generateTTSForClassroom }, { rebuildCachedWhiteboardNarration }] = await Promise.all([
      import('@/lib/server/classroom-media-generation'),
      import('@/lib/server/teaching-package/whiteboard-episode/cached-narration-repair'),
    ]);
    const scene = heldEpisode();
    if (scene.type !== 'whiteboard-episode') throw new Error('Expected an episode fixture');
    const leadingPause = {
      type: 'pause',
      id: 'leading-pause',
      purpose: 'observation',
      resume: 'learner',
    } as const;
    scene.actions?.unshift(leadingPause);
    const stage = repairStage(makeDocument(scene.stageId, 'Leading pause').stage);
    expect(
      await generateTTSForClassroom([scene], scene.stageId, 'http://test', { stage }),
    ).toMatchObject({ generated: 2, failed: 0 });
    generateTTS.mockClear();
    const edit = {
      stageRevision: 1,
      sceneRevision: 1,
      stepId: 'step-1',
      sentenceId: 'prompt-0',
      previousText: 'Look at the line.',
      text: 'Inspect the line carefully.',
      allowSynthesis: true,
    };
    const later = {
      ...edit,
      stepId: 'step-3',
      sentenceId: 'solution',
      previousText: 'The answer is four.',
      text: 'The result is four.',
    };
    const laterRepaired = await rebuildCachedWhiteboardNarration(scene, stage, later, []);
    expect(speechOf(laterRepaired)[0]).toEqual(speechOf(scene)[0]);
    expect(speechOf(laterRepaired)[1]?.text).toBe(later.text);
    expect(generateTTS.mock.calls.map(([, text]) => text)).toEqual([later.text]);
    generateTTS.mockClear();

    const repaired = await rebuildCachedWhiteboardNarration(scene, stage, edit, []);
    expect(repaired.actions?.[0]).toEqual(leadingPause);
    expect(speechOf(repaired)[0]?.text).toBe('Inspect the line carefully. Try this now.');
    expect(speechOf(repaired)[1]).toEqual(speechOf(scene)[1]);
    expect(generateTTS.mock.calls.map(([, text]) => text)).toEqual([edit.text]);
  });

  it('joins each run and never includes the held answer bytes in the pre-hold asset', async () => {
    const { generateTTSForClassroom } = await import('@/lib/server/classroom-media-generation');
    const scene = heldEpisode();
    const audioDir = join(root, 'lesson-1', 'audio');
    generateTTS.mockImplementationOnce(async (_config, text: string) => {
      const marker = await lstat(join(root, 'lesson-1', '.native-narration-protected'));
      expect(marker.isFile()).toBe(true);
      expect(marker.mode & 0o777).toBe(0o600);
      expect(await readdir(audioDir)).toEqual([]);
      return { audio: sentenceWav(text.charCodeAt(0)), format: 'wav' };
    });
    const result = await generateTTSForClassroom([scene], 'lesson-1', 'http://test');
    expect(result).toMatchObject({ generated: 2, failed: 0 });
    expect(generateTTS.mock.calls.map(([, text]) => text)).toEqual([
      'Look at the line.',
      'Try this now.',
      'The answer is four.',
    ]);
    expect(scene.actions?.map(({ type }) => type)).toEqual(['speech', 'activity', 'speech']);
    const [before, after] = speechOf(scene);
    expect(await readdir(audioDir)).toHaveLength(2);
    const beforeBytes = await readFile(join(audioDir, basename(before!.audioUrl!)));
    const afterBytes = await readFile(join(audioDir, basename(after!.audioUrl!)));
    expect(beforeBytes.length).toBe(44 + 96);
    expect(beforeBytes.readInt16LE(44)).toBe('L'.charCodeAt(0));
    expect(beforeBytes.readInt16LE(44 + 48)).toBe('T'.charCodeAt(0));
    expect(afterBytes.length).toBe(44 + 48);
    expect(afterBytes.readInt16LE(44)).toBe(5_000);
    const beforeMap = before!.audioProvenance?.episodeSegmentMap;
    expect(whiteboardSegmentMapIssues(beforeMap)).toEqual([]);
    expect(beforeMap).toEqual({
      durationMs: 2,
      segments: [
        { startMs: 0, endMs: 1, sentenceIds: ['prompt-0'] },
        { startMs: 1, endMs: 2, sentenceIds: ['prompt-1'] },
      ],
    });
    expect(after!.audioProvenance?.episodeSegmentMap).toEqual({
      durationMs: 1,
      segments: [{ startMs: 0, endMs: 1, sentenceIds: ['solution'] }],
    });
    const cacheDir = 'episode-sentence-audio';
    const cached = await readdir(join(root, 'lesson-1', cacheDir));
    expect(cached).toHaveLength(3);
    const { GET } = await import('@/app/api/classroom-media/[classroomId]/[...path]/route');
    const request = new NextRequest(
      `http://test/api/classroom-media/lesson-1/${cacheDir}/${cached[0]}`,
    );
    expect(
      (
        await GET(request, {
          params: Promise.resolve({ classroomId: 'lesson-1', path: [cacheDir, cached[0]!] }),
        })
      ).status,
    ).toBe(404);
  });

  it('refuses native publication before synthesis when its marker cannot be recorded', async () => {
    const { generateTTSForClassroom } = await import('@/lib/server/classroom-media-generation');
    const { markProtectedStage } =
      await import('@/lib/server/teaching-package/protected-stage-marker');
    await mkdir(join(root, 'lesson-1', '.native-narration-protected'), { recursive: true });
    await markProtectedStage('lesson-1');
    const scene = heldEpisode();
    await expect(generateTTSForClassroom([scene], 'lesson-1', 'http://test')).rejects.toMatchObject(
      {
        code: 'EEXIST',
      },
    );
    expect(generateTTS).not.toHaveBeenCalled();
    expect(startUsage).not.toHaveBeenCalled();
    expect(await readdir(join(root, 'lesson-1', 'audio'))).toEqual([]);
  });

  it('only synthesizes the edited sentence and keeps the release-bounded neighbor asset', async () => {
    const { generateTTSForClassroom } = await import('@/lib/server/classroom-media-generation');
    const previous = heldEpisode();
    const usageScope = { tenantId: 'tenant', generationAttemptId: 'attempt' };
    await generateTTSForClassroom([previous], 'lesson-1', 'http://test', { usageScope });
    expect(startUsage).toHaveBeenCalledTimes(3);
    expect(finishUsage).toHaveBeenCalledTimes(3);
    generateTTS.mockClear();
    startUsage.mockClear();
    finishUsage.mockClear();

    const edited = heldEpisode('Inspect the line.');
    const result = await generateTTSForClassroom([edited], 'lesson-1', 'http://test', {
      usageScope,
    });
    expect(startUsage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ scope: usageScope }),
    );
    expect(finishUsage).toHaveBeenCalledExactlyOnceWith(
      { id: 'observed-provider-call' },
      'succeeded',
      { seconds: 0.001, providerWorkMs: expect.any(Number) },
    );
    expect(generateTTS.mock.calls.map(([, text]) => text)).toEqual(['Inspect the line.']);
    expect(result).toMatchObject({ generated: 1, reused: 1, failed: 0 });
    expect(speechOf(edited)[0]!.audioUrl).not.toBe(speechOf(previous)[0]!.audioUrl);
    expect(speechOf(edited)[1]!.audioUrl).toBe(speechOf(previous)[1]!.audioUrl);
  });

  it('rewrites one saved sentence, reuses its neighbors and rebuilds exact hold-relative timings', async () => {
    const { generateTTSForClassroom } = await import('@/lib/server/classroom-media-generation');
    const originalText = 'We link the first point.';
    const editedText = 'Now we link both marked points carefully.';
    const original = editableEpisode(originalText);
    expect(await generateTTSForClassroom([original], 'lesson-1', 'http://test')).toMatchObject({
      generated: 2,
      failed: 0,
    });
    const scene: Scene = JSON.parse(JSON.stringify(original));
    if (scene.content.type !== 'whiteboard-episode') throw new Error('Expected an episode fixture');
    const previous = JSON.stringify(scene);
    const beforeActions = scene.actions!;
    const [initialRun, heldRun] = speechOf(scene);
    const audioDir = join(root, 'lesson-1', 'audio');
    const suffixBytes = await readFile(join(audioDir, basename(heldRun!.audioUrl!)));
    const beforeMap = savedTimeMap(scene)!;
    const beforeTimeline = buildWhiteboardEpisodeTimeline(scene.content, beforeMap, {
      actions: scene.actions,
    });
    expect(beforeTimeline.timeline.entries[0]).toMatchObject({ startMs: 0, endMs: 1 });

    const edited = rewriteSavedWhiteboardSentence(scene, {
      stepId: 'step-1',
      sentenceId: 'prompt-0',
      previousText: originalText,
      text: editedText,
    });
    expect(edited).toMatchObject({
      kind: 'edited',
      sentenceId: 'prompt-0',
      invalidatedRunActionId: initialRun!.id,
    });
    expect(JSON.stringify(scene)).toBe(previous);
    const proposed = edited.scene;
    expect(proposed.actions?.map(({ id }) => id)).toEqual(beforeActions.map(({ id }) => id));
    expect(proposed.actions?.[1]).toBe(beforeActions[1]);
    expect(proposed.actions?.[2]).toBe(beforeActions[2]);
    if (proposed.content.type !== 'whiteboard-episode')
      throw new Error('Expected an episode fixture');
    expect(proposed.content.program.steps[0]).toMatchObject({
      say: editedText + ' Try this now.',
      sentences: [
        { id: 'prompt-0', text: editedText },
        { id: 'prompt-1', text: 'Try this now.' },
      ],
      ops: scene.content.program.steps[0]!.ops,
    });
    const [stale] = speechOf(proposed);
    expect(stale).toMatchObject({
      id: initialRun!.id,
      text: editedText + ' Try this now.',
      audioInvalidated: true,
    });
    expect(stale).not.toHaveProperty('audioId');
    expect(stale).not.toHaveProperty('audioUrl');
    expect(stale).not.toHaveProperty('audioProvenance');
    expect(savedTimeMap(proposed)).toBeNull();

    generateTTS.mockClear().mockImplementation(async () => ({
      audio: sentenceWav(7_000, 3),
      format: 'wav',
    }));
    expect(await generateTTSForClassroom([proposed], 'lesson-1', 'http://test')).toMatchObject({
      generated: 1,
      reused: 1,
      failed: 0,
    });
    expect(generateTTS.mock.calls.map(([, text]) => text)).toEqual([editedText]);
    const [currentRun, currentHeldRun] = speechOf(proposed);
    expect(currentRun?.audioUrl).not.toBe(initialRun?.audioUrl);
    expect(currentRun).not.toHaveProperty('audioInvalidated');
    expect(currentHeldRun?.audioUrl).toBe(heldRun?.audioUrl);
    expect(currentHeldRun?.audioProvenance?.fingerprint).toBe(
      heldRun?.audioProvenance?.fingerprint,
    );
    expect(proposed.actions?.[1]).toBe(beforeActions[1]);
    expect(await readFile(join(audioDir, basename(currentHeldRun!.audioUrl!)))).toEqual(
      suffixBytes,
    );
    const currentBytes = await readFile(join(audioDir, basename(currentRun!.audioUrl!)));
    expect(currentBytes.readInt16LE(44)).toBe(7_000);
    expect(currentBytes.readInt16LE(44 + 3 * 48)).toBe('T'.charCodeAt(0));

    const repairedMap = savedTimeMap(proposed)!;
    expect(repairedMap.runs[1]).toEqual(beforeMap.runs[1]);
    const after = buildWhiteboardEpisodeTimeline(proposed.content, repairedMap, {
      actions: proposed.actions,
    });
    expect(after.timeline.entries).toEqual([
      { kind: 'op', stepId: 'step-1', opIndex: 0, sentenceId: 'prompt-0', startMs: 0, endMs: 3 },
      { kind: 'op', stepId: 'step-1', opIndex: 1, sentenceId: 'prompt-1', startMs: 3, endMs: 4 },
      beforeTimeline.timeline.entries[2],
    ]);
    expect(after.timeline.participation).toEqual([
      { kind: 'activity', actionId: 'attempt', runBoundary: 1, atMs: 4 },
    ]);
  });

  it('permits only an explicitly retargeted unique replacement cue', async () => {
    const { generateTTSForClassroom } = await import('@/lib/server/classroom-media-generation');
    const previousText = 'We link the first point.';
    const scene = editableEpisode(previousText);
    await generateTTSForClassroom([scene], 'lesson-1', 'http://test');
    const edit = {
      stepId: 'step-1',
      sentenceId: 'prompt-0',
      previousText,
      text: 'We join the first point.',
      cueReplacement: { from: 'link', to: 'join' },
    };
    expect(rewriteSavedWhiteboardSentence(scene, edit).kind).toBe('edited');
    expect(() =>
      rewriteSavedWhiteboardSentence(scene, { ...edit, text: 'We join and join.' }),
    ).toThrow(expect.objectContaining({ code: 'cue_changed' }));
  });

  it('keeps no-op identity and refuses a stale sentence or unverified saved run', async () => {
    const { generateTTSForClassroom } = await import('@/lib/server/classroom-media-generation');
    const originalText = 'We link the first point.';
    const scene = editableEpisode(originalText);
    await generateTTSForClassroom([scene], 'lesson-1', 'http://test');
    const edit = {
      stepId: 'step-1',
      sentenceId: 'prompt-0',
      previousText: originalText,
      text: originalText,
    };
    expect(rewriteSavedWhiteboardSentence(scene, edit).scene).toBe(scene);
    expect(() =>
      rewriteSavedWhiteboardSentence(scene, { ...edit, previousText: 'Stale text.' }),
    ).toThrow(expect.objectContaining({ code: 'stale_sentence' }));
    expect(() => rewriteSavedWhiteboardSentence(scene, { ...edit, stepId: 'step-3' })).toThrow(
      expect.objectContaining({ code: 'stale_sentence' }),
    );
    const stale = structuredClone(scene);
    speechOf(stale)[0]!.audioProvenance!.originalDigest = 'stale';
    expect(() => rewriteSavedWhiteboardSentence(stale, edit)).toThrow(
      expect.objectContaining({ code: 'unverified_saved_run' }),
    );
    expect(generateTTS).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['We join the first point.', 'cue_changed'],
    ['We link and link the first point.', 'cue_changed'],
    ['[whispers] We link the first point.', 'delivery_cue_leak'],
    ['We link the first point: ﴿قل هو الله أحد﴾.', 'protected_source'],
  ])('refuses a speech edit with an unsafe result (%s)', async (text, code) => {
    const { generateTTSForClassroom } = await import('@/lib/server/classroom-media-generation');
    const originalText = 'We link the first point.';
    const scene = editableEpisode(originalText);
    await generateTTSForClassroom([scene], 'lesson-1', 'http://test');
    const previous = JSON.stringify(scene);
    expect(() =>
      rewriteSavedWhiteboardSentence(scene, {
        stepId: 'step-1',
        sentenceId: 'prompt-0',
        previousText: originalText,
        text,
      }),
    ).toThrow(expect.objectContaining({ code }));
    expect(generateTTS).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(scene)).toBe(previous);
  });

  it('preserves a repeated authored occurrence on an unchanged side of the edit', async () => {
    const { generateTTSForClassroom } = await import('@/lib/server/classroom-media-generation');
    const originalText = 'We link this point, and then link there.';
    const scene = editableEpisode(originalText, 2);
    await generateTTSForClassroom([scene], 'lesson-1', 'http://test');
    const edit = { stepId: 'step-1', sentenceId: 'prompt-0', previousText: originalText };
    expect(
      rewriteSavedWhiteboardSentence(scene, {
        ...edit,
        text: 'We link these two points, and then link there.',
      }).kind,
    ).toBe('edited');
    expect(() =>
      rewriteSavedWhiteboardSentence(scene, {
        ...edit,
        text: 'We link this point; here we link another one.',
      }),
    ).toThrow(expect.objectContaining({ code: 'cue_changed' }));
  });

  it.each([
    ['first run', '[whispers] Look at the line.', 'The answer is four.'],
    ['later run', 'Look at the line.', '(بهدوء) الناتج يساوي أربعة.'],
  ])(
    'refuses a delivery cue in the %s before any synthesis or reuse',
    async (_position, first, after) => {
      vi.stubEnv('LOG_LEVEL', 'warn');
      const { generateTTSForClassroom } = await import('@/lib/server/classroom-media-generation');
      const scene = heldEpisode(first, after);
      const content = structuredClone(scene.content);
      const speech = speechOf(scene);
      const spokenText = speech.map(({ text }) => text);
      for (const action of speech) {
        action.audioId = `stale-${action.id}`;
        action.audioUrl = `http://test/audio/${action.audioId}.wav`;
      }
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const result = await generateTTSForClassroom([scene], 'lesson-1', 'http://test');
        expect(result).toMatchObject({ generated: 0, reused: 0, failed: 1 });
        expect(generateTTS).not.toHaveBeenCalled();
        expect(startUsage).not.toHaveBeenCalled();
        expect(finishUsage).not.toHaveBeenCalled();
        expect(await readdir(join(root, 'lesson-1', 'audio'))).toEqual([]);
        expect(scene.content).toEqual(content);
        expect(scene.actions?.map(({ type }) => type)).toEqual([
          'speech',
          'speech',
          'activity',
          'speech',
        ]);
        expect(speech.map(({ text }) => text)).toEqual(spokenText);
        for (const action of speech) {
          expect(action.audioId).toBeUndefined();
          expect(action.audioUrl).toBeUndefined();
          expect(action.audioInvalidated).toBe(true);
        }
        const warning = warn.mock.calls.flat().join(' ');
        expect(warning).toContain('WB_AUDIO_DELIVERY_CUE');
        expect(warning).toContain(
          'Remove delivery directions from the whiteboard episode narration before synthesis.',
        );
        for (const text of spokenText) expect(warning).not.toContain(text);
      } finally {
        warn.mockRestore();
      }
    },
  );

  it('refuses a hold that splits an authored sentence before calling the provider', async () => {
    const { generateTTSForClassroom } = await import('@/lib/server/classroom-media-generation');
    const scene = heldEpisode();
    const first = speechOf(scene)[0]!;
    first.text = 'Look at';
    first.audioId = 'stale-audio';
    const result = await generateTTSForClassroom([scene], 'lesson-1', 'http://test');
    expect(result).toMatchObject({ generated: 0, failed: 1 });
    expect(generateTTS).not.toHaveBeenCalled();
    expect(first.audioId).toBeUndefined();
    expect(first.audioInvalidated).toBe(true);
  });
});

it('binds delivery to the exact teaching voice before caching without touching narration', async () => {
  const route = {
    routeId: 'configured',
    providerId: 'cartesia-tts',
    voiceId: 'teacher',
    modelId: 'sonic-3.6',
    language: 'ar',
    settingKey: 'teaching_tts.route.MATH',
  } as const;
  const original = { id: 'test', text: 'لاحظ وش صار؟' };
  const [base] = await prepareEpisodeNarration(program([original], []), { ...input, route });
  const [pending] = await prepareEpisodeNarration(
    program([{ ...original, delivery: { mode: 'discovery' } }], []),
    { ...input, route },
  );
  expect(pending?.deliveryDecision).toMatchObject({ kind: 'fallback', reason: 'unqualified' });
  expect(pending?.plan.fingerprint).toBe(base?.plan.fingerprint);
  const row = { ...route, voice: route.voiceId, mode: 'discovery' } as const;
  const mapped = prepareTeachingVoice(base!, 'discovery', [row]);
  expect(mapped.deliveryDecision?.kind).toBe('mapped');
  expect(mapped.plan.sentText).toBe(base!.plan.sentText);
  expect(mapped.plan.fingerprint).not.toBe(base!.plan.fingerprint);
  expect(prepareTeachingVoice(base!, 'discovery', [{ ...row, voice: 'another' }]).plan).toBe(
    base!.plan,
  );
  expect(prepareTeachingVoice(base!, 'arbitrary instruction', [row])).toBe(base);
});
