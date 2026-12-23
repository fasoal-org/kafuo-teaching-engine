// The required, nullable `from` of the linked board: what the wire accepts, what the server
// resolves and stores, what it refuses with a precise path, and how independent exercises merge.
import { createOpenAI } from '@ai-sdk/openai';
import { generateText } from 'ai';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { WhiteboardWriterError } from '@openmaic/generation';
import type { SceneOutline } from '@/lib/types/generation';
import { generateClassroomWhiteboardEpisode } from '@/lib/server/classroom-generation';
import { isLinkRejection } from '@/lib/server/teaching-package/whiteboard-episode/board-links';
import { visibleBoardLinks } from '@/lib/server/teaching-package/whiteboard-episode/visible-links';
import { reviewBoardTeaching } from '@/lib/server/teaching-package/whiteboard-episode/board-review';
import { compileGuidedBoardAuthoring } from '@/lib/server/teaching-package/whiteboard-episode/guided-board-authoring';
import {
  BOARD_PLAN_REASONS,
  PLACEMENT_REASONS,
} from '@/lib/server/teaching-package/whiteboard-episode/layout-engine';
import { sceneRecovery } from '@/lib/server/teaching-package/whiteboard-episode/recovery';
import {
  boardContract,
  boardSchema,
  type BoardFormat,
} from '@/lib/server/teaching-package/whiteboard-episode/writer-output';
import approvedSchema from '../fixtures/whiteboard-writer/board-links-b-plus-mark.schema.json';
import {
  compileReply,
  line,
  math,
  more,
  part,
  reply,
  underline,
} from '../fixtures/whiteboard-episode/linked-reply';

vi.mock(
  '@/lib/server/teaching-package/whiteboard-episode/measured-layout',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('@/lib/server/teaching-package/whiteboard-episode/measured-layout')
    >()),
    measureBoardInk: async (entries: { op: unknown }[]) =>
      (await import('../fixtures/whiteboard-episode/linked-reply')).plainMetrics(entries),
  }),
);

type Row = Record<string, unknown>;
const LINKED: BoardFormat = 'episode_placed_blocks_figures_marks_guided_linked';
const GUIDED: BoardFormat = 'episode_placed_blocks_figures_marks_guided';
const accepts = (format: BoardFormat, ...ops: unknown[]) =>
  boardSchema(format).safeParse(reply(ops)).success;

const compile = (...ops: unknown[]) => compileReply(reply(ops));
const refusal = (...ops: unknown[]) =>
  compile(...ops).then(
    () => null,
    (error: Error & { path?: string }) => ({
      path: error.path,
      message: error.message,
      link: isLinkRejection(error),
    }),
  );

const given = math('given', 'f(x)=x^2+8x-24');

/** The body of the one HTTP request the provider would send. It never leaves the process. */
async function providerRequest(format: BoardFormat) {
  const bodies: { text: { format: Row } }[] = [];
  const openai = createOpenAI({
    apiKey: 'fixture-only',
    fetch: async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      throw new Error('not sent');
    },
  });
  await expect(
    generateText({
      model: openai('gpt-5.6-terra'),
      output: boardContract(format).output,
      prompt: 'fixture',
      maxRetries: 0,
    }),
  ).rejects.toThrow('not sent');
  expect(bodies).toHaveLength(1);
  return bodies[0]!.text.format;
}

/** The order the fields are written in, which `toEqual` does not compare. */
const fieldOrder = (node: unknown): string[][] =>
  !node || typeof node !== 'object'
    ? []
    : Object.entries(node).flatMap(([key, value]) => [
        ...(key === 'properties' || key === '$defs' ? [Object.keys(value as object)] : []),
        ...fieldOrder(value),
      ]);

describe('the approved schema', () => {
  // The fixture is the complete schema of the approved capture. Nothing is expanded, renamed
  // or left out on either side: definitions, references, descriptions and limits all count.
  it('is sent complete, definition for definition', async () => {
    const sent = await providerRequest(
      'episode_placed_blocks_figures_marks_guided_linked_checks_reports',
    );
    expect(sent).toEqual({
      type: 'json_schema',
      strict: true,
      name: 'kafuo_whiteboard_guided_checks_reports',
      description: expect.any(String),
      schema: approvedSchema,
    });
    expect(Object.keys((sent.schema as { $defs: Row }).$defs)).toHaveLength(94);
    expect(fieldOrder(sent.schema)).toEqual(fieldOrder(approvedSchema));
  });
});

describe('the wire contract', () => {
  it.each([
    ['equation', math('b', 'x=1')],
    ['write', line('b', 'سطر')],
    ['extend', more('given', '+1', null)],
  ])('needs `from` on %s, as null or a list of exact parts', (_, op) => {
    const { from: _from, ...without } = op as Row;
    expect(accepts(LINKED, given, op)).toBe(true);
    expect(accepts(LINKED, given, { ...op, from: [part('given')] })).toBe(true);
    for (const wrong of [[], [null], 'given', {}, [{ id: 'given' }], [part('given', { x: 1 })]])
      expect(accepts(LINKED, given, { ...op, from: wrong })).toBe(false);
    expect(accepts(LINKED, given, without)).toBe(false);
    // The older format keeps its own contract: no such field, and nothing asks for it.
    const { from: _given, ...olderGiven } = given;
    expect(accepts(GUIDED, olderGiven, without)).toBe(true);
    expect(accepts(GUIDED, olderGiven, op)).toBe(false);
  });

  it('has the field on content only, never on a gesture or a move', async () => {
    const gesture = underline('m', part('given'));
    expect(accepts(LINKED, given, gesture)).toBe(true);
    expect(accepts(LINKED, given, { ...gesture, from: null })).toBe(false);
    const brace = {
      op: 'mark',
      id: 'm',
      style: 'brace',
      targets: [part('given', { math: 'x^2' }), part('given', { math: '8x' })],
      persistence: 'temporary',
    };
    expect(accepts(LINKED, given, brace)).toBe(true);
    expect(accepts(LINKED, given, { ...brace, targets: brace.targets.slice(1) })).toBe(false);
    const { from: _from, ...olderGiven } = given;
    expect(accepts(GUIDED, olderGiven, brace)).toBe(false);

    const format = await boardContract(LINKED).output.responseFormat;
    if (format?.type !== 'json' || !format.schema) throw new Error('Missing schema');
    const kinds: Record<string, boolean[]> = {};
    const { $defs = {} } = format.schema as { $defs?: Record<string, Row> };
    const visit = (node: unknown): void => {
      if (!node || typeof node !== 'object') return;
      const { properties, required } = node as { properties?: Row; required?: string[] };
      if (properties) {
        expect(required).toEqual(Object.keys(properties));
        const named = properties.op as { $ref?: string } | undefined;
        const op = (named?.$ref ? $defs[named.$ref.split('/').at(-1)!] : named) as
          | { const?: string; enum?: string[] }
          | undefined;
        for (const name of op ? [op.const, ...(op.enum ?? [])] : [])
          if (name) (kinds[name] ??= []).push('from' in properties);
      }
      Object.values(node).forEach(visit);
    };
    visit(format.schema);
    for (const name of ['write', 'equation', 'extend', 'cell'])
      expect([name, kinds[name]!.every(Boolean)]).toEqual([name, true]);
    // Replacing text is new content. Moving an object is not.
    expect(new Set(kinds.transform)).toEqual(new Set([true, false]));
    for (const name of ['mark', 'laser', 'refer', 'erase'])
      expect([name, kinds[name]!.some(Boolean)]).toEqual([name, false]);
  });
});

describe('the stored links', () => {
  it('keeps the two equal terms apart, each with its own sources and its own range', async () => {
    const program = await compile(
      given,
      math('p2', '(5c)(4)=20c', [part('given')]),
      math('p3', '(4)(5c)=20c', [part('given')]),
      math('p5', '8(5c)=40c', [part('given', { math: '8x' })]),
      math('sum', '=25c^2', null),
      more('sum', '+40c', [part('p2', { math: '20c' }), part('p3', { math: '20c' })]),
      more('sum', '+16', null),
      more('sum', '+40c', [part('p5', { math: '40c' })]),
      math('result', '=25c^2', null),
      more('result', '+80c', [
        part('sum', { math: '40c', occurrence: 1 }),
        part('sum', { math: '40c', occurrence: 2 }),
      ]),
    );
    const links = program.boardLinks!.links;
    const of = (id: string) => links.filter((link) => link.id === id);
    expect(of('sum')).toEqual([
      {
        id: 'sum',
        version: 2,
        span: { start: 6, end: 10 },
        sources: [
          { target: { id: 'p2', math: '20c', occurrence: 1 }, versions: [1] },
          { target: { id: 'p3', math: '20c', occurrence: 1 }, versions: [1] },
        ],
      },
      {
        id: 'sum',
        version: 4,
        span: { start: 13, end: 17 },
        sources: [{ target: { id: 'p5', math: '40c', occurrence: 1 }, versions: [1] }],
      },
    ]);
    expect(of('result')).toMatchObject([
      {
        version: 2,
        sources: [
          { target: { id: 'sum', math: '40c', occurrence: 1 }, versions: [4] },
          { target: { id: 'sum', math: '40c', occurrence: 2 }, versions: [4] },
        ],
      },
    ]);
    // Null is a normal answer: no link, and no claim about it either.
    expect(links.some(({ id }) => id === 'given')).toBe(false);
    expect(JSON.stringify(program.steps)).not.toMatch(/"from"|fromSpan/);
    // The appended part is the only new ink: the line stays where it stood.
    const written = program.steps[0]!.ops.filter(
      (op) => op.op === 'transform' && op.target === 'sum',
    );
    expect(written.map((op) => 'latex' in op && op.latex)).toEqual([
      '=25c^2+40c',
      '=25c^2+40c+16',
      '=25c^2+40c+16+40c',
    ]);
    expect(written.every((op) => !('x' in op) && !('dy' in op))).toBe(true);
  });

  it('lets new content come from an earlier version of the same object', async () => {
    const program = await compile(
      math('a', 'x+3', null),
      more('a', '=5', [part('a', { math: 'x+3' })]),
    );
    expect(program.boardLinks!.links).toEqual([
      {
        id: 'a',
        version: 2,
        span: { start: 3, end: 5 },
        sources: [{ target: { id: 'a', math: 'x+3', occurrence: 1 }, versions: [1] }],
      },
    ]);
  });

  it('drops a whole link from a partial delivery when one of its sources is not in it', async () => {
    const program = await compile(
      line('one', 'حرارة'),
      line('two', 'هواء', [part('one')]),
      line('three', 'ريح', [part('one'), part('two')]),
    );
    const [step] = program.steps;
    const without = (id: string) => [
      { ops: step!.ops.filter((op) => !('id' in op) || op.id !== id) },
    ];
    expect(visibleBoardLinks(program, [step!])!.links).toHaveLength(2);
    expect(visibleBoardLinks(program, without('three'))!.links.map(({ id }) => id)).toEqual([
      'two',
    ]);
    expect(visibleBoardLinks(program, without('one'))!.links).toEqual([]);
  });
});

describe('refused links', () => {
  const at = '/program/steps/0/ops/';
  it.each([
    ['the key is missing', [given, { ...math('b', 'x'), from: undefined }], '1/from'],
    ['the list is empty', [given, math('b', 'x', [])], '1/from'],
    ['a source is null', [given, math('b', 'x', [null])], '1/from/0'],
    ['the source is not on the board', [given, math('b', 'x', [part('later')])], '1/from/0'],
    ['the source comes later', [math('b', 'x', [part('after')]), math('after', 'y')], '0/from/0'],
    ['the content names itself before it exists', [math('b', 'x', [part('b')])], '0/from/0'],
    [
      'the source was erased',
      [given, { op: 'erase', ids: ['given'] }, math('b', 'x', [part('given')])],
      '2/from/0',
    ],
    [
      'the part stands twice and no occurrence is said',
      [math('sum', '40c+16+40c'), math('b', '80c', [part('sum', { math: '40c' })])],
      '1/from/0',
    ],
    [
      'the occurrence does not exist',
      [math('sum', '40c+40c'), math('b', '80c', [part('sum', { math: '40c', occurrence: 3 })])],
      '1/from/0',
    ],
    [
      'the second of two sources is wrong',
      [given, math('b', 'x', [part('given'), part('given', { math: '9y' })])],
      '1/from/1',
    ],
  ])('when %s, with the path of the operation', async (_, ops, path) => {
    const found = await refusal(...ops);
    expect(found).toMatchObject({ path: at + path, link: true });
  });

  it('never reads links, places or views from a reply', () => {
    for (const key of ['boardLinks', 'boardView', 'boardLayouts']) {
      const forged = reply([given]);
      Object.assign(forged.program, { [key]: { v: 1, links: [] } });
      expect(boardSchema(LINKED).safeParse(forged).success).toBe(false);
      expect(() =>
        compileGuidedBoardAuthoring(JSON.stringify(forged), [], undefined, true),
      ).toThrow(/trusted placement/);
    }
  });
});

describe('the teaching review, apart from validation', () => {
  it('shows a relationship the reviewer knows and the reply left out', async () => {
    const program = await compile(
      math('p2', 'a=20c'),
      math('p3', 'b=20c'),
      // Valid on its own: null says nothing about being complete.
      math('sum', '=40c', null),
    );
    const known = [{ id: 'sum', part: '40c', sources: ['p2', 'p3'] }];
    expect(reviewBoardTeaching(program, known)).toEqual([
      {
        kind: 'missing-link',
        certainty: 'certain',
        stepId: 'step',
        sentenceId: 's2',
        ids: ['sum', 'p2', 'p3'],
      },
    ]);
    // Without that knowledge it says nothing, and never guesses from equal text.
    expect(reviewBoardTeaching(program)).toEqual([]);
  });

  it('takes an origin only from the exact part it was written for', async () => {
    const lesson = (first: unknown, added: unknown) =>
      compile(math('a', 'a=80c'), math('sum', '=25', first), more('sum', '+80c', added));
    const known = [{ id: 'sum', part: '80c', sources: ['a'] }];
    const elsewhere = await lesson([part('a')], null);
    expect(reviewBoardTeaching(elsewhere, known)).toMatchObject([{ kind: 'missing-link' }]);
    expect(reviewBoardTeaching(await lesson(null, [part('a')]), known)).toEqual([]);
  });

  it('takes one piece of an expected part for no more than that piece', async () => {
    const lesson = (first: unknown, added: unknown) =>
      compile(
        math('a', 'a=5'),
        math('b', 'b=x'),
        math('sum', 'x', first),
        more('sum', '+5', added),
      );
    const missing = async (
      lines: [unknown, unknown],
      part: string,
      sources: string[],
      occurrence?: number,
    ) =>
      reviewBoardTeaching(await lesson(...lines), [
        { id: 'sum', part, occurrence, sources },
      ]).filter(({ kind }) => kind === 'missing-link').length;
    const [a, b] = [[part('a')], [part('b')]];
    // Only the end came from a.
    expect(await missing([null, a], '5', ['a'])).toBe(0);
    expect(await missing([null, a], 'x', ['a'])).toBe(1);
    expect(await missing([null, a], 'x+5', ['a'])).toBe(1);
    // Each piece has an origin, and together they have both.
    expect(await missing([b, a], 'x+5', ['a', 'b'])).toBe(0);
    expect(await missing([b, a], 'x+5', ['a'])).toBe(1);
    expect(await missing([a, a], 'x+5', ['a', 'b'])).toBe(1);
  });

  it('starts a fresh source history when an erased equation is written again', () => {
    const program = {
      guidedBoard: true,
      steps: [
        {
          id: 's',
          ops: [
            { op: 'equation', id: 'a', latex: '3' },
            { op: 'equation', id: 'b', latex: '2' },
            { op: 'equation', id: 'sum', latex: 'x' },
            { op: 'erase', ids: ['sum'] },
            { op: 'equation', id: 'sum', latex: 'x+5' },
          ],
        },
      ],
      boardLinks: {
        v: 1,
        links: ['a', 'b'].map((id, index) => ({
          id: 'sum',
          version: index + 1,
          sources: [{ target: { id }, versions: [1] }],
        })),
      },
    };
    const review = (sources: string[]) =>
      reviewBoardTeaching(program as never, [{ id: 'sum', part: 'x+5', sources }]);
    expect(review(['b'])).toEqual([]);
    expect(review(['a', 'b'])).toMatchObject([{ kind: 'missing-link' }]);
    // A whole replacement may share the prefix too. A bare transform with
    // a full-version link carries no span from the earlier equation.
    program.steps[0]!.ops.splice(3, 2, { op: 'transform', target: 'sum', latex: 'x+5' } as never);
    expect(review(['b'])).toEqual([]);
    expect(review(['a', 'b'])).toMatchObject([{ kind: 'missing-link' }]);
  });

  it('looks at the occurrence that was named', async () => {
    const program = await compile(
      math('a', 'a=40c'),
      math('sum', '40c'),
      more('sum', '+40c', [part('a')]),
    );
    const known = (occurrence: number) =>
      reviewBoardTeaching(program, [{ id: 'sum', part: '40c', occurrence, sources: ['a'] }]);
    expect(known(1)).toMatchObject([{ kind: 'missing-link' }]);
    expect(known(2)).toEqual([]);
  });

  it('asks a person to look at a silent merge and at a repeated gesture', async () => {
    const parts = [part('p2', { math: '20c' }), part('p3', { math: '20c' })];
    const board = [math('p2', 'a=20c'), math('p3', 'b=20c'), math('sum', '=40c', parts)];
    const silent = await compile(...board);
    expect(reviewBoardTeaching(silent, [{ id: 'sum', sources: ['p2', 'p3'] }])).toEqual([
      expect.objectContaining({ kind: 'unshown-merge', certainty: 'judgement', stepId: 'step' }),
    ]);
    const twice = await compile(
      ...board,
      underline('m1', part('sum', { math: '40c' })),
      underline('m2', part('sum', { math: '40c' })),
    );
    expect(reviewBoardTeaching(twice)).toEqual([
      expect.objectContaining({
        kind: 'repeated-gesture',
        certainty: 'judgement',
        sentenceId: 's4',
        ids: ['m2', 'sum'],
      }),
    ]);
    // One gesture is enough, and no step owes one.
    expect(reviewBoardTeaching(await compile(...board, underline('m1', part('p2'))))).toEqual([]);
    expect(
      reviewBoardTeaching(await compile(math('p2', 'a'), math('b', 'a', [part('p2')]))),
    ).toEqual([]);
  });
});

const keys = ['الحرارة', 'الزمن', 'السرعة'];
const outline: SceneOutline = {
  id: 'science',
  type: 'whiteboard-episode',
  order: 1,
  title: 'تدريبات',
  description: 'تطبيقات',
  teachingRole: 'explanation',
  sourceContentUnitIds: ['a'],
  keyPoints: keys,
  cameraNeeds: keys,
  boardNeeds: keys.map((key) => 'اعرض ' + key),
  narrationBeats: keys.map((key) => 'اعرض سؤال ' + key + ' ثم الحل بعد المحاولة'),
};
/** Every exercise uses the same local ids, as three separate answers do. */
const exercise = (i: number) => {
  const text = (j: number) => (j ? `نشرح ${keys[i]}.` : `ما ${keys[i]}؟`);
  return JSON.stringify({
    ...reply(),
    program: {
      episodeId: outline.id,
      title: outline.title,
      lang: 'ar-SA',
      steps: ['ask', 'solve'].map((id, j) => ({
        id,
        title: text(j),
        sentences: [
          {
            id,
            parts: [{ text: text(j), ops: [line(id, text(j), j ? [part('ask')] : null)] }],
          },
        ],
      })),
    },
    checks: [{ afterStepId: 'ask', think: true }],
    scientificIssueReports: null,
  });
};

type WriterOptions = Parameters<typeof generateClassroomWhiteboardEpisode>[2];
const linkedOptions: WriterOptions = {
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
};

it('merges three exercises with their own links and repeats only the interrupted one', async () => {
  const rows = new Map<string, string>();
  const calls: number[] = [];
  let interrupted = true;
  const run = async () => {
    const recoveryScene = sceneRecovery(
      {
        read: async (key) => rows.get(key) ?? null,
        save: async (key, value) => void rows.set(key, value),
        discard: async (key) => void rows.delete(key),
      },
      0,
      'stage',
    );
    const result = await generateClassroomWhiteboardEpisode(
      outline,
      async (_stage, system, user, format) => {
        expect(format).toContain('_guided_linked');
        const i = Number((system + user).match(/Independent exercise (\d+)/)?.[1]) - 1;
        calls.push(i);
        if (interrupted && i === 1) throw new Error('interrupted');
        const wire = exercise(i);
        const checked = boardSchema(format as BoardFormat).safeParse(JSON.parse(wire));
        expect(checked.error?.issues ?? []).toEqual([]);
        return wire;
      },
      {
        ...linkedOptions,
        recoveryScene,
      },
    );
    await recoveryScene.commit();
    return result;
  };
  await expect(run()).rejects.toThrow('interrupted');
  calls.length = 0;
  interrupted = false;
  const { content } = await run();
  expect(calls).toEqual([1]);

  const { program } = content;
  const ink = program.steps.flatMap(({ ops }) => ops).filter((op) => op.op === 'write');
  expect(ink.map(({ text }) => text)).toEqual(
    keys.flatMap((key) => [`ما ${key}؟`, `نشرح ${key}.`]),
  );
  expect(new Set(ink.map(({ id }) => id)).size).toBe(6);
  expect(program.boardLinks!.links).toEqual(
    keys.map((_, i) => ({
      id: ink[i * 2 + 1]!.id,
      version: 1,
      sources: [{ target: { id: ink[i * 2]!.id }, versions: [1] }],
    })),
  );
  // One board: each exercise stands below the one before it, at every width.
  for (const y of [
    ink.map((op) => op.y),
    ...(program.boardLayouts ?? []).map(({ steps }) =>
      program.steps.flatMap(({ id }) =>
        steps[id]!.flatMap((at) => (at?.y === undefined ? [] : Number(at.y))),
      ),
    ),
  ])
    expect(y).toEqual([...new Set(y)].sort((a, b) => a - b));

  calls.length = 0;
  expect((await run()).content).toEqual(content);
  expect(calls).toEqual([]);
});

describe('an answer that leaves out `from`', () => {
  const MISSING = 'New written content needs the key from, with null when it has no earlier source';
  /** A written or saved reply with one change to the operation of its solution line. */
  const changed = (wire: string, change: (op: Row) => void) => {
    const value = JSON.parse(wire);
    const step = value.program.steps.at(-1);
    change((step.sentences[0].parts?.[0] ?? step).ops[0]);
    return JSON.stringify(value);
  };
  const noFrom = (op: Row) => void delete op.from;
  // `place` was required before `from` was: it shows what a missing key already costs.
  const noPlace = (op: Row) => void delete op.place;
  /** Runs the lesson over its saved rows, and counts what was asked for the second exercise. */
  const second = async (rows: Map<string, string>, ...replies: string[]) => {
    let calls = 0;
    const recoveryScene = sceneRecovery(
      {
        read: async (key) => rows.get(key) ?? null,
        save: async (key, value) => void rows.set(key, value),
        discard: async (key) => void rows.delete(key),
      },
      0,
      'stage',
    );
    const done = await generateClassroomWhiteboardEpisode(
      outline,
      async (_stage, system, user) => {
        const i = Number((system + user).match(/Independent exercise (\d+)/)?.[1]) - 1;
        return i === 1 ? (replies[calls++] ?? exercise(i)) : exercise(i);
      },
      { ...linkedOptions, recoveryScene },
    ).then(
      ({ content }) => ({ links: content.program.boardLinks!.links.length }),
      (error: Error) => ({ refused: error.message }),
    );
    return { calls, ...done };
  };

  it('is refused in a retried section, for the same number of calls', async () => {
    const [first, retry] = [noPlace, noFrom].map((change) => changed(exercise(1), change));
    const rows = new Map<string, string>();
    expect(await second(rows, first!, retry!)).toEqual({ calls: 2, refused: MISSING });
    expect(rows.has('section:0:1')).toBe(false);
    expect(await second(new Map(), first!, first!)).toMatchObject({
      calls: 2,
      refused: expect.stringContaining('needs place'),
    });
    // The first reply that lacks it already ends the section: a source error buys no retry.
    expect(await second(new Map(), retry!)).toEqual({ calls: 1, refused: MISSING });
  });

  it('is refused in a saved reply with no new call, and is never read as null', async () => {
    const good = new Map<string, string>();
    expect(await second(good)).toEqual({ calls: 1, links: 3 });
    /** The same saved replies, before their merge, with one change in the second one. */
    const resumed = async (change: (op: Row) => void) => {
      const rows = new Map([...good].filter(([key]) => key.startsWith('section:')));
      const [saved] = JSON.parse(rows.get('section:0:1')!);
      const text = changed(saved.text, change);
      rows.set('section:0:1', JSON.stringify([{ ...saved, text }]));
      return second(rows);
    };
    expect(await resumed(() => {})).toEqual({ calls: 0, links: 3 });
    expect(await resumed(noFrom)).toEqual({ calls: 0, refused: MISSING });
    expect(await resumed((op) => void (op.from = null))).toEqual({ calls: 0, links: 2 });
  });
});

describe('a board that has no safe place', () => {
  const refusal = (message: string) =>
    new WhiteboardWriterError(
      'WHITEBOARD_WRITER_INVALID_PROGRAM',
      '/program/steps/1/ops/0',
      message,
    );
  const write = (board: SceneOutline, calls: number[], options: Partial<WriterOptions> = {}) =>
    generateClassroomWhiteboardEpisode(
      board,
      async (_stage, system, user) => {
        const i = Number((system + user).match(/Independent exercise (\d+)/)?.[1] ?? 1) - 1;
        calls.push(i);
        return exercise(i);
      },
      { ...linkedOptions, ...options },
    );
  /** The real placement, except for the sections that are refused. */
  const refuse = async (message: string, section?: number) => {
    const layout = await import('@/lib/server/teaching-package/whiteboard-episode/layout-engine');
    const original = layout.resolveBoardPlacement;
    const place = vi
      .spyOn(layout, 'resolveBoardPlacement')
      .mockImplementation(async (raw, context) => {
        if (context.sectionIndex === section) throw refusal(message);
        return original(raw, context);
      });
    onTestFinished(() => place.mockRestore());
    return place;
  };

  it.each([
    ...Object.entries(BOARD_PLAN_REASONS).map(
      ([reason, message]) => ['the plan: ' + reason, message, 1, 'review'] as const,
    ),
    ['the reply: overlap', PLACEMENT_REASONS.overlap, 2, 'stop'] as const,
  ])('is written once for %s', async (_, message, count, next) => {
    const one = <T>(rows: T[] | undefined) => rows!.slice(0, 1);
    const single = {
      ...outline,
      keyPoints: one(outline.keyPoints),
      cameraNeeds: one(outline.cameraNeeds),
      boardNeeds: one(outline.boardNeeds),
      narrationBeats: one(outline.narrationBeats),
    };
    const place = await refuse(message);
    const calls: number[] = [];
    const review = vi.fn();
    await expect(write(single, calls, { onAttemptIssues: review })).rejects.toThrow(message);
    expect(calls).toHaveLength(count);
    expect(place).toHaveBeenCalledTimes(count);
    expect(review).toHaveBeenLastCalledWith(
      expect.any(Array),
      expect.objectContaining({ reason: message, path: '/program/steps/1/ops/0', next }),
    );
  });

  it('names the exercise, step and operation, and writes no exercise again', async () => {
    await refuse(BOARD_PLAN_REASONS.route, 1);
    const calls: number[] = [];
    await expect(write(outline, calls)).rejects.toMatchObject({
      code: 'SCENE_RUNTIME_UNAVAILABLE',
      details: {
        outlineId: outline.id,
        boardPlan: { reason: 'route', part: 2, step: 2, operation: 1 },
      },
    });
    expect([...calls].sort()).toEqual([0, 1, 2]);
  });

  it('does not pay for a saved exercise that no longer has a place', async () => {
    const rows = new Map<string, string>();
    const recoveryScene = () =>
      sceneRecovery(
        {
          read: async (key) => rows.get(key) ?? null,
          save: async (key, value) => void rows.set(key, value),
          discard: async (key) => void rows.delete(key),
        },
        0,
        'stage',
      );
    await write(outline, [], { recoveryScene: recoveryScene() });
    await refuse(BOARD_PLAN_REASONS.overlap, 0);
    const calls: number[] = [];
    await expect(write(outline, calls, { recoveryScene: recoveryScene() })).rejects.toMatchObject({
      details: { boardPlan: { reason: 'overlap', part: 1 } },
    });
    expect(calls).toEqual([]);
  });
});
