// @vitest-environment jsdom
import { createHash, webcrypto } from 'node:crypto';
import { act, createElement, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useAuthorPreviewState } from '@/lib/playback/comparison-whiteboard-preview';
import {
  postWhiteboardEvidence,
  playbackEvidenceScope,
} from '@/lib/whiteboard/post-whiteboard-evidence';
import { WhiteboardRuntimeHost } from '@/components/scene-renderers/WhiteboardRuntimeHost';
import { whiteboardRuntimeMessage } from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';

const html = '<!DOCTYPE html>\n<html><head></head><body></body></html>';
const artifact = { html, sha256: createHash('sha256').update(html).digest('hex') };
let container: HTMLDivElement;
let root: Root;
const retry = vi.fn();
const post = vi.fn<() => Promise<void>>();

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('crypto', webcrypto);
  retry.mockReset();
  post.mockReset().mockResolvedValue(undefined);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function render(key: string) {
  await act(async () => {
    root.render(
      createElement(WhiteboardRuntimeHost, {
        artifact,
        t: (key) => key,
        episode: {
          episodeId: 'ep',
          program: {
            episodeId: 'ep',
            lang: 'ar',
            title: 'Board',
            steps: [
              {
                id: 'step',
                title: 'Step',
                say: 'hello',
                sentences: [{ id: 's', text: 'hello' }],
                ops: [{ op: 'line', id: 'ink', x1: 1, y1: 1, x2: 20, y2: 20 }],
              },
            ],
          },
        },
        failureScope: { stageId: 'stage', sceneId: 'scene' },
        onTransport: vi.fn(),
        onLoaded: vi.fn(),
        onPainted: vi.fn(),
        evidenceCapture: { key, post, retry },
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function boot() {
  await render('rev-1');
  // Let React commit artifact verification before checking the DOM on each poll.
  await vi.waitFor(
    async () => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(container.querySelector('iframe')).toBeTruthy();
    },
    { timeout: 500 },
  );
  const source = container.querySelector('iframe')!.contentWindow!;
  const send = vi.spyOn(source, 'postMessage').mockImplementation(() => {});
  const receive = (data: unknown) =>
    act(async () => {
      window.dispatchEvent(new MessageEvent('message', { data, source, origin: 'null' }));
    });
  await receive(whiteboardRuntimeMessage('ready', {}));
  await receive(whiteboardRuntimeMessage('loaded', { episodeIds: ['ep'] }));
  const answer = () => {
    const request = send.mock.calls.at(-1)![0];
    expect(request.kind).toBe('request-evidence');
    return receive(
      whiteboardRuntimeMessage('evidence', {
        episodeId: 'ep',
        requestId: request.requestId,
        boxes: [],
        snapshots: [],
        lint: { hard: [], soft: [] },
      }),
    );
  };
  return { receive, answer };
}

it('keeps playback visible on a rejected save and retries through a fresh preview only', async () => {
  post.mockRejectedValueOnce(new Error('private server response'));
  const { answer } = await boot();
  await answer();
  expect(container.querySelector('[role=alert]')?.textContent).toContain(
    'whiteboard.evidenceSaveFailed',
  );
  expect(container.textContent).not.toContain('private server response');
  expect(container.querySelector('[data-whiteboard-host=ready] iframe')).toBeTruthy();
  act(() => container.querySelector('button')!.click());
  expect(retry).toHaveBeenCalledOnce();
  expect(post).toHaveBeenCalledOnce();
  await render('rev-2');
  await answer();
  expect(post).toHaveBeenCalledTimes(2);
  expect(container.querySelector('[role=alert]')).toBeNull();
});

it('ignores an earlier failed save after a new revision has been selected', async () => {
  let reject!: () => void;
  post.mockImplementationOnce(
    () =>
      new Promise((_, fail) => {
        reject = fail;
      }),
  );
  const { answer } = await boot();
  await answer();
  await render('rev-2');
  await answer();
  await act(async () => reject());
  expect(post).toHaveBeenCalledTimes(2);
  expect(container.querySelector('[role=alert]')).toBeNull();
});

it('surfaces runtime evidence errors without stopping playback or writing stale data', async () => {
  const { receive, answer } = await boot();
  await receive(whiteboardRuntimeMessage('error', { code: 'evidence_failed', message: 'failed' }));
  await answer();
  expect(post).not.toHaveBeenCalled();
  expect(container.querySelector('[role=alert]')).toBeTruthy();
  expect(container.querySelector('[data-whiteboard-host=ready] iframe')).toBeTruthy();
});

it.each(['during preview read', 'lost acknowledgement'])(
  'refreshes from a verified manifest after a sibling write — %s',
  async (scenario) => {
    const scene = {
      id: 'current',
      stageId: 'stage',
      title: 'Board',
      order: 2,
      type: 'whiteboard-episode',
      content: {
        formatVersion: 1,
        type: 'whiteboard-episode',
        program: {
          episodeId: 'ep',
          lang: 'ar',
          title: 'Board',
          steps: [
            {
              id: 'step',
              title: 'Step',
              say: 'hello',
              sentences: [{ id: 's', text: 'hello' }],
              ops: [],
            },
          ],
        },
      },
    } satisfies NonNullable<Parameters<typeof useAuthorPreviewState>[0]>;
    const updated = vi.fn<(value: ReturnType<typeof useAuthorPreviewState>) => void>();
    function Preview() {
      const state = useAuthorPreviewState(scene);
      useEffect(() => updated(state), [state]);
      return null;
    }
    const latestScope = () => updated.mock.calls.at(-1)?.[0].preview?.evidenceScope;
    let revision = 7;
    let stale!: (value: Response) => void;
    let firstSignal!: AbortSignal;
    const preview = () =>
      Response.json({
        scene,
        artifact,
        teachingModel: { key: 'g5', version: 'g5.v16' },
        predecessors: [],
        run: {
          audioId: '/api/classroom-media/stage/audio/tts-recorded.mp3',
          canFinish: true,
          timeline: { episodeId: 'ep', entries: [] },
          windows: [{ sentenceId: 's', startMs: 0, endMs: 100 }],
        },
      });
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      if (init.method === 'PUT') {
        revision = 8;
        if (scenario === 'lost acknowledgement') throw new Error('reply lost');
        return Response.json({ stageRev: 8, sceneRev: 4 });
      }
      if (url.endsWith('/scene-revisions'))
        return Response.json({ rev: revision, scenes: [{ id: scene.id, rev: 2 }] });
      if (url.includes('revision=7') && scenario === 'during preview read') {
        firstSignal = init.signal!;
        return new Promise<Response>((resolve) => {
          stale = resolve;
        });
      }
      return preview();
    });
    vi.stubGlobal('fetch', fetch);
    await act(async () => root.render(createElement(Preview)));
    expect(fetch).toHaveBeenCalledTimes(2);
    const original = latestScope();
    if (scenario === 'lost acknowledgement') expect(original?.stageRev).toBe(7);
    await act(async () => {
      const write = postWhiteboardEvidence(
        { stageId: 'stage', sceneId: 'previous', stageRev: 7, sceneRev: 3 },
        artifact,
        [],
        whiteboardRuntimeMessage('evidence', {
          episodeId: 'prev',
          requestId: 'request',
          boxes: [],
          snapshots: [],
          lint: { hard: [], soft: [] },
        }),
      );
      if (scenario === 'lost acknowledgement') await expect(write).rejects.toThrow('reply lost');
      else await write;
    });
    expect(fetch.mock.calls.at(-1)![0]).toContain('whiteboardAuthorPreview=1&revision=8');
    if (scenario === 'during preview read') {
      expect(firstSignal.aborted).toBe(true);
      await act(async () => stale(preview()));
    } else expect(playbackEvidenceScope(original!)).toBe(original);
    expect(latestScope()).toMatchObject({ stageRev: 8, sceneRev: 2 });
    expect(fetch).toHaveBeenCalledTimes(5);
  },
);
