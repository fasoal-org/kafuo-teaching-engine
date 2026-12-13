import { createRoot, type Root } from 'react-dom/client';
import { useMemo, useState } from 'react';
import {
  comparisonWhiteboardPlayback,
  openAuthorWhiteboardRun,
  useAuthorWhiteboardPreview,
  useComparisonWhiteboardPreview,
} from '@/lib/playback/comparison-whiteboard-preview';
import {
  createComparisonWhiteboardAudio,
  createSignedStepAudio,
  useSignedWhiteboardRuntime,
  useSignedWhiteboardStep,
} from '@/lib/playback/signed-whiteboard-step';
import type { WhiteboardAuthorPlayback } from '@/lib/playback/whiteboard-author-player';
import '@/lib/i18n/config';
import { I18nProvider } from '@/lib/hooks/use-i18n';
import { ActivityPanel } from '@/components/scene-renderers/activity-panel';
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
import type { ActivityAction, WhiteboardOp, WhiteboardProgram } from '@openmaic/dsl';
import type { WhiteboardBridgeEpisode } from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';

function wavFixture(durationMs: number, frequency = 440): string {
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
    const amplitude = Math.sin((sample / rate) * frequency * Math.PI * 2) * 1000;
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
const playedAudioIds: string[] = [];
const audio: WhiteboardWebAudio = {
  async play(audioId) {
    playedAudioIds.push(audioId);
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
  setPlaybackRate(value) {
    media.playbackRate = value;
  },
};

function preview(
  root: Root,
  artifact: WhiteboardWebRuntimeArtifact,
  source: WhiteboardEpisodeScene,
  narration: WhiteboardWebNarrationRun,
  predecessors?: readonly WhiteboardBridgeEpisode[],
  followCamera = false,
  requestedRate = 1,
) {
  document.body.dataset.previewEpisode = source.content.program.episodeId;
  root.render(
    <I18nProvider>
      <WhiteboardEpisodePlaybackContext.Provider
        value={{
          artifact,
          run: narration,
          teachingMode: 'whiteboard',
          teachingModel: { key: 'g5', version: 'g5.v16' },
          predecessors,
          followCamera,
          audio,
          rate: requestedRate,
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
}

function nativeEpisode(
  episodeId: string,
  authored: readonly { text: string; ops: WhiteboardOp[] }[],
) {
  const steps: WhiteboardProgram['steps'] = authored.map(({ text, ops }, index) => ({
    id: episodeId + '-step-' + index,
    title: text,
    say: text,
    sentences: [{ id: episodeId + '-sentence-' + index, text }],
    ops,
  }));
  const program = { episodeId, lang: 'en', title: episodeId, steps };
  const windows = steps.map((step, index) => ({
    sentenceId: step.sentences[0]!.id,
    startMs: 750 * index,
    endMs: 750 * (index + 1),
  }));
  const narration: WhiteboardWebNarrationRun = {
    audioId: 'local-' + episodeId,
    windows,
    canFinish: true,
    timeline: {
      entries: steps.flatMap(({ id, ops }, index) =>
        ops.map((_, opIndex) => ({
          kind: 'op' as const,
          stepId: id,
          opIndex,
          sentenceId: windows[index]!.sentenceId,
          startMs: windows[index]!.startMs + 80 + opIndex * 100,
          endMs: windows[index]!.startMs + 150 + opIndex * 100,
        })),
      ),
    },
  };
  const source: WhiteboardEpisodeScene = {
    ...scene,
    id: episodeId + '-scene',
    stageId: 'continuous-preview',
    content: { type: 'whiteboard-episode', formatVersion: 1, program },
  };
  return { source, narration, predecessor: { episodeId, program } };
}

const axis: WhiteboardOp = {
  op: 'line',
  id: 'axis',
  x1: 100,
  x2: 400,
  y1: 100,
  y2: 100,
};
const continuous = [
  nativeEpisode('episode-1', [
    {
      text: 'Draw the axis and its temporary mark.',
      ops: [axis, { ...axis, id: 'temporary', y1: 180, y2: 180 }],
    },
  ]),
  nativeEpisode('episode-2', [
    {
      text: 'Keep the axis, remove the temporary mark and draw an example.',
      ops: [
        { op: 'refer', ids: ['axis'] },
        { op: 'erase', ids: ['temporary'] },
        { ...axis, id: 'example', y1: 240, y2: 240 },
      ],
    },
  ]),
  nativeEpisode('episode-3', [
    {
      text: 'Move the axis and refer to the example.',
      ops: [
        { op: 'refer', ids: ['axis', 'example'] },
        { op: 'transform', target: 'axis', kind: 'geometric', dx: 80, dy: 20 },
      ],
    },
    {
      text: 'Clear the board and draw the final line.',
      ops: [
        { op: 'erase', all: true },
        { ...axis, id: 'redrawn' },
      ],
    },
  ]),
];

const framed = nativeEpisode('camera-episode', [
  {
    text: 'Draw three parts of one long diagram.',
    ops: [
      { op: 'rect', id: 'start', groupId: 'wbg_1', x: 60, y: 100, w: 140, h: 100 },
      { op: 'rect', id: 'middle', groupId: 'wbg_1', x: 60, y: 1250, w: 140, h: 100 },
      { op: 'rect', id: 'end', groupId: 'wbg_1', x: 60, y: 2400, w: 140, h: 100 },
    ],
  },
  {
    text: 'Now follow the diagram from its end back to its start and then its middle.',
    ops: [
      {
        op: 'refer',
        ids: ['end', 'start', 'middle'],
        cue: { sentenceId: 'camera-episode-sentence-1', text: 'diagram' },
      },
    ],
  },
  {
    text: 'The narration carries on after the camera movement.',
    ops: [],
  },
]);

const cameraRun = {
  ...framed.narration,
  timeline: {
    ...framed.narration.timeline,
    entries: framed.narration.timeline.entries.map((entry) =>
      entry.sentenceId === 'camera-episode-sentence-1'
        ? { ...entry, startMs: 800, endMs: 1400 }
        : entry,
    ),
  },
};

function SignedWhiteboardFixture() {
  const artifact = useSignedWhiteboardRuntime('preview', 'tp:fixture-learner');
  const { delivery, recheck } = useSignedWhiteboardStep(
    artifact,
    'preview',
    'scene',
    'tp:fixture-learner',
  );
  const [signedAudio] = useState(createSignedStepAudio);
  if (!delivery) return null;
  return (
    <I18nProvider>
      <WhiteboardEpisodePlaybackContext.Provider
        value={{
          artifact,
          run: delivery.run,
          rasters: delivery.rasters,
          teachingMode: 'whiteboard',
          audio: signedAudio,
          pdfExport: { learnerKey: 'tp:fixture-learner' },
          rate: 1,
          register: () => {},
          onPlayback: (mode) => {
            document.body.dataset.mode = mode;
            if (mode === 'finished') recheck();
          },
          onSpeech: () => {},
          onObservedSentence: (sentenceId) => {
            if (sentenceId) document.body.dataset.observedSentence = sentenceId;
            else delete document.body.dataset.observedSentence;
          },
        }}
      >
        <div data-signed-step={delivery.run.stepId}>
          <WhiteboardEpisodeRenderer scene={delivery.scene} />
        </div>
      </WhiteboardEpisodePlaybackContext.Provider>
    </I18nProvider>
  );
}

const comparisonSelection = { version: 'fixture-version', revision: '3' };

function AuthorWhiteboardFixture({ comparison = false }: { comparison?: boolean }) {
  const author = useAuthorWhiteboardPreview(comparison ? null : scene);
  const compared = useComparisonWhiteboardPreview(
    comparison ? comparisonSelection : undefined,
    scene.stageId,
    scene.id,
  );
  const preview = compared ?? author;
  const [audio] = useState(createComparisonWhiteboardAudio);
  const [hold, setHold] = useState<{
    activity?: ActivityAction;
    resume: (options?: { recheck?: boolean }) => void;
  } | null>(null);
  const authorPlayback = useMemo<WhiteboardAuthorPlayback | undefined>(() => {
    if (compared) return comparisonWhiteboardPlayback(compared, comparisonSelection);
    if (!author?.participation) return undefined;
    return {
      scope: author.evidenceScope,
      openRun: (request, signal) => openAuthorWhiteboardRun(author.evidenceScope, request, signal),
      plan: author.participation,
      content: author.scene.content,
      presentHold(action, proceed) {
        setHold({ activity: action.type === 'activity' ? action : undefined, resume: proceed });
        return () => setHold(null);
      },
    };
  }, [author, compared]);
  if (!preview) return null;
  return (
    <I18nProvider>
      <WhiteboardEpisodePlaybackContext.Provider
        value={{
          artifact: preview.artifact,
          run: preview.run,
          teachingMode: 'whiteboard',
          audio,
          rate: 1,
          authorPlayback,
          register: () => {},
          onPlayback: (mode) => {
            document.body.dataset.mode = mode;
          },
          onSpeech: () => {},
        }}
      >
        <WhiteboardEpisodeRenderer scene={preview.scene} />
        {hold?.activity && (
          <ActivityPanel
            event={{ sceneId: scene.id, id: hold.activity.id, action: hold.activity }}
            stageId={scene.stageId}
            learnerKey={null}
            lecturePaused
            onDone={(_activityId, options) => hold.resume(options)}
          />
        )}
        {hold && !hold.activity && <button onClick={() => hold.resume()}>Continue hold</button>}
      </WhiteboardEpisodePlaybackContext.Provider>
    </I18nProvider>
  );
}

Object.assign(window, {
  mountSignedWhiteboardFixture() {
    createRoot(document.getElementById('fixture')!).render(<SignedWhiteboardFixture />);
  },
  mountAuthorWhiteboardFixture(comparison = false) {
    createRoot(document.getElementById('fixture')!).render(
      <AuthorWhiteboardFixture comparison={comparison} />,
    );
  },
  signedWhiteboardFixtureScene: scene,
  signedWhiteboardFixtureWav: wavFixture,
  fixtureMedia: media,
  fixturePlayedAudio: playedAudioIds,
  mountWhiteboardCameraFixture(artifact: WhiteboardWebRuntimeArtifact) {
    media.src = wavFixture(2250);
    const root = createRoot(document.getElementById('fixture')!);
    preview(root, artifact, framed.source, cameraRun, undefined, true);
  },
  mountContinuousWhiteboardFixture(
    artifact: WhiteboardWebRuntimeArtifact,
    index: number,
    requestedRate = 1,
  ) {
    const root = createRoot(document.getElementById('fixture')!);
    function select(next: number, stageId?: string) {
      const { source, narration } = continuous[next]!;
      preview(
        root,
        artifact,
        stageId ? { ...source, stageId } : source,
        narration,
        continuous.slice(0, next).map((item) => item.predecessor),
        false,
        requestedRate,
      );
    }
    Object.assign(window, { selectWhiteboardFixture: select });
    select(index);
  },
  mountWhiteboardFixture(
    artifact: WhiteboardWebRuntimeArtifact,
    fault?: 'digest' | 'raster',
    requestedRate = 1,
  ) {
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
    Object.assign(window, {
      recoverWhiteboardFixture: () => preview(root, artifact, scene, run),
    });
    preview(
      root,
      artifact,
      source,
      { ...run, canFinish: fault === undefined },
      undefined,
      false,
      requestedRate,
    );
  },
});
