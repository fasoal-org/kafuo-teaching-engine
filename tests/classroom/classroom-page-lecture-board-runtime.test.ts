// @vitest-environment jsdom
/**
 * Vertical expandable whiteboard, plan §4.14: the classroom page is the first writer of the
 * session signal. It asks stage-meta while the document loads and records the answer; the
 * player runtime selection is recorded with it, and only from that answer.
 *
 * Mounts the real page (`app/classroom/[id]/page.tsx`) over the real stage-meta client and
 * the real session signal. The document load, the Stage component and the stores the page
 * resets on entry are stubs; `fetch` answers the stage-meta request.
 */
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const STAGE = 'stage-1';

const mocks = vi.hoisted(() => ({
  setViewerAccess: null as unknown as import('vitest').Mock<(access: unknown) => void>,
}));

vi.mock('next/navigation', () => ({ useParams: () => ({ id: 'stage-1' }) }));
vi.mock('@/components/stage', () => ({ Stage: () => null }));
vi.mock('@/lib/hooks/use-theme', () => ({
  ThemeProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@/lib/contexts/media-stage-context', () => ({
  MediaStageProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@/lib/store', () => {
  const state = {
    loadFromStorage: vi.fn(),
    stage: null,
    outlines: [],
    scenes: [],
    generationComplete: true,
    setViewerAccess: (access: unknown) => mocks.setViewerAccess(access),
    markGenerationCompleteIfDone: vi.fn(),
  };
  return { useStageStore: Object.assign(() => state, { getState: () => state }) };
});
vi.mock('@/lib/store/settings', () => ({ useSettingsStore: { getState: () => ({}) } }));
vi.mock('@/lib/store/stage', () => ({
  claimStageSceneLoadToken: () => 1,
  isCurrentStageSceneLoadToken: () => true,
}));
vi.mock('@/lib/utils/image-storage', () => ({ loadImageMapping: vi.fn() }));
vi.mock('@/lib/hooks/use-scene-generator', () => {
  const generator = { generateRemaining: vi.fn(), retrySingleOutline: vi.fn(), stop: vi.fn() };
  return { useSceneGenerator: () => generator };
});
vi.mock('@/lib/store/media-generation', () => ({
  useMediaGenerationStore: {
    getState: () => ({ revokeObjectUrls: vi.fn() }),
    setState: vi.fn(),
  },
}));
vi.mock('@/lib/audio/use-narration-adoption', () => ({ useNarrationAdoption: () => {} }));
vi.mock('@/lib/audio/narration-allocations', () => ({ clearNarrationAllocations: vi.fn() }));
vi.mock('@/lib/media/pending-media-allocations', () => ({
  clearPendingMediaAllocations: vi.fn(),
}));
vi.mock('@/lib/store/whiteboard-history', () => ({
  useWhiteboardHistoryStore: { getState: () => ({ clearHistory: vi.fn() }) },
}));
vi.mock('@/lib/media/media-orchestrator', () => ({
  generateMediaForOutlines: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/lib/orchestration/registry/store', () => ({
  useAgentRegistry: { getState: () => ({ getAgent: () => undefined }) },
}));
vi.mock('@/lib/persistence/media-persistence', () => ({
  isServerBackedMediaPersistence: () => true,
}));
// The document load: it answers at once and ends the loading state, nothing more.
vi.mock('@/lib/classroom/load-classroom', () => ({
  applyClassroomStageAndScenes: vi.fn(),
  defaultClassroomLoadDeps: {
    applyFallbackScenes: vi.fn(),
    fetchClassroom: vi.fn(),
    loadRestoredMediaTasks: vi.fn(),
    applyRestoredMediaTasks: vi.fn(),
    discardRestoredMediaTasks: vi.fn(),
    loadLegacyAgentFallbacks: vi.fn(),
    commitMigratedAgentConfigs: vi.fn(),
    applyGeneratedAgents: vi.fn(),
    restoreAgentSelection: vi.fn(),
  },
  runClassroomLoad: vi.fn(async ({ setLoading }: { setLoading: (loading: boolean) => void }) => {
    setLoading(false);
  }),
}));

import ClassroomDetailPage from '@/app/classroom/[id]/page';
import { resetGenerationPermissionsForTests } from '@/lib/classroom/generation-permission';
import {
  getStageAccessSignal,
  isStageOwnershipUnknown,
  lectureBoardRuntimeFor,
  noteStageOwnership,
  resetStageOwnershipSignals,
} from '@/lib/classroom/stage-ownership-signal';

/** What stage-meta answers a preview session: read-only, not a learner. */
const PREVIEW = {
  isOwner: false,
  isPublic: false,
  publishedAt: null,
  generationComplete: true,
  learnerDelivery: false,
  source: 'document',
};

async function settle() {
  for (let i = 0; i < 6; i++) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

describe('the classroom page records the stage-meta answer’s runtime selection', () => {
  let container: HTMLDivElement;
  let root: Root;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    localStorage.clear();
    resetStageOwnershipSignals();
    resetGenerationPermissionsForTests();
    mocks.setViewerAccess = vi.fn();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    resetStageOwnershipSignals();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** Open the classroom; stage-meta answers `body` with `status`. */
  async function open(body: unknown, status = 200): Promise<void> {
    fetchMock.mockImplementation(async () => Response.json(body, { status }));
    await act(async () => {
      root.render(createElement(ClassroomDetailPage));
      await settle();
    });
    expect(fetchMock).toHaveBeenCalled();
    expect(fetchMock.mock.calls[0]![0]).toBe(`/api/stage-meta/${STAGE}`);
  }

  it('an answer with the selection: recorded, beside the facts the page always recorded', async () => {
    await open({ ...PREVIEW, lectureBoardRuntime: 'expandable' });
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
    expect(getStageAccessSignal(STAGE)).toStrictEqual({
      isOwner: false,
      learnerDelivery: false,
      learnerKey: null,
      lectureBoardRuntime: 'expandable',
    });
    // The selection gives no write access: the viewer is recorded read-only, as before.
    expect(mocks.setViewerAccess).toHaveBeenCalledWith({ isOwner: false, stageId: STAGE });
  });

  it('an answer without it: exactly the record of today, and the legacy runtime', async () => {
    await open(PREVIEW);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    expect(getStageAccessSignal(STAGE)).toStrictEqual({
      isOwner: false,
      learnerDelivery: false,
      learnerKey: null,
    });
  });

  it.each([
    ['another case', 'EXPANDABLE'],
    ['a space after', 'expandable '],
    ['true', true],
    ['a list that holds it', ['expandable']],
  ])('a value that is not the exact string (%s) records no selection', async (_name, value) => {
    await open({ ...PREVIEW, lectureBoardRuntime: value });
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    expect(getStageAccessSignal(STAGE)).toStrictEqual({
      isOwner: false,
      learnerDelivery: false,
      learnerKey: null,
    });
  });

  it('an answer that could not be fetched replaces an earlier selection: legacy', async () => {
    // What an earlier load of this Stage recorded.
    noteStageOwnership(STAGE, true, { isOwner: false, lectureBoardRuntime: 'expandable' });
    await open({ error: 'internal_error' }, 500);
    expect(isStageOwnershipUnknown(STAGE)).toBe(true);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });

  it('a 404 for the Stage replaces an earlier selection: legacy', async () => {
    noteStageOwnership(STAGE, true, { isOwner: false, lectureBoardRuntime: 'expandable' });
    await open({ error: 'not_found' }, 404);
    expect(getStageAccessSignal(STAGE)).toBeNull();
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });

  it('a later load whose answer no longer selects clears the selection', async () => {
    noteStageOwnership(STAGE, true, { isOwner: false, lectureBoardRuntime: 'expandable' });
    await open(PREVIEW);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });
});
