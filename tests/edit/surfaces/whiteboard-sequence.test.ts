// @vitest-environment jsdom
import { Blob } from 'node:buffer';
import { createHash, webcrypto } from 'node:crypto';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SpeechAction, WhiteboardOp, WhiteboardSegmentMap } from '@openmaic/dsl';
import { preloadEditor } from '@/lib/edit/preload-editor';
import { sceneEditorRegistry } from '@/lib/edit/scene-editor-registry';
import { WorkbenchPanelProvider } from '@/lib/workbench/panel-context';
import type { WhiteboardEditScene } from '@/components/edit/surfaces/whiteboard/whiteboard-edit-properties';
import { useWhiteboardEditSession } from '@/components/edit/surfaces/whiteboard/whiteboard-edit-session';
import {
  readWhiteboardDraftTiming,
  whiteboardDraftWindows,
} from '@/components/edit/surfaces/whiteboard/timeline/draft-timing';
import {
  applyWhiteboardSequenceChange,
  whiteboardCameraTargets,
  type WhiteboardSequenceChange,
} from '@/components/edit/surfaces/whiteboard/timeline/sequence-edits';

const app = vi.hoisted(() => ({
  scene: null as WhiteboardEditScene | null,
  locked: false,
  updateScene: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock('@/app/editor-fonts', () => ({}));
vi.mock('@/components/edit/surfaces/slide', () => ({}));
vi.mock('@/lib/hooks/use-i18n', () => ({
  useI18n: () => ({
    t: (key: string, values?: { start: number; end: number }) =>
      values ? `${key} ${values.start}–${values.end}` : key,
  }),
}));
vi.mock('@/lib/store/stage', () => {
  const state = () => ({
    stage: { id: 'stage', teachingMode: 'whiteboard' },
    isOwner: true,
    readOnly: false,
    scenes: app.scene ? [app.scene] : [],
    getCurrentScene: () => app.scene,
    updateScene: app.updateScene,
  });
  return {
    useStageStore: Object.assign(
      (selector: (value: ReturnType<typeof state>) => unknown) => selector(state()),
      { getState: state },
    ),
    stageDocumentWriteAccess: () => 'writable',
    peekStageSceneLoadToken: () => 1,
    isStageEditingLocked: () => app.locked,
    useStageEditingLocked: () => app.locked,
  };
});

const narration = [
  { id: 'first', text: 'Draw the caption.' },
  { id: 'second', text: 'Read the caption.' },
];

function speech(id: string, text: string, measured: WhiteboardSegmentMap): SpeechAction {
  return {
    type: 'speech',
    id,
    text,
    audioId: 'recorded-' + id,
    audioProvenance: {
      fingerprint: 'fixture-' + id,
      policyVersion: null,
      originalDigest: createHash('sha256').update(text).digest('hex'),
      responseFormat: 'wav',
      providerId: 'fixture',
      modelId: 'recorded',
      voice: 'fixture',
      speed: 1,
      preparedDigest: 'fixture',
      segments: measured.segments.length,
      preparedChars: text.length,
      originalChars: text.length,
      warningCount: 0,
      generatedAt: '2026-12-09T00:00:00Z',
      reason: 'initial',
      measuredDurationMs: measured.durationMs,
      episodeSegmentMap: measured,
    },
  };
}

const measured: WhiteboardSegmentMap = {
  durationMs: 1100,
  segments: [
    { startMs: 0, endMs: 420, sentenceIds: ['first'] },
    { startMs: 420, endMs: 1100, sentenceIds: ['second'] },
  ],
};
const audio = speech('narration', narration.map(({ text }) => text).join(' '), measured);
const left = { op: 'rect', id: 'left', x: 100, y: 100, w: 110, h: 75 } satisfies WhiteboardOp;
const right = { op: 'rect', id: 'right', x: 420, y: 100, w: 110, h: 75 } satisfies WhiteboardOp;
const pointed = { ...right, cue: { sentenceId: 'first', text: 'caption' } };

function scene(
  ops: WhiteboardOp[],
  actions: NonNullable<WhiteboardEditScene['actions']> = [audio],
): WhiteboardEditScene {
  return {
    id: 'scene',
    stageId: 'stage',
    type: 'whiteboard-episode',
    title: 'Draft',
    order: 0,
    outlineId: 'episode',
    actions,
    content: {
      type: 'whiteboard-episode',
      formatVersion: 1,
      program: {
        episodeId: 'episode',
        title: 'Draft',
        lang: 'en',
        steps: [
          {
            id: 'step',
            title: 'Compare drawings',
            say: narration.map(({ text }) => text).join(' '),
            sentences: narration,
            ops,
          },
        ],
      },
    },
  };
}

const opsOf = (content: WhiteboardEditScene['content']) => content.program.steps[0]!.ops;
const select = (source: WhiteboardEditScene, opIndex: number) => ({
  stepId: 'step',
  opIndex,
  operation: opsOf(source.content)[opIndex]!,
});
const later = { kind: 'move', direction: 1 } as const;
const retime = { kind: 'cue', cue: { sentenceId: 'second', text: 'caption' } } as const;
const state = () => useWhiteboardEditSession.getState();

function apply(source: WhiteboardEditScene, index: number, change: WhiteboardSequenceChange) {
  return applyWhiteboardSequenceChange(
    source,
    source.content,
    select(source, index),
    change,
    [],
    null,
  );
}

describe('native whiteboard sequence draft', () => {
  beforeEach(() => {
    state().end();
    app.scene = null;
    app.locked = false;
    app.updateScene.mockClear();
    app.fetch.mockClear();
    vi.stubGlobal('crypto', webcrypto);
    vi.stubGlobal('Blob', Blob);
    vi.stubGlobal('fetch', app.fetch);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    expect(app.updateScene).not.toHaveBeenCalled();
    expect(app.fetch).not.toHaveBeenCalled();
  });

  it('swaps adjacent independent operations while keeping exact identity and narration', () => {
    const source = scene([left, right]);
    const result = apply(source, 0, later);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('draft move rejected');
    expect(opsOf(result.content)).toEqual([right, left]);
    expect(opsOf(result.content)[0]).toBe(right);
    expect(result.content.program.steps[0]?.sentences).toBe(narration);
    expect(source.actions?.[0]).toBe(audio);
    expect(opsOf(source.content)).toEqual([left, right]);
  });

  it('refuses to strand connectors or Camera targets and preserves widget initialization order', () => {
    const connector = scene([
      right,
      left,
      { op: 'connector', id: 'edge', from: 'left', to: 'right' },
    ]);
    expect(apply(connector, 1, later)).toEqual({ ok: false, reason: 'sequence' });
    const camera = scene([left, { op: 'refer', ids: ['left'], cue: pointed.cue }]);
    expect(apply(camera, 0, later)).toEqual({ ok: false, reason: 'sequence' });
    const widget = scene([
      { op: 'widget', id: 'curve', kind: 'supply-demand', params: { show: ['axes'] } },
      { op: 'widget', id: 'curve', kind: 'supply-demand', params: { demandShift: 1 } },
    ]);
    expect(apply(widget, 0, later)).toEqual({ ok: false, reason: 'sequence' });
  });

  it('retargets the existing Camera cue to a drawn rectangle and keeps the measured windows', async () => {
    const upcoming = { ...right, id: 'upcoming' };
    const source = scene([left, right, { op: 'refer', ids: ['left'] }, upcoming]);
    const timing = (await readWhiteboardDraftTiming(source))!;
    const location = select(source, 2);
    expect(whiteboardCameraTargets(source.content, location, timing)).toEqual(['left', 'right']);
    const applyTarget = (targetId: string) =>
      applyWhiteboardSequenceChange(
        source,
        source.content,
        location,
        { kind: 'camera-target', targetId },
        [],
        timing,
      );
    expect(applyTarget('upcoming')).toEqual({ ok: false, reason: 'sequence' });
    const change = applyTarget('right');
    if (!change.ok) throw new Error('Camera retarget rejected');
    expect(opsOf(change.content)).toEqual([left, right, { op: 'refer', ids: ['right'] }, upcoming]);
    expect(whiteboardDraftWindows(change.content, timing)).toEqual(
      whiteboardDraftWindows(source.content, timing),
    );
    const erased = scene([
      left,
      right,
      { op: 'erase', ids: ['right'] },
      { op: 'refer', ids: ['left'] },
    ]);
    const erasedTiming = (await readWhiteboardDraftTiming(erased))!;
    expect(whiteboardCameraTargets(erased.content, select(erased, 3), erasedTiming)).toEqual([
      'left',
    ]);
  });

  it('rebuilds a changed existing cue from the same measured narration with no invented word timing', async () => {
    const source = scene([pointed]);
    const timing = (await readWhiteboardDraftTiming(source))!;
    expect(whiteboardDraftWindows(source.content, timing)?.timeline.entries[0]).toMatchObject({
      sentenceId: 'first',
      startMs: 0,
      endMs: 420,
    });
    const result = applyWhiteboardSequenceChange(
      source,
      source.content,
      select(source, 0),
      retime,
      [],
      timing,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('draft retime rejected');
    const windows = whiteboardDraftWindows(result.content, timing);
    expect(windows?.timeline.entries[0]).toMatchObject({
      sentenceId: 'second',
      startMs: 420,
      endMs: 1100,
    });
    expect(windows?.unresolvedWordCues).toMatchObject([
      { sentenceId: 'second', reason: 'word_timing_unavailable' },
    ]);
    expect(whiteboardDraftWindows(result.content, timing)).toEqual(windows);
    expect(timing.timeMap.runs[0]?.segments).toEqual(measured.segments);
    expect(source.actions?.[0]).toBe(audio);
  });

  it('keeps cue edits within the original measured run on either side of an authored hold', async () => {
    const source = scene(
      [pointed],
      [
        speech('before', narration[0]!.text, {
          durationMs: 420,
          segments: [{ startMs: 0, endMs: 420, sentenceIds: ['first'] }],
        }),
        { type: 'pause', id: 'pause', purpose: 'observation', resume: 'auto', durationMs: 1200 },
        speech('after', narration[1]!.text, {
          durationMs: 680,
          segments: [{ startMs: 0, endMs: 680, sentenceIds: ['second'] }],
        }),
      ],
    );
    const timing = await readWhiteboardDraftTiming(source);
    expect(timing?.timeMap.runs).toHaveLength(2);
    expect(
      applyWhiteboardSequenceChange(source, source.content, select(source, 0), retime, [], timing),
    ).toEqual({ ok: false, reason: 'timing' });

    const unanchoredBeforeHold = scene([left, { ...pointed, cue: retime.cue }], source.actions);
    const bothRuns = await readWhiteboardDraftTiming(unanchoredBeforeHold);
    expect(bothRuns).toBeTruthy();
    expect(
      whiteboardDraftWindows(unanchoredBeforeHold.content, bothRuns!)?.timeline.entries,
    ).toMatchObject([
      { opIndex: 0, sentenceId: 'first' },
      { opIndex: 1, sentenceId: 'second' },
    ]);
    expect(
      applyWhiteboardSequenceChange(
        unanchoredBeforeHold,
        unanchoredBeforeHold.content,
        select(unanchoredBeforeHold, 0),
        later,
        [],
        bothRuns,
      ),
    ).toEqual({ ok: false, reason: 'timing' });
    expect(apply(unanchoredBeforeHold, 0, later)).toEqual({ ok: false, reason: 'timing' });
  });

  it('requires current measured narration and an existing cue', async () => {
    const stale = scene([pointed], [{ ...audio, text: 'Changed narration.' }]);
    const unavailable = scene([pointed], [{ ...audio, audioInvalidated: true }]);
    const unrelated = scene([pointed], [speech('other', 'Other text.', measured)]);
    for (const source of [stale, unavailable, unrelated]) {
      expect(await readWhiteboardDraftTiming(source)).toBeNull();
      expect(apply(source, 0, retime)).toEqual({ ok: false, reason: 'timing' });
    }
    const unanchored = scene([right]);
    expect(
      applyWhiteboardSequenceChange(
        unanchored,
        unanchored.content,
        select(unanchored, 0),
        retime,
        [],
        await readWhiteboardDraftTiming(unanchored),
      ),
    ).toEqual({ ok: false, reason: 'timing' });
  });

  it('offers sentence-only timing on the registered editor for a display-only widget update', async () => {
    const update = {
      op: 'widget',
      id: 'curve',
      kind: 'supply-demand',
      params: { demandShift: 1 },
      cue: { sentenceId: 'first', text: 'caption' },
    } satisfies WhiteboardOp;
    const source = scene([update]);
    source.content.program.steps.unshift({
      id: 'widget-setup',
      title: 'Widget setup',
      say: '',
      sentences: [],
      ops: [{ ...update, cue: undefined, params: { interactive: 'none' } }],
    });
    const location = { stepId: 'step', opIndex: 0, operation: update };
    const bound = {
      ...source,
      actions: [
        audio,
        {
          id: 'bound-attempt',
          type: 'activity',
          prompt: 'How far did the demand curve move?',
          pattern: 'independent_application',
          inputType: 'numeric',
          evaluation: 'deterministic',
          authority: { source: 'calculation' },
          key: { kind: 'numeric', value: '1' },
          whiteboardWidgetInput: { stepId: 'step', widgetId: 'curve' },
        },
      ],
    } satisfies WhiteboardEditScene;
    expect(
      applyWhiteboardSequenceChange(
        bound,
        bound.content,
        location,
        retime,
        [],
        await readWhiteboardDraftTiming(bound),
      ),
    ).toEqual({ ok: false, reason: 'sequence' });

    app.scene = source;
    await preloadEditor();
    const surface = sceneEditorRegistry.resolve('whiteboard-episode')!;
    const container = document.createElement('div');
    document.body.append(container);
    const mounted = createRoot(container);
    try {
      await act(async () =>
        mounted.render(
          createElement(WorkbenchPanelProvider, null, createElement(surface.SurfaceComponent)),
        ),
      );
      const stepPicker = container.querySelector<HTMLSelectElement>('select')!;
      await act(async () => {
        stepPicker.value = 'step';
        stepPicker.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await vi.waitFor(() =>
        expect(container.querySelector('select[name="sentence"]')).not.toBeNull(),
      );
      expect(container.querySelector('input[name="phrase"]')).toBeNull();
      const sentencePicker = container.querySelector<HTMLSelectElement>('select[name="sentence"]')!;
      sentencePicker.value = 'second';
      const submit = [...container.querySelectorAll('button')].find(
        (button) => button.textContent === 'edit.whiteboard.timeline.applyCue',
      )!;
      await act(async () => submit.click());
      expect(state().history?.present.program.steps[1]?.ops[0]).toEqual({
        ...update,
        cue: { ...update.cue, sentenceId: 'second' },
      });
    } finally {
      await act(async () => mounted.unmount());
      container.remove();
    }
  });

  it('opens via preload and edits the sequence, cue and local history in the registered workspace', async () => {
    const source = scene([pointed, left]);
    app.scene = source;
    await preloadEditor();
    const installed = sceneEditorRegistry.resolve('whiteboard-episode')!;
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const button = (text: string) =>
      [...container.querySelectorAll('button')].find((element) => element.textContent === text)!;
    try {
      await act(async () => {
        root.render(
          createElement(WorkbenchPanelProvider, null, createElement(installed.SurfaceComponent)),
        );
      });
      await vi.waitFor(() =>
        expect(container.querySelector('select[name="sentence"]')).not.toBeNull(),
      );
      expect(container.textContent).toContain('mediaWindow 0–210');
      const selectSentence = container.querySelector<HTMLSelectElement>('select[name="sentence"]')!;
      selectSentence.value = 'second';
      await act(async () => button('edit.whiteboard.timeline.applyCue').click());
      expect(opsOf(state().history!.present)[0]?.cue?.sentenceId).toBe('second');
      expect(container.textContent).toContain('mediaWindow 420–760');
      await act(async () => button('edit.undo').click());
      expect(state().history?.present).toBe(source.content);
      await act(async () => button('edit.whiteboard.timeline.later').click());
      expect(opsOf(state().history!.present)).toEqual([left, pointed]);
      await act(async () => button('edit.undo').click());
      expect(state().history?.present).toBe(source.content);
      await act(async () => button('edit.redo').click());
      expect(opsOf(state().history!.present)).toEqual([left, pointed]);
      app.locked = true;
      const snapshot = state().history;
      expect(state().applySequence(select(source, 0), later, null)).toBe(false);
      expect(state().history).toBe(snapshot);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});
