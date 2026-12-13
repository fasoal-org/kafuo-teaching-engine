import { describe, expect, it, vi } from 'vitest';

import type { AICallFn, SceneActionsFallback } from '@openmaic/generation';
import { generateSceneActions } from '@openmaic/generation';
import { pblOutline, quizOutline, slideOutline, widgetOutline } from './scene-fixtures.js';

/**
 * Module 3/4 W2 (TAE-RQ-017, plan §7.2): every one of the eight
 * default-return sites in `generateSceneActions` reports through `onFallback`
 * with its reason, while the return contract is unchanged — the defaults are
 * still returned, and a caller that passes no observer sees exactly today's
 * behavior.
 */
vi.mock('../src/prompts/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/prompts/index.js')>()),
  buildPrompt: vi.fn(),
}));

import { buildPrompt } from '../src/prompts/index.js';

const INTERACTIVE_HTML = '<!DOCTYPE html><html><head></head><body></body></html>';
const PBL_CONTENT = { projectV2: undefined } as never;
const GARBAGE = 'not a json array at all';

const CASES = [
  {
    type: 'slide',
    outline: slideOutline,
    content: { elements: [], background: { type: 'solid' as const, color: '#fff' } },
    // The slide default: spotlight + speech, independent of the model.
    defaultShape: expect.arrayContaining([expect.objectContaining({ type: 'speech' })]),
  },
  {
    type: 'quiz',
    outline: quizOutline,
    content: { questions: [] },
    defaultShape: [expect.objectContaining({ type: 'speech', title: '测验引导' })],
  },
  {
    type: 'interactive',
    outline: widgetOutline,
    content: { html: INTERACTIVE_HTML, widgetType: 'simulation' },
    defaultShape: [expect.objectContaining({ type: 'speech' })],
  },
  {
    type: 'pbl',
    outline: pblOutline,
    content: PBL_CONTENT,
    defaultShape: [expect.objectContaining({ type: 'speech', title: 'PBL 项目介绍' })],
  },
] as const;

/** A parseable, canonical reply for each scene type (the parser's wire shape). */
function validReply(type: string): string {
  if (type === 'interactive') {
    return JSON.stringify([{ type: 'action', name: 'widget_highlight', params: { target: '#x' } }]);
  }
  return JSON.stringify([{ type: 'text', content: 'A canonical action.' }]);
}

describe('generateSceneActions onFallback — the eight default-return sites', () => {
  describe.each(CASES)('$type', ({ type, outline, content, defaultShape }) => {
    it('reports prompt-unavailable when the prompt cannot be assembled', async () => {
      vi.mocked(buildPrompt).mockReturnValue(null);
      const fallbacks: SceneActionsFallback[] = [];
      const aiCall: AICallFn = vi.fn();

      const actions = await generateSceneActions(outline(), content as never, aiCall, {
        onFallback: (info) => fallbacks.push(info),
      });

      expect(fallbacks).toEqual([{ code: 'prompt-unavailable' }]);
      expect(actions).toEqual(defaultShape);
      expect(aiCall).not.toHaveBeenCalled();
    });

    it('reports invalid-model-output when parsing yields zero actions', async () => {
      vi.mocked(buildPrompt).mockReturnValue({ system: 's', user: 'u' });
      const fallbacks: SceneActionsFallback[] = [];
      const aiCall: AICallFn = vi.fn(async () => GARBAGE);

      const actions = await generateSceneActions(outline(), content as never, aiCall, {
        onFallback: (info) => fallbacks.push(info),
      });

      expect(fallbacks).toEqual([{ code: 'invalid-model-output' }]);
      expect(actions).toEqual(defaultShape);
    });

    it('does not report on a successful parse', async () => {
      vi.mocked(buildPrompt).mockReturnValue({ system: 's', user: 'u' });
      const fallbacks: SceneActionsFallback[] = [];
      const aiCall: AICallFn = vi.fn(async () => validReply(type));

      const actions = await generateSceneActions(outline(), content as never, aiCall, {
        onFallback: (info) => fallbacks.push(info),
      });

      expect(fallbacks).toEqual([]);
      expect(actions.length).toBeGreaterThan(0);
      expect(actions[0]!.type).not.toBeUndefined();
    });

    it('returns the default array to an observer-less caller exactly as today', async () => {
      vi.mocked(buildPrompt).mockReturnValue({ system: 's', user: 'u' });
      const aiCall: AICallFn = vi.fn(async () => GARBAGE);

      const actions = await generateSceneActions(outline(), content as never, aiCall);

      expect(actions).toEqual(defaultShape);
      expect(aiCall).toHaveBeenCalledOnce();
    });

    // GTP final review fix 3: a pinned (or ungoverned) version's reply made only of a
    // development verb falls back exactly as on DSL 0.11.6, where the parser dropped it.
    it.each([
      ['pinned g5.v14', 'g5.v14'],
      ['ungoverned', null],
    ])(
      'fix 3: %s — a reply of only stray development verbs falls back as before',
      async (_label, version) => {
        vi.mocked(buildPrompt).mockReturnValue({ system: 's', user: 'u' });
        const fallbacks: SceneActionsFallback[] = [];
        const aiCall: AICallFn = vi.fn(async () => STRAY_ONLY);

        const actions = await generateSceneActions(outline(), content as never, aiCall, {
          onFallback: (info) => fallbacks.push(info),
          ...(version ? { flowContext: flow(version) } : {}),
        });

        expect(fallbacks).toEqual([{ code: 'invalid-model-output' }]);
        expect(actions).toEqual(defaultShape);
      },
    );
  });
});

/** A reply of nothing but development verbs (a stray `wb_transform` first). */
const STRAY_ONLY = JSON.stringify([
  { type: 'action', name: 'wb_transform', params: { elementId: 'wb_1', kind: 'move', dx: 1 } },
  { type: 'action', name: 'annotate', params: { elementId: 'el', label: 'الجواب 12' } },
  { type: 'action', name: 'pause', params: { durationMs: 1000 } },
]);

const flow = (teachingModelVersion: string) => ({
  teachingModelKey: 'g5',
  teachingModelVersion,
  stageKey: 'explain',
  flowIndex: 0,
  instructions: 'Explain.',
});

describe('fix 3: pinned generation never carries a development verb or field', () => {
  const slideContent = {
    elements: [
      {
        id: 'el-1',
        type: 'text',
        content: '<p>نص</p>',
        left: 0,
        top: 0,
        width: 10,
        height: 10,
      },
    ],
    background: { type: 'solid' as const, color: '#fff' },
  };
  const MIXED = JSON.stringify([
    { type: 'text', content: 'نبدأ بالمثال.' },
    { type: 'action', name: 'wb_transform', params: { elementId: 'wb_1', kind: 'move', dx: 1 } },
    {
      type: 'action',
      name: 'spotlight',
      params: { elementId: 'el-1', target: { kind: 'text' }, anchor: { at: 'x' } },
    },
    { type: 'action', name: 'annotate', params: { elementId: 'el-1', label: 'الجواب 12' } },
    { type: 'text', content: 'لاحظ النص.' },
  ]);

  it('g5.v14: the stray verbs and fields are gone before any reader; g5.v16 keeps them', async () => {
    vi.mocked(buildPrompt).mockReturnValue({ system: 's', user: 'u' });
    const pinned = await generateSceneActions(
      slideOutline(),
      slideContent as never,
      vi.fn(async () => MIXED),
      { flowContext: flow('g5.v14') },
    );
    expect(pinned.map((action) => action.type)).toEqual(['speech', 'spotlight', 'speech']);
    expect(JSON.stringify(pinned)).not.toContain('الجواب 12');
    expect(pinned[1]).not.toHaveProperty('target');
    expect(pinned[1]).not.toHaveProperty('anchor');

    const development = await generateSceneActions(
      slideOutline(),
      slideContent as never,
      vi.fn(async () => MIXED),
      { flowContext: flow('g5.v16') },
    );
    expect(development.map((action) => action.type)).toEqual([
      'speech',
      'wb_transform',
      'spotlight',
      'annotate',
      'speech',
    ]);
  });

  it('a caller’s development version without a Flow (the native re-narration) keeps them', async () => {
    vi.mocked(buildPrompt).mockReturnValue({ system: 's', user: 'u' });
    const kept = await generateSceneActions(
      slideOutline(),
      slideContent as never,
      vi.fn(async () => MIXED),
      { developmentActions: true },
    );
    expect(kept.map((action) => action.type)).toEqual([
      'speech',
      'wb_transform',
      'spotlight',
      'annotate',
      'speech',
    ]);
    // The same reply with no Flow and no flag (ungoverned): screened.
    const ungoverned = await generateSceneActions(
      slideOutline(),
      slideContent as never,
      vi.fn(async () => MIXED),
    );
    expect(ungoverned.map((action) => action.type)).toEqual(['speech', 'spotlight', 'speech']);
  });
});
