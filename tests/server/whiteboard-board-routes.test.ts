// A teacher's own line is never drawn over other work, left out or replaced: the board is
// planned again where that sentence is written, or a person looks at it.
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { whiteboardBoardWidths, whiteboardProgramAt, type WhiteboardProgram } from '@openmaic/dsl';
import {
  boardRoutes,
  routeLooks,
  type BlockedMark,
} from '@/lib/server/teaching-package/whiteboard-episode/board-routes';
import {
  foldWhiteboardWriterBoard,
  writerBoardAt,
} from '@/lib/server/teaching-package/whiteboard-episode/board-replay';
import type { BoardPlanReport } from '@/lib/server/teaching-package/whiteboard-episode/board-view';
import { generateClassroomWhiteboardEpisode } from '@/lib/server/classroom-generation';
import { checkMeasuredEpisode } from '@/lib/server/teaching-package/whiteboard-episode/measured-layout';
import type { SceneOutline } from '@/lib/types/generation';
import {
  BOARD_PLAN_REASONS,
  isBoardPlanFailure,
} from '@/lib/server/teaching-package/whiteboard-episode/layout-engine';
import {
  compileReply,
  line,
  math,
  part,
  reply,
  spot,
} from '../fixtures/whiteboard-episode/linked-reply';

const fake = vi.hoisted(() => ({
  first: null as null | ((program: unknown) => unknown),
  all: null as null | ((programs: readonly unknown[]) => unknown),
}));
vi.mock('@/lib/server/teaching-package/whiteboard-episode/board-routes', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('@/lib/server/teaching-package/whiteboard-episode/board-routes')
    >();
  return {
    ...actual,
    boardRoutes: () =>
      fake.first
        ? {
            first: async (programs: readonly unknown[]) =>
              fake.all ? fake.all(programs) : fake.first!(programs.at(-1)),
            close: async () => undefined,
          }
        : actual.boardRoutes(),
  };
});

const arrow = (id: string, target: unknown, to: unknown, persistence = 'temporary') => ({
  op: 'mark',
  id,
  style: 'arrow',
  target,
  to,
  persistence,
});
const lesson = reply(
  [math('a', '2(x+1)=2x+2')],
  [
    math('b', '3x+2x+2', [part('a', { math: '2x+2' })], { place: spot('below', 'a') }),
    arrow('join', part('a', { math: '2x+2' }), part('b', { math: '2x+2' })),
  ],
  [math('c', '=5x+2', [part('b')], { place: spot('below', 'b'), role: 'result' })],
);
// The new line and the arrow to it are one sentence. The rest is said on its own.
lesson.program.steps[1]!.sentences = [
  {
    id: 's1',
    parts: lesson.program.steps[1]!.sentences.flatMap(({ parts }) => parts),
  },
];
const y = (program: WhiteboardProgram, id: string, width = 1600) =>
  whiteboardProgramAt(program, width)
    .steps.flatMap(({ ops }) => ops)
    .flatMap((op) => ('id' in op && op.id === id && 'y' in op ? [op.y] : []))[0]!;
const compile = async (value = lesson) => {
  const reports: BoardPlanReport[] = [];
  const program = await compileReply(value, { onBoardPlan: (report) => void reports.push(report) });
  return { program, reports };
};
const blockedAt = (program: WhiteboardProgram): BlockedMark => {
  const step = program.steps.findIndex(({ ops }) => ops.some((op) => op.op === 'mark'));
  return { id: 'join', at: [step, program.steps[step]!.ops.findIndex((op) => op.op === 'mark')] };
};

describe.runIf(existsSync(chromium.executablePath()))('a mark with no free way', () => {
  beforeEach(() => {
    fake.first = () => undefined;
  });
  afterEach(() => {
    fake.first = null;
  });

  it('gives more room to the line of its own sentence, and moves nothing earlier', async () => {
    const plain = (await compile()).program;
    let looks = 0;
    fake.first = (program) =>
      (program as WhiteboardProgram).boardView!.width === 1600 && looks++ < 2
        ? blockedAt(program as WhiteboardProgram)
        : undefined;
    const { program, reports } = await compile();
    expect(looks).toBe(3);
    expect(y(program, 'a')).toBe(y(plain, 'a'));
    expect(y(program, 'b')).toBeGreaterThan(y(plain, 'b') + 40);
    expect(y(program, 'c')).toBeGreaterThan(y(program, 'b'));
    // Another width that had its way keeps its own places, and each width reports once.
    expect(y(program, 'b', 760)).toBe(y(plain, 'b', 760));
    expect(reports.map(({ width, fallback }) => [width, fallback])).toEqual([
      [1600, undefined],
      [1100, undefined],
      [760, undefined],
    ]);
  });

  it('names the mark for a person when no room helps', async () => {
    fake.first = (program) => blockedAt(program as WhiteboardProgram);
    const failure = await compile().then(
      () => null,
      (error: unknown) => error as Error & { path: string },
    );
    expect(failure).toMatchObject({ message: BOARD_PLAN_REASONS.route });
    expect(failure!.path).toMatch(/^\/program\/steps\/1\/ops\/\d+$/);
    expect(isBoardPlanFailure(failure)).toBe(true);
  });

  it('ends only the width it fails on, from the sentence of that mark', async () => {
    fake.first = (program) =>
      (program as WhiteboardProgram).boardView!.width === 1100
        ? blockedAt(program as WhiteboardProgram)
        : undefined;
    const { program, reports } = await compile();
    expect(whiteboardBoardWidths(program)).toEqual([1600, 760]);
    const middle = program.boardLayouts!.find(({ width }) => width === 1100)!;
    expect(middle.steps[program.steps[0]!.id]).not.toContain(null);
    expect(middle.steps[program.steps[1]!.id]!.every((place) => place === null)).toBe(true);
    expect(reports.find(({ width }) => width === 1100)!.fallback ?? '').toBe('');
    expect(reports.map(({ fallback }) => fallback).filter(Boolean)).toEqual([
      expect.stringContaining(BOARD_PLAN_REASONS.route),
    ]);
  });

  it('moves the later line that runs into a mark, and never the marked work', async () => {
    const plain = (await compile()).program;
    let looks = 0;
    fake.first = (value) => {
      const program = value as WhiteboardProgram;
      if (program.boardView!.width !== 1600 || looks++) return undefined;
      const step = program.steps.findIndex(({ ops }) =>
        ops.some((op) => 'id' in op && op.id === 'c'),
      );
      const op = program.steps[step]!.ops.findIndex((item) => 'id' in item && item.id === 'c');
      return { id: 'join', at: [step, op] };
    };
    const { program } = await compile();
    expect([y(program, 'a'), y(program, 'b')]).toEqual([y(plain, 'a'), y(plain, 'b')]);
    expect(y(program, 'c')).toBeGreaterThan(y(plain, 'c') + 20);
  });

  it('gives the check the earlier board as it stands, with its marks', async () => {
    const board = new Map();
    foldWhiteboardWriterBoard(board, {
      episodeId: 'before',
      title: '',
      lang: 'ar',
      penGestures: true,
      guidedBoard: true,
      steps: [
        {
          id: 'only',
          title: '',
          say: '',
          sentences: [{ id: 's', text: 'هنا' }],
          ops: [
            { op: 'equation', id: 'p', latex: 'x=2', x: 100, y: 60, size: 40, anchor: 'start' },
            { op: 'equation', id: 'q', latex: 'x=5', x: 100, y: 160, size: 40, anchor: 'start' },
            {
              op: 'mark',
              id: 'held',
              style: 'brace',
              targets: [{ id: 'p' }, { id: 'q' }],
              persistence: 'persistent',
              cue: { sentenceId: 's', text: 'هنا' },
            },
            { op: 'transform', kind: 'geometric', target: 'q', dx: 30, dy: 0 },
          ],
        },
      ],
    } as unknown as WhiteboardProgram);
    let given: WhiteboardProgram | undefined;
    fake.all = (programs) => {
      given ??= programs[0] as WhiteboardProgram;
      return undefined;
    };
    const predecessorBoard = [...board.values()];
    await compileReply(reply([math('later', 'y=3')]), { predecessorBoard }).finally(() => {
      fake.all = null;
    });
    const ops = given!.steps.flatMap((step) => step.ops);
    expect(ops.map((op) => ('id' in op ? op.id : op.op))).toEqual(['p', 'q', 'transform', 'held']);
    expect(ops[2]).toMatchObject({ target: 'q', dx: 30, dy: 0 });
  });
});

describe('the rooms of an earlier episode', () => {
  beforeEach(() => {
    fake.first = () => undefined;
  });
  afterEach(() => {
    fake.first = null;
    fake.all = null;
  });

  it('reach the check on the width they belong to, for what each object says now', async () => {
    const wide = 'x+1=' + '2'.repeat(48);
    const prior = await compileReply(
      reply(
        [math('long', wide), math('short', 'y=1', null, { place: spot('below', 'long') })],
        [{ op: 'transform', kind: 'morph', target: 'short', latex: 'y=1' + wide, from: null }],
      ),
    );
    const boardAt = writerBoardAt([prior]);
    const given = new Map<number, WhiteboardProgram>();
    fake.all = (programs) => {
      const [before, now] = programs as WhiteboardProgram[];
      given.set(now!.boardView!.width, before!);
      return undefined;
    };
    await compileReply(reply([math('next', 'z=3', null, { place: spot('below', 'short') })]), {
      predecessorBoard: boardAt(1600),
      predecessorBoardAt: boardAt,
    });
    expect([...given.keys()]).toEqual([1600, 1100, 760]);
    // The main board has room for both. The narrow one moves them, each drawn once there.
    expect(given.get(1600)!.boardView).toBeUndefined();
    const { boardView } = given.get(760)!;
    const saved = whiteboardProgramAt(prior, 760).boardView!.windows!;
    expect(saved.map(({ id, version }) => [id, version])).toEqual([
      ['long', 1],
      ['short', 2],
    ]);
    expect(boardView).toMatchObject({
      width: 760,
      windows: saved.map((item) => ({ ...item, version: 1 })),
    });
  });
});

describe('the moments that are looked at', () => {
  const cue = (n: number) => ({ sentenceId: 's' + n, text: 'هنا' });
  const write = (id: string, n: number, more = {}) => ({
    op: 'write',
    id,
    text: id,
    x: 100,
    y: 100,
    cue: cue(n),
    ...more,
  });
  const brace = (n: number, persistence = 'persistent') => ({
    op: 'mark',
    id: 'both',
    style: 'brace',
    targets: [{ id: 'a' }, { id: 'b' }],
    persistence,
    cue: cue(n),
  });
  const program = (ops: unknown[], episodeId = 'e', more = {}) =>
    ({
      episodeId,
      title: '',
      lang: 'ar',
      ...more,
      steps: [
        {
          id: episodeId + '-step',
          title: '',
          say: '',
          sentences: Array.from({ length: 6 }, (_, i) => ({ id: 's' + i, text: 'هنا' })),
          ops,
        },
      ],
    }) as unknown as WhiteboardProgram;
  /** The operation of each look, and how far it was then. */
  const at = (...programs: WhiteboardProgram[]) =>
    routeLooks(programs).looks.map(({ place, timeMs }) => [place[1], timeMs % 1000]);
  const [a, b] = [write('a', 0), write('b', 0)];

  it('are none without such a line', () => {
    expect(at(program([a, b, write('c', 1)]))).toEqual([]);
  });

  it('are every change until the line is erased', () => {
    const erase = { op: 'erase', ids: ['both'], cue: cue(3) };
    const points = { op: 'refer', ids: ['a'], cue: cue(2) };
    expect(at(program([a, b, brace(1), points, write('c', 2), erase, write('d', 4)]))).toEqual([
      [2, 900],
      [4, 950],
    ]);
    // The ink it is attached to takes it along.
    const wipe = { op: 'erase', all: true, cue: cue(3) };
    expect(at(program([a, b, brace(1), wipe, write('d', 4)]))).toEqual([[2, 900]]);
  });

  it('are only its own moment for a line that does not stay', () => {
    expect(at(program([a, b, brace(1, 'temporary'), write('c', 2)]))).toEqual([[2, 900]]);
  });

  it('are on the way of a movement too, and one for all parts of a moving frame', () => {
    const frame = { op: 'rect', id: 'f', x: 0, y: 0, w: 9, h: 9, groupId: 'g', cue: cue(0) };
    const inside = [write('a', 0, { groupId: 'g' }), write('b', 0, { groupId: 'g' })];
    const move = ['f', 'a', 'b'].map((target) => ({
      op: 'transform',
      kind: 'geometric',
      target,
      dx: 40,
      cue: cue(2),
    }));
    expect(at(program([frame, ...inside, brace(1), ...move]))).toEqual([
      [3, 900],
      [4, 320],
      [4, 630],
      [4, 950],
    ]);
  });

  it('are on the way of other words, but not of more words at the end of a line', () => {
    const says = (id: string, latex: string) => ({ ...write(id, 0), op: 'equation', latex });
    const now = (target: string, latex: string, n: number) => ({
      op: 'transform',
      kind: 'representation',
      target,
      latex,
      cue: cue(n),
    });
    const lines = [says('a', 'x'), says('b', 'y'), says('c', 'z')];
    const all = [...lines, brace(1), now('c', 'z+1', 2), now('c', 'w', 3), now('a', 'x+1', 4)];
    expect(at(program(all))).toEqual([
      [3, 900],
      [4, 950],
      ...[5, 6].flatMap((op) => [320, 630, 950].map((ms) => [op, ms])),
    ]);
  });

  it('follow work that moves in its own room while it is pointed at', () => {
    const boardView = { windows: [{ id: 'a', version: 1, left: 0, width: 300 }] };
    const laser = { op: 'laser', target: 'a', part: { id: 'a' }, cue: cue(2) };
    expect(at(program([a, b, brace(1), laser], 'e', { boardView }))).toEqual([
      [2, 900],
      [3, 320],
      [3, 630],
      [3, 900],
    ]);
  });

  it('start with an earlier line that is still on the board', () => {
    const first = program([a, b, brace(1)], 'first');
    const next = program([write('c', 0), write('d', 1)], 'next');
    expect(at(first, next)).toEqual([
      [0, 950],
      [1, 950],
    ]);
    expect(routeLooks([first, next]).before).toEqual({
      episodeId: 'first',
      sentenceId: 's1',
      timeMs: 3000,
    });
    const wiped = program([a, b, brace(1), { op: 'erase', ids: ['both'], cue: cue(2) }], 'first');
    expect(at(wiped, next)).toEqual([]);
    expect(at(program([a, b, brace(1, 'temporary')], 'first'), next)).toEqual([]);
  });
});

describe.runIf(existsSync(chromium.executablePath()))('the drawn board', () => {
  const equation = (id: string, latex: string, x: number, top: number, sentenceId: string) => ({
    op: 'equation',
    id,
    latex,
    x,
    y: top,
    size: 40,
    anchor: 'start',
    cue: { sentenceId, text: 'هنا' },
  });
  const board = (ops: unknown[]) =>
    ({
      episodeId: 'drawn',
      title: '',
      lang: 'ar',
      penGestures: true,
      guidedBoard: true,
      boardLinks: { v: 1, links: [] },
      boardView: { v: 1, width: 1600, height: 900, tones: [], tops: [0] },
      steps: [
        {
          id: 'only',
          title: '',
          say: '',
          sentences: ['s1', 's2', 's3', 's4', 's5'].map((id) => ({ id, text: 'هنا' })),
          ops,
        },
      ],
    }) as unknown as WhiteboardProgram;
  const brace = {
    op: 'mark',
    id: 'both',
    style: 'brace',
    targets: [{ id: 'a' }, { id: 'b' }],
    persistence: 'persistent',
    cue: { sentenceId: 's2', text: 'هنا' },
  };
  const first = async (...episodes: unknown[][]) => {
    const routes = boardRoutes();
    try {
      return await routes.first(
        episodes.map((ops, i) => ({ ...board(ops), episodeId: 'drawn-' + i })),
      );
    } finally {
      await routes.close();
    }
  };
  const said = (op: object, sentenceId: string) => ({ ...op, cue: { sentenceId, text: 'هنا' } });
  const move = (target: string, sentenceId: string, dx: number, dy = 0) =>
    said({ op: 'transform', kind: 'geometric', target, dx, dy }, sentenceId);
  const parts = [equation('a', 'x=2', 400, 200, 's1'), equation('b', 'x=5', 400, 300, 's1')];
  // Other work on both sides and between the lines, closer than a brace can stand.
  const walls = [
    equation('left', '77', 352, 200, 's1'),
    equation('right', '77', 504, 300, 's1'),
    equation('between', '77', 428, 250, 's1'),
  ];

  it('is asked with real letters, for the moment a mark is drawn and for what follows', async () => {
    expect(await first([...parts, brace])).toBeUndefined();
    expect(await first([...parts, ...walls, brace])).toEqual({ id: 'both', at: [0, 5] });
    // With the lines apart, the room between them is a way of its own.
    expect(await first([...parts, ...walls.slice(0, 2), brace])).toBeUndefined();
    // The same work written after the brace is what runs into it, and is named.
    const later = walls.map((op) => ({ ...op, cue: { sentenceId: 's2', text: 'هنا' } }));
    const found = await first([...parts, brace, ...later]);
    expect(found!.id).toBe('both');
    expect(found!.at[1]).toBeGreaterThan(2);
  }, 60_000);

  it('finds a line that later work crosses only for a while', async () => {
    const arrive = walls.map((op) => said(op, 's3'));
    const leave = walls.map(({ id }) => move(id, 's4', 350));
    // The first wall that takes the last way is named, though all of them are gone at the end.
    expect(await first([...parts, brace, ...arrive, ...leave])).toEqual({ id: 'both', at: [0, 4] });
    // The same work at a distance from the start is no obstacle.
    const away = arrive.map((op) => ({ ...op, x: op.x + 350 }));
    expect(await first([...parts, brace, ...away, ...leave])).toBeUndefined();
    // Ordinary words are ink from their own moment on, also when they come last.
    const words = {
      op: 'write',
      id: 'words',
      text: 'كلمات كثيرة فوق القوس',
      x: 420,
      y: 250,
      size: 40,
      anchor: 'middle',
    };
    expect(await first([...parts, brace, said(words, 's3')])).toEqual({ id: 'both', at: [0, 3] });
  }, 60_000);

  it('sees a movement as the player shows it: at once, from its start to its end', async () => {
    const wall = (x: number) => walls.map((op) => said({ ...op, x: op.x + x }, 's1'));
    const across = walls.map(({ id }) => move(id, 's3', 700));
    // The work is never drawn on its way, so nobody sees it cross the line.
    expect(await first([...parts, ...wall(-350), brace, ...across])).toBeUndefined();
    const into = walls.map(({ id }) => move(id, 's3', 350));
    expect(await first([...parts, ...wall(-350), brace, ...into])).toEqual({
      id: 'both',
      at: [0, 7],
    });
  }, 60_000);

  it('follows a line that moves with its frame', async () => {
    const frame = {
      op: 'rect',
      id: 'box',
      x: 340,
      y: 160,
      w: 320,
      h: 240,
      groupId: 'g',
      cue: { sentenceId: 's1', text: 'هنا' },
    };
    const inside = parts.map((op) => ({ ...op, groupId: 'g' }));
    const moves = (dx: number) => ['box', 'a', 'b'].map((id) => move(id, 's3', dx));
    expect(await first([frame, ...inside, brace, ...moves(400)])).toBeUndefined();
    // The walls stand where the frame comes to.
    const ahead = walls.map((op) => said({ ...op, x: op.x + 400 }, 's1'));
    expect(await first([frame, ...inside, ...ahead, brace, ...moves(400)])).toEqual({
      id: 'both',
      at: [0, 7],
    });
  }, 60_000);

  it('keeps looking at a line of an earlier episode, and at no line that is gone', async () => {
    const start = [...parts, brace];
    const next = walls.map((op) => said(op, 's1'));
    expect(await first(start, next)).toEqual({ id: 'both', at: [0, 1] });
    expect(await first(start, [equation('far', 'y=1', 900, 700, 's1')])).toBeUndefined();
    const wipe = said({ op: 'erase', ids: ['both'] }, 's3');
    expect(await first([...start, wipe], next)).toBeUndefined();
    const later = walls.map((op) => said(op, 's4'));
    expect(await first([...start, wipe, ...later])).toBeUndefined();
    const short = { ...brace, persistence: 'temporary' };
    expect(await first([...parts, short, ...later])).toBeUndefined();
    // A line that was blocked before this episode is no fault of this episode.
    expect(await first([...start, ...later], [equation('far', 'y=1', 900, 700, 's1')])).toBe(
      undefined,
    );
  }, 90_000);

  it('moves a later line away from a mark that stays, for one paid reply', async () => {
    const below = (id: string, latex: string, above: string) =>
      math(id, latex, null, { place: spot('below', above) });
    const lines = [
      math('h', '7x+3y+12=2(x+1)+3+9y'),
      below('a', '7x+3y+12=2(x+1)+3+9y', 'h'),
      arrow('join', part('a', { math: '12' }), part('a', { math: '9y' }), 'persistent'),
      below('c', '7x+3y+12=2x+2+3+9y', 'a'),
    ];
    const written = {
      ...reply(...lines.map((op) => [op])),
      checks: [],
      scientificIssueReports: null,
    };
    const outline = {
      id: 'e',
      type: 'whiteboard-episode',
      order: 1,
      title: 'عنوان',
      description: 'جمع الحدود',
      teachingRole: 'explanation',
      sourceContentUnitIds: ['a'],
      keyPoints: ['جمع الحدود'],
      cameraNeeds: ['المعادلة'],
      boardNeeds: ['المعادلة'],
      narrationBeats: ['نجمع الحدود'],
    } as SceneOutline;
    let calls = 0;
    const lesson = async () => {
      const { content } = await generateClassroomWhiteboardEpisode(
        outline,
        async () => {
          calls++;
          return JSON.stringify(written);
        },
        {
          episodeId: outline.id,
          language: 'ar-SA',
          registerPolicy: null,
          sacredText: { mode: 'short', quotes: [] },
          digitStyle: 'western',
          subjectCode: 'PHYSICS',
          questions: { required: false, items: [], subject: 'PHYSICS' },
          scientificIssueReporting: true,
          whiteboardBoardCapability: 'board-links-1',
          flowContext: {
            teachingModelKey: 'g5',
            teachingModelVersion: 'g5.v16',
            stageKey: 'outcome_visual_explanations',
            flowIndex: 1,
            instructions: '',
          },
        },
      );
      return content;
    };
    const content = await lesson();
    expect(calls).toBe(1);
    expect(whiteboardBoardWidths(content.program)).toEqual([1600, 1100, 760]);
    const checked = await checkMeasuredEpisode(content, []);
    expect(checked.findings.filter(({ severity }) => severity === 'error')).toEqual([]);
    // Without a look at later work the same line would stand closer, on the arrow.
    fake.first = () => undefined;
    const close = await lesson().finally(() => {
      fake.first = null;
    });
    for (const width of [1600, 1100, 760]) {
      expect(y(content.program, 'a', width)).toBe(y(close.program, 'a', width));
      expect(y(content.program, 'c', width)).toBeGreaterThan(y(close.program, 'c', width) + 20);
    }
    const crossed = await checkMeasuredEpisode(close, []);
    expect(crossed.findings).toContainEqual(
      expect.objectContaining({ severity: 'error', objectIds: ['join'] }),
    );
  }, 110_000);

  it('accepts a planned lesson on every width', async () => {
    const { program, reports } = await compile();
    expect(reports.map(({ fallback }) => fallback)).toEqual([undefined, undefined, undefined]);
    expect(whiteboardBoardWidths(program)).toEqual([1600, 1100, 760]);
    const crowded = await compile(
      reply(
        [line('head', 'نجمع الحدود المتشابهة في كل سطر')],
        [math('one', '7x+3y+12'), math('two', '5x-3y+4', null, { place: spot('below', 'one') })],
        [
          {
            op: 'mark',
            id: 'pair',
            style: 'brace',
            targets: [part('one', { math: '3y' }), part('two', { math: '3y' })],
            persistence: 'temporary',
          },
          arrow('down', part('one', { math: '7x' }), part('two', { math: '5x' })),
        ],
      ),
    );
    expect(crowded.reports.map(({ fallback }) => fallback)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  }, 90_000);
});
