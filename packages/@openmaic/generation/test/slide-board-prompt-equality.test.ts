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

  it('(d) boardV16 set, role explanation: the board prompt plus the v16 snippet before Design Requirements (GTP DG4-L5)', async () => {
    const board = capture();
    const v16 = capture();
    await generateSceneActions(outline('explanation'), CONTENT, board.call, {
      boardTeaching: true,
    });
    await generateSceneActions(outline('explanation'), CONTENT, v16.call, {
      boardTeaching: true,
      boardV16: true,
    });
    const system = v16.prompts[0]!.system;
    await expect(system).toMatchFileSnapshot(`${FIXTURES}/v16-explanation.system.txt`);
    const snippet = readFileSync(
      fileURLToPath(new URL('../snippets/slide-whiteboard-v16.md', import.meta.url)),
      'utf8',
    ).trim();
    const [before, after] = board.prompts[0]!.system.split('## Design Requirements');
    expect(system).toBe(`${before}${snippet}\n\n---\n\n## Design Requirements${after}`);
    expect(system).not.toContain('{{');
    expect(v16.prompts[0]!.user).toBe(board.prompts[0]!.user);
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
