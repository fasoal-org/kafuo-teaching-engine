import { createRoot } from 'react-dom/client';
import '@/lib/i18n/config';
import { I18nProvider } from '@/lib/hooks/use-i18n';
import {
  WhiteboardEpisodePlaybackContext,
  WhiteboardEpisodeRenderer,
  type WhiteboardEpisodeScene,
} from '@/components/scene-renderers/whiteboard-episode-renderer';
import type {
  WhiteboardWebAudio,
  WhiteboardWebNarrationRun,
  WhiteboardWebRuntimeArtifact,
} from '@/lib/playback/whiteboard-episode-bridge';

function wavFixture(durationMs: number): string {
  const rate = 8000;
  const samples = Math.round((durationMs * rate) / 1000);
  const bytes = new Uint8Array(44 + samples * 2);
  const data = new DataView(bytes.buffer);
  const word = (offset: number, text: string) => bytes.set(new TextEncoder().encode(text), offset);
  word(0, 'RIFF');
  data.setUint32(4, bytes.length - 8, true);
  word(8, 'WAVEfmt ');
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true);
  data.setUint16(22, 1, true);
  data.setUint32(24, rate, true);
  data.setUint32(28, rate * 2, true);
  data.setUint16(32, 2, true);
  data.setUint16(34, 16, true);
  word(36, 'data');
  data.setUint32(40, samples * 2, true);
  for (let sample = 0; sample < samples; sample++) {
    const amplitude = Math.sin((sample / rate) * 440 * Math.PI * 2) * 1000;
    data.setInt16(44 + sample * 2, amplitude, true);
  }
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return 'data:audio/wav;base64,' + btoa(binary);
}

const scene: WhiteboardEpisodeScene = {
  id: 'scene',
  stageId: 'preview',
  type: 'whiteboard-episode',
  title: 'Preview',
  order: 0,
  content: {
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: {
      episodeId: 'episode',
      lang: 'en',
      title: 'Preview',
      steps: ['first', 'second'].map((id, index) => ({
        id: 'step-' + id,
        title: id,
        say: id,
        sentences: [{ id, text: id }],
        ops: [{ op: 'line', id, x1: 100, x2: 400, y1: 100 + index * 100, y2: 100 + index * 100 }],
      })),
    },
  },
  actions: [],
} as WhiteboardEpisodeScene;
const run: WhiteboardWebNarrationRun = {
  audioId: 'local-narration',
  timeline: {
    entries: [
      {
        kind: 'op',
        stepId: 'step-first',
        opIndex: 0,
        sentenceId: 'first',
        startMs: 100,
        endMs: 400,
      },
      {
        kind: 'op',
        stepId: 'step-second',
        opIndex: 0,
        sentenceId: 'second',
        startMs: 1000,
        endMs: 1300,
      },
    ],
  },
  windows: [
    { sentenceId: 'first', startMs: 0, endMs: 950 },
    { sentenceId: 'second', startMs: 950, endMs: 1500 },
  ],
  canFinish: true,
};

const media = new Audio(wavFixture(1500));
media.muted = true;
const audio: WhiteboardWebAudio = {
  async play() {
    await media.play();
    return true;
  },
  onEnded(fn) {
    media.onended = fn;
  },
  seek(ms) {
    media.currentTime = ms / 1000;
    return true;
  },
  pause() {
    media.pause();
  },
  resume() {
    void media.play();
  },
  stop() {
    media.pause();
    media.currentTime = 0;
  },
  getCurrentTime: () => media.currentTime * 1000,
  isPlaying: () => !media.paused && !media.ended,
  getPlaybackRate: () => media.playbackRate,
};

Object.assign(window, {
  fixtureMedia: media,
  mountWhiteboardFixture(artifact: WhiteboardWebRuntimeArtifact, fault?: 'digest' | 'raster') {
    const root = createRoot(document.getElementById('fixture')!);
    const source = structuredClone(scene);
    if (fault === 'raster') {
      source.content.program.steps[0]!.ops[0] = {
        op: 'image',
        id: 'withheld',
        x: 100,
        y: 100,
        w: 200,
        h: 200,
        src: 'unreleased-raster',
      };
    }
    root.render(
      <I18nProvider>
        <WhiteboardEpisodePlaybackContext.Provider
          value={{
            artifact,
            run: { ...run, canFinish: fault === undefined },
            audio,
            rate: 1,
            register: () => {},
            onPlayback: (mode) => {
              document.body.dataset.mode = mode;
            },
            onSpeech: (speech) => {
              document.body.dataset.speech = speech;
            },
          }}
        >
          <WhiteboardEpisodeRenderer scene={source} />
        </WhiteboardEpisodePlaybackContext.Provider>
      </I18nProvider>,
    );
  },
});
