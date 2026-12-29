/**
 * Whether the teacher's own lines can be drawn. An arrow, a brace or a distribution is
 * authored work: it is never left out or replaced. So before a board is accepted, the same
 * runtime that draws it for a student draws it here, and says which line touches other ink. It
 * looks after every operation for as long as such a line stays, also one from an earlier episode.
 */
import type { Browser } from 'playwright-core';
import type { WhiteboardOp, WhiteboardProgram } from '@openmaic/dsl';
import { createFrameMoveTracker } from './frame-moves';
import { BoardMeasurementError, browserFault } from './measured-layout';
import { markIds } from './pen-members';

/** A line that touches other work, and the operation after which it first does. */
export interface BlockedMark {
  readonly id: string;
  readonly at: readonly [step: number, op: number];
}

const ROUTED = new Set(['arrow', 'brace', 'distribution']);
const routed = (op: WhiteboardOp) => op.op === 'mark' && ROUTED.has(op.style);
/** They point at ink or name it, and leave all of it as it was. */
const POINTS = new Set(['refer', 'spotlight', 'laser']);
/** One operation each second. Every operation is finished shortly before the next one. */
const DRAWN_MS = 950;
/** A line is whole a little before its window ends, and a temporary one is gone at that end. */
const LINE_MS = 900;
/** On the way of a change, for what does not stand still until it is over. */
const HALFWAY_MS = [320, 630];
const LIMIT_MS = 30_000;

/** The authored form may still carry empty optional fields. The board has none. */
const plain = <T>(value: T): T =>
  JSON.parse(JSON.stringify(value, (_key, item) => (item === null ? undefined : item)));

/** An operation, with the parts of a frame that move in the same instant. */
interface Moment {
  readonly place: BlockedMark['at'];
  readonly sentenceId: string;
  readonly ops: readonly WhiteboardOp[];
  /** Where these operations stand in their step. */
  readonly indices: readonly number[];
}

/** One program on its own clock, with a moment for each thing that happens on it. */
function clocked(program: WhiteboardProgram) {
  const moments: Moment[] = [];
  const frameMoves = createFrameMoveTracker();
  const steps = program.steps.map((step, i) => {
    const followers = frameMoves(step);
    const following = new Set([...followers.values()].flat());
    // An operation without a cue comes with the one before it.
    let sentenceId = step.sentences[0]?.id ?? step.id;
    step.ops.forEach((op, k) => {
      if (following.has(k)) return;
      sentenceId = op.cue?.sentenceId ?? sentenceId;
      const indices = [k, ...(followers.get(k) ?? [])];
      moments.push({ place: [i, k], sentenceId, indices, ops: indices.map((at) => step.ops[at]!) });
    });
    return step.sentences.length ? step : { ...step, sentences: [{ id: step.id, text: '' }] };
  });
  const { boardLayouts: _layouts, ...rest } = program;
  return {
    moments,
    episode: {
      episodeId: program.episodeId,
      program: plain({ ...rest, steps }),
      timeline: {
        entries: moments.flatMap(({ place: [i], sentenceId, indices }, n) =>
          indices.map((opIndex) => ({
            kind: 'op',
            stepId: program.steps[i]!.id,
            opIndex,
            sentenceId,
            startMs: n * 1000,
            endMs: n * 1000 + DRAWN_MS,
          })),
        ),
      },
    },
  };
}

interface Look {
  readonly episodeId: string;
  readonly sentenceId: string;
  readonly timeMs: number;
}

/**
 * Every moment of the last program at which one of the teacher's lines could touch other work:
 * after each change while such a line is on the board, and on the way of a movement. `before` is
 * the board the program starts on, when an earlier line is still there.
 */
export function routeLooks(programs: readonly WhiteboardProgram[]) {
  const all = programs.map(clocked);
  /** The lines that stay until they are erased, with the ink that each is attached to. */
  const live = new Map<string, readonly string[]>();
  const change = (op: WhiteboardOp) => {
    if (op.op === 'erase') {
      if ('all' in op) live.clear();
      else if ('ids' in op)
        for (const [id, targets] of live)
          if (op.ids.some((gone) => gone === id || targets.includes(gone))) live.delete(id);
      // What a region takes away is not known here. The line is looked at as if it stayed.
    } else if (op.op === 'mark' && routed(op) && op.persistence === 'persistent')
      live.set(op.id, markIds(op));
  };
  /** What each equation says now: more written at its end moves and replaces nothing. */
  const written = new Map<string, string>();
  const shifts = (op: WhiteboardOp) => {
    if (op.op !== 'transform') {
      if (op.op === 'equation') written.set(op.id, op.latex);
      return false;
    }
    if (op.latex === undefined) return true;
    const before = written.get(op.target);
    written.set(op.target, op.latex);
    const attached = [...live.values()].some((targets) => targets.includes(op.target));
    return attached || before === undefined || !op.latex.startsWith(before);
  };
  for (const { moments } of all.slice(0, -1))
    for (const { ops } of moments)
      for (const op of ops) {
        shifts(op);
        change(op);
      }
  const earlier = live.size
    ? all.slice(0, -1).findLast(({ moments }) => moments.length)
    : undefined;
  const before: Look | undefined = earlier && {
    episodeId: earlier.episode.episodeId,
    sentenceId: earlier.moments.at(-1)!.sentenceId,
    timeMs: earlier.moments.length * 1000,
  };
  // Work that moves inside its own room follows the writing and the pointing too.
  const rooms = programs.some(
    ({ boardView }) =>
      boardView?.windows?.length || boardView?.tables?.some(({ room }) => room !== undefined),
  );
  const { moments, episode } = all.at(-1)!;
  const looks: (Look & { readonly place: BlockedMark['at'] })[] = [];
  moments.forEach(({ ops, place, sentenceId }, n) => {
    const stood = live.size > 0;
    const moves = ops.map(shifts).some(Boolean);
    ops.forEach(change);
    if (!live.size && !ops.some(routed)) return;
    if (!rooms && ops.every(({ op }) => POINTS.has(op))) return;
    const look = (ms: number) =>
      looks.push({ episodeId: episode.episodeId, sentenceId, timeMs: n * 1000 + ms, place });
    if (stood && (rooms || moves)) HALFWAY_MS.forEach(look);
    look(ops.some(({ op }) => op === 'mark' || op === 'laser') ? LINE_MS : DRAWN_MS);
  });
  return { episodes: all.map(({ episode }) => episode), before, looks };
}

interface BoardRuntime {
  loadEpisodes(episodes: unknown[]): Promise<void>;
  setPaused(paused: boolean): void;
  setRasterResolver(resolve: (ref: string) => unknown): void;
  seekTo(episodeId: string, sentenceId: string, timeMs: number): Promise<unknown>;
  blockedMarks(): string[];
}

/** One browser for the widths of one board. It opens only for a board that has such a line. */
export function boardRoutes() {
  let browser: Browser | undefined;
  const page = async (profile: 'linked-board' | 'linked-board-2') => {
    const [{ chromium }, { getRuntimeDocument }] = await Promise.all([
      import('playwright-core'),
      import('@/packages/@openmaic/whiteboard-runtime/scripts/build-document.mjs'),
    ]);
    browser ??= await chromium.launch({
      headless: true,
      timeout: 10_000,
      executablePath: process.env.WHITEBOARD_CHROMIUM_PATH || undefined,
    });
    const opened = await browser.newPage({ offline: true, viewport: { width: 1600, height: 900 } });
    opened.setDefaultTimeout(10_000);
    await opened.setContent(getRuntimeDocument(profile, true, false, true).html);
    return opened;
  };
  return {
    /** The first blocked line of the last program, over the earlier ones on the same board. */
    async first(programs: readonly WhiteboardProgram[]): Promise<BlockedMark | undefined> {
      const { episodes, before, looks } = routeLooks(programs);
      if (!looks.length) return undefined;
      let limit: ReturnType<typeof setTimeout> | undefined;
      try {
        const opened = await page(
          programs.some(({ boardRevision }) => boardRevision === 2)
            ? 'linked-board-2'
            : 'linked-board',
        );
        // The page's own timeout does not bound a script that runs in it.
        limit = setTimeout(() => void opened.close(), LIMIT_MS);
        const found = await opened.evaluate(
          async ({ episodes, before, looks }) => {
            const runtime = (window as never as { __wb: BoardRuntime }).__wb;
            // Only the place of a source image matters here.
            const bytes = Uint8Array.from(
              atob(
                'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
              ),
              (char) => char.charCodeAt(0),
            );
            runtime.setRasterResolver(() => ({ mime: 'image/png', sha256: '', bytes }));
            await runtime.loadEpisodes(episodes);
            runtime.setPaused(true);
            const blocked = async ({ episodeId, sentenceId, timeMs }: (typeof looks)[number]) => {
              await runtime.seekTo(episodeId, sentenceId, timeMs);
              return runtime.blockedMarks();
            };
            // A line that was blocked before this program is no fault of its work.
            const known = new Set(before ? await blocked(before) : []);
            for (const [n, look] of looks.entries()) {
              const id = (await blocked(look)).find((mark) => !known.has(mark));
              if (id !== undefined) return { id, n };
            }
            return null;
          },
          {
            episodes,
            before,
            looks: looks.map(({ place: _place, ...look }) => look),
          },
        );
        await opened.close();
        return found ? { id: found.id, at: looks[found.n]!.place } : undefined;
      } catch (error) {
        throw new BoardMeasurementError(
          browserFault(error, browser ? 'routes' : 'launch'),
          'routes',
          1,
        );
      } finally {
        clearTimeout(limit);
      }
    },
    close: () => browser?.close(),
  };
}
