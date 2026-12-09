import { chromium } from '@playwright/test';
import { describe, expect, it } from 'vitest';
import { buildDocument } from '../scripts/build-document.mjs';
import {
  whiteboardHostMessage,
  type WhiteboardBridgeEpisode,
  type WhiteboardHostMessage,
  type WhiteboardRuntimeMessage,
} from '../src/host-protocol';
import {
  deliveredWhiteboardEpisodePrefix,
  locateWhiteboardSentenceBoundary,
  whiteboardOpSentenceId,
} from '../src/state';

const base: WhiteboardBridgeEpisode = {
  episodeId: 'base',
  program: {
    episodeId: 'base',
    title: 'Previous episode',
    lang: 'en',
    steps: [
      {
        id: 'base-step',
        title: 'Initial mark',
        say: 'Mark the board.',
        sentences: [{ id: 'base-sentence', text: 'Mark the board.' }],
        ops: [{ op: 'write', id: 'old-mark', text: 'old mark', x: 15, y: 60 }],
      },
    ],
  },
};

const episode: WhiteboardBridgeEpisode = {
  episodeId: 'current',
  program: {
    episodeId: 'current',
    title: 'New episode',
    lang: 'en',
    steps: [
      {
        id: 'step',
        title: 'Replace the old mark',
        say: 'Draw the next mark. Erase the old mark. Reveal the answer.',
        sentences: [
          { id: 'draw', text: 'Draw the next mark.' },
          { id: 'erase', text: 'Erase the old mark.' },
          { id: 'answer', text: 'Reveal the answer.' },
        ],
        ops: [
          { op: 'write', id: 'new-mark', text: 'new mark', x: 20, y: 120 },
          { op: 'erase', ids: ['old-mark'], cue: { sentenceId: 'erase', text: 'Erase' } },
          {
            op: 'write',
            id: 'answer-text',
            text: 'separate answer',
            x: 200,
            y: 240,
            cue: { sentenceId: 'answer', text: 'answer' },
          },
        ],
      },
    ],
  },
  timeline: {
    entries: [
      { kind: 'op', stepId: 'step', opIndex: 0, sentenceId: 'draw', startMs: 0, endMs: 1600 },
    ],
  },
};

describe('the delivered whiteboard prefix', () => {
  it('retains the ordered predecessors of a requested episode and refuses undelivered episodes', () => {
    expect(deliveredWhiteboardEpisodePrefix([base, episode], 'base')).toEqual([base]);
    expect(deliveredWhiteboardEpisodePrefix([base, episode], 'current')).toEqual([base, episode]);
    expect(deliveredWhiteboardEpisodePrefix([base, episode], 'held')).toBeNull();
    expect(locateWhiteboardSentenceBoundary([base, episode], 'held', null)).toBeNull();
    expect(
      locateWhiteboardSentenceBoundary([base, episode], 'current', 'base-sentence'),
    ).toBeNull();
  });

  it('resolves whole predecessor steps and only preceding ops in the boundary step', () => {
    expect(locateWhiteboardSentenceBoundary([base, episode], 'current', null)).toMatchObject({
      stepIndex: 1,
      sentenceIndex: -1,
      prefixOpIndices: [],
    });
    expect(locateWhiteboardSentenceBoundary([base, episode], 'current', 'erase')).toMatchObject({
      stepIndex: 1,
      sentenceIndex: 1,
      prefixOpIndices: [0],
    });
    expect(locateWhiteboardSentenceBoundary([base, episode], 'current', 'answer')).toMatchObject({
      stepIndex: 1,
      sentenceIndex: 2,
      prefixOpIndices: [0, 1],
    });
  });

  it('keeps untimed op assignment and rejects an entirely unknown sentence', () => {
    const step = episode.program.steps[0]!;
    expect(whiteboardOpSentenceId(step, 0, undefined)).toBe('draw');
    expect(whiteboardOpSentenceId(step, 1, undefined)).toBe('erase');
    expect(locateWhiteboardSentenceBoundary([episode], 'current', 'not-delivered')).toBeNull();
  });
});

it.runIf(process.env.WHITEBOARD_STATE_BROWSER === '1')(
  'atomically reconstructs a delivered sentence boundary, cancels a stale stroke and scopes evidence',
  async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const requests: string[] = [];
      page.on('request', (request) => requests.push(request.url()));
      await page.route('**/*', (route) => route.abort());
      await page.setContent(buildDocument().html);
      const results = await page.evaluate(
        async (commands) => {
          const local = window as unknown as {
            KafuoWhiteboard: { postMessage: (raw: string) => void };
            __kafuoWhiteboardReceive: (message: WhiteboardHostMessage) => Promise<void>;
            __wb: { getState: () => { objects: { id: string }[] }; boardSVG: () => string };
          };
          const replies: WhiteboardRuntimeMessage[] = [];
          local.KafuoWhiteboard = { postMessage: (raw) => replies.push(JSON.parse(raw)) };
          const receive = local.__kafuoWhiteboardReceive;
          const ids = () => local.__wb.getState().objects.map(({ id }) => id);
          await receive(commands.load);
          const initial = ids();
          const observed: string[][] = [];
          const observer = new MutationObserver(() => observed.push(ids()));
          observer.observe(document.querySelector('#board')!, { subtree: true, childList: true });
          try {
            await receive(commands.seekBoundary);
          } finally {
            observer.disconnect();
          }
          const atBoundary = ids();
          const svg = local.__wb.boardSVG();
          await receive(commands.state);
          await receive(commands.baseEvidence);
          await receive(commands.heldEvidence);
          const stableReplies = replies.slice();

          await receive(commands.seekStart);
          const afterReset = ids();
          replies.length = 0;
          const stale = receive(commands.play);
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          await receive(commands.pause);
          await receive(commands.seekBoundary);
          await stale;
          const recoveryReplies = replies.slice();
          const afterRecovery = ids();
          await receive(commands.replacement);
          return {
            initial,
            observed,
            atBoundary,
            svg,
            stableReplies,
            afterReset,
            recoveryReplies,
            afterRecovery,
            replacement: ids(),
          };
        },
        {
          load: whiteboardHostMessage('load', { episodes: [base, episode] }),
          seekBoundary: whiteboardHostMessage('seek', {
            episodeId: 'current',
            sentenceId: 'answer',
          }),
          seekStart: whiteboardHostMessage('seek', { episodeId: 'current', sentenceId: null }),
          play: whiteboardHostMessage('sentence', {
            episodeId: 'current',
            sentenceId: 'draw',
            episodeTimeMs: 0,
          }),
          pause: whiteboardHostMessage('pause', {}),
          state: whiteboardHostMessage('request-state', { requestId: 'state' }),
          baseEvidence: whiteboardHostMessage('request-evidence', {
            episodeId: 'base',
            requestId: 'base-evidence',
          }),
          heldEvidence: whiteboardHostMessage('request-evidence', {
            episodeId: 'held',
            requestId: 'held-evidence',
          }),
          replacement: whiteboardHostMessage('load', { episodes: [episode] }),
        },
      );

      expect(results.initial).toEqual(['old-mark']);
      expect(results.observed).toContainEqual(['old-mark']);
      expect(
        results.observed.every(
          (ids) => ids.length === 1 && (ids[0] === 'old-mark' || ids[0] === 'new-mark'),
        ),
      ).toBe(true);
      expect(results.atBoundary).toEqual(['new-mark']);
      expect(results.svg).toContain('data-id="new-mark"');
      expect(results.svg).not.toContain('answer-text');
      expect(results.stableReplies.find(({ kind }) => kind === 'state')).toMatchObject({
        state: { atStep: 1, objects: [{ id: 'new-mark' }] },
      });
      expect(results.stableReplies.filter(({ kind }) => kind === 'evidence')).toMatchObject([
        {
          episodeId: 'base',
          snapshots: [{ stepId: 'base-step', state: { objects: [{ id: 'old-mark' }] } }],
        },
      ]);
      expect(results.stableReplies).toContainEqual(
        expect.objectContaining({
          kind: 'error',
          code: 'unknown_episode',
        }),
      );
      expect(results.afterReset).toEqual(['old-mark']);
      expect(results.afterRecovery).toEqual(['new-mark']);
      expect(
        results.recoveryReplies.filter(({ kind }) => kind === 'painted' || kind === 'error'),
      ).toMatchObject([{ kind: 'painted', episodeId: 'current', sentenceId: 'answer' }]);
      expect(results.replacement).toEqual([]);
      expect(requests).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  15_000,
);
