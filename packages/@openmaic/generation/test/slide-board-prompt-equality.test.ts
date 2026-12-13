import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import type { PPTElement } from '@openmaic/dsl';
import type { AICallFn, SceneOutline } from '@openmaic/generation';
import { generateSceneActions } from '@openmaic/generation';
import { slideOutline } from './scene-fixtures.js';

/**
 * Lecture whiteboard plan rev 4 §5.2 (W1): without the option, or on a slide whose
 * role is not eligible, the slide-actions prompt is byte-identical to the pre-W1 tree.
 * The fixtures under `fixtures/slide-board-prompt/` were captured from the board-free
 * staging tree with exactly these inputs (first 897a8d3c; re-captured on cc442814 when the
 * branch was rebased, 3 Dec 2026); only an eligible slide gets the snippet.
 *
 * Vertical expandable whiteboard, P3 (plan v1.4 §4.2, §4.3, §4.4.1). The step sentence and
 * the size sentence of the shared snippet are template values, and the g5.v16 snippet gains
 * three lines. `board-explanation.system.txt` is the board prompt of every board run but the
 * checked board, captured on 9fc4edd2 BEFORE the two sentences became template values: it
 * must never change. `v16-explanation.system.txt` is the checked board's prompt; case (d)
 * shows that it differs from the other only in the named sentences.
 */

const CONTENT = {
  elements: [
    { id: 'title', type: 'text', content: '<p><strong>الدالة الخطية</strong></p>' },
    { id: 'rule', type: 'text', content: '<p>ص = 3س + 8</p>' },
  ] as unknown as PPTElement[],
  background: { type: 'solid' as const, color: '#fff' },
};

function outline(contentRole: SceneOutline['contentRole']): SceneOutline {
  return { ...slideOutline(), contentRole };
}

function capture() {
  const prompts: Array<{ system: string; user: string }> = [];
  const call: AICallFn = async (system, user) => {
    prompts.push({ system, user });
    return JSON.stringify([{ type: 'text', content: 'A short line.' }]);
  };
  return { call, prompts };
}

const FIXTURES = './fixtures/slide-board-prompt';

describe('slide-actions prompt with and without board teaching', () => {
  it('(a) option absent, role explanation: the pre-W1 bytes', async () => {
    const { call, prompts } = capture();
    await generateSceneActions(outline('explanation'), CONTENT, call, {});
    await expect(prompts[0]!.system).toMatchFileSnapshot(
      `${FIXTURES}/absent-explanation.system.txt`,
    );
    await expect(prompts[0]!.user).toMatchFileSnapshot(`${FIXTURES}/absent-explanation.user.txt`);
  });

  it('(b) option set, role practice: the pre-W1 bytes', async () => {
    const { call, prompts } = capture();
    await generateSceneActions(outline('practice'), CONTENT, call, { boardTeaching: true });
    await expect(prompts[0]!.system).toMatchFileSnapshot(`${FIXTURES}/set-practice.system.txt`);
    await expect(prompts[0]!.user).toMatchFileSnapshot(`${FIXTURES}/set-practice.user.txt`);
  });

  it('(c) option set, role explanation: the snippet before Design Requirements, nothing else changed', async () => {
    const plain = capture();
    const board = capture();
    await generateSceneActions(outline('explanation'), CONTENT, plain.call, {});
    await generateSceneActions(outline('explanation'), CONTENT, board.call, {
      boardTeaching: true,
    });
    const system = board.prompts[0]!.system;
    // P3: the board prompt without the checked board, byte for byte as before P3.
    await expect(system).toMatchFileSnapshot(`${FIXTURES}/board-explanation.system.txt`);
    expect(system).toContain('## Lecture Whiteboard (this slide)');
    expect(system).toContain('Every `text` must make full sense with the board removed.');
    expect(system.indexOf('## Lecture Whiteboard')).toBeLessThan(
      system.indexOf('## Design Requirements'),
    );
    expect(system).not.toContain('{{');
    const [before, after] = plain.prompts[0]!.system.split('## Design Requirements');
    expect(system.startsWith(before!)).toBe(true);
    expect(system.endsWith(`## Design Requirements${after}`)).toBe(true);
    expect(board.prompts[0]!.user).toBe(plain.prompts[0]!.user);
  });

  // Owner, 7 Dec 2026: on the checked board the PLANNER decides (`[board: …]` in the plan),
  // and the writer is then commanded to use the whiteboard, never merely offered it.
  const OFFER =
    'On this slide you may work the example step by step on a whiteboard while you speak.';
  const COMMAND =
    'The lesson plan chose the whiteboard for this slide: the worked steps. You MUST work it step by step on a whiteboard while you speak. This is required, not optional: an answer with no board steps is wrong.';
  const planned = (contentRole: SceneOutline['contentRole']): SceneOutline => {
    const base = outline(contentRole);
    return { ...base, description: `${base.description} [board: the worked steps]` };
  };

  // P3 (plan v1.4 §4.2): the two sentences of the shared snippet that are template values.
  // TODAY_* is what every board run but the checked board keeps; V16_* is the plan's sentence
  // for the checked board, word for word.
  const TODAY_STEP =
    'Then up to **6 steps**. A step is 1–4 drawing actions followed by the `text` that explains them, or by its short question and then the answer said right after. At most 12 drawings in all.';
  const TODAY_SIZE =
    'The board is 1000 wide and 562 high. Keep every drawing inside x 20–980 and y 20–542.';
  const V16_STEP =
    'Then as many steps as the explanation needs. A step is the drawing actions for one idea followed by the `text` that explains them, or by its short question and then the answer said right after.';
  const V16_SIZE =
    'The board is 1000 wide and starts 562 high. It grows downward as you write. Keep every drawing inside x 20–980, with y 20 or more. There is no bottom limit.';
  // The three lines the g5.v16 snippet gains: the layout line (§4.2), the grouping
  // instruction (§4.4.1) and the reference instruction (§4.3), word for word.
  const V16_LAYOUT_LINE =
    '- When a column is full, continue below it. Do not squeeze lines together and do not shorten the explanation to fit.';
  const V16_GROUPING =
    '- When several drawings are parts of one thing, give each of them the same `groupId`, a short name you choose such as `graph1`. Examples: a graph with its axes, points and labels; the lines of one derivation; a diagram with its annotations; a table with its heading; the two sides of a comparison. Keep the same `groupId` when you add to that thing in a later step. Use a different `groupId` for a different thing. A drawing that stands alone needs none. `groupId` only says which drawings belong together. It places nothing, and you still write every position.';
  const V16_REFERENCE =
    "- When a `text` turns to something that is already on the board, put a `wb_refer` action with that drawing's name where the explanation turns to it: right before the `text`, or between two drawings of the step. Use `elementIds` for drawings that belong together. Name only drawings made earlier on this slide, in an earlier step or earlier in this step. It draws nothing and never replaces a drawing. Every `text` still stands alone without the board.";
  const P3_LINES = [V16_LAYOUT_LINE, V16_GROUPING, V16_REFERENCE];

  const count = (text: string, part: string): number => text.split(part).length - 1;
  /** `text` with `from` replaced by `to`; `from` must occur exactly once. */
  const replaceOnce = (text: string, from: string, to: string): string => {
    expect(count(text, from), from).toBe(1);
    return text.replace(from, () => to);
  };
  /** The board prompt without the checked board, and the checked board's, on one slide. */
  const boardAndV16 = async () => {
    const board = capture();
    const v16 = capture();
    await generateSceneActions(planned('explanation'), CONTENT, board.call, {
      boardTeaching: true,
    });
    await generateSceneActions(planned('explanation'), CONTENT, v16.call, {
      boardTeaching: true,
      boardV16: true,
    });
    return { board: board.prompts[0]!, v16: v16.prompts[0]! };
  };

  it('(d) boardV16 set, planned board, role explanation: the board prompt with the command, the two g5.v16 sentences and the v16 snippet, nothing else changed (GTP DG4-L5; P3)', async () => {
    const { board, v16 } = await boardAndV16();
    const system = v16.system;
    // Without the checked board: the bytes of before P3, the planner's tag or not.
    await expect(board.system).toMatchFileSnapshot(`${FIXTURES}/board-explanation.system.txt`);
    await expect(system).toMatchFileSnapshot(`${FIXTURES}/v16-explanation.system.txt`);
    const snippet = readFileSync(
      fileURLToPath(new URL('../snippets/slide-whiteboard-v16.md', import.meta.url)),
      'utf8',
    ).trim();
    // Without the checked board the snippet keeps its offer, byte for byte.
    expect(board.system).toContain(OFFER);
    expect(system).toContain(COMMAND);
    expect(system).not.toContain(OFFER);
    // The checked board's prompt is the other one with exactly three sentences replaced,
    // each found once, and the g5.v16 snippet before Design Requirements.
    const replaced = (
      [
        [OFFER, COMMAND],
        [TODAY_STEP, V16_STEP],
        [TODAY_SIZE, V16_SIZE],
      ] as const
    ).reduce((text, [from, to]) => replaceOnce(text, from, to), board.system);
    const [before, after] = replaced.split('## Design Requirements');
    expect(system).toBe(`${before}${snippet}\n\n---\n\n## Design Requirements${after}`);
    expect(system).not.toContain('{{');
    expect(v16.user).toBe(board.user);
  });

  it('(g) P3: the g5.v16 snippet gains exactly three lines, together and in the checked board prompt only', async () => {
    const { board, v16 } = await boardAndV16();
    const lines = v16.system.split('\n');
    for (const line of P3_LINES) {
      expect(lines.filter((candidate) => candidate === line)).toHaveLength(1);
      expect(board.system).not.toContain(line);
    }
    // Three bullets in a row, between the `region` line and the `wb_delete` line.
    const at = lines.indexOf(V16_LAYOUT_LINE);
    expect(lines.slice(at, at + 3)).toEqual(P3_LINES);
    expect(lines[at - 1]).toMatch(/^- To place drawings, you may add `"region"`/);
    expect(lines[at + 3]).toMatch(/^- To remove a temporary mark, use `wb_delete`/);
    // The checked board prompt with those three lines taken out and the two sentences put
    // back is the checked board prompt of before P3, byte for byte: no other sentence of
    // either snippet changed. The fixture is the copy of `v16-explanation.system.txt` as
    // 9fc4edd2 holds it.
    const withoutLines = P3_LINES.reduce(
      (text, line) => replaceOnce(text, `${line}\n`, ''),
      v16.system,
    );
    const beforeP3 = (
      [
        [V16_STEP, TODAY_STEP],
        [V16_SIZE, TODAY_SIZE],
      ] as const
    ).reduce((text, [from, to]) => replaceOnce(text, from, to), withoutLines);
    await expect(beforeP3).toMatchFileSnapshot(`${FIXTURES}/v16-explanation-before-p3.system.txt`);
  });

  it('(h) P3: the checked board prompt names no step, drawing or bottom limit, and no anchor for a reference', async () => {
    const { board, v16 } = await boardAndV16();
    // The limits the g5.v16 guard no longer applies (FRD FR-WBC-20): each is stated once
    // without the checked board and nowhere with it.
    for (const limit of [
      'up to **6 steps**',
      '1–4 drawing actions',
      'At most 12 drawings',
      'y 20–542',
    ]) {
      expect(count(board.system, limit), limit).toBe(1);
      expect(count(v16.system, limit), limit).toBe(0);
    }
    // The bounds that stay, stated once: both sides and the top, and no bottom.
    expect(count(v16.system, 'x 20–980, with y 20 or more. There is no bottom limit.')).toBe(1);
    expect(count(v16.system, 'x 20–980')).toBe(1);
    // A reference is named by one line, which offers no anchor; the anchor line names the
    // operations an anchor may stand on, and a reference is not one of them.
    const lines = v16.system.split('\n');
    expect(lines.filter((line) => line.includes('wb_refer'))).toEqual([V16_REFERENCE]);
    expect(V16_REFERENCE).not.toContain('anchor');
    const anchorLines = lines.filter((line) => line.includes('anchor'));
    expect(anchorLines).toHaveLength(1);
    expect(anchorLines[0]).toContain(
      'Only when a board drawing, transform or delete must appear at specific words',
    );
    // Without the checked board the Writer is told of neither new operation nor field.
    expect(board.system).not.toContain('wb_refer');
    expect(board.system).not.toContain('groupId');
  });

  it('(f) boardV16 set, role explanation, no planned board: the pre-W1 bytes, and any board Action is removed', async () => {
    const prompts: string[] = [];
    const call: AICallFn = async (system) => {
      prompts.push(system);
      return JSON.stringify([
        { type: 'text', content: 'A short line.' },
        { type: 'action', name: 'wb_draw_latex', params: { latex: 'x = 0', x: 60, y: 40 } },
        { type: 'text', content: 'Another line.' },
      ]);
    };
    const actions = await generateSceneActions(outline('explanation'), CONTENT, call, {
      boardTeaching: true,
      boardV16: true,
    });
    await expect(prompts[0]!).toMatchFileSnapshot(`${FIXTURES}/absent-explanation.system.txt`);
    expect(actions.map((action) => action.type)).toEqual(['speech', 'speech']);
  });

  it('(e) boardV16 set, role practice: the pre-W1 bytes (no board, no v16 snippet)', async () => {
    const { call, prompts } = capture();
    await generateSceneActions(outline('practice'), CONTENT, call, {
      boardTeaching: true,
      boardV16: true,
    });
    await expect(prompts[0]!.system).toMatchFileSnapshot(`${FIXTURES}/set-practice.system.txt`);
  });
});
