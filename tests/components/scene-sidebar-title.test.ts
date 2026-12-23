// @vitest-environment jsdom

/**
 * Review finding B3: a restricted learner gets no title for a board that is not out yet.
 * The scene list then shows the neutral part name, never an empty row.
 */
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

const state = {
  scenes: [
    { id: 'one', type: 'whiteboard-episode', title: 'Warm air', content: {} },
    { id: 'two', type: 'whiteboard-episode', title: '', content: {} },
  ],
  currentSceneId: 'one',
  setCurrentSceneId: vi.fn(),
  generatingOutlines: [],
  generationStatus: 'idle',
};

vi.mock('@/lib/hooks/use-i18n', () => ({
  useI18n: () => ({
    t: (key: string, values?: { order?: number }) => (values ? `${key} ${values.order}` : key),
  }),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/lib/store', () => ({
  useStageStore: Object.assign(() => state, { use: { failedOutlines: () => [] } }),
  useCanvasStore: { use: { viewportSize: () => 1000, viewportRatio: () => 0.5625 } },
}));
vi.mock('@/components/brand/brand-lockup', () => ({ BrandLockup: () => null }));
vi.mock('@/components/slide-renderer/SlideThumbnail', () => ({ SlideThumbnail: () => null }));
vi.mock('@/components/slide-renderer/components/ThumbnailInteractive', () => ({
  ThumbnailInteractive: () => null,
}));

import { SceneSidebar } from '@/components/stage/scene-sidebar';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('names a board with no title by its place in the lesson', async () => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(createElement(SceneSidebar, { collapsed: false, onCollapseChange: vi.fn() })),
  );
  const names = [...host.querySelectorAll('[data-testid="scene-title"]')].map((node) =>
    node.textContent?.trim(),
  );
  expect(names).toEqual(['Warm air', 'edit.slideInsertion.untitledPart 2']);
  await act(async () => root.unmount());
  host.remove();
});
