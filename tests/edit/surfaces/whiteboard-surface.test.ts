// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WhiteboardOp } from '@openmaic/dsl';
import type { Scene } from '@/lib/types/stage';
import en from '@/lib/i18n/locales/en-US.json';
import { validateAppScene } from '@/lib/document-store/validators';
import { sceneEditorRegistry } from '@/lib/edit/scene-editor-registry';
import { preloadEditor } from '@/lib/edit/preload-editor';
import { useStageStore } from '@/lib/store/stage';
import { WorkbenchPanelProvider } from '@/lib/workbench/panel-context';
import {
  applyWhiteboardProperties,
  type WhiteboardEditScene,
  type WhiteboardPropertiesEdit,
} from '@/components/edit/surfaces/whiteboard/whiteboard-edit-properties';
import { useWhiteboardEditSession } from '@/components/edit/surfaces/whiteboard/whiteboard-edit-session';
import { EditShell } from '@/components/edit/EditShell';

const fixture = vi.hoisted(() => ({
  access: 'writable',
  updateScene: vi.fn(),
}));

vi.mock('@/app/editor-fonts', () => ({}));
vi.mock('@/components/edit/surfaces/slide', () => ({}));
vi.mock('@/lib/hooks/use-i18n', () => ({
  useI18n: () => ({
    t: (key: string) =>
      key
        .split('.')
        .reduce<unknown>(
          (value, part) =>
            value && typeof value === 'object'
              ? (value as Record<string, unknown>)[part]
              : undefined,
          en,
        ) ?? key,
  }),
}));
vi.mock('@/lib/store/stage', async () => {
  const { create } = await import('zustand');
  const useStageStore = create<{
    stage: { id: string; teachingMode: string } | null;
    scenes: Scene[];
    currentSceneId: string | null;
    isOwner: boolean;
    readOnly: boolean;
    locked: boolean;
    getCurrentScene: () => Scene | null;
    updateScene: typeof fixture.updateScene;
  }>()((_set, get) => ({
    stage: null,
    scenes: [],
    currentSceneId: null,
    isOwner: true,
    readOnly: false,
    locked: false,
    getCurrentScene: () => get().scenes.find(({ id }) => id === get().currentSceneId) ?? null,
    updateScene: fixture.updateScene,
  }));
  return {
    useStageStore,
    isStageEditingLocked: () => useStageStore.getState().locked,
    useStageEditingLocked: () => useStageStore(({ locked }) => locked),
    stageDocumentWriteAccess: () => fixture.access,
  };
});

const liveStore = useStageStore as unknown as {
  setState: (value: Record<string, unknown>) => void;
};

function nativeScene(id: string, ops: WhiteboardOp[], order = 1): WhiteboardEditScene {
  const text = 'We draw the board and read the answer.';
  return {
    id,
    title: id,
    type: 'whiteboard-episode',
    stageId: 'stage',
    order,
    outlineId: id,
    sourceContentUnitIds: ['approved-unit'],
    actions: [{ type: 'speech', id: 'narration-' + id, text, audioId: 'audio-' + id }],
    content: {
      type: 'whiteboard-episode',
      formatVersion: 1,
      program: {
        episodeId: id,
        lang: 'en',
        title: id,
        steps: [
          {
            id: 'step-' + id,
            title: 'Draw the board',
            say: text,
            sentences: [{ id: 'sentence-' + id, text }],
            ops,
          },
        ],
      },
    },
  };
}
const native = nativeScene('native', [
  {
    op: 'write',
    id: 'words',
    text: 'The board',
    x: 35,
    y: 65,
    color: 'blue',
    groupId: 'wbg_1',
    cue: { sentenceId: 'sentence-native', text: 'draw' },
  },
  { op: 'equation', id: 'eq', latex: 'x^2 = 4', x: 75, y: 280 },
  { op: 'rect', id: 'box', x: 100, y: 490, w: 170, h: 100, width: 3 },
  { op: 'image', id: 'source', src: 'approved-figure', x: 500, y: 500, w: 100, h: 100 },
  { op: 'refer', ids: ['words'] },
]);
const first = { stepId: 'step-native', objectId: 'words', opIndex: 0 };
const equation = { stepId: 'step-native', objectId: 'eq', opIndex: 1 };
const rectangle = { stepId: 'step-native', objectId: 'box', opIndex: 2 };

function resetSource(scene = native, predecessors: Scene[] = []) {
  liveStore.setState({
    stage: { id: scene.stageId, teachingMode: 'whiteboard' },
    currentSceneId: scene.id,
    scenes: [...predecessors, scene],
    isOwner: true,
    readOnly: false,
    locked: false,
  });
  fixture.access = 'writable';
}

const edit = () => useWhiteboardEditSession.getState();
const fetchSpy = vi.fn();

function mounted(scene: Scene = native): ReactNode {
  return createElement(
    WorkbenchPanelProvider,
    null,
    createElement(EditShell, { scene, hideCommandBar: true }),
  );
}

describe('Whiteboard-Only draft surface', () => {
  beforeAll(async () => {
    await preloadEditor();
  });

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    fetchSpy.mockClear();
    vi.stubGlobal('fetch', fetchSpy);
    fixture.updateScene.mockClear();
    edit().end();
    resetSource();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    expect(fixture.updateScene).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('loads through the shared editor registry and applies and undoes an inline draft property', async () => {
    expect(sceneEditorRegistry.resolve('whiteboard-episode')?.sceneType).toBe('whiteboard-episode');
    expect(sceneEditorRegistry.resolve('quiz')?.sceneType).toBe('quiz');
    const container = document.createElement('div');
    document.body.append(container);
    const root: Root = createRoot(container);
    const button = (text: string) =>
      [...container.querySelectorAll('button')].find((element) =>
        element.textContent?.includes(text),
      )!;
    try {
      await act(async () => root.render(mounted()));
      expect(container.textContent).toContain(en.edit.whiteboard.localDraft);
      expect(container.textContent).not.toContain('approved-figure');
      await act(async () => button('words').click());
      const input = container.querySelector<HTMLTextAreaElement>('textarea[name="text"]')!;
      input.value = 'Edited board text';
      await act(async () => button(en.edit.whiteboard.apply).click());
      expect(edit().history?.present.program.steps[0]?.ops[0]).toMatchObject({
        text: 'Edited board text',
      });
      expect(native.content.program.steps[0]?.ops[0]).toMatchObject({ text: 'The board' });
      await act(async () => button(en.edit.undo).click());
      expect(container.querySelector<HTMLTextAreaElement>('textarea[name="text"]')?.value).toBe(
        'The board',
      );
      await act(async () => button(en.edit.redo).click());
      expect(container.querySelector<HTMLTextAreaElement>('textarea[name="text"]')?.value).toBe(
        'Edited board text',
      );
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
    expect(edit().history).toBeNull();
  });

  it('round-trips typed text, equation, geometry and styles through the shared scene validator', () => {
    edit().seed(native);
    edit().select(first);
    edit().apply({ text: 'نكتب ١٢٣', x: 125, color: 'green', anchor: 'end', underline: true });
    edit().select(equation);
    edit().apply({ latex: '\\frac{x}{2} = 3', y: 300, size: 45 });
    edit().select(rectangle);
    edit().apply({ x: 180, y: 565, w: 140, h: 75, width: 6, fill: 'sun' });
    expect(edit().history?.past).toHaveLength(3);
    const { present } = edit().history!;
    const restored = JSON.parse(JSON.stringify({ ...native, content: present }));
    expect(validateAppScene(restored).valid).toBe(true);
    expect(restored).toEqual({ ...native, content: present });
    expect(restored.actions).toEqual(native.actions);
    expect(restored.sourceContentUnitIds).toEqual(native.sourceContentUnitIds);
    const changedStep = present.program.steps[0]!;
    const originalStep = native.content.program.steps[0]!;
    expect(changedStep).toMatchObject({ id: originalStep.id, say: originalStep.say });
    expect(changedStep.sentences).toBe(originalStep.sentences);
    expect(changedStep.ops[0]).toMatchObject({
      id: 'words',
      cue: originalStep.ops[0]?.cue,
      groupId: 'wbg_1',
      text: 'نكتب ١٢٣',
      x: 125,
      color: 'green',
      anchor: 'end',
      underline: true,
    });
    expect(changedStep.ops[1]).toMatchObject({ id: 'eq', latex: '\\frac{x}{2} = 3', size: 45 });
    expect(changedStep.ops[2]).toMatchObject({
      id: 'box',
      x: 180,
      y: 565,
      w: 140,
      h: 75,
      fill: 'sun',
    });
    expect(changedStep.ops.slice(3)).toEqual(originalStep.ops.slice(3));
  });

  it('refuses invalid equations, geometry, arbitrary properties, and stale operation identities atomically', () => {
    const invalid = [
      [equation, { latex: '\\frac{1}{' }],
      [rectangle, { w: -1 }],
      [rectangle, { x: NaN }],
      [first, { text: 'x'.repeat(16_385) }],
      [first, { text: 'Accepted text alone', color: 'url(evil)' }],
      [first, { text: 'Accepted text alone', id: 'forged' }],
      [first, { text: 'Accepted text alone', cue: { sentenceId: 'future' } }],
    ] as const;
    for (const [target, patch] of invalid) {
      expect(
        applyWhiteboardProperties(
          native,
          native.content,
          target,
          patch as WhiteboardPropertiesEdit,
        ),
      ).toEqual({
        ok: false,
        reason: 'invalid',
      });
    }
    expect(
      applyWhiteboardProperties(native, native.content, { ...first, opIndex: 3 }, { text: 'new' }),
    ).toEqual({ ok: false, reason: 'selection' });
    expect(
      applyWhiteboardProperties(
        native,
        native.content,
        {
          stepId: 'step-native',
          objectId: 'source',
          opIndex: 3,
        },
        { x: 600 },
      ),
    ).toEqual({ ok: false, reason: 'selection' });
    expect(native.content.program.steps[0]?.ops[0]).toMatchObject({ text: 'The board' });
  });

  it('requires existing authored references to resolve in the active predecessor prefix', () => {
    const predecessor = nativeScene(
      'before',
      [{ op: 'line', id: 'prior-axis', x1: 40, y1: 20, x2: 90, y2: 55 }],
      0,
    );
    const dependent = nativeScene('dependent', [
      { op: 'rect', id: 'box', x: 100, y: 490, w: 170, h: 100 },
      { op: 'connector', id: 'join', from: 'prior-axis', to: 'box' },
    ]);
    const target = { stepId: 'step-dependent', objectId: 'box', opIndex: 0 };
    expect(applyWhiteboardProperties(dependent, dependent.content, target, { x: 200 })).toEqual({
      ok: false,
      reason: 'invalid',
    });
    resetSource(dependent, [predecessor]);
    edit().seed(dependent);
    edit().select(target);
    edit().apply({ x: 200 });
    expect(edit().history?.present.program.steps[0]?.ops[0]).toMatchObject({ x: 200 });
  });

  it('restores exact program snapshots and discards a redo branch after a new property edit', () => {
    edit().seed(native);
    edit().select(first);
    edit().apply({ text: 'A new first edit' });
    const changed = edit().history?.present;
    edit().undo();
    expect(edit().history?.present).toBe(native.content);
    edit().redo();
    expect(edit().history?.present).toBe(changed);
    edit().undo();
    edit().apply({ text: 'A different edit', color: undefined });
    expect(edit().history?.future).toEqual([]);
    expect(edit().history?.present.program.steps[0]?.ops[0]).not.toHaveProperty('color');
  });

  it('holds the draft while editing is locked and refuses read-only, unresolved, and replaced sources', () => {
    edit().seed(native);
    edit().select(first);
    edit().apply({ text: 'Working draft' });
    const before = edit().history;
    liveStore.setState({ locked: true });
    edit().apply({ text: 'Locked draft' });
    edit().undo();
    expect(edit().history).toBe(before);
    liveStore.setState({ locked: false, readOnly: true });
    edit().undo();
    expect(edit().history).toBe(before);
    liveStore.setState({ readOnly: false });
    fixture.access = 'unresolved';
    edit().apply({ text: 'Unknown grant' });
    expect(edit().history).toBe(before);
    resetSource({ ...native, content: structuredClone(native.content) });
    edit().undo();
    expect(edit().history).toBe(before);
  });

  it('ends the workspace draft on scene replacement and keeps standalone and read-only previews out', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(createElement(EditShell, { scene: native, hideCommandBar: true })),
      );
      expect(container.textContent).toContain(en.edit.whiteboard.unavailable);
      expect(edit().history).toBeNull();
      await act(async () => root.render(mounted()));
      await act(async () => {
        edit().select(first);
        edit().apply({ text: 'Do not carry over' });
      });
      const replacement = { ...native, stageId: 'next-stage' };
      await act(async () => {
        resetSource(replacement);
        root.render(mounted(replacement));
      });
      expect(edit().history?.present).toBe(replacement.content);
      expect(edit().history?.past).toEqual([]);
      expect(edit().selection).toBeNull();
      await act(async () => liveStore.setState({ readOnly: true }));
      expect(container.textContent).toContain(en.edit.whiteboard.unavailable);
      expect(edit().history).toBeNull();
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});
