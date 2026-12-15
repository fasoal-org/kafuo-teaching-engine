import { afterEach, expect, it, vi } from 'vitest';
import { openAuthorWhiteboardRun } from '@/lib/playback/comparison-whiteboard-preview';
import {
  playbackEvidenceScope,
  postWhiteboardEvidence,
  trackAuthorEvidenceScope,
} from '@/lib/whiteboard/post-whiteboard-evidence';
import { MAX_WHITEBOARD_EVIDENCE_BYTES } from '@/lib/whiteboard/whiteboard-evidence-capture';
import { whiteboardRuntimeMessage } from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';

const scopeForPreview = () => ({ stageId: 'stage', sceneId: 'scene', stageRev: 7, sceneRev: 3 });
const artifact = { html: '', sha256: 'a'.repeat(64) };
const evidence = whiteboardRuntimeMessage('evidence', {
  episodeId: 'episode',
  requestId: 'request',
  boxes: [],
  lint: { hard: [], soft: [] },
  snapshots: [],
});
const request = {
  identity: { stageId: 'stage', sceneId: 'scene', episodeId: 'episode', playbackAttemptId: 'play' },
  runIndex: 1,
  speechActionId: 'speech',
  durationMs: 100,
  episodeOffsetMs: 200,
  windows: [{ sentenceId: 'next', startMs: 0, endMs: 100 }],
};
const audioId = '/api/classroom-media/stage/audio/tts-recorded.mp3';
const clip = () =>
  Response.json({
    runIndex: 1,
    speechActionId: 'speech',
    run: {
      audioId,
      timeline: { episodeId: 'episode' },
      startSentenceId: 'next',
      windows: request.windows,
    },
  });
const saved = () => Response.json({ stageRev: 8, sceneRev: 4 });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('advances audio and widget revisions only for the exact author preview, keeping the capture key stable', async () => {
  const scope = scopeForPreview();
  const key = JSON.stringify(scope);
  const fetch = vi.fn().mockResolvedValueOnce(saved()).mockImplementation(clip);
  vi.stubGlobal('fetch', fetch);
  await postWhiteboardEvidence(scope, artifact, [], evidence);
  expect(JSON.stringify(scope)).toBe(key);
  expect(playbackEvidenceScope(scope)).toEqual({ ...scope, stageRev: 8, sceneRev: 4 });
  expect(playbackEvidenceScope({ ...scope })).toEqual(scope);
  const { signal } = new AbortController();
  await expect(openAuthorWhiteboardRun(scope, request, signal)).resolves.toMatchObject({ audioId });
  expect(fetch.mock.calls[1]![0]).toContain('whiteboardAuthorPreview=1&revision=8&run=1');
  await openAuthorWhiteboardRun(scope, request, signal, true);
  expect(fetch.mock.calls[2]![0]).toContain('whiteboardStaffPreview=1&revision=7&run=1');
});

it('reopens a racing clip only once after its own evidence PUT commits', async () => {
  const scope = scopeForPreview();
  let commit!: (result: Response) => void;
  const put = new Promise<Response>((resolve) => {
    commit = resolve;
  });
  const fetch = vi
    .fn()
    .mockReturnValueOnce(put)
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(clip());
  vi.stubGlobal('fetch', fetch);
  const write = postWhiteboardEvidence(scope, artifact, [], evidence);
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  const run = openAuthorWhiteboardRun(scope, request, new AbortController().signal);
  expect(fetch.mock.calls[1]![0]).toContain('revision=7');
  await Promise.resolve();
  commit(saved());
  await write;
  await expect(run).resolves.toMatchObject({ audioId });
  expect(fetch.mock.calls[2]![0]).toContain('revision=8');
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('follows two successive sibling commits during audio reads without repeating a revision', async () => {
  const scope = scopeForPreview();
  const stop = trackAuthorEvidenceScope(scope);
  const revisions: number[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (init.method === 'PUT') {
      const { stageRev, sceneRev } = JSON.parse(String(init.body));
      return Response.json({ stageRev: stageRev + 1, sceneRev: sceneRev + 1 });
    }
    const revision = Number(new URL(url, 'https://example.invalid').searchParams.get('revision'));
    revisions.push(revision);
    if (revision === 9) return clip();
    expect(revisions.length).toBeLessThanOrEqual(2);
    await postWhiteboardEvidence(
      { ...scope, sceneId: 'sibling-' + revision, stageRev: revision },
      artifact,
      [],
      evidence,
    );
    return new Response(null, { status: 404 });
  });
  try {
    await expect(
      openAuthorWhiteboardRun(scope, request, new AbortController().signal),
    ).resolves.toMatchObject({ audioId });
    expect(revisions).toEqual([7, 8, 9]);
    expect(playbackEvidenceScope(scope)).toEqual({ ...scope, stageRev: 9 });
  } finally {
    stop();
  }
});

it('keeps identical evidence on its original revision and never follows an external edit', async () => {
  const scope = scopeForPreview();
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ stageRev: 7, sceneRev: 3 }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  vi.stubGlobal('fetch', fetch);
  await postWhiteboardEvidence(scope, artifact, [], evidence);
  await expect(
    openAuthorWhiteboardRun(scope, request, new AbortController().signal),
  ).resolves.toBeNull();
  expect(fetch).toHaveBeenCalledTimes(2);
});

it.each(['stale', 'network', 'unrelated revision'])(
  'rejects a %s write without advancing the author preview',
  async (failure) => {
    const scope = scopeForPreview();
    vi.stubGlobal('fetch', async () => {
      if (failure === 'network') throw new Error('offline');
      return failure === 'stale'
        ? new Response(null, { status: 409 })
        : Response.json({ stageRev: 9, sceneRev: 4 });
    });
    await expect(postWhiteboardEvidence(scope, artifact, [], evidence)).rejects.toThrow();
    expect(playbackEvidenceScope(scope)).toBe(scope);
  },
);

it('reports an oversized capture even after compaction without sending it', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  await expect(
    postWhiteboardEvidence(scopeForPreview(), artifact, [], {
      ...evidence,
      requestId: 'a'.repeat(MAX_WHITEBOARD_EVIDENCE_BYTES),
    }),
  ).rejects.toThrow(/limit/);
  expect(fetch).not.toHaveBeenCalled();
});

it('aborts a stalled PUT and leaves the author revision unchanged', async () => {
  vi.useFakeTimers();
  const scope = scopeForPreview();
  const fetch = vi.fn(
    (_url: string, { signal }: { signal: AbortSignal }) =>
      new Promise<Response>((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason)),
      ),
  );
  vi.stubGlobal('fetch', fetch);
  const failure = expect(postWhiteboardEvidence(scope, artifact, [], evidence)).rejects.toThrow();
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  await vi.advanceTimersByTimeAsync(15_000);
  await failure;
  expect(playbackEvidenceScope(scope)).toBe(scope);
});

it('serializes adjacent captures without changing the other scene revision or capture key', async () => {
  const previous = { ...scopeForPreview(), sceneId: 'previous', sceneRev: 5 };
  const current = scopeForPreview();
  const idle = { ...current, stageRev: 6 };
  const other = { ...current, stageId: 'elsewhere' };
  const release = [current, idle, other].map((scope) => trackAuthorEvidenceScope(scope));
  let commit!: (r: Response) => void;
  const fetch = vi
    .fn()
    .mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        commit = resolve;
      }),
    )
    .mockResolvedValueOnce(Response.json({ stageRev: 9, sceneRev: 4 }))
    .mockImplementation(clip);
  vi.stubGlobal('fetch', fetch);
  try {
    const first = postWhiteboardEvidence(previous, artifact, [], evidence);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    const next = postWhiteboardEvidence(current, artifact, [], evidence);
    commit(Response.json({ stageRev: 8, sceneRev: 6 }));
    await Promise.all([first, next]);
    expect(JSON.parse(fetch.mock.calls[1]![1].body)).toMatchObject({ stageRev: 8, sceneRev: 3 });
    expect(playbackEvidenceScope(current)).toEqual({ ...current, stageRev: 9, sceneRev: 4 });
    expect(current).toEqual(scopeForPreview());
    expect(playbackEvidenceScope(idle)).toBe(idle);
    expect(playbackEvidenceScope(other)).toBe(other);
    expect(playbackEvidenceScope({ ...current })).toEqual(current);
    await expect(
      openAuthorWhiteboardRun(current, request, new AbortController().signal),
    ).resolves.toMatchObject({ audioId });
    expect(fetch.mock.calls[2]![0]).toContain('revision=9');
  } finally {
    release.forEach((stop) => stop());
  }
});

it('retries a stale clip against a sibling evidence acknowledgement while ignoring detached previews', async () => {
  const current = scopeForPreview();
  const detached = scopeForPreview();
  trackAuthorEvidenceScope(detached)();
  const stop = trackAuthorEvidenceScope(current);
  let commit!: (r: Response) => void;
  const fetch = vi
    .fn()
    .mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        commit = resolve;
      }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(clip());
  vi.stubGlobal('fetch', fetch);
  try {
    const first = postWhiteboardEvidence(
      { ...current, sceneId: 'previous' },
      artifact,
      [],
      evidence,
    );
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    const run = openAuthorWhiteboardRun(current, request, new AbortController().signal);
    await Promise.resolve();
    commit(saved());
    await first;
    await expect(run).resolves.toMatchObject({ audioId });
    expect(fetch.mock.calls[2]![0]).toContain('revision=8');
    expect(playbackEvidenceScope(current)).toEqual({ ...current, stageRev: 8 });
    expect(playbackEvidenceScope(detached)).toBe(detached);
  } finally {
    stop();
  }
});

it('advances an open draft only through acknowledged evidence, never across an intervening edit', async () => {
  const registry = await import('@/lib/persistence/scene-revision-registry');
  const scope = scopeForPreview();
  registry.bindStageSceneRevs('stage', { scene: 3 });
  try {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(saved()));
    await postWhiteboardEvidence(scope, artifact, [], evidence);
    expect(registry.revisionAfterEvidence('stage', 'scene', 3)).toBe(4);
    registry.setSceneRev('stage', 'scene', 5);
    registry.acknowledgeSceneEvidence('stage', 'scene', 5, 6);
    expect(registry.revisionAfterEvidence('stage', 'scene', 3)).toBe(3);
    expect(registry.revisionAfterEvidence('stage', 'scene', 5)).toBe(6);
    registry.acknowledgeSceneEvidence('stage', 'scene', 3, 4);
    expect(registry.sceneRev('stage', 'scene')).toBe(6);
  } finally {
    registry.clearStageSceneRevs('stage');
  }
});

it('requires a content read-back after a lost reply even when the retry succeeds without a change', async () => {
  const registry = await import('@/lib/persistence/scene-revision-registry');
  registry.bindStageSceneRevs('stage', { scene: 3, other: 3 });
  const scope = scopeForPreview();
  vi.stubGlobal(
    'fetch',
    vi.fn().mockRejectedValueOnce(new Error('lost')).mockResolvedValueOnce(saved()),
  );
  try {
    await expect(postWhiteboardEvidence(scope, artifact, [], evidence)).rejects.toThrow('lost');
    expect(registry.needsEvidenceReadback('stage', 'scene')).toBe(true);
    expect(registry.needsEvidenceReadback('stage', 'other')).toBe(false);
    await postWhiteboardEvidence({ ...scope, stageRev: 8, sceneRev: 4 }, artifact, [], evidence);
    expect(registry.needsEvidenceReadback('stage', 'scene')).toBe(true);
    expect(registry.revisionAfterEvidence('stage', 'scene', 3)).toBe(3);
    expect(registry.sceneRev('stage', 'scene')).toBe(3);
    registry.bindStageSceneRevs('stage', { scene: 4 });
    expect(registry.needsEvidenceReadback('stage', 'scene')).toBe(false);
  } finally {
    registry.clearStageSceneRevs('stage');
  }
});

it.each([3, 4])(
  'refreshes a staff clip only for unchanged scene after stage drift (rev %d)',
  async (rev) => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ rev: 8, scenes: [{ id: 'scene', rev }] }))
      .mockResolvedValueOnce(clip());
    vi.stubGlobal('fetch', read);
    const result = await openAuthorWhiteboardRun(
      scopeForPreview(),
      request,
      new AbortController().signal,
      true,
    );
    if (rev === 3) {
      expect(read.mock.calls[2]?.[0]).toContain('whiteboardStaffPreview=1&revision=8');
      expect(result?.audioId).toBe(audioId);
    } else expect(result).toBeNull();
    expect(read).toHaveBeenCalledTimes(rev === 3 ? 3 : 2);
  },
);

it('stops queued captures after a lost acknowledgement instead of issuing more stale PUTs', async () => {
  let reject!: (err: Error) => void;
  const fetch = vi.fn().mockImplementationOnce(
    () =>
      new Promise((_, r) => {
        reject = r;
      }),
  );
  vi.stubGlobal('fetch', fetch);
  const a = postWhiteboardEvidence(scopeForPreview(), artifact, [], evidence);
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  const b = postWhiteboardEvidence(
    { ...scopeForPreview(), sceneId: 'second' },
    artifact,
    [],
    evidence,
  );
  const result = Promise.allSettled([a, b]);
  reject(Error('offline'));
  expect((await result).map((x) => x.status)).toEqual(['rejected', 'rejected']);
  expect(fetch).toHaveBeenCalledTimes(1);
});
