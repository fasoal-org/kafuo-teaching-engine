/**
 * The teaching-target reference (`wb_refer`) is known to the DSL and asked for by ONE
 * generation call: the checked board call of g5.v16, whose reply the board guard reads
 * (expandable whiteboard plan v1.4 §4.1, §4.3; admitted in P2b). There the guard resolves
 * its names and stores it with minted ids.
 *
 * Everywhere else it stays inert. A model that writes one unasked loses that item at the
 * parse, with the log line of an unknown type, exactly as it did while the DSL did not know
 * the type: the actions, the board guard's findings and the log are the ones of the same
 * reply with a type no DSL knows. A raw `groupId` survives the parse, as any unknown
 * parameter does.
 */
import { describe, expect, it } from 'vitest';

import { ACTION_TYPES, type PPTElement } from '@openmaic/dsl';
import {
  generateSceneActions,
  normalizeLectureBoard,
  parseActionsFromStructuredOutput,
  type AICallFn,
  type GenerationLogger,
  type LectureBoardGuardFindings,
  type SceneActionsFallback,
  type SceneActionsOptions,
  type SceneOutline,
} from '@openmaic/generation';

import { quizOutline, slideOutline } from './scene-fixtures.js';

const UNKNOWN_LINE = '[Action parser] ACTION_TYPE_UNKNOWN: dropped one action item';

const text = (content: string) => ({ type: 'text', content });
const act = (name: string, params: Record<string, unknown> = {}) => ({
  type: 'action',
  name,
  params,
});

function recorder(): { logger: GenerationLogger; lines: string[] } {
  const lines: string[] = [];
  const record = (message: string, ...meta: unknown[]) => {
    lines.push([message, ...meta.map(String)].join(' '));
  };
  return { logger: { debug: record, info: record, warn: record, error: record }, lines };
}

/** Minted ids differ from run to run; everything else must not. */
const withoutIds = (value: unknown): unknown =>
  JSON.parse(JSON.stringify(value).replace(/"id":"[^"]*"/g, '"id":"#"'));

describe('the raw action parser', () => {
  const reply = JSON.stringify([
    text('نبدأ.'),
    act('wb_draw_text', { elementId: 'eq1', content: 'س', x: 60, y: 40 }),
    act('wb_refer', { elementId: 'eq1' }),
    text('ثم نعود إليه.'),
    act('wb_refer', { elementIds: ['eq1', 'eq2'], anchor: { text: 'نعود' } }),
    text('وهذا كل شيء.'),
  ]);

  it('drops a wb_refer no call asked for, with the log line of an unknown type', () => {
    const { logger, lines } = recorder();
    const actions = parseActionsFromStructuredOutput(reply, 'slide', undefined, logger);
    expect(actions.map((action) => action.type)).toEqual([
      'speech',
      'wb_draw_text',
      'speech',
      'speech',
    ]);
    expect(lines).toEqual([UNKNOWN_LINE, UNKNOWN_LINE]);
  });

  it('gives the same list and the same log as the same reply with a type no DSL knows', () => {
    const stray = recorder();
    const unknown = recorder();
    const parsed = parseActionsFromStructuredOutput(reply, 'slide', undefined, stray.logger);
    const oracle = parseActionsFromStructuredOutput(
      reply.replaceAll('wb_refer', 'wb_point_at'),
      'slide',
      undefined,
      unknown.logger,
    );
    expect(withoutIds(parsed)).toEqual(withoutIds(oracle));
    expect(stray.lines).toEqual(unknown.lines);
  });

  it('a list that does not name it never admits it (the interactive call)', () => {
    const { logger, lines } = recorder();
    const actions = parseActionsFromStructuredOutput(
      JSON.stringify([
        act('widget_highlight', { target: '#x' }),
        act('wb_refer', { elementId: 'a' }),
      ]),
      'interactive',
      ['widget_highlight', 'widget_setState', 'widget_annotation', 'widget_reveal'],
      logger,
    );
    expect(actions.map((action) => action.type)).toEqual(['widget_highlight']);
    expect(lines).toEqual([UNKNOWN_LINE]);
  });

  it('a call that names it gets it, with its raw fields as written', () => {
    const { logger, lines } = recorder();
    const actions = parseActionsFromStructuredOutput(reply, 'slide', [...ACTION_TYPES], logger);
    expect(actions.map((action) => action.type)).toEqual([
      'speech',
      'wb_draw_text',
      'wb_refer',
      'speech',
      'wb_refer',
      'speech',
    ]);
    expect(actions[2]).toMatchObject({ type: 'wb_refer', elementId: 'eq1' });
    expect(actions[4]).toMatchObject({
      type: 'wb_refer',
      elementIds: ['eq1', 'eq2'],
      anchor: { text: 'نعود' },
    });
    expect(lines).toEqual([]);
  });

  // P2b: the parser's own opt-in for a by-name type. The checked board call of g5.v16 uses
  // it; its `allowedActions` stays undefined, so the type filter of that call stays off.
  it('asked for by name, a call gets it and keeps every other item exactly as without it', () => {
    // One item of every action type the DSL knows, a type no DSL knows, and two references.
    const everyType = JSON.stringify([
      text('نبدأ.'),
      ...ACTION_TYPES.filter((type) => type !== 'wb_refer' && type !== 'discussion').map((type) =>
        act(type, { elementId: 'x', groupId: 'g' }),
      ),
      act('wb_point_at', { elementId: 'x' }),
      act('wb_refer', { elementId: 'eq1' }),
      text('ثم نعود إليه.'),
      act('wb_refer', { elementIds: ['eq1', 'eq2'], anchor: { text: 'نعود' } }),
      // A discussion ends the list, so it stands last.
      act('discussion', { topic: 'x' }),
    ]);
    const before = recorder();
    const after = recorder();
    const without = parseActionsFromStructuredOutput(everyType, 'slide', undefined, before.logger);
    const withIt = parseActionsFromStructuredOutput(everyType, 'slide', undefined, after.logger, [
      'wb_refer',
    ]);
    const known = ACTION_TYPES.filter((type) => type !== 'wb_refer');
    // Before: every known type but the reference, each once, and the two texts as speech.
    expect(without.map((action) => action.type).sort()).toEqual(
      [...known, 'speech', 'speech'].sort(),
    );
    // After: the same items in the same order, and the two references at their places.
    expect(withoutIds(withIt.filter((action) => action.type !== 'wb_refer'))).toEqual(
      withoutIds(without),
    );
    const places = withIt.flatMap((action, at) => (action.type === 'wb_refer' ? [at] : []));
    expect(places).toEqual([known.length, known.length + 2]);
    expect(withIt[places[0]!]).toMatchObject({ type: 'wb_refer', elementId: 'eq1' });
    expect(withIt[places[1]!]).toMatchObject({ type: 'wb_refer', elementIds: ['eq1', 'eq2'] });
    // The log: the unknown type is dropped in both; the two references only without the
    // opt-in. No line of the type filter, which stays off.
    expect(before.lines).toEqual([UNKNOWN_LINE, UNKNOWN_LINE, UNKNOWN_LINE]);
    expect(after.lines).toEqual([UNKNOWN_LINE]);
  });

  it('the opt-in admits a by-name type only: it never widens a call’s own list', () => {
    const reply = JSON.stringify([
      act('widget_highlight', { target: '#x' }),
      act('spotlight', { elementId: 'el_1' }),
      act('wb_refer', { elementId: 'a' }),
    ]);
    const interactive = ['widget_highlight', 'widget_setState', 'widget_annotation'];
    // With a list of its own a call still gets the reference it asked for by name, and the
    // list still strips what it does not hold.
    expect(
      parseActionsFromStructuredOutput(reply, 'slide', interactive, undefined, ['wb_refer']).map(
        (action) => action.type,
      ),
    ).toEqual(['widget_highlight', 'wb_refer']);
    // A type that is not a by-name type is not admitted by the opt-in.
    expect(
      parseActionsFromStructuredOutput(reply, 'slide', interactive, undefined, ['spotlight']).map(
        (action) => action.type,
      ),
    ).toEqual(['widget_highlight']);
  });

  // Review of P2b, finding 5: the guard gives a stored reference another id, so a local
  // label that went to the reference would leave an `until` that names no action.
  it('an admitted reference takes no local label: the label stays with the text that carries it', () => {
    const reply = JSON.stringify([
      act('annotate', { elementId: 'el_1', until: 'c1' }),
      act('wb_draw_latex', { elementId: 'a', latex: 'x = 1', x: 60, y: 40 }),
      text('نكتب المعادلة.'),
      { ...act('wb_refer', { elementId: 'a' }), cue_id: 'c1' },
      { ...text('ثم نعود إليها.'), cue_id: 'c1' },
    ]);
    const admitted = parseActionsFromStructuredOutput(reply, 'slide', undefined, undefined, [
      'wb_refer',
    ]);
    expect(admitted.map((action) => action.type)).toEqual([
      'annotate',
      'wb_draw_latex',
      'speech',
      'wb_refer',
      'speech',
    ]);
    // `until` is bound to the last speech, as it is for a call that does not ask for it.
    const until = (admitted[0] as unknown as { until: string }).until;
    expect(until).toBe(admitted[4]!.id);
    expect(until).not.toBe(admitted[3]!.id);
    const plain = parseActionsFromStructuredOutput(reply, 'slide');
    expect(plain.map((action) => action.type)).toEqual([
      'annotate',
      'wb_draw_latex',
      'speech',
      'speech',
    ]);
    expect((plain[0] as unknown as { until: string }).until).toBe(plain[3]!.id);
    // Any other action keeps its label, as before.
    const other = parseActionsFromStructuredOutput(
      JSON.stringify([
        act('annotate', { elementId: 'el_1', until: 'c2' }),
        { ...act('spotlight', { elementId: 'el_2' }), cue_id: 'c2' },
        { ...text('نص.'), cue_id: 'c2' },
      ]),
      'slide',
      undefined,
      undefined,
      ['wb_refer'],
    );
    expect((other[0] as unknown as { until: string }).until).toBe(other[1]!.id);
  });

  it('a raw groupId survives the parse on any action, as any unknown parameter does', () => {
    const actions = parseActionsFromStructuredOutput(
      JSON.stringify([
        act('wb_draw_line', {
          elementId: 'axis_x',
          groupId: 'graph1',
          startX: 560,
          startY: 300,
          endX: 940,
          endY: 300,
        }),
        act('wb_delete', { elementId: 'axis_x', groupId: 'graph1' }),
        act('spotlight', { elementId: 'el_1', groupId: 7 }),
      ]),
      'slide',
    );
    expect(actions).toEqual([
      expect.objectContaining({ type: 'wb_draw_line', elementId: 'axis_x', groupId: 'graph1' }),
      expect.objectContaining({ type: 'wb_delete', elementId: 'axis_x', groupId: 'graph1' }),
      expect.objectContaining({ type: 'spotlight', elementId: 'el_1', groupId: 7 }),
    ]);
  });
});

describe('a stray wb_refer changes nothing a generation call returns', () => {
  const CONTENT = {
    elements: [
      { id: 'title', type: 'text', content: '<p><strong>حل المعادلة</strong></p>' },
      { id: 'rule', type: 'text', content: '<p>2x + 6 = 20</p>' },
    ] as unknown as PPTElement[],
    background: { type: 'solid' as const, color: '#fff' },
  };
  const boardOutline: SceneOutline = {
    ...slideOutline(),
    contentRole: 'explanation',
    title: 'حل المعادلة',
    description: 'Solve the equation step by step. [board: the worked steps]',
    keyPoints: ['2x + 6 = 20'],
  };
  const flow = (version: string) => ({
    teachingModelKey: 'g5',
    teachingModelVersion: version,
    stageKey: 'outcome_visual_explanations',
    flowIndex: 1,
    instructions: 'Teach O1.',
  });
  /** A board lesson; `stray` is put where a model that slips would write it. */
  const boardReply = (stray: Record<string, unknown>[]) =>
    JSON.stringify([
      text('نبدأ بالمعادلة.'),
      act('wb_draw_latex', { elementId: 'e1', latex: '2x + 6 = 20', x: 60, y: 40 }),
      text('هذه المعادلة.'),
      ...stray,
      act('wb_draw_latex', { elementId: 'e2', latex: '2x = 14', x: 60, y: 140 }),
      ...stray,
      text('نطرح ستة من الطرفين.'),
      ...stray,
      text('إذن إكس يساوي سبعة.'),
    ]);
  const STRAY = [act('wb_refer', { elementId: 'e1' })];
  const UNKNOWN = [act('wb_point_at', { elementId: 'e1' })];

  async function run(outline: SceneOutline, reply: string, options: SceneActionsOptions) {
    const { logger, lines } = recorder();
    const findings: LectureBoardGuardFindings[] = [];
    const fallbacks: SceneActionsFallback[] = [];
    const call: AICallFn = async () => reply;
    const content = outline.type === 'quiz' ? { questions: [] } : CONTENT;
    const actions = await generateSceneActions(outline, content, call, {
      ...options,
      logger,
      onBoardFindings: (found) => findings.push(found),
      onFallback: (info) => fallbacks.push(info),
    });
    return { actions: withoutIds(actions), findings: withoutIds(findings), fallbacks, lines };
  }

  /** The one call that asks for the reference: the checked board of g5.v16 (P2b). */
  const CHECKED_BOARD: SceneActionsOptions = {
    boardTeaching: true,
    boardV16: true,
    flowContext: flow('g5.v16'),
  };
  // Every other call. The first three were here before P2b; the next three are the
  // neighbours of the checked board call that must not get the type either.
  const CALLS: [string, SceneOutline, SceneActionsOptions][] = [
    ['g5.v16 with no board', boardOutline, { flowContext: flow('g5.v16') }],
    [
      'a pinned version with the default board profile',
      boardOutline,
      { boardTeaching: true, flowContext: flow('g5.v11') },
    ],
    ['a pinned version with no board', boardOutline, { flowContext: flow('g5.v11') }],
    ['a call with no Flow', boardOutline, {}],
    ['a quiz', quizOutline(), { flowContext: flow('g5.v16') }],
    // No guard runs without `boardTeaching`, so the checked-board option alone admits nothing.
    [
      'g5.v16 with the checked-board option and no board',
      boardOutline,
      { boardV16: true, flowContext: flow('g5.v16') },
    ],
    // The parse admits it; the development list of a pinned version drops it again.
    [
      'the checked-board options on a pinned version',
      boardOutline,
      { boardTeaching: true, boardV16: true, flowContext: flow('g5.v11') },
    ],
    [
      'the checked-board options with no Flow',
      boardOutline,
      { boardTeaching: true, boardV16: true },
    ],
  ];

  it.each(CALLS)(
    '%s: the same actions, findings and log as an unknown type',
    async (_name, outline, options) => {
      const stray = await run(outline, boardReply(STRAY), options);
      const unknown = await run(outline, boardReply(UNKNOWN), options);
      expect(stray.actions).toEqual(unknown.actions);
      expect(stray.findings).toEqual(unknown.findings);
      expect(stray.fallbacks).toEqual(unknown.fallbacks);
      expect(stray.lines).toEqual(unknown.lines);
      expect(JSON.stringify(stray.actions)).not.toContain('wb_refer');
    },
  );

  it.each(CALLS)(
    '%s: the same actions and findings as the reply without it',
    async (_name, outline, options) => {
      const stray = await run(outline, boardReply(STRAY), options);
      const clean = await run(outline, boardReply([]), options);
      expect(stray.actions).toEqual(clean.actions);
      expect(stray.findings).toEqual(clean.findings);
      expect(stray.fallbacks).toEqual(clean.fallbacks);
      // The only difference is the log line of each dropped item.
      expect(stray.lines.filter((line) => line !== UNKNOWN_LINE)).toEqual(clean.lines);
      expect(stray.lines.filter((line) => line === UNKNOWN_LINE)).toHaveLength(3);
    },
  );

  // P2b. Was: the checked board of g5.v16 was a row of the two tables above (the reference
  // was dropped at the parse, three unknown-type log lines). It is the call that asks for
  // the type now, and the guard stores each reference.
  it('the checked board of g5.v16 keeps each reference, stored with the minted id of its drawing', async () => {
    const withIt = await run(boardOutline, boardReply(STRAY), CHECKED_BOARD);
    const clean = await run(boardOutline, boardReply([]), CHECKED_BOARD);
    const actions = withIt.actions as { type: string; elementIds?: string[] }[];
    // One reference before the second drawing, one after it, one alone in the last step:
    // all three name `e1`, the first drawing, which is on the board at each of them.
    expect(actions.map((action) => action.type)).toEqual([
      'speech',
      'wb_open',
      'wb_draw_latex',
      'speech',
      'wb_refer',
      'wb_draw_latex',
      'wb_refer',
      'speech',
      'wb_refer',
      'speech',
      'wb_clear',
      'wb_close',
    ]);
    expect(actions.filter((action) => action.type === 'wb_refer')).toEqual([
      { id: '#', type: 'wb_refer', elementIds: ['wb_1'] },
      { id: '#', type: 'wb_refer', elementIds: ['wb_1'] },
      { id: '#', type: 'wb_refer', elementIds: ['wb_1'] },
    ]);
    // Nothing is found and nothing is dropped: no detail, no fallback, no unknown-type line.
    // P2c: the summary counts the two drawings the reply left without a group name (routine,
    // counted only); a reference is not a drawing and is not counted.
    expect(withIt.findings).toEqual([
      {
        codes: [],
        summary: [
          {
            code: 'WB_GROUP_FALLBACK',
            count: 2,
            rules: ['group.missing'],
            elementIds: ['wb_1', 'wb_2'],
            outcome: 'corrected',
          },
        ],
      },
    ]);
    expect(withIt.fallbacks).toEqual([]);
    expect(withIt.lines).not.toContain(UNKNOWN_LINE);
    // Everything else is the reply without the references: the same actions, findings and
    // fallbacks.
    expect(actions.filter((action) => action.type !== 'wb_refer')).toEqual(clean.actions);
    expect(withIt.findings).toEqual(clean.findings);
    expect(withIt.fallbacks).toEqual(clean.fallbacks);
    // The log differs in the guard's own count only: the last sentence is a step of its
    // own now, the one that holds the third reference.
    const guardCount = (line: string) => line.startsWith('[Lecture board] v16 ');
    expect(withIt.lines.filter(guardCount)).toEqual(['[Lecture board] v16 steps=3 drawings=2']);
    expect(clean.lines.filter(guardCount)).toEqual(['[Lecture board] v16 steps=2 drawings=2']);
    expect(withIt.lines.filter((line) => !guardCount(line))).toEqual(
      clean.lines.filter((line) => !guardCount(line)),
    );
  });

  it('the checked board call still drops a type no DSL knows, as before', async () => {
    const unknown = await run(boardOutline, boardReply(UNKNOWN), CHECKED_BOARD);
    const clean = await run(boardOutline, boardReply([]), CHECKED_BOARD);
    expect(unknown.actions).toEqual(clean.actions);
    expect(unknown.findings).toEqual(clean.findings);
    expect(unknown.lines.filter((line) => line === UNKNOWN_LINE)).toHaveLength(3);
  });

  it('a slide the plan does not teach on the board: the guard runs and no board action is left, the reference included', async () => {
    const notPlanned: SceneOutline = {
      ...boardOutline,
      description: 'Solve the equation step by step.',
    };
    const withIt = await run(notPlanned, boardReply(STRAY), CHECKED_BOARD);
    expect(JSON.stringify(withIt.actions)).not.toContain('"wb_');
    expect(withIt.findings).toEqual([expect.objectContaining({ codes: ['WB_GUARD_INELIGIBLE'] })]);
  });
});

describe('the board guard and a wb_refer that reaches it', () => {
  const board = (reference: Record<string, unknown>) =>
    [
      { id: 's0', type: 'speech', text: 'نبدأ.' },
      { id: 'd1', type: 'wb_draw_latex', elementId: 'e1', latex: '2x = 14', x: 60, y: 40 },
      { id: 'r1', type: 'wb_refer', ...reference },
      { id: 's1', type: 'speech', text: 'هذه المعادلة.' },
    ] as never;
  const actions = board({ elementIds: ['wb_1'] });

  it('the default profile never keeps it', () => {
    for (const eligible of [true, false]) {
      const kept = normalizeLectureBoard(actions, { eligible });
      expect(kept.map((action) => action.type)).not.toContain('wb_refer');
    }
  });

  // P2b. Was: "today's g5.v16 profile refuses it as an unsupported board type" (rule
  // `type.unsupported`, a removed code). The profile reads its names now.
  it('the g5.v16 profile reads its names: one that no drawing has leaves the reference out, as a correction', () => {
    let findings: LectureBoardGuardFindings | undefined;
    // The drawing is named `e1`; `wb_1` is the id it will be minted, not a name it has.
    const kept = normalizeLectureBoard(actions, {
      eligible: true,
      profile: 'g5.v16',
      onBoardFindings: (found) => {
        findings = found;
      },
    });
    expect(kept.map((action) => action.type)).not.toContain('wb_refer');
    expect(findings?.codes).toEqual([]);
    expect(findings?.details?.map((detail) => [detail.rule, detail.outcome])).toEqual([
      ['ref.unknown', 'corrected'],
    ]);
  });

  it('the g5.v16 profile stores a reference to a name the board has, with the minted id', () => {
    let findings: LectureBoardGuardFindings | undefined;
    const kept = normalizeLectureBoard(board({ elementId: 'e1' }), {
      eligible: true,
      profile: 'g5.v16',
      onBoardFindings: (found) => {
        findings = found;
      },
    });
    expect(withoutIds(kept.filter((action) => action.type === 'wb_refer'))).toEqual([
      { id: '#', type: 'wb_refer', elementIds: ['wb_1'] },
    ]);
    // No detail. P2c: the one drawing has no group name, which the summary counts.
    expect(findings).toEqual({
      codes: [],
      summary: [
        {
          code: 'WB_GROUP_FALLBACK',
          count: 1,
          rules: ['group.missing'],
          elementIds: ['wb_1'],
          outcome: 'corrected',
        },
      ],
    });
  });
});
