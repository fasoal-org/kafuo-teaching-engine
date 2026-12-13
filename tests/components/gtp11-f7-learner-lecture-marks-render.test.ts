// @vitest-environment jsdom

/**
 * GTP fix-plan V1.1 F7-followup: in learner mode the TE web player plays a DELIVERED reveal /
 * annotate. The scene is projected exactly as the persistence route delivers it to a learner
 * (the TE web declaration, scoped by `learnerDeliveryCapabilities`), loaded into the REAL stage
 * store, played by the real `PlaybackEngine` + `ActionEngine` into the REAL lecture-marks
 * store, and rendered by the canvas's own hook (`useLectureMarksView`) and the real
 * `LectureMarksOverlay`. The probe filters elements exactly as `ScreenCanvas` does.
 *
 * `until` (mark_until_v1, E1): after the final rebase the runtime is here (`endLectureMarksAt`),
 * so a delivered `until` mark is drawn and then removed as its named action starts; the
 * same scene without `until` keeps the mark (control).
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/store/settings', () => ({
  useSettingsStore: { getState: () => ({ ttsEnabled: false }) },
}));

import { ActionEngine } from '@/lib/action/engine';
import { LectureMarksOverlay } from '@/components/slide-renderer/Editor/LectureMarksOverlay';
import { useLectureMarksView } from '@/components/slide-renderer/Editor/use-lecture-marks';
import { screenElementDomId } from '@/components/slide-renderer/element-dom';
import {
  parseClientCapabilities,
  projectDeliveryFor,
} from '@/lib/delivery/visual-action-compatibility';
import { PlaybackEngine } from '@/lib/playback/engine';
import { TE_WEB_DOCUMENT_CAPABILITIES } from '@/lib/playback/attempt-hold';
import { learnerDeliveryCapabilities } from '@/lib/server/teaching-package/learner-audience';
import { resetLectureMarks } from '@/lib/store/lecture-marks';
import { useStageStore } from '@/lib/store/stage';
import type { StageStore } from '@/lib/api/stage-api';
import type { Scene } from '@/lib/types/stage';
import type { AudioPlayer } from '@/lib/utils/audio-player';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const ELEMENTS = ['el-eq', 'el-step'];

function storedScene(until?: string): Scene {
  return {
    id: 'scene-1',
    stageId: 'stage-f7',
    type: 'slide',
    title: 'F7',
    order: 1,
    content: { type: 'slide', canvas: { elements: ELEMENTS.map((id) => ({ id })) } },
    actions: [
      { id: 's0', type: 'speech', text: 'نبدأ بالمعادلة.' },
      {
        id: 'an1',
        type: 'annotate',
        elementId: 'el-eq',
        mark: 'circle',
        ...(until ? { until } : {}),
      },
      { id: 'rv1', type: 'reveal', elementIds: ['el-step'] },
      { id: 's1', type: 'speech', text: 'وهذه الخطوة الثانية.' },
      ...(until ? [{ id: 's2', type: 'speech', text: 'والآن ننتقل إلى الخطوة الأخيرة.' }] : []),
    ],
  } as unknown as Scene;
}

/** What the persistence route delivers to a learner of this Teaching Model version. */
function deliveredScene(teachingModel: string | null, until?: string): Scene {
  const capabilities = learnerDeliveryCapabilities(
    parseClientCapabilities(TE_WEB_DOCUMENT_CAPABILITIES),
    teachingModel,
  );
  const document = projectDeliveryFor({ scenes: [storedScene(until)] }, capabilities) as {
    scenes: Scene[];
  };
  return document.scenes[0]!;
}

/** The playback canvas's lecture-marks rendering, as in `ScreenCanvas`. */
function LearnerCanvasProbe({ sceneId }: { sceneId: string }) {
  const { hiddenElementIds, annotations } = useLectureMarksView(sceneId);
  const shown = hiddenElementIds
    ? ELEMENTS.filter((id) => !hiddenElementIds.includes(id))
    : ELEMENTS;
  return createElement(
    'div',
    { 'data-testid': 'canvas', style: { position: 'relative' } },
    ...shown.map((id) =>
      createElement(
        'div',
        { key: id, id: screenElementDomId(id), 'data-element': id },
        createElement('div', { className: 'element-content' }, id),
      ),
    ),
    annotations.length > 0 ? createElement(LectureMarksOverlay, { annotations }) : null,
  );
}

function audioPlayer(): AudioPlayer {
  return {
    play: vi.fn(async () => false),
    onEnded: vi.fn(),
    stop: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    isPlaying: vi.fn(() => false),
    hasActiveAudio: vi.fn(() => false),
  } as unknown as AudioPlayer;
}

const roots: Root[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  resetLectureMarks();
  // jsdom lays nothing out: give every box a size so the overlay measures.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    right: 100,
    bottom: 40,
    width: 100,
    height: 40,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect);
});

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  vi.useRealTimers();
  useStageStore.setState({ scenes: [], currentSceneId: null });
});

async function playLearnerScene(teachingModel: string | null, until?: string) {
  const scene = deliveredScene(teachingModel, until);
  useStageStore.setState({ scenes: [scene], currentSceneId: scene.id });
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(createElement(LearnerCanvasProbe, { sceneId: scene.id })));
  const engine = new PlaybackEngine(
    [scene],
    new ActionEngine(useStageStore as unknown as StageStore),
    audioPlayer(),
    { getPlaybackSpeed: () => 1 },
  );
  return { host, engine };
}

const shownElements = (host: HTMLElement) =>
  Array.from(host.querySelectorAll('[data-element]')).map((node) =>
    node.getAttribute('data-element'),
  );

describe('learner mode: the TE web player plays a delivered reveal / annotate', () => {
  it('g5.v16: the reveal target waits hidden, then shows; the annotate mark is drawn', async () => {
    const { host, engine } = await playLearnerScene('g5.v16');
    // Before playback reaches the reveal, its target is hidden and nothing is drawn.
    expect(shownElements(host)).toEqual(['el-eq']);
    expect(host.querySelector('[data-lecture-mark]')).toBeNull();
    await act(async () => {
      engine.start();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(shownElements(host)).toEqual(['el-eq']);
    // s0 dwells (no audio), then an1 + rv1 play and s1 starts.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(shownElements(host)).toEqual(['el-eq', 'el-step']);
    expect(host.querySelector('[data-lecture-mark="annotate-circle"]')).not.toBeNull();
  });

  it('g5.v16 until: the delivered mark is drawn, then removed as its named action starts', async () => {
    const delivered = deliveredScene('g5.v16', 's2');
    expect((delivered.actions ?? []).find((a) => a.id === 'an1')).toMatchObject({ until: 's2' });
    const { host, engine } = await playLearnerScene('g5.v16', 's2');
    await act(async () => {
      engine.start();
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(host.querySelector('[data-lecture-mark="annotate-circle"]')).not.toBeNull();
    // s1 dwells, then s2 starts: the mark ends there.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(host.querySelector('[data-lecture-mark]')).toBeNull();
    expect(shownElements(host)).toEqual(['el-eq', 'el-step']);
  });

  it('control: the same play time without until keeps the mark', async () => {
    const { host, engine } = await playLearnerScene('g5.v16');
    await act(async () => {
      engine.start();
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(host.querySelector('[data-lecture-mark="annotate-circle"]')).not.toBeNull();
  });

  it('g5.v15: nothing was delivered, so nothing is hidden or drawn (today)', async () => {
    const scene = deliveredScene('g5.v15');
    expect((scene.actions ?? []).map((a) => a.id)).toEqual(['s0', 's1']);
    const { host, engine } = await playLearnerScene('g5.v15');
    expect(shownElements(host)).toEqual(['el-eq', 'el-step']);
    await act(async () => {
      engine.start();
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(shownElements(host)).toEqual(['el-eq', 'el-step']);
    expect(host.querySelector('[data-lecture-mark]')).toBeNull();
  });
});
