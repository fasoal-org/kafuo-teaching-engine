/**
 * Source pin for two slide-content rules (owner, 29 Nov 2026), restored after
 * an unapproved rewrite removed them for every lesson:
 * - the scope rule: a slide never adds parts of its source that its title and
 *   key points do not cover (lesson item 208 showed one definition twice);
 * - the image rule: each image sits beside the content its planner note says
 *   it teaches.
 * Also pins that learning objectives never reach a slide or narration prompt:
 * slides follow the book parts, objectives are metadata only (owner, 25 Nov 2026).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const PKG_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts: string[]) => readFileSync(join(PKG_ROOT, ...parts), 'utf-8');

describe('slide-content scope and image rules', () => {
  it('keeps the slide-scope rule in the source block', () => {
    expect(read('templates', 'slide-content', 'user.md')).toContain(
      "do not paste it as one block, and do not add parts of it that this slide's title and key points do not cover.",
    );
  });

  it('keeps the image-placement rule for planner image notes', () => {
    expect(read('src', 'scene-generator.ts')).toContain(
      'place each image beside the content its note says it teaches',
    );
  });

  it('sends no learning objectives to the slide or narration templates', () => {
    for (const template of ['slide-content', 'slide-actions']) {
      const user = read('templates', template, 'user.md');
      expect(user).not.toContain('hasSceneObjectives');
      expect(user).not.toContain('Learning objectives for this scene');
    }
  });
});
