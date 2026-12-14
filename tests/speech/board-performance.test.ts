import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect, vi } from 'vitest';
import {
  BOARD_VOICE,
  BOARD_RECIPE,
  boardPerformance,
  renderPerformance,
} from '@/lib/server/speech/board-performance';
import { prepareEpisodeNarration } from '@/lib/server/speech/episode-narration';
import { inspectMp3 } from '@/lib/server/speech/audio-concat';
import { readSpeechConfig } from '@/lib/server/speech/config';
import type { SynthesisRequest } from '@/lib/server/speech/narration-synthesis';

const route = {
  routeId: 'configured',
  providerId: 'cartesia-tts',
  voiceId: BOARD_VOICE,
  modelId: 'sonic-3.6',
  language: 'ar',
  settingKey: 'teaching_tts.route.MATH',
} as const;
const config = readSpeechConfig({ SCIENTIFIC_TTS_MODE: 'off' });
const input = {
  stage: { language: 'ar-SA', subjectCode: 'PHYSICS' },
  route,
  config,
  governedCredentials: () => ({ available: true, apiKey: 'fake' }),
  fallback: { providerId: 'cartesia-tts', voice: BOARD_VOICE, modelId: route.modelId, speed: 1 },
};
const sentences = [
  { id: 'q', text: 'وش تتوقع؟' },
  { id: 'a', text: 'انتبه هنا.' },
];
const say = sentences.map((s) => s.text).join(' ');
const program = {
  episodeId: 'ep',
  title: 'الحركة',
  lang: 'ar-SA',
  steps: [{ id: 's', title: 'حركة', say, sentences, ops: [] }],
};

it('keeps the reviewed voice opt-in, cross-subject and separate from older repairs', async () => {
  const plain = {
    ...program,
    steps: [
      {
        ...program.steps[0]!,
        say: 'الماء سائل.',
        sentences: [{ id: 'neutral', text: 'الماء سائل.' }],
      },
    ],
  };
  const [baseline] = await prepareEpisodeNarration(plain, input, false);
  const [neutral] = await prepareEpisodeNarration(plain, input, true);
  expect(neutral?.plan.fingerprint).toEqual(baseline?.plan.fingerprint);
  expect(neutral?.performance).toBeUndefined();
  const old = await prepareEpisodeNarration(program, input, false);
  const active = await prepareEpisodeNarration(program, input, true);
  expect(active[0]?.plan.sentText).toBe(old[0]?.plan.sentText);
  expect(active[0]?.plan.fingerprint).toMatch(/^fp1:[\w-]{43}$/);
  expect(active[0]?.plan.fingerprint).not.toBe(old[0]?.plan.fingerprint);
  expect(active[0]?.performance?.settings.pauseMs).toBe(1100);
  expect(active[1]?.performance?.settings.pauseMs).toBe(0);
  expect(
    (
      await prepareEpisodeNarration(
        program,
        { ...input, route: { ...route, voiceId: 'other' } },
        true,
      )
    )[0]?.performance,
  ).toBeUndefined();
  expect(
    (
      await prepareEpisodeNarration(
        program,
        { ...input, fallback: { ...input.fallback, speed: 0.8 } },
        true,
      )
    )[0]?.performance,
  ).toBeUndefined();
});
it('does not invent learner feedback, alter plain speech or take arbitrary filter settings', () => {
  expect(boardPerformance('الماء سائل.', 'atempo=9', false)).toMatchObject({
    mode: 'neutral',
    tempo: 1,
    pauseMs: 0,
  });
  expect(boardPerformance('صفر! وش بقى؟', undefined, false)).toMatchObject({
    accent: true,
    pauseMs: 950,
  });
  expect(boardPerformance('وش تلاحظ؟', 'calmness', true)).toMatchObject({
    mode: 'calmness',
    pauseMs: 0,
  });
});
it.skipIf(spawnSync('ffmpeg', ['-version']).status !== 0)(
  'measures actual MP3 frames, preserves anchors, recovers a filter failure and reuses the finished run',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'voice-b-'));
    vi.stubEnv('OPENMAIC_CLASSROOMS_DIR', dir);
    vi.stubEnv('WHITEBOARD_VOICE_PROFILE', BOARD_RECIPE);
    vi.resetModules();
    try {
      const { synthesizeEpisodeNarrationRun, planEpisodeSentenceSegments } =
        await import('@/lib/server/speech/narration-synthesis');
      const bytes = execFileSync('ffmpeg', [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:duration=1:sample_rate=24000',
        '-b:a',
        '128k',
        '-f',
        'mp3',
        'pipe:1',
      ]);
      const duration = inspectMp3(bytes).durationSeconds;
      const audio = {
        bytes,
        format: 'mp3' as const,
        durationSeconds: duration,
        segmentDurationsSeconds: [duration],
        words: [{ source: 'provider' as const, start: 0, end: 2, startMs: 150, endMs: 500 }],
      };
      const synthesizeSentence = vi.fn(async (req: SynthesisRequest) => ({
        outcome: 'generated' as const,
        path: req.plan.path,
        reason: req.reason,
        audio,
        warnings: [],
        usage: { segments: 1, preparedChars: req.action.text.length },
      }));
      const prepared = (await prepareEpisodeNarration(program, input)).map(
        planEpisodeSentenceSegments,
      );
      const args = {
        stageId: 'board-test',
        action: { id: 'run', type: 'speech' as const, text: say },
        config,
        sentences: prepared,
        synthesizeSentence,
      };
      const path = process.env.PATH;
      vi.stubEnv('PATH', dir);
      await expect(synthesizeEpisodeNarrationRun(args)).rejects.toThrow();
      vi.stubEnv('PATH', path);
      const run = await synthesizeEpisodeNarrationRun(args);
      expect(run.provenance.episodeVoiceProfile).toBe(BOARD_RECIPE);
      const map = run.provenance.episodeSegmentMap!;
      expect(map.segments[0]!.speechEndMs).toBeCloseTo(map.segments[0]!.endMs - 1100);
      expect(map.durationMs).toBeCloseTo(inspectMp3(run.bytes).durationSeconds * 1000);
      expect(map.segments[0]!.words![0]!.endMs).toBeLessThan(map.segments[0]!.endMs - 1100);
      expect(map.segments[1]!.startMs).toEqual(map.segments[0]!.endMs);
      expect(map.segments[1]!.words![0]!.startMs).toBeGreaterThan(map.segments[1]!.startMs);
      const replay = await synthesizeEpisodeNarrationRun(args);
      expect(replay.reused).toBe(true);
      expect(replay.provenance.fingerprint).toBe(run.provenance.fingerprint);
      expect(synthesizeSentence.mock.calls.map(([r]) => r.profile.speed)).toEqual([1.06, 0.91]);
      expect(await renderPerformance(audio, boardPerformance('عادي', null, true))).toBe(audio);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
      await rm(dir, { recursive: true, force: true });
    }
  },
  20000,
);
