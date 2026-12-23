// @vitest-environment jsdom
import { reviewSentence } from '@/components/scene-renderers/board-help-offer';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { WhiteboardTimeline } from '@openmaic/dsl';
import {
  WhiteboardEpisodePlaybackContext,
  WhiteboardEpisodeRenderer,
  type WhiteboardEpisodeScene,
} from '@/components/scene-renderers/whiteboard-episode-renderer';
import type { WhiteboardAuthorPlayback } from '@/lib/playback/whiteboard-author-player';
import type { WhiteboardWebAudio } from '@/lib/playback/whiteboard-episode-bridge';
import {
  linkedBoardContent,
  linkedBoardTimeline,
  LINKED_BOARD_WINDOWS,
  wideLinkedBoardContent,
} from '../fixtures/whiteboard-episode/linked-board';

vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof import('react-i18next')>()),
  useTranslation: () => ({ ready: false }),
}));
vi.mock('@/lib/hooks/use-i18n', () => ({
  useI18n: () => ({ locale: 'en-US', t: (key: string) => key }),
}));

const scene: WhiteboardEpisodeScene = {
  id: 'scene',
  stageId: 'stage',
  title: 'Preview',
  order: 0,
  type: 'whiteboard-episode',
  content: {
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: {
      episodeId: 'episode',
      title: 'Preview',
      lang: 'en',
      steps: [
        {
          id: 'step',
          title: 'Current step',
          say: 'Authorized narration.',
          sentences: [{ id: 'first', text: 'Authorized narration.' }],
          ops: [{ op: 'line', id: 'first-mark', x1: 10, y1: 20, x2: 40, y2: 20 }],
        },
      ],
    },
  },
  actions: [],
};
const timeline: WhiteboardTimeline = {
  formatVersion: 1,
  episodeId: 'episode',
  entries: [
    { kind: 'op', stepId: 'step', opIndex: 0, sentenceId: 'first', startMs: 20, endMs: 80 },
  ],
};
const sentenceWindow = { sentenceId: 'first', startMs: 0, endMs: 100 };
const audioId = 'authorized-audio';

it.each(['signed step', 'author playback', 'pause during authorization'])(
  'plays the authorized %s after an invalid board artifact',
  async (mode) => {
    let authorize!: () => void;
    const authorization = new Promise<void>((resolve) => {
      authorize = resolve;
    });
    const openRun = vi.fn<WhiteboardAuthorPlayback['openRun']>(async (request) => {
      if (mode === 'pause during authorization') await authorization;
      return {
        identity: request.identity,
        runIndex: request.runIndex,
        speechActionId: request.speechActionId,
        audioId,
      };
    });
    const authorPlayback: WhiteboardAuthorPlayback | undefined =
      mode !== 'signed step'
        ? {
            scope: { stageId: scene.stageId, sceneId: scene.id },
            plan: {
              timeMap: {
                formatVersion: 1,
                episodeId: 'episode',
                runs: [
                  {
                    durationMs: 100,
                    segments: [{ sentenceIds: ['first'], startMs: 0, endMs: 100 }],
                    sentences: [{ ...sentenceWindow, source: 'segment' }],
                  },
                ],
              },
              timeline,
              speechActionIds: ['speech'],
              actions: [],
            },
            content: scene.content,
            openRun,
            presentHold: vi.fn(),
          }
        : undefined;
    const audio: WhiteboardWebAudio = {
      play: vi.fn(async () => true),
      onEnded: vi.fn(),
      seek: vi.fn(() => true),
      setPlaybackRate: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      stop: vi.fn(),
      isPlaying: () => true,
      getCurrentTime: () => 0,
      getPlaybackRate: () => 1,
    };
    const register = vi.fn();
    const observe = vi.fn();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const host = document.createElement('div');
    const root = createRoot(host);
    const button = (name: string) =>
      [...host.querySelectorAll('button')].find(
        ({ textContent }) => textContent === 'whiteboard.episode' + name,
      );
    try {
      await act(async () => {
        root.render(
          createElement(
            WhiteboardEpisodePlaybackContext.Provider,
            {
              value: {
                artifact: { html: 'invalid runtime document', sha256: '0'.repeat(64) },
                authorPlayback,
                thinkingOverlay: createElement('div', { 'data-test-thinking': true }),
                run: {
                  audioId,
                  startSentenceId: 'first',
                  ...(authorPlayback ? {} : { stepId: 'step' }),
                  canFinish: false,
                  windows: [sentenceWindow],
                  timeline,
                },
                teachingMode: 'whiteboard',
                audio,
                rate: 1,
                register,
                onPlayback: vi.fn(),
                onSpeech: vi.fn(),
                onObservedSentence: observe,
              },
            },
            createElement(WhiteboardEpisodeRenderer, { scene }),
          ),
        );
      });
      expect(host.querySelector('[role="status"]')?.textContent).toBe(
        'whiteboard.episodeUnavailable',
      );
      expect(host.querySelector('iframe')).toBeNull();
      const overlay = host.querySelector('[data-test-thinking]')!;
      expect(overlay.parentElement?.className).toContain('relative');
      expect(overlay.parentElement?.contains(host.querySelector('[role="status"]'))).toBe(true);
      expect(overlay.parentElement?.contains(button('Play')!)).toBe(false);
      expect(button('Play')).toHaveProperty('disabled', false);
      expect(button('Restart')).toHaveProperty('disabled', false);
      expect(button('Finish')).toBeUndefined();

      await act(async () => button('Play')?.click());
      if (mode === 'pause during authorization') {
        await act(async () => button('Pause')!.click());
        await act(async () => authorize());
        expect(audio.play).not.toHaveBeenCalled();
        await act(async () => button('Play')!.click());
      }
      expect(audio.play).toHaveBeenCalledExactlyOnceWith(audioId);
      if (authorPlayback) expect(openRun).toHaveBeenCalledTimes(1);
      expect(register).not.toHaveBeenCalled();
      expect(observe).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      warn.mockRestore();
      vi.unstubAllGlobals();
    }
  },
);

it.each([
  ['with a wide equation', wideLinkedBoardContent(), 'touch-none'],
  ['where every equation fits', linkedBoardContent(), 'touch-pan-x'],
])('gives a board %s its own touch surface', async (_name, content, touch) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        createElement(
          WhiteboardEpisodePlaybackContext.Provider,
          {
            value: {
              artifact: { html: 'invalid runtime document', sha256: '0'.repeat(64) },
              run: { audioId, windows: LINKED_BOARD_WINDOWS, timeline: linkedBoardTimeline() },
              audio: { stop: vi.fn(), setPlaybackRate: vi.fn() },
              teachingMode: 'whiteboard',
              rate: 1,
              register: vi.fn(),
              onPlayback: vi.fn(),
              onSpeech: vi.fn(),
            } as never,
          },
          createElement(WhiteboardEpisodeRenderer, { scene: { ...scene, content } }),
        ),
      ),
    );
    expect(host.querySelector('div.select-none')?.className).toContain(touch);
  } finally {
    await act(async () => root.unmount());
    warn.mockRestore();
    vi.unstubAllGlobals();
  }
});

it('requires three replays and an observed sentence in the active signed step', () => {
  const run = { audioId, stepId: 'step', timeline, windows: [sentenceWindow], canFinish: false };
  const program = scene.content.program!;
  expect(reviewSentence(2, 'first', run, program)).toBeNull();
  expect(reviewSentence(3, null, run, program)).toBeNull();
  expect(reviewSentence(3, 'first', { ...run, stepId: 'other' }, program)).toBeNull();
  expect(reviewSentence(3, 'first', { ...run, windows: [] }, program)).toBeNull();
  expect(reviewSentence(3, 'first', run, program)).toBe('Authorized narration.');
});
