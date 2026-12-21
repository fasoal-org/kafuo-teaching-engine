// @vitest-environment jsdom
import { Blob } from 'node:buffer';
import { webcrypto } from 'node:crypto';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WhiteboardOp } from '@openmaic/dsl';
import type { Scene } from '@/lib/types/stage';
import en from '@/lib/i18n/locales/en-US.json';
import { validateAppScene } from '@/lib/document-store/validators';
import { sceneEditorRegistry } from '@/lib/edit/scene-editor-registry';
import { preloadEditor } from '@/lib/edit/preload-editor';
import {
  acknowledgeSceneEvidence,
  bindStageSceneRevs,
  clearStageSceneRevs,
  EXPECTED_SCENE_REVS_HEADER,
  markUnconfirmedEvidence,
  needsEvidenceReadback,
  sceneRev,
  SCENE_REVS_RESULT_HEADER,
  setSceneRev,
} from '@/lib/persistence/scene-revision-registry';
import { useStageStore } from '@/lib/store/stage';
import { WorkbenchPanelProvider } from '@/lib/workbench/panel-context';
import {
  applyWhiteboardProperties,
  type WhiteboardEditScene,
  type WhiteboardPropertiesEdit,
} from '@/components/edit/surfaces/whiteboard/whiteboard-edit-properties';
import { useWhiteboardEditSession } from '@/components/edit/surfaces/whiteboard/whiteboard-edit-session';
import { EditShell } from '@/components/edit/EditShell';
import { cueRetimeScene } from '../../fixtures/whiteboard-episode/cue-retime';
import { orderSaveScene } from '../../fixtures/whiteboard-episode/order-save';

const fixture = vi.hoisted(() => ({
  access: 'writable',
  persisted: false,
  loadToken: 1,
  durable: true,
  drain: vi.fn(),
  replaceScene: vi.fn(),
  updateScene: vi.fn(),
}));

vi.mock('@/lib/persistence/bootstrap', () => ({
  isBrowserPersistenceEnabled: () => fixture.persisted,
  getPersistenceRequestHeaders: async () => ({ 'x-learner-key': 'tp:visual-save-fixture' }),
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
  const { setSceneRev } = await import('@/lib/persistence/scene-revision-registry');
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
    peekStageSceneLoadToken: () => fixture.loadToken,
    isStageAutosaveHeld: () => false,
    isSceneRegenerationLocked: () => false,
    isStageWritesHeld: () => false,
    drainStageDocumentWrites: (stageId: string) => fixture.drain(stageId),
    isStageDocumentDurable: () => fixture.durable,
    beginStageInsertion: (stageId: string) => {
      const token = fixture.loadToken;
      return {
        lock: () => useStageStore.setState({ locked: true }),
        holdWrites: () => {},
        isCurrent: () =>
          fixture.loadToken === token && useStageStore.getState().stage?.id === stageId,
        release: () => {
          if (fixture.loadToken === token) useStageStore.setState({ locked: false });
        },
      };
    },
    replaceSceneFromServer: (stageId: string, scene: Scene, rev: number) => {
      fixture.replaceScene(stageId, scene, rev);
      setSceneRev(stageId, scene.id, rev);
      useStageStore.setState(({ scenes }) => ({
        scenes: scenes.map((candidate) => (candidate.id === scene.id ? scene : candidate)),
      }));
      return scene;
    },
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

  it('shows the teacher the ungraded step on the board rail and opens it for correction', async () => {
    const { BoardRail } = await import('@/components/edit/surfaces/whiteboard/BoardRail');
    const issue = { code: 'WHITEBOARD_UNGRADED_CHECK', message: 'راجع المعادلة في الخطوة 2' };
    const timing = { code: 'WHITEBOARD_TIMING_REVIEW', message: 'راجع توقيت الرسم في الخطوة 3' };
    const scene = { ...native, generationIssues: [issue, timing] };
    const host = document.createElement('div');
    const root = createRoot(host);
    const open = vi.fn();
    try {
      act(() =>
        root.render(
          createElement(BoardRail, { scenes: [scene], active: null, open, locked: false }),
        ),
      );
      const warning = host.querySelector<HTMLElement>('[role="status"]')!;
      expect(warning.textContent).toContain(issue.message);
      expect(warning.textContent).toContain('2');
      expect(host.querySelectorAll('[role="status"]')).toHaveLength(1);
      act(() => warning.click());
      expect(open).toHaveBeenCalledWith(scene.id);
    } finally {
      act(() => root.unmount());
    }
  });

  it('groups independent saved findings by step and jumps to the right operation without guessed audio', async () => {
    const target = { stepId: 'step-native', opIndex: 1 };
    const issue = {
      code: 'WHITEBOARD_TIMING_REVIEW',
      message: 'راجع الرسم',
      boardTargets: [{ ...target, opIndex: 0 }, target, target],
    };
    const scene = {
      ...native,
      generationIssues: [issue, { code: 'WHITEBOARD_REGISTER_REVIEW', message: 'راجع اللهجة' }],
    };
    resetSource(scene);
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(mounted(scene)));
      const list = host.querySelector('aside[aria-label="Warnings"]')!;
      expect(list.querySelectorAll('details')).toHaveLength(2);
      expect(list.querySelectorAll('li')).toHaveLength(3);
      expect(list.textContent).toContain('راجع اللهجة');
      expect(list.textContent).not.toContain('0:00');
      const jump = list.querySelectorAll('button')[1]!;
      expect(jump.textContent).toContain('Operation 2');
      act(() => jump.click());
      const controls = host.querySelectorAll<HTMLSelectElement>(
        'section[aria-label="Board sequence and timing"] select',
      );
      expect(controls[1]?.value).toBe('1');
      expect(document.activeElement).toBe(controls[0]);
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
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

  it('edits paths, table contents and connector references through the checked object surface', () => {
    const source = nativeScene('extended', [
      { op: 'path', id: 'shape', d: 'M 100 100 L 200 200' },
      { op: 'rect', id: 'box', x: 400, y: 190, w: 80, h: 100 },
      { op: 'table', id: 'data', x: 80, y: 410, rows: [['Header'], ['Value']] },
      { op: 'connector', id: 'join', from: 'shape', to: 'box' },
      { op: 'transform', target: 'box', kind: 'geometric', dx: 2, dy: 3 },
    ]);
    for (const [opIndex, objectId, change] of [
      [0, 'shape', { d: 'M 105 100 L 205 200' }],
      [2, 'data', { rows: [['Heading'], ['New value']] }],
      [3, 'join', { from: 'data', label: 'Link' }],
      [4, 'box', { dx: 10, dy: 12 }],
    ] as [number, string, WhiteboardPropertiesEdit][]) {
      const selected = { stepId: 'step-extended', objectId, opIndex };
      const result = applyWhiteboardProperties(source, source.content, selected, change);
      expect(result).toMatchObject({ ok: true });
      if (result.ok) {
        expect(result.content.program.steps[0]?.ops[opIndex]).toMatchObject(change);
        expect(result.content.program.steps[0]?.sentences).toEqual(
          source.content.program.steps[0]?.sentences,
        );
      }
    }
    expect(
      applyWhiteboardProperties(
        source,
        source.content,
        { stepId: 'step-extended', objectId: 'join', opIndex: 3 },
        { from: 'unresolved' },
      ),
    ).toEqual({ ok: false, reason: 'invalid' });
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

describe('registered whiteboard visual Save', () => {
  const revision = 8;
  let expectedRevision = revision;
  const draftText = 'An explicitly saved visual change';
  let serverRev = revision;
  let serverScene: WhiteboardEditScene;
  let serverPut: (input: WhiteboardEditScene) => Response | Promise<Response>;
  const url = '/api/persistence/documents/stage/scenes/native';
  const encoded = (value: Record<string, number>) => encodeURIComponent(JSON.stringify(value));
  const committed = (value: number) =>
    new Response(null, {
      status: 204,
      headers: { [SCENE_REVS_RESULT_HEADER]: encoded({ native: value }) },
    });
  const refusal = (status: number, code: string) => Response.json({ error: { code } }, { status });

  beforeAll(async () => {
    await preloadEditor();
  });

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    edit().end();
    resetSource();
    fixture.persisted = true;
    fixture.loadToken = 1;
    fixture.durable = true;
    fixture.drain.mockReset();
    fixture.replaceScene.mockClear();
    fixture.updateScene.mockClear();
    document.cookie = 'teaching_package_learner_key=tp%3Avisual-save-fixture; Path=/';
    bindStageSceneRevs('stage', { native: revision });
    serverScene = structuredClone(native);
    serverRev = revision;
    expectedRevision = revision;
    serverPut = (candidate) => {
      serverScene = { ...candidate, updatedAt: 4000 };
      serverRev += 1;
      return committed(serverRev);
    };
    fetchSpy.mockReset().mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === url && init?.method === 'PUT') {
        const headers = new Headers(init.headers);
        expect(headers.get(EXPECTED_SCENE_REVS_HEADER)).toBe(encoded({ native: expectedRevision }));
        expect(headers.get('x-learner-key')).toBe('tp:visual-save-fixture');
        expect(init.credentials).toBe('same-origin');
        expect(useStageStore.getState()).toMatchObject({ locked: true });
        return serverPut(JSON.parse(init.body as string));
      }
      if (path === url && init?.method === 'GET') return Response.json(serverScene);
      if (path === '/api/stages/stage/scene-revisions') {
        return Response.json({
          rev: serverRev,
          scenes: [{ id: native.id, order: 1, rev: serverRev }],
        });
      }
      throw new Error('Unexpected request: ' + path);
    });
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(() => {
    fixture.persisted = false;
    clearStageSceneRevs();
    document.cookie = 'teaching_package_learner_key=; Max-Age=0; Path=/';
    vi.unstubAllGlobals();
    expect(fixture.updateScene).not.toHaveBeenCalled();
  });

  async function withDraft(
    run: (ui: {
      container: HTMLDivElement;
      button: (text: string) => HTMLButtonElement;
      save: () => Promise<void>;
    }) => Promise<void>,
    applyVisual = true,
  ) {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const button = (text: string) =>
      [...container.querySelectorAll('button')].find(
        ({ textContent }) => textContent?.trim() === text,
      )!;
    try {
      await act(async () => root.render(mounted()));
      expect(button(en.edit.whiteboard.saveVisual.action).disabled).toBe(true);
      if (applyVisual) {
        await act(async () => {
          edit().select(first);
          edit().apply({ text: draftText });
        });
      }
      await run({
        container,
        button,
        save: () => act(async () => button(en.edit.whiteboard.saveVisual.action).click()),
      });
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  }

  it('allows a writable standalone edit session to select, move and undo ink locally', async () => {
    liveStore.setState({ mode: 'edit' });
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(createElement(EditShell, { scene: native, hideCommandBar: true })),
      );
      const ink = container.querySelector('svg g[aria-label="The board"]')!;
      await act(async () => {
        ink.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      expect(edit().selection).toEqual(first);
      await act(async () => {
        ink.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, shiftKey: true }),
        );
      });
      expect(edit().history?.present.program.steps[0]?.ops[0]).toMatchObject({ x: 45 });
      await act(async () => edit().undo());
      expect(edit().history?.present.program.steps[0]?.ops[0]).toMatchObject({ x: 35 });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      liveStore.setState({ mode: 'playback' });
    }
  });
  it('saves a teacher correction while retaining the ungraded pause and review warning', async () => {
    serverScene.generationIssues = [
      { code: 'WHITEBOARD_UNGRADED_CHECK', message: 'Review the solution' },
    ];
    Object.assign(serverScene.content.program.steps[0]!.ops[1]!, { latex: '2+3=6' });
    serverScene.actions!.push({
      type: 'pause',
      purpose: 'thinking',
      id: 'hold',
      resume: 'learner',
    });
    const original = serverScene;
    resetSource(original);
    await withDraft(async ({ container, save }) => {
      await act(async () => {
        edit().select(equation);
        edit().apply({ latex: '2+3=5' });
      });
      await save();
      expect(container.textContent).toContain(en.edit.whiteboard.saveVisual.saved);
      expect(serverScene.content.program.steps[0]!.ops[1]).toMatchObject({ latex: '2+3=5' });
      expect(serverScene.actions).toEqual(original.actions);
      expect(serverScene.generationIssues).toEqual(original.generationIssues);
    }, false);
  });
  it('sends one exact CAS and confirms the saved bytes and revision through a reload', async () => {
    await withDraft(async ({ container, button, save }) => {
      expect(sceneRev('stage', native.id)).toBe(revision);
      expect(useStageStore.getState().getCurrentScene()).toBe(native);
      await save();
      expect(fetchSpy.mock.calls.map(([path]) => path)).toEqual([
        url,
        '/api/stages/stage/scene-revisions',
        url,
        '/api/stages/stage/scene-revisions',
      ]);
      expect(fixture.drain).toHaveBeenCalledWith('stage');
      expect(fixture.replaceScene).toHaveBeenCalledWith('stage', serverScene, revision + 1);
      expect(useStageStore.getState().getCurrentScene()?.updatedAt).toBe(4000);
      expect(sceneRev('stage', native.id)).toBe(revision + 1);
      expect(edit().history?.present.program.steps[0]?.ops[0]).toMatchObject({ text: draftText });
      expect(edit().history?.past).toEqual([]);
      expect(button(en.edit.whiteboard.saveVisual.action).disabled).toBe(true);
      expect(container.textContent).toContain(en.edit.whiteboard.saveVisual.saved);
    });
  });

  function loseEvidenceResponse() {
    serverScene.visualValidation = {
      whiteboardEpisode: {
        captureStageRev: serverRev,
        captureSceneRev: serverRev,
        runtimeSha256: 'a'.repeat(64),
        inputDigest: 'b'.repeat(64),
        boxes: [],
        lint: { hard: [], soft: [] },
        snapshots: [],
      },
    };
    serverRev += 1;
    markUnconfirmedEvidence('stage', native.id);
    acknowledgeSceneEvidence('stage', native.id, serverRev, serverRev);
  }

  it('saves the original draft after a lost evidence reply and a no-op retry', async () => {
    await withDraft(async ({ container, save }) => {
      loseEvidenceResponse();
      expectedRevision = serverRev;
      expect(sceneRev('stage', native.id)).toBe(revision);
      await save();
      expect(fetchSpy.mock.calls.map(([, init]) => init?.method ?? 'GET')).toEqual([
        'GET',
        'GET',
        'GET',
        'PUT',
        'GET',
        'GET',
        'GET',
      ]);
      expect(serverScene.content.program.steps[0]?.ops[0]).toMatchObject({ text: draftText });
      expect(container.textContent).toContain(en.edit.whiteboard.saveVisual.saved);
      expect(sceneRev('stage', native.id)).toBe(revision + 2);
      expect(needsEvidenceReadback('stage', native.id)).toBe(false);
    });
  });

  it.each(['author edit', 'racing read'] as const)(
    'retains the local draft after a lost evidence reply and a %s',
    async (conflict) => {
      loseEvidenceResponse();
      if (conflict === 'author edit') serverScene.title = 'Updated elsewhere';
      else {
        const original = fetchSpy.getMockImplementation()!;
        fetchSpy.mockImplementation(async (path: string, init?: RequestInit) => {
          const response = await original(path, init);
          if (path === url && init?.method === 'GET') serverRev++;
          return response;
        });
      }
      await withDraft(async ({ container, save }) => {
        const local = edit().history;
        await save();
        expect(edit().history).toBe(local);
        expect(container.textContent).toContain(en.edit.whiteboard.saveVisual.stale);
        expect(fetchSpy.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(0);
        expect(sceneRev('stage', native.id)).toBe(revision);
        expect(fixture.replaceScene).not.toHaveBeenCalled();
      });
    },
  );

  it('saves an eligible timeline cue through the registered timing control and reloads the measured run', async () => {
    vi.stubGlobal('Blob', Blob);
    vi.stubGlobal('crypto', webcrypto);
    const cued = cueRetimeScene(native);
    resetSource(cued);
    serverScene = cued;
    await withDraft(async ({ container, button }) => {
      await vi.waitFor(() =>
        expect(container.querySelector('select[name="sentence"]')).not.toBeNull(),
      );
      const select = container.querySelector<HTMLSelectElement>('select[name="sentence"]')!;
      expect([...select.options].map(({ value }) => value)).toEqual(['first', 'second']);
      select.value = 'second';
      await act(async () => button(en.edit.whiteboard.timeline.applyCue).click());
      expect(button(en.edit.whiteboard.saveVisual.action)).toBeUndefined();
      await act(async () => {
        button(en.edit.whiteboard.saveVisual.timingAction).click();
        await vi.waitFor(() => expect(fixture.replaceScene).toHaveBeenCalledTimes(1));
      });
      expect(container.textContent).toContain(en.edit.whiteboard.saveVisual.saved);
      expect(serverScene.actions).toEqual(cued.actions);
      expect(serverScene.content.program.steps[0]?.ops[0]?.cue).toMatchObject({
        sentenceId: 'second',
      });
      expect(serverScene.content.program.steps[0]?.ops[1]).toEqual(
        cued.content.program.steps[0]?.ops[1],
      );
      expect(edit().history?.present).toEqual(serverScene.content);
      expect(sceneRev('stage', native.id)).toBe(revision + 1);
      expect(fetchSpy.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(1);
    }, false);
  });

  it('uses the registered move and Save order controls to persist a measured adjacent exchange', async () => {
    vi.stubGlobal('Blob', Blob);
    vi.stubGlobal('crypto', webcrypto);
    const source = orderSaveScene(native);
    resetSource(source);
    serverScene = source;
    await withDraft(async ({ container, button }) => {
      await vi.waitFor(() =>
        expect(container.textContent).toContain(en.edit.whiteboard.timeline.mediaWindow),
      );
      await act(async () => button(en.edit.whiteboard.timeline.later).click());
      expect(button(en.edit.whiteboard.saveVisual.action)).toBeUndefined();
      await act(async () => {
        button(en.edit.whiteboard.saveVisual.orderAction).click();
        await vi.waitFor(() => expect(fixture.replaceScene).toHaveBeenCalledTimes(1));
      });
      expect(container.textContent).toContain(en.edit.whiteboard.saveVisual.saved);
      const ops = serverScene.content.program.steps[0]!.ops;
      const before = source.content.program.steps[0]!.ops;
      expect(ops).toEqual([before[1], before[0], before[2]]);
      expect(serverScene.actions).toEqual(source.actions);
      expect(edit().history?.present).toEqual(serverScene.content);
      expect(sceneRev('stage', native.id)).toBe(revision + 1);
      expect(fetchSpy.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(1);
    }, false);
  });

  it('saves a Camera retarget from the sequence panel and reads the accepted revision', async () => {
    vi.stubGlobal('Blob', Blob);
    vi.stubGlobal('crypto', webcrypto);
    const source = orderSaveScene(native, 'target', 'references');
    resetSource(source);
    serverScene = source;
    await withDraft(async ({ container, button, save }) => {
      await vi.waitFor(() =>
        expect(container.textContent).toContain(en.edit.whiteboard.timeline.mediaWindow),
      );
      const operation = [...container.querySelectorAll('label')]
        .find(({ textContent }) => textContent?.startsWith(en.edit.whiteboard.timeline.operation))
        ?.querySelector('select');
      expect(operation).toBeInstanceOf(HTMLSelectElement);
      const reference = source.content.program.steps[0]!.ops.findIndex(({ op }) => op === 'refer');
      await act(async () => {
        operation!.value = String(reference);
        operation!.dispatchEvent(new Event('change', { bubbles: true }));
      });
      const target = container.querySelector<HTMLSelectElement>('select[name="target"]')!;
      expect(target.value).toBe('order-left');
      target.value = 'order-right';
      await act(async () => button(en.edit.whiteboard.timeline.applyCameraTarget).click());
      expect(button(en.edit.whiteboard.saveVisual.action).disabled).toBe(false);

      await save();
      await act(async () =>
        vi.waitFor(() =>
          expect(fixture.replaceScene).toHaveBeenCalledWith('stage', serverScene, revision + 1),
        ),
      );

      expect(serverScene.content.program.steps[0]?.ops[reference]).toEqual({
        op: 'refer',
        ids: ['order-right'],
      });
      expect(serverScene.actions).toEqual(source.actions);
      expect(edit().history?.present).toEqual(serverScene.content);
      expect(sceneRev('stage', native.id)).toBe(revision + 1);
      expect(fetchSpy.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(1);
    }, false);
  });

  it('saves narration from the registered editor and adopts the confirmed revision', async () => {
    const source = orderSaveScene(native);
    resetSource(source);
    serverScene = source;
    const before = source.content.program.steps[0]!.sentences[0]!;
    const text = 'Inspect the two rectangles.';
    const endpoint = '/api/stages/stage/scenes/native/narration-audio';
    const originalFetch = fetchSpy.getMockImplementation()!;
    fetchSpy.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path !== endpoint) return originalFetch(path, init);
      if (init?.method !== 'POST') throw new Error('Expected a narration POST');
      expect(new Headers(init.headers).get('x-learner-key')).toBe('tp:visual-save-fixture');
      expect(JSON.parse(init.body as string)).toEqual({
        stageRevision: revision,
        sceneRevision: revision,
        stepId: source.content.program.steps[0]!.id,
        sentenceId: before.id,
        previousText: before.text,
        text,
        allowSynthesis: true,
      });
      serverScene = structuredClone(source);
      serverScene.content.program.steps[0]!.sentences[0]!.text = text;
      serverScene.content.program.steps[0]!.say = text;
      serverRev += 1;
      return Response.json({ rev: serverRev, scene: serverScene });
    });
    await withDraft(async ({ container, button }) => {
      container.querySelector<HTMLTextAreaElement>('textarea[name="narration"]')!.value = text;
      await act(async () => {
        button(en.edit.whiteboard.saveVisual.narrationAction).click();
        await vi.waitFor(() => expect(fixture.replaceScene).toHaveBeenCalledTimes(1));
      });
      expect(container.textContent).toContain(en.edit.whiteboard.saveVisual.saved);
      expect(edit().history?.present.program.steps[0]?.sentences[0]?.text).toBe(text);
      expect(sceneRev('stage', native.id)).toBe(revision + 1);
      expect(fetchSpy.mock.calls.filter(([path]) => path === endpoint)).toHaveLength(1);
    }, false);
  });

  it('offers measured narration from the authorized saved draft on both sides of a hold', async () => {
    const source = orderSaveScene(native);
    const leadingPause = {
      id: 'leading-pause',
      type: 'pause',
      purpose: 'observation',
      resume: 'learner',
    } as const;
    source.actions = [leadingPause, ...source.actions!];
    resetSource(source);
    serverScene = source;

    await withDraft(async ({ container, button }) => {
      const form = container.querySelector('textarea[name="narration"]')?.closest('form');
      const sentences = form?.querySelector('select');
      expect([...(sentences?.options ?? [])].map(({ value }) => value)).toEqual([
        'first',
        'second',
        'held',
      ]);
      expect(button(en.edit.whiteboard.saveVisual.narrationAction).matches(':disabled')).toBe(
        false,
      );
    }, false);
  });

  it('retains the draft on a server refusal without an optimistic write or reread', async () => {
    serverPut = () => refusal(422, 'WHITEBOARD_EDIT_REFUSED');
    await withDraft(async ({ container, save }) => {
      const local = edit().history;
      await save();
      expect(edit().history).toBe(local);
      expect(useStageStore.getState().getCurrentScene()).toBe(native);
      expect(sceneRev('stage', native.id)).toBe(revision);
      expect(fixture.replaceScene).not.toHaveBeenCalled();
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(container.textContent).toContain(en.edit.whiteboard.saveVisual.refused);
    });
  });

  it('keeps the rejected stale draft until an explicit reload reads and applies fresh bytes', async () => {
    serverPut = () => refusal(409, 'SCENE_REVISION_CONFLICT');
    await withDraft(async ({ container, button, save }) => {
      const local = edit().history;
      serverRev = revision + 2;
      serverScene = { ...native, title: 'Edited elsewhere' };
      await save();
      expect(container.textContent).toContain(en.edit.whiteboard.saveVisual.stale);
      expect(edit().history).toBe(local);
      expect(sceneRev('stage', native.id)).toBe(revision);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(button(en.edit.whiteboard.saveVisual.action).disabled).toBe(true);

      await act(async () => button(en.edit.whiteboard.saveVisual.reload).click());
      expect(container.textContent).toContain(en.edit.whiteboard.saveVisual.reloaded);
      expect(useStageStore.getState().getCurrentScene()?.title).toBe('Edited elsewhere');
      expect(sceneRev('stage', native.id)).toBe(revision + 2);
      expect(edit().history?.present.program.steps[0]?.ops[0]).toMatchObject({ text: 'The board' });
      expect(fetchSpy.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(1);
    });
  });

  it('does not send a draft with an unseen replacement revision', async () => {
    await withDraft(async ({ container, save }) => {
      setSceneRev('stage', native.id, revision + 1);
      const local = edit().history;
      await save();
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(edit().history).toBe(local);
      expect(container.textContent).toContain(en.edit.whiteboard.saveVisual.stale);
    });
  });

  it('ignores an accepted write after switching the scene load, even on the same Stage', async () => {
    let accepted!: (response: Response) => void;
    let dispatched!: () => void;
    const sent = new Promise<void>((resolve) => {
      dispatched = resolve;
    });
    serverPut = () => {
      dispatched();
      return new Promise((resolve) => {
        accepted = resolve;
      });
    };
    await withDraft(async ({ container, button }) => {
      await act(async () => {
        button(en.edit.whiteboard.saveVisual.action).click();
        await sent;
      });
      const replacement = { ...native, title: 'Later loaded scene' };
      await act(async () => {
        fixture.loadToken += 1;
        bindStageSceneRevs('stage', { native: revision + 3 });
        resetSource(replacement);
      });
      await act(async () => accepted(committed(revision + 1)));
      expect(fixture.replaceScene).not.toHaveBeenCalled();
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(sceneRev('stage', native.id)).toBe(revision + 3);
      expect(useStageStore.getState().getCurrentScene()).toBe(replacement);
      expect(container.textContent).not.toContain(en.edit.whiteboard.saveVisual.saved);
    });
  });

  it.each(['missing write revision', 'replaced read revision'] as const)(
    'keeps the draft when there is a %s',
    async (reason) => {
      await withDraft(async ({ container, save }) => {
        const local = edit().history;
        serverPut = () => {
          serverRev = revision + 2;
          return reason === 'missing write revision'
            ? new Response(null, { status: 204 })
            : committed(revision + 1);
        };
        await save();
        expect(container.textContent).toContain(en.edit.whiteboard.saveVisual.unconfirmed);
        expect(fixture.replaceScene).not.toHaveBeenCalled();
        expect(edit().history).toBe(local);
        expect(sceneRev('stage', native.id)).toBe(revision);
      });
    },
  );

  it('keeps a dirty draft when another path replaces its same-scene source', async () => {
    await withDraft(async ({ container, button }) => {
      const local = edit().history;
      await act(async () => {
        const replaced = { ...native, title: 'New canonical scene' };
        setSceneRev('stage', native.id, revision + 1);
        resetSource(replaced);
      });
      expect(edit().history).toBe(local);
      expect(button(en.edit.whiteboard.saveVisual.action).disabled).toBe(true);
      expect(button(en.edit.whiteboard.saveVisual.reload)).toBeDefined();
      expect(container.textContent).toContain(en.edit.whiteboard.saveVisual.stale);
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  it('never sends a visual draft while earlier document changes remain undurable', async () => {
    fixture.durable = false;
    await withDraft(async ({ container, save }) => {
      await save();
      expect(fixture.drain).toHaveBeenCalledWith('stage');
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(container.textContent).toContain(en.edit.whiteboard.saveVisual['not-durable']);
    });
  });

  it('keeps mixed visual and sequence changes local', async () => {
    await withDraft(async ({ container, button }) => {
      const step = edit().history!.present.program.steps[0]!;
      await act(async () => {
        expect(
          edit().applySequence(
            { stepId: step.id, opIndex: 1, operation: step.ops[1]! },
            { kind: 'move', direction: 1 },
            null,
          ),
        ).toBe(true);
      });
      expect(edit().history?.present.program.steps[0]?.ops[0]).toMatchObject({ text: draftText });
      expect(edit().history?.present.program.steps[0]?.ops[1]).toMatchObject({ id: 'box' });
      expect(button(en.edit.whiteboard.saveVisual.action).disabled).toBe(true);
      expect(container.textContent).toContain(en.edit.whiteboard.saveVisual.unsupported);
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });
});
