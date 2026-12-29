import { readFileSync } from 'node:fs';
import { generateClassroomWhiteboardEpisode } from '@/lib/server/classroom-generation';
import { resolveSpeechRegisterPolicy } from '@/lib/server/speech/register-policy';
import { describe, expect, it, vi } from 'vitest';
import { isWhiteboardEpisodeContent, whiteboardInlineMathRuns } from '@openmaic/dsl';
import { parseWhiteboardEpisodeResponse } from '@openmaic/generation';
import {
  boardContract,
  boardSchema,
  episodeFormat,
} from '@/lib/server/teaching-package/whiteboard-episode/writer-output';
import { bindEpisodeAnchors } from '@/lib/server/teaching-package/whiteboard-episode/writer-repair';
import { cleanWriterFields } from '@/lib/server/teaching-package/whiteboard-episode/writer-fields';
import {
  compileGuidedBoardAuthoring,
  normalizeGuidedWriteText,
} from '@/lib/server/teaching-package/whiteboard-episode/guided-board-authoring';
import {
  normalizeDigits,
  normalizeDigitsInLatex,
} from '@/lib/server/teaching-package/learner-first-source';
import { compilePenTargets } from '@/lib/server/teaching-package/whiteboard-episode/pen-targets';

const eq = {
  op: 'equation',
  id: 'eq',
  latex: 'f(5c+4)=25c^2',
  color: null,
  role: 'step',
  place: { relation: 'next', target: null },
};
const extend = { op: 'extend', target: 'eq', latex: '+40c' };
const next = { ...extend, latex: '+16' };
const wire = (...ops: unknown[]) => ({
  type: 'whiteboard-episode',
  formatVersion: 1,
  program: {
    episodeId: 'e',
    title: 'التعويض',
    lang: 'ar-SA',
    steps: [
      {
        id: 'step',
        title: 'فك القوس',
        sentences: ops.map((op, i) => ({
          id: 's' + i,
          parts: [
            {
              text: ['نكتب المعادلة.', 'ثم نضيف الحد.', 'وأخيراً العدد.'][i] ?? 'نكمل.',
              ops: [op],
            },
          ],
        })),
      },
    ],
  },
});
function compile(...ops: unknown[]) {
  const raw = bindEpisodeAnchors(JSON.stringify(wire(...ops)), {
    scene: 1,
    attempt: 1,
    reports: false,
    placed: true,
    blockLayout: true,
    semanticMarks: true,
    guidedBoard: true,
  });
  return JSON.parse(compileGuidedBoardAuthoring(raw));
}

describe('guided equation author contract', () => {
  it('adds narrated extend only for the guided profile and keeps its actual strict schema closed', async () => {
    for (const [checks, reports, format] of [
      [false, false, 'episode_placed_blocks_figures_marks_guided'],
      [true, false, 'episode_placed_blocks_figures_marks_guided_checks'],
      [false, true, 'episode_placed_blocks_figures_marks_guided_reports'],
      [true, true, 'episode_placed_blocks_figures_marks_guided_checks_reports'],
    ] as const) {
      expect(episodeFormat(checks, reports, true, true, true, true, true)).toBe(format);
      const response = await boardContract(format).output.responseFormat;
      if (response?.type !== 'json' || !response.schema) throw Error('Missing schema');
      expect(response.name).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
      function visit(node: unknown) {
        if (!node || typeof node !== 'object') return;
        if ('properties' in node && node.properties)
          expect(node).toMatchObject({
            additionalProperties: false,
            required: Object.keys(node.properties),
          });
        for (const key of ['allOf', 'oneOf', 'prefixItems', 'if', 'then', 'else', '$schema'])
          expect(Object.hasOwn(node, key)).toBe(false);
        for (const child of Object.values(node)) visit(child);
      }
      visit(response.schema);
    }
    const schema = boardSchema('episode_placed_blocks_figures_marks_guided');
    expect(schema.safeParse(wire(eq, extend, next)).success).toBe(true);
    expect(
      boardSchema('episode_placed_blocks_figures_marks').safeParse(wire(eq, extend)).success,
    ).toBe(false);
    const silent = wire(extend);
    Object.assign(silent.program.steps[0]!, { sentences: [], ops: [extend] });
    expect(schema.safeParse(silent).success).toBe(false);
    expect(schema.safeParse(wire(eq, { ...extend, groupId: 'wbg_1' })).success).toBe(false);
  });
  it('accumulates one equation across its original spoken cues and never paints a future suffix early', () => {
    const result = compile(eq, extend, next);
    expect(result.program.steps[0].ops).toMatchObject([
      { op: 'equation', id: 'eq', latex: 'f(5c+4)=25c^2', cue: { sentenceId: 's0' } },
      {
        op: 'transform',
        kind: 'representation',
        target: 'eq',
        latex: 'f(5c+4)=25c^2+40c',
        cue: { sentenceId: 's1' },
      },
      {
        op: 'transform',
        kind: 'representation',
        target: 'eq',
        latex: 'f(5c+4)=25c^2+40c+16',
        cue: { sentenceId: 's2' },
      },
    ]);
    expect(result.program).not.toHaveProperty('guidedBoard');
  });
  it.each([
    [extend, eq],
    [eq, { ...extend, target: 'unknown' }],
    [eq, { op: 'erase', ids: ['eq'] }, extend],
    [eq, { op: 'transform', target: 'eq', kind: 'representation', text: 'عبارة' }, extend],
    [eq, { ...extend, latex: '\\undefinedCommand' }],
    [eq, { ...extend, role: 'result' }],
  ])('rejects an absent, future, removed, malformed or unauthorized extension', (...ops) => {
    expect(() => compile(...ops)).toThrow();
  });
  it('rejects the model-supplied guided capability rather than cleaning it away', () => {
    const source = wire(eq);
    const forged = { ...source, program: { ...source.program, guidedBoard: true } };
    const cleaned = cleanWriterFields(forged, false, vi.fn(), true, true, true, true);
    expect(cleaned).toMatchObject({ program: { guidedBoard: true } });
    expect(() => compileGuidedBoardAuthoring(JSON.stringify(cleaned))).toThrow();
  });
  it('rejects writer-supplied camera origins before placement', () => {
    const source = wire(eq);
    const forged = { ...source, program: { ...source.program, guidedViewTops: [0] } };
    const cleaned = cleanWriterFields(forged, false, vi.fn(), true, true, true, true);
    expect(() => compileGuidedBoardAuthoring(JSON.stringify(cleaned))).toThrow();
  });
});

describe('guided inline math and exact pen selectors', () => {
  const prose = String.raw`نُعَوِّضُ عن \(x\) بـ \(6\)، ثم \(6\)`;
  const write = {
    op: 'write',
    id: 'label',
    text: prose,
    role: 'body',
    color: null,
    underline: null,
    place: { relation: 'next', target: null },
  };
  it('preserves independent prose and math spans and never rewrites Arabic diacritics', () => {
    expect(whiteboardInlineMathRuns(prose)).toEqual([
      { kind: 'text', value: 'نُعَوِّضُ عن ' },
      { kind: 'math', value: 'x' },
      { kind: 'text', value: ' بـ ' },
      { kind: 'math', value: '6' },
      { kind: 'text', value: '، ثم ' },
      { kind: 'math', value: '6' },
    ]);
    expect(
      normalizeGuidedWriteText(
        prose,
        (value) => value,
        (latex) => (latex === '6' ? '٦' : latex),
      ),
    ).toBe(String.raw`نُعَوِّضُ عن \(x\) بـ \(٦\)، ثم \(٦\)`);
    expect(compile(write).program.steps[0].ops[0].text).toBe(prose);
  });
  it.each([
    String.raw`النص \(x`,
    String.raw`النص \)`,
    String.raw`النص \(\)`,
    String.raw`النص \(\badCommand\)`,
  ])('rejects malformed inline math %s', (text) =>
    expect(() => compile({ ...write, text })).toThrow(),
  );
  it('can select a repeated inline mathematical occurrence without counting the TeX source as prose', () => {
    const ink = { op: 'write', id: 'label', x: 20, y: 20, text: prose };
    const make = (target: Record<string, unknown>) => [
      { row: ink, path: '/ops/0' },
      {
        row: {
          op: 'mark',
          id: 'mark',
          style: 'circle',
          target: { id: 'label', ...target },
          persistence: 'temporary',
        },
        path: '/ops/1',
      },
    ];
    expect(() =>
      compilePenTargets(make({ math: '6', occurrence: 2 }), { episodeId: 'e', guidedBoard: true }),
    ).not.toThrow();
    expect(() =>
      compilePenTargets(make({ math: '6' }), { episodeId: 'e', guidedBoard: true }),
    ).toThrow();
    expect(() =>
      compilePenTargets(make({ text: '6' }), { episodeId: 'e', guidedBoard: true }),
    ).toThrow();
    expect(() =>
      compilePenTargets(make({ text: 'نُعَوِّضُ' }), { episodeId: 'e', guidedBoard: true }),
    ).not.toThrow();
    expect(() =>
      compilePenTargets(make({ math: '6', occurrence: 2 }), { episodeId: 'e' }),
    ).toThrow();
  });
  it('repairs only one complete, unambiguous live math span on a linked guided mark', () => {
    const angle = String.raw`m\angle 3`;
    const question = String.raw`أوجد \(m\angle 3\)، وبرّر خطوات حلّك.`;
    const check = (
      text: string,
      value: string,
      occurrence?: number,
      linked = true,
      style: 'western' | 'arabic-indic' = 'western',
    ) => {
      const target = { id: 'label', text: value, occurrence };
      compilePenTargets(
        [
          { row: { ...write, text }, path: '/0' },
          { row: { op: 'mark', style: 'underline', id: 'u', target }, path: '/1' },
        ],
        {
          episodeId: 'e',
          guidedBoard: true,
          boardLinks: linked,
          normalizeText: (value) => normalizeDigits(value, style),
          normalizeLatex: (value) => normalizeDigitsInLatex(value, style),
        },
      );
      return target;
    };
    expect(check(question, angle.replace('3', '٣'))).toEqual({ id: 'label', math: angle });
    // Arabic-Indic lessons retain the exact LaTeX digits, even in mixed prose.
    expect(() =>
      check(question.replace('3', '٣'), angle, undefined, true, 'arabic-indic'),
    ).toThrow();
    expect(check(question, angle, undefined, true, 'arabic-indic')).toMatchObject({ math: angle });
    expect(check(question, angle)).toEqual({ id: 'label', math: angle });
    expect(check(question, angle, 1)).toEqual({ id: 'label', math: angle, occurrence: 1 });
    expect(check(prose, 'x')).toMatchObject({ math: 'x' });
    expect(check('x ' + prose, 'x')).toMatchObject({ text: 'x' });
    expect(() => check('x x ' + prose, 'x')).toThrow();
    expect(() => check(question, angle, 2)).toThrow();
    expect(() => check(question, angle, undefined, false)).toThrow();
    expect(() => check(question, '3')).toThrow();
    expect(() => check(question + question, angle, 1)).toThrow();
    expect(() => check(question, String.raw`أوجد \(m\angle 3\)`)).toThrow();
    expect(() => check(question, 'الرائعة')).toThrow();
  });
  it('gates saved guided marker and inline parser without altering historical text', () => {
    const result = compile(write);
    result.program.steps[0].say = result.program.steps[0].sentences
      .map(({ text }: { text: string }) => text)
      .join(' ');
    const op = result.program.steps[0].ops[0];
    delete op.place;
    delete op.role;
    delete op.color;
    delete op.underline;
    Object.assign(op, { x: 30, y: 40 });
    result.program.penGestures = true;
    result.program.guidedViewTops = [0];
    expect(isWhiteboardEpisodeContent(result)).toBe(false);
    result.program.guidedBoard = true;
    for (const invalid of [[], [-1], [50], [0, 900], [NaN], [Infinity], ['0']]) {
      result.program.guidedViewTops = invalid;
      expect(isWhiteboardEpisodeContent(result)).toBe(false);
    }
    result.program.guidedViewTops = [0];
    expect(isWhiteboardEpisodeContent(result)).toBe(true);
    expect(() =>
      parseWhiteboardEpisodeResponse(JSON.stringify(result), {
        episodeId: 'e',
        language: 'ar-SA',
        penGestures: true,
      }),
    ).toThrow();
    expect(
      parseWhiteboardEpisodeResponse(JSON.stringify(result), {
        episodeId: 'e',
        language: 'ar-SA',
        penGestures: true,
        guidedBoard: true,
      }).content,
    ).toEqual(result);
    delete result.program.guidedBoard;
    delete result.program.guidedViewTops;
    op.text = String.raw`النص \(x`;
    expect(isWhiteboardEpisodeContent(result)).toBe(true); // legacy content remains plain text
    result.program.guidedBoard = true;
    expect(isWhiteboardEpisodeContent(result)).toBe(false);
  });
});

it('rejects an unavailable extension after one classroom Writer call and reports it for review', async () => {
  const primary = { skillId: 'mathematics-academic-teaching', version: 'v6' };
  const writer = vi.fn(async () => JSON.stringify(wire(extend)));
  const review = vi.fn();
  await expect(
    generateClassroomWhiteboardEpisode(
      {
        id: 'e',
        title: 'التعويض',
        order: 1,
        type: 'whiteboard-episode',
        description: 'اختبار التعويض',
        keyPoints: [],
        sourceContentUnitIds: ['unit'],
        teachingRole: 'explanation',
        teachingSkills: { classification: 'instructional', primary },
      },
      writer,
      {
        episodeId: 'e',
        language: 'ar-SA',
        digitStyle: 'western',
        subjectCode: 'MATH',
        registerPolicy: resolveSpeechRegisterPolicy({
          language: 'ar',
          subjectCode: 'MATH',
          teachingModelVersion: 'g5.v16',
        }),
        whiteboardInstructionProfile: 'math-board-12',
        resolvedSkills: [
          {
            ...primary,
            definition: readFileSync(
              'skills/agent-runtime/mathematics-academic-teaching/versions/v6/SKILL.md',
              'utf8',
            ),
          },
        ],
        flowContext: {
          teachingModelKey: 'g5',
          teachingModelVersion: 'g5.v16',
          stageKey: 'outcome_visual_explanations',
          flowIndex: 1,
          instructions: readFileSync('tests/fixtures/whiteboard-writer/g5-v16-math.txt', 'utf8'),
        },
        onAttemptIssues: review,
      },
    ),
  ).rejects.toThrow();
  expect(writer).toHaveBeenCalledTimes(1);
  expect(review).toHaveBeenCalledWith(
    expect.any(Array),
    expect.objectContaining({ next: 'review' }),
  );
});
