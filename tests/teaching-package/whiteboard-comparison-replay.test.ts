import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SpeechAction } from '@openmaic/dsl';

import {
  disposableGrantSecret,
  grantCookie,
  mintAuthoringGrant,
  mintStaffPreviewGrant,
} from '../../e2e/fixtures/signed-grants';
import { whiteboardEpisodeScene } from '../fixtures/whiteboard-episode/episode-scene';

const db = vi.hoisted(() => ({ query: vi.fn() }));
const verdict = vi.hoisted(() => vi.fn());
vi.mock('@/lib/server/visual-compliance', () => ({
  getVerdictStore: async () => ({ get: verdict }),
}));
vi.mock('@/lib/persistence/server-provider', () => ({
  getServerPersistenceProvider: async () => ({ pool: db }),
}));

const target = { stageId: 'comparison-stage', tenantId: 'tenant', versionId: 'version' };
const sceneId = 'comparison-scene';
const revision = 7;
const fingerprint = `fp1:${'s'.repeat(43)}`;
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+NMd4AAAAASUVORK5CYII=',
  'base64',
);
const sha256 = createHash('sha256').update(png).digest('hex');
const file = `src_1_${sha256.slice(0, 8)}.png`;
const servingPath = `/api/classroom-media/${target.stageId}/media/${file}`;

/** A measured 400 ms mono PCM recording with authored content. */
function recording(samples = 9_600) {
  const bytes = Buffer.alloc(44 + samples * 2);
  bytes.write('RIFF');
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
  bytes.writeUInt32LE(samples * 2, 40);
  for (let index = 0; index < samples; index++) {
    bytes.writeInt16LE(index % 30 < 15 ? 500 : -500, 44 + index * 2);
  }
  return bytes;
}

describe('exact-author native comparison replay', () => {
  let root: string;
  let pathname: string;
  let filePath: string;
  let staleAfterRead: boolean;
  let stageReads: number;
  let scene: ReturnType<typeof whiteboardEpisodeScene>;
  let GET: typeof import('@/app/api/teaching-packages/whiteboard-comparison/[stageId]/[sceneId]/route').GET;
  let signed: ReturnType<typeof mintAuthoringGrant>;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(tmpdir(), 'whiteboard-comparison-audio-'));
    vi.resetModules();
    vi.stubEnv('OPENMAIC_CLASSROOMS_DIR', root);
    vi.stubEnv('DATABASE_URL', 'postgres://disposable.invalid/comparison');
    vi.stubEnv('TEACHING_ENGINE_SERVICE_KEY', 'comparison-test-service');
    vi.stubEnv('TEACHING_PACKAGE_GRANT_SECRET', disposableGrantSecret());
    vi.stubEnv('TEACHING_ENGINE_WHITEBOARD_STAFF_PREVIEW_QUALIFIED', '');
    const { buildEditorGrantPayload } = await import('@/lib/server/teaching-package/editor-grant');
    signed = buildEditorGrantPayload({
      ...target,
      capability: 'read',
      purpose: 'preview',
      comparisonRevision: revision,
    });
    const { narrationAudioFileName } = await import('@/lib/server/speech/narration-audio-store');
    const fileName = narrationAudioFileName('speech', fingerprint, 'wav');
    pathname = `/api/classroom-media/${target.stageId}/audio/${fileName}`;
    const audio = path.join(root, target.stageId, 'audio');
    await fs.mkdir(audio, { recursive: true });
    filePath = path.join(audio, fileName);
    await fs.writeFile(filePath, recording());

    scene = whiteboardEpisodeScene(sceneId, target.stageId, 0);
    if (scene.type !== 'whiteboard-episode') throw new Error('Fixture is not a whiteboard scene');
    scene.outlineId = scene.content.program.episodeId;
    const step = scene.content.program.steps[0]!;
    scene.sourceContentUnitIds = ['unit'];
    const image = step.ops.find((op) => op.op === 'image')!;
    image.src = servingPath;
    const media = path.join(root, target.stageId, 'media');
    await fs.mkdir(media, { recursive: true });
    await fs.writeFile(path.join(media, file), png);
    verdict.mockReset().mockImplementation(async (profileId: string, checksum: string) => ({
      verdict: 'approved',
      profileId,
      checksum,
    }));
    delete step.ops[0]!.cue;
    const { id, text } = step.sentences[0]!;
    const digest = createHash('sha256').update(text).digest('hex');
    const speech: SpeechAction & { audioUrl: string } = {
      id: 'speech',
      type: 'speech',
      text,
      audioId: 'voice',
      audioUrl: pathname,
      audioProvenance: {
        fingerprint,
        policyVersion: null,
        originalDigest: digest,
        preparedDigest: digest,
        providerId: 'local',
        modelId: 'recorded',
        voice: 'local',
        speed: 1,
        responseFormat: 'wav',
        segments: 1,
        originalChars: text.length,
        preparedChars: text.length,
        warningCount: 0,
        generatedAt: '2026-12-10T00:00:00Z',
        reason: 'initial',
        measuredDurationMs: 400,
        episodeSegmentMap: {
          durationMs: 400,
          segments: [{ startMs: 0, endMs: 400, sentenceIds: [id] }],
        },
      },
    };
    scene.actions = [speech];
    staleAfterRead = false;
    stageReads = 0;
    db.query.mockReset().mockImplementation(async (sql: string, params: unknown[]) => {
      if (sql.includes('teaching_package_comparison_candidates')) {
        expect(params.slice(0, 4)).toEqual([
          target.tenantId,
          target.versionId,
          target.stageId,
          revision,
        ]);
        return { rows: [{ matches: !(staleAfterRead && stageReads > 0) }] };
      }
      if (sql.includes('a.produced_stage_id')) {
        expect(params).toEqual([target.tenantId, target.versionId, target.stageId]);
        return { rows: [{ key: 'g5', version: 'g5.v16' }] };
      }
      if (sql.includes('document_scenes')) {
        expect(params).toEqual([target.stageId]);
        stageReads++;
        return { rows: [{ data: scene }] };
      }
      if (sql.includes('outline.data AS outline')) {
        expect(params).toEqual([target.stageId]);
        const outline = {
          outlines: [{ id: scene.outlineId, type: scene.type, sourceFigureIds: ['src-1'] }],
          sourceVisuals: [
            {
              id: 'src-1',
              servingPath,
              sha256,
              mimeType: 'image/png',
              sourceContentUnitIds: ['unit'],
            },
          ],
        };
        return { rows: [{ teaching_mode: 'whiteboard', outline }] };
      }
      throw new Error('Unexpected comparison query');
    });
    ({ GET } =
      await import('@/app/api/teaching-packages/whiteboard-comparison/[stageId]/[sceneId]/route'));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true });
  });

  function request(grant = signed, selected = revision, run?: number) {
    const url = `https://example.test/whiteboard-comparison?version=${target.versionId}&revision=${selected}${run === undefined ? '' : `&run=${run}`}`;
    return GET(new Request(url, { headers: { cookie: grantCookie(grant) } }), {
      params: Promise.resolve({ stageId: target.stageId, sceneId }),
    });
  }

  it('returns the canonical artifact and one measured whole-run using the exact saved comparison grant', async () => {
    const response = await request();
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    const payload = await response.json();
    expect(payload.scene).toMatchObject({ id: sceneId, stageId: target.stageId, actions: [] });
    expect(payload.scene.content.program.steps[0].ops[1].src).toBe('src-1');
    expect(payload.rasters).toEqual([
      { ref: 'src-1', mime: 'image/png', sha256, base64: png.toString('base64') },
    ]);
    expect(JSON.stringify(payload)).not.toContain(servingPath);
    expect(payload.run).toMatchObject({
      audioId: pathname,
      windows: [{ startMs: 0, endMs: 400, sentenceId: 'sentence-wb-1' }],
      timeline: { episodeId: 'episode-wb-1' },
    });
    expect(payload.artifact.sha256).toBe(
      createHash('sha256').update(payload.artifact.html).digest('hex'),
    );
    expect(
      db.query.mock.calls.filter(([sql]) => sql.includes('teaching_package_comparison_candidates')),
    ).toHaveLength(2);
  });

  it('does not issue an unrenderable comparison if its figure loses approval', async () => {
    verdict.mockResolvedValue(undefined);
    expect((await request()).status).toBe(404);
  });

  it('refuses regular preview, learner Staff Preview and a different expected revision before reading', async () => {
    for (const response of await Promise.all([
      request(mintAuthoringGrant(target)),
      request(mintStaffPreviewGrant(target)),
      request(signed, revision + 1),
    ])) {
      expect(response.status).toBe(404);
      expect(await response.text()).toBe('');
    }
    expect(db.query).not.toHaveBeenCalled();
  });

  it('refuses a candidate moved while preparing the replay', async () => {
    staleAfterRead = true;
    const response = await request();
    expect(response.status).toBe(404);
    expect(await response.text()).toBe('');
  });

  it('refuses missing or differently measured media, invalidated narration, and multiple runs', async () => {
    await fs.unlink(filePath);
    expect((await request()).status).toBe(404);
    await fs.writeFile(filePath, recording(8_000));
    expect((await request()).status).toBe(404);
    await fs.writeFile(filePath, recording());
    const action = scene.actions![0]!;
    if (action.type !== 'speech') throw new Error('Expected fixture speech');
    const invalidated = { ...action, audioInvalidated: true };
    scene.actions = [invalidated];
    expect((await request()).status).toBe(404);
    scene.actions = [action, { ...action, id: 'second-run' }];
    expect((await request()).status).toBe(404);
  });

  it('opens measured runs lazily at an authored hold under the exact staff comparison revision', async () => {
    if (scene.type !== 'whiteboard-episode') throw new Error('Expected native content');
    const step = scene.content.program.steps[0]!;
    const after = { id: 'comparison-after-hold', text: 'نواصل الشرح.' };
    step.sentences = [...step.sentences, after];
    step.say = step.sentences.map(({ text }) => text).join(' ');
    const first = scene.actions![0]!;
    if (first.type !== 'speech' || !first.audioProvenance?.episodeSegmentMap)
      throw new Error('Expected recorded comparison run');
    const { narrationAudioFileName } = await import('@/lib/server/speech/narration-audio-store');
    const secondFile = narrationAudioFileName('second-run', fingerprint, 'wav');
    const secondRecording = path.join(root, target.stageId, 'audio', secondFile);
    const secondPath = `/api/classroom-media/${target.stageId}/audio/${secondFile}`;
    const digest = createHash('sha256').update(after.text).digest('hex');
    const second = {
      ...first,
      id: 'second-run',
      text: after.text,
      audioId: 'second-voice',
      audioUrl: secondPath,
      audioProvenance: {
        ...first.audioProvenance,
        originalDigest: digest,
        preparedDigest: digest,
        originalChars: after.text.length,
        preparedChars: after.text.length,
        episodeSegmentMap: {
          durationMs: 400,
          segments: [{ startMs: 0, endMs: 400, sentenceIds: [after.id] }],
        },
      },
    };
    scene.actions = [
      first,
      {
        id: 'arithmetic',
        type: 'activity',
        pattern: 'independent_application',
        inputType: 'numeric',
        evaluation: 'deterministic',
        prompt: 'احسب ٣ + ٢',
        key: { kind: 'numeric', value: '5' },
        authority: { source: 'calculation' },
      },
      second,
    ];
    const initial = await request();
    expect(initial.status).toBe(200);
    const initialText = await initial.text();
    expect(initialText).not.toContain(secondPath);
    expect(JSON.parse(initialText)).toMatchObject({
      run: { audioId: pathname, canFinish: false, startSentenceId: 'sentence-wb-1' },
      participation: {
        speechActionIds: ['speech', 'second-run'],
        timeline: { participation: [{ kind: 'activity', actionId: 'arithmetic', runBoundary: 1 }] },
        actions: [{ id: 'arithmetic', type: 'activity', prompt: 'احسب ٣ + ٢' }],
      },
    });
    expect(JSON.parse(initialText).participation.actions[0]).not.toHaveProperty('key');
    expect((await request(signed, revision, 1)).status).toBe(404);
    await fs.writeFile(secondRecording, recording());
    expect((await request(mintStaffPreviewGrant(target), revision, 1)).status).toBe(404);
    expect((await request(signed, revision + 1, 1)).status).toBe(404);
    const resumed = await request(signed, revision, 1);
    expect(resumed.status).toBe(200);
    expect(resumed.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await resumed.json()).toEqual({
      runIndex: 1,
      speechActionId: 'second-run',
      run: expect.objectContaining({ audioId: secondPath, startSentenceId: after.id }),
    });
    expect((await request(signed, revision, 2)).status).toBe(404);
  });

  it('plays an authored visual reference in its measured sentence on the pinned revision', async () => {
    if (scene.type !== 'whiteboard-episode') throw new Error('Expected native content');
    const step = scene.content.program.steps[0]!;
    const { id: sentenceId } = step.sentences[0]!;
    step.ops[0]!.cue = { sentenceId, text: 'المعادلة' };
    const response = await request();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      run: {
        timeline: {
          entries: expect.arrayContaining([
            expect.objectContaining({ sentenceId, opIndex: 0, startMs: 0, endMs: 200 }),
          ]),
        },
      },
    });
  });
});
