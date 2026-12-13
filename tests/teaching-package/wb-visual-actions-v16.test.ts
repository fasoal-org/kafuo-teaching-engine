/**
 * Challenge 2, item 6 (WB03–WB06 authoring gap; DG4 B.11 item 2, approved DG4-WP3/WP4
 * scope): on g5.v16 the runtime plays a spotlight/laser `target`, `annotate` and `reveal`,
 * but no g5.v16 prompt asked for them. The g5.v16 slide-actions prompt now carries the
 * `slide-visual-actions-v16` block; pinned versions do not (byte-identical, inventory);
 * the actions it asks for parse and survive normalization on g5.v16, and the parse screen
 * and the G-9 screen strip them on a pinned version. No speech id is asked for (they are
 * minted after generation); since GTP fix-plan V1.1 E3 a capped quoted-words `anchor` is
 * (sentence-first stays the default). Real writer, stubbed model call only.
 */
import { describe, expect, it, vi } from 'vitest';

import { generateSceneActions } from '@/packages/@openmaic/generation/src/scene-generator';
import { screenDevelopmentVisualActions } from '@/lib/server/teaching-package/development-visual-actions';

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const HEADING = '### Pointing, marking and revealing (this version)';

const outline = {
  id: 'o1',
  type: 'slide',
  order: 1,
  title: 'الميل',
  description: 'Explain the slope as rise over run.',
  keyPoints: ['slope = rise / run'],
  contentRole: 'explanation',
} as never;
const content = {
  elements: [
    { id: 'text_rule', type: 'text', content: '<p>الميل = التغير الرأسي ÷ التغير الأفقي</p>' },
    { id: 'text_step2', type: 'text', content: '<p>م = ٤ ÷ ٢</p>' },
    { id: 'text_step3', type: 'text', content: '<p>م = ٢</p>' },
  ],
} as never;
const flowContext = (version: string) =>
  ({
    teachingModelKey: 'g5',
    teachingModelVersion: version,
    stageKey: 'outcome_teaching_cards',
    flowIndex: 1,
    instructions: 'Teach the idea.',
  }) as never;

const REPLY = JSON.stringify([
  {
    type: 'action',
    name: 'spotlight',
    params: { elementId: 'text_rule', target: { kind: 'text', text: 'التغير الرأسي' } },
  },
  { type: 'text', content: 'نبدأ بالتغير الرأسي.' },
  {
    type: 'action',
    name: 'laser',
    params: {
      elementId: 'text_rule',
      target: { kind: 'region', x: 0.5, y: 0, width: 0.5, height: 1 },
    },
  },
  {
    type: 'action',
    name: 'annotate',
    params: { elementId: 'text_rule', mark: 'underline', target: { kind: 'text', text: 'الميل' } },
  },
  { type: 'text', content: 'هذا هو تعريف الميل.' },
  { type: 'action', name: 'reveal', params: { elementIds: ['text_step2', 'text_step3'] } },
  { type: 'text', content: 'نعوض الآن.' },
]);

async function run(version: string) {
  const prompts: string[] = [];
  const actions = await generateSceneActions(
    outline,
    content,
    async (system: string, user: string) => {
      prompts.push(`${system}\n----\n${user}`);
      return REPLY;
    },
    { flowContext: flowContext(version) },
  );
  return { prompt: prompts[0] ?? '', actions };
}

describe('WB03–WB06: the g5.v16 slide-actions prompt asks for target, annotate and reveal', () => {
  it('g5.v16: the prompt carries the block (no anchor), and the actions parse and survive', async () => {
    const { prompt, actions } = await run('g5.v16');
    expect(prompt).toContain(HEADING);
    for (const phrase of ['"target"', '"annotate"', '"reveal"', '"kind": "region"']) {
      expect(prompt, phrase).toContain(phrase);
    }
    // EXPECTATION CHANGED (GTP fix-plan V1.1 E3, plan §5 E3 overturns Q7 for g5.v16): no
    // speech id is ever asked for (they are minted after generation); a capped mid-sentence
    // cue is written as quoted words, sentence-first stays the default.
    const block = prompt.slice(prompt.indexOf(HEADING), prompt.indexOf('## Design Requirements'));
    expect(block).not.toContain('speechActionId');
    expect(block).toContain('"anchor": { "text": ');
    expect(block).toContain('Sentence first');
    expect(block).toContain('at most twice on a slide');
    const types = actions.map((action) => action.type);
    expect(types).toEqual(
      expect.arrayContaining(['spotlight', 'laser', 'annotate', 'reveal', 'speech']),
    );
    expect(actions.find((action) => action.type === 'spotlight')).toMatchObject({
      elementId: 'text_rule',
      target: { kind: 'text', text: 'التغير الرأسي' },
    });
    expect(actions.find((action) => action.type === 'annotate')).toMatchObject({
      elementId: 'text_rule',
      mark: 'underline',
    });
    expect(actions.find((action) => action.type === 'reveal')).toMatchObject({
      elementIds: ['text_step2', 'text_step3'],
    });
    // G-9 keeps them on g5.v16.
    const kept = screenDevelopmentVisualActions({ actions }, { key: 'g5', version: 'g5.v16' });
    expect(kept.actions).toBe(actions);
  });

  it('pinned versions: no block, and the parse screen and G-9 strip the verbs and fields', async () => {
    for (const version of ['g5.v15', 'g5.v14', 'g5.v1']) {
      const { prompt, actions } = await run(version);
      expect(prompt, version).not.toContain(HEADING);
      const types = actions.map((action) => action.type);
      expect(types, version).not.toContain('annotate');
      expect(types, version).not.toContain('reveal');
      for (const action of actions) expect(action, version).not.toHaveProperty('target');
    }
    // G-9 on a pinned version, for actions that reached it any other way.
    const { actions } = await run('g5.v16');
    const screened = screenDevelopmentVisualActions({ actions }, { key: 'g5', version: 'g5.v15' })
      .actions as unknown as Array<Record<string, unknown>>;
    expect(screened.map((action) => action.type)).not.toContain('annotate');
    expect(screened.map((action) => action.type)).not.toContain('reveal');
    for (const action of screened) expect(action).not.toHaveProperty('target');
  });
});
