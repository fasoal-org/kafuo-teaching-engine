/**
 * The separation of playback from the standalone state and the approval warning
 * (whiteboard plan §4.11 E, first row): no module of the player reads either. The player
 * cannot behave differently on a `complete`, a `dependent` or an `unknown` slide, because
 * no code under these directories names the state, the pre-flight or the warning.
 *
 * A static test: it reads the source files.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, it } from 'vitest';

/** The player: what runs while a lesson plays. */
const PLAYER = ['lib/playback', 'lib/action', 'components/whiteboard'];
/** What generation and the approval gate write and read, and the player must not. */
const FORBIDDEN = ['boardStandalone', 'LECTURE_BOARD_RENDER_DEFECT'];

function sources(root: string): string[] {
  const found: string[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.(ts|tsx)$/.test(entry.name)) found.push(path);
    }
  };
  walk(join(process.cwd(), root));
  return found;
}

const naming = (files: readonly string[], word: string): string[] =>
  files
    .filter((file) => readFileSync(file, 'utf8').includes(word))
    .map((file) => relative(process.cwd(), file))
    .sort();

describe('the player does not read the standalone state or the approval warning', () => {
  const player = PLAYER.flatMap(sources);

  it('the search covers the player’s modules', () => {
    const names = player.map((file) => relative(process.cwd(), file));
    expect(names).toContain('lib/playback/engine.ts');
    expect(names).toContain('lib/playback/attempt-hold.ts');
    expect(names).toContain('lib/playback/use-attempt-release.ts');
    expect(names).toContain('lib/action/engine.ts');
    expect(names).toContain('lib/action/lecture-board.ts');
    expect(names).toContain('components/whiteboard/index.tsx');
    expect(names).toContain('components/whiteboard/whiteboard-canvas.tsx');
  });

  it.each(FORBIDDEN)('no module of the player names %s', (word) => {
    expect(naming(player, word)).toEqual([]);
  });

  it('the search can find them: generation and the approval gate do name them', () => {
    const server = sources('lib/server/teaching-package');
    expect(naming(server, 'boardStandalone')).toContain(
      'lib/server/teaching-package/lecture-board-standalone.ts',
    );
    expect(naming(server, 'LECTURE_BOARD_RENDER_DEFECT')).toEqual([
      'lib/server/teaching-package/gate-warning-sources.ts',
    ]);
  });
});
