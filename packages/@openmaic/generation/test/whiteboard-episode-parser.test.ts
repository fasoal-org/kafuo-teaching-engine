import { describe, expect, it, vi } from 'vitest';
import { whiteboardEpisodeIssues } from '@openmaic/dsl';
import type { SceneOutline } from '../src/outline-types.js';
import { kafuoTeacherIdentityFor } from '../src/teacher-identity.js';
import { withActionsCorrection } from '../src/scene-generator.js';
import {
  parseWhiteboardEpisodeResponse,
  type WhiteboardEpisodeParseOptions,
} from '../src/whiteboard-episode-parser.js';
import { compactWriterBoard, writeWhiteboardEpisode } from '../src/whiteboard-writer.js';

const options: WhiteboardEpisodeParseOptions = {
  episodeId: 'episode',
  language: 'ar-SA',
  approvedSourceRefs: new Set(['figure']),
};

const write = { op: 'write', x: 30, y: 40, text: '12.5 H2O [Na]' };

function response(ops: unknown[] = [write]) {
  return {
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: {
      episodeId: 'episode',
      lang: 'ar-SA',
      title: 'ميزان المعادلة',
      steps: [
        {
          title: 'طرفا المعادلة',
          say: 'ونربط، فنربط الطرفين.',
          sentences: [{ id: 'teacher', text: 'ونربط، فنربط الطرفين.' }],
          ops,
        },
      ],
    },
  };
}

const shape = { op: 'rect', id: 'shape', x: 1, y: 1, w: 5, h: 5 };
const formula = { op: 'equation', id: 'equation', x: 15, y: 30, latex: '\\frac{x^2}{3}' };
const teachingCue = { sentenceId: 'teacher', text: 'نربط', occurrence: 2 };
const report = {
  type: 'scientific_issue_report',
  category: 'formula_or_calculation_error',
  suspectedContent: 'x + 1 = 1',
  proposedCorrection: 'x = 0',
  explanation: 'Subtract one on both sides.',
  sourceUnitIds: ['unit-1'],
};

const outline: SceneOutline = {
  id: 'outline',
  type: 'whiteboard-episode',
  title: 'ميزان المعادلة',
  description: 'اربط طرفي المعادلة',
  keyPoints: ['التساوي'],
  order: 0,
  teachingRole: 'worked_example',
  narrationBeats: ['يشرح المساواة'],
  boardNeeds: ['شكل ميزان'],
  cameraNeeds: ['الكفتان'],
};

describe('native episode response', () => {
  it('accepts board revision 2 only after trusted linked placement', () => {
    const value = response();
    const trusted = { ...options, penGestures: true, guidedBoard: true, boardLinks: true };
    const raw = (boardRevision?: number) => JSON.stringify({
      ...value,
      program: { ...value.program, penGestures: true, guidedBoard: true, boardRevision },
    });
    expect(parseWhiteboardEpisodeResponse(raw(), trusted).content.program.boardRevision).toBeUndefined();
    expect(() => parseWhiteboardEpisodeResponse(raw(2), trusted)).toThrow(/board revision/);
    expect(() => parseWhiteboardEpisodeResponse(raw(2), {
      ...trusted, boardLinks: false, boardRevision: 2,
    })).toThrow(/board revision/);
    const current = { ...trusted, boardRevision: 2 as const };
    expect(() => parseWhiteboardEpisodeResponse(raw(3), current)).toThrow();
    expect(parseWhiteboardEpisodeResponse(raw(2), current).content.program.boardRevision).toBe(2);
  });

  const image = { op: 'image', id: 'image', x: 0, y: 0, w: 40, h: 20, src: 'figure' };
  const overflow = { x: 0.9, y: 0.8, w: 0.2, h: 0.3 };
  it.each([
    [{ ...write, groupId: 'private' }, 'GROUP_ID_FORMAT', 'groupId'],
    [{ op: 'refer', ids: ['id'], groupId: 'wbg_3' }, 'GROUP_ID_NOT_ALLOWED', 'groupId'],
    [{ ...write, color: 'private' }, 'COLOR_INVALID', 'color'],
    [{ ...shape, fill: 'private' }, 'FILL_INVALID', 'fill'],
    [{ op: 'line', x1: 0, x2: 1, y1: 0, y2: 1, arrow: 'private' }, 'ARROW_INVALID', 'arrow'],
    [{ ...write, x: 'private', color: 'private' }, 'NUMBER_NOT_FINITE', 'x'],
    [{ ...write, size: 0 }, 'SIZE_NONPOSITIVE', 'size'],
    [{ ...image, crop: null }, 'CROP_NULL_PLACEHOLDER', 'crop'],
    [{ ...image, crop: overflow }, 'CROP_OUT_OF_RANGE', 'crop'],
    [{ op: 'laser', target: 'label', focus: overflow }, 'FOCUS_OUT_OF_RANGE', 'focus'],
    [{ op: 'table', x: 0, y: 0, rows: [['a'], [42]] }, 'TABLE_SHAPE_INVALID', 'rows'],
    [{ op: 'table', x: 0, y: 0, rows: [['a'], ['b', 'c']] }, 'TABLE_ROW_WIDTH_MISMATCH', 'rows'],
  ] as const)(
    'attributes the first rule without changing the public rejection %s',
    (bad, subReason, field) => {
      expect(() =>
        parseWhiteboardEpisodeResponse(JSON.stringify(response([write, bad])), options),
      ).toThrowError(
        expect.objectContaining({
          code: 'WHITEBOARD_WRITER_INVALID_PROGRAM',
          path: '/program/steps/0/ops/1',
          failure: expect.objectContaining({ subReason, field, operation: bad.op }),
        }),
      );
    },
  );
  it('keeps a malformed step distinct from an operation', () => {
    const input = response();
    expect(() =>
      parseWhiteboardEpisodeResponse(
        JSON.stringify({ ...input, program: { ...input.program, steps: ['private'] } }),
        options,
      ),
    ).toThrowError(
      expect.objectContaining({
        path: '/program/steps/0',
        failure: { subReason: 'STEP_SHAPE_INVALID', field: 'steps' },
      }),
    );
  });

  function parsePart(ops: unknown[], text = 'الطرفين.') {
    const input = response();
    const steps = [{ title: 'الميزان', sentences: [{ id: 'teacher', parts: [{ text, ops }] }] }];
    const raw = JSON.stringify({ ...input, program: { ...input.program, steps } });
    return parseWhiteboardEpisodeResponse(raw, options).content.program.steps[0]!;
  }

  it('overwrites only nested cues for simultaneous operations in a spoken part', () => {
    const step = parsePart([
      { ...shape, cue: 'same' },
      { op: 'laser', target: 'shape', cue: { sentenceId: 'other', text: 'elsewhere' } },
    ]);
    const cue = { sentenceId: 'teacher', text: 'الطرفين', occurrence: 1 };
    expect(step.ops).toEqual([
      { ...shape, cue },
      { op: 'laser', target: 'shape', cue },
    ]);
  });

  it('still validates each operation and its spoken word when replacing a redundant cue', () => {
    expect(() => parsePart([null])).toThrow('Each spoken part operation must be an object');
    expect(() => parsePart([{ ...shape, cue: teachingCue }], '…')).toThrow(
      'Anchor operations to a spoken word',
    );
    for (const op of [{ ...shape, w: 'bad' }, { ...write, unknown: true }, { op: 'laser' }]) {
      expect(() => parsePart([{ ...op, cue: teachingCue }])).toThrow(
        expect.objectContaining({ code: 'WHITEBOARD_WRITER_INVALID_PROGRAM' }),
      );
    }
  });

  it('parses every documented operation and erase selector through C1 without losing authored order', () => {
    const ops = [
      write,
      { op: 'line', id: 'line', x1: 15, y1: 20, x2: 35, y2: 24, arrow: 'both' },
      shape,
      { op: 'ellipse', id: 'ellipse', cx: 80, cy: 65, rx: 28, ry: 25, rotate: 12 },
      { op: 'path', id: 'path', d: 'M 0 0 L 40 40' },
      {
        op: 'widget',
        id: 'widget',
        kind: 'supply-demand',
        params: { labels: ['S', 'D'] },
        expect: {},
      },
      { ...formula, anchor: 'end', cue: teachingCue },
      {
        op: 'table',
        id: 'table',
        x: 12,
        y: 13,
        rows: [
          ['x', 'y'],
          ['1', '2'],
        ],
      },
      { op: 'connector', id: 'connector', from: 'shape', to: 'equation', relation: 'logical' },
      { op: 'transform', kind: 'geometric', target: 'shape', dx: 50 },
      { op: 'transform', kind: 'equivalence', target: 'equation', latex: 'y^2' },
      { op: 'image', id: 'image', x: 50, y: 60, w: 180, h: 80, src: 'figure', alt: 'ميزان' },
      { op: 'refer', ids: ['shape', 'equation'], cue: teachingCue },
      { op: 'erase', ids: ['line'] },
      { op: 'erase', region: { x: 1, y: 1, w: 5, h: 5 } },
      { op: 'erase', all: true },
    ];
    const answer = '```json\n' + JSON.stringify(response(ops)) + '\n```';
    const result = parseWhiteboardEpisodeResponse(answer, options);
    expect(whiteboardEpisodeIssues(result.content)).toEqual([]);
    const returned = result.content.program.steps[0]!.ops;
    expect(returned.map(({ op }) => op)).toEqual(ops.map(({ op }) => op));
    expect(returned.slice(1)).toEqual(ops.slice(1));
  });

  it('fills only absent IDs deterministically without stealing authored or predecessor IDs', () => {
    const input = response([write, { ...shape, id: 'episode-step-1-object-1' }]);
    delete (input.program as Partial<typeof input.program>).episodeId;
    const step = input.program.steps[0]!;
    step.sentences.push({ text: 'الميزان متساوٍ.' } as (typeof step.sentences)[number]);
    step.say = step.sentences.map((sentence) => sentence.text).join(' ');
    const parserOptions = { ...options, predecessorObjectIds: ['episode-step-1-object-1-2'] };
    const output = parseWhiteboardEpisodeResponse(JSON.stringify(input), parserOptions);
    expect(parseWhiteboardEpisodeResponse(JSON.stringify(input), parserOptions)).toEqual(output);
    expect(output.content.program.steps[0]).toMatchObject({
      id: 'episode-step-1',
      sentences: [{ id: 'teacher' }, { id: 'episode-step-1-sentence-2' }],
      ops: [{ id: 'episode-step-1-object-1-3' }, { id: 'episode-step-1-object-1' }],
    });
  });

  it('derives the speech copy without losing words or accepting contradictory speech', () => {
    const input = response();
    const step = input.program.steps[0]!;
    step.sentences = [
      { id: 'a', text: 'أولًا.' },
      { id: 'b', text: 'ثانيًا.' },
    ];
    const parse = () =>
      parseWhiteboardEpisodeResponse(JSON.stringify(input), options).content.program.steps[0]!;
    expect(parse).toThrow(/say/);
    step.say = 'أولًا.   ثانيًا.';
    expect(parse().say).toBe('أولًا. ثانيًا.');
    Reflect.deleteProperty(step, 'say');
    expect(parse().say).toBe('أولًا. ثانيًا.');
    step.sentences = [];
    expect(parse().say).toBe('');
  });

  it('fills a uniquely forced later occurrence without changing text, order or explicit anchors', () => {
    const last = { sentenceId: 'teacher', text: 'نرسم' };
    const input = response([
      { ...shape, cue: { sentenceId: 'teacher', text: 'الميل' } },
      { op: 'laser', target: 'shape', cue: last },
    ]);
    const step = input.program.steps[0]!;
    step.say = step.sentences[0]!.text = 'نرسم المستقيم ثم نحدد الميل ونرسم نقطة ثانية.';
    const parse = () =>
      parseWhiteboardEpisodeResponse(JSON.stringify(input), options).content.program.steps[0]!;
    expect(parse()).toMatchObject({
      say: step.say,
      sentences: step.sentences,
      ops: [{ op: 'rect' }, { op: 'laser', cue: { ...last, occurrence: 2 } }],
    });
    Object.assign(last, { occurrence: 1 });
    expect(parse).toThrow(expect.objectContaining({ code: 'WHITEBOARD_NARRATION_ORDER' }));
    Reflect.deleteProperty(last, 'occurrence');
    step.say = step.sentences[0]!.text += ' ثم نرسم مرة أخرى.';
    expect(parse).toThrow(expect.objectContaining({ code: 'WHITEBOARD_NARRATION_ORDER' }));
  });

  it('fills only an absent, single-sentence cue owner and still requires a real anchor', () => {
    const cue: { text: string; sentenceId?: string } = { text: 'الطرفين' };
    const input = response([{ ...shape, cue }]);
    const parse = () =>
      parseWhiteboardEpisodeResponse(JSON.stringify(input), options).content.program.steps[0]!;
    expect(parse().ops[0]!.cue).toEqual({ text: 'الطرفين', sentenceId: 'teacher' });
    cue.sentenceId = 'someone-else';
    expect(parse).toThrow();
    delete cue.sentenceId;
    cue.text = 'مفقود';
    expect(parse).toThrow();
    cue.text = 'الطرفين';
    const step = input.program.steps[0]!;
    step.sentences.push({ id: 'more', text: 'مرة أخرى.' });
    step.say += ' مرة أخرى.';
    expect(parse).toThrow();
  });

  it('rejects backwards Arabic cues even when every anchor resolves individually', () => {
    const input = response([
      { ...formula, cue: teachingCue },
      shape,
      { op: 'laser', target: 'shape', cue: { sentenceId: 'teacher', text: 'نربط' } },
    ]);
    expect(() => parseWhiteboardEpisodeResponse(JSON.stringify(input), options)).toThrow(
      expect.objectContaining({
        code: 'WHITEBOARD_NARRATION_ORDER',
        path: '/program/steps/0/ops/2/cue',
      }),
    );
  });

  it.each<[string, unknown[], string]>([
    [
      'invalid image box',
      [{ op: 'image', x: 1, y: 2, w: 0, h: 3, src: 'figure' }],
      'WHITEBOARD_WRITER_INVALID_PROGRAM',
    ],
    [
      'unsupported operation',
      [{ op: 'wb_spotlight', id: 'lost' }],
      'WHITEBOARD_WRITER_INVALID_PROGRAM',
    ],
    [
      'malformed table',
      [{ op: 'table', x: 0, y: 0, rows: [['x', 'y'], ['z']] }],
      'WHITEBOARD_WRITER_INVALID_PROGRAM',
    ],
    ['clock field', [{ ...formula, startMs: 15 }], 'WHITEBOARD_WRITER_INVALID_PROGRAM'],
    ['nonboolean style', [{ ...write, underline: 'true' }], 'WHITEBOARD_WRITER_INVALID_PROGRAM'],
    [
      'wrong erase selector',
      [{ op: 'erase', all: true, region: null }],
      'WHITEBOARD_WRITER_INVALID_PROGRAM',
    ],
    [
      'bad occurrence',
      [{ ...formula, cue: { ...teachingCue, occurrence: 3 } }],
      'WHITEBOARD_WRITER_INVALID_PROGRAM',
    ],
    [
      'unapproved asset',
      [{ op: 'image', x: 4, y: 4, w: 10, h: 10, src: 'held' }],
      'WHITEBOARD_WRITER_UNAPPROVED_IMAGE',
    ],
    [
      'source marker on board',
      [{ ...write, text: '[[CONTENT_UNIT given]]' }],
      'WHITEBOARD_WRITER_INTERNAL_LEAK',
    ],
    [
      'missing anchored whole word',
      [{ ...formula, cue: { ...teachingCue, text: 'نربطها' } }],
      'WHITEBOARD_WRITER_INVALID_PROGRAM',
    ],
  ])('refuses the full output for %s', (_name, ops, code) => {
    expect(() =>
      parseWhiteboardEpisodeResponse(JSON.stringify(response([write, ...ops])), options),
    ).toThrow(expect.objectContaining({ code }));
  });

  it.each([
    JSON.stringify(response()).slice(0, -1),
    JSON.stringify(response()) + ' not part of the response',
    JSON.stringify(response()) + JSON.stringify(response()),
  ])('refuses partial or surplus JSON instead of repairing into a smaller program', (raw) => {
    expect(() => parseWhiteboardEpisodeResponse(raw, options)).toThrow(
      expect.objectContaining({ code: 'WHITEBOARD_WRITER_INVALID_JSON' }),
    );
  });

  it('preserves cue text and speech while applying the caller’s visible numeral normalization', () => {
    const parsed = parseWhiteboardEpisodeResponse(
      JSON.stringify(
        response([
          write,
          {
            ...formula,
            cue: teachingCue,
          },
        ]),
      ),
      {
        ...options,
        normalizeText: (text) => text.replace('12.5', '١٢٫٥'),
      },
    );
    const step = parsed.content.program.steps[0]!;
    expect(step.say).toBe(response().program.steps[0]!.say);
    expect(step.ops).toMatchObject([
      { text: '١٢٫٥ H2O [Na]' },
      { latex: formula.latex, cue: teachingCue },
    ]);
  });

  it('returns permitted SCI-02 only on its private channel, with source references from this prompt', () => {
    const raw = JSON.stringify({ ...response(), scientificIssueReports: [report] });
    const parsed = parseWhiteboardEpisodeResponse(raw, {
      ...options,
      scientificIssueReporting: true,
      allowedReportUnitIds: new Set(['unit-1']),
    });
    expect(parsed.scientificIssueReports).toEqual([
      expect.objectContaining({ sourceUnitIds: ['unit-1'] }),
    ]);
    expect(parsed.content).not.toHaveProperty('scientificIssueReports');
    expect(() => parseWhiteboardEpisodeResponse(raw, options)).toThrow(
      expect.objectContaining({ code: 'WHITEBOARD_WRITER_INVALID_REPORT' }),
    );
    expect(() =>
      parseWhiteboardEpisodeResponse(raw, { ...options, scientificIssueReporting: true }),
    ).toThrow(expect.objectContaining({ code: 'WHITEBOARD_WRITER_INVALID_REPORT' }));
  });
});

describe('one native Writer attempt', () => {
  it('keeps the legacy correction message byte-identical', () => {
    expect(withActionsCorrection('Original', 'Fix')).toBe(
      'Original\n\n---\n\n## Correction Required\n\nYour previous answer was REJECTED by validation:\n\nFix\n\nAnswer again with the complete JSON array, fixing every issue above.',
    );
  });
  it('preserves all live drawings, transforms, uncertain erasures and partial IDs in a compact prefix', async () => {
    const board = [
      {
        episodeId: 'a',
        id: 'shape',
        drawing: { ...shape, op: 'rect' as const },
        offset: { x: -3, y: 1 },
      },
      {
        episodeId: 'a',
        id: 'equation',
        drawing: { ...formula, op: 'equation' as const },
        replacement: { latex: 'x=2' },
      },
      { episodeId: 'b', id: 'uncertain', needsMeasurement: true as const },
      { episodeId: 'a', id: 'label', drawing: { ...write, op: 'write' as const, id: 'label' } },
    ];
    const encoded = compactWriterBoard(board);
    expect(encoded.length).toBeLessThan(JSON.stringify(board, null, 2).length);
    const runs = JSON.parse(encoded);
    expect(runs.map((run: { episodeId: string }) => run.episodeId)).toEqual(['a', 'b', 'a']);
    expect(
      runs.flatMap((run: { episodeId: string; objects: typeof board }) =>
        run.objects.map((item) => ({
          ...item,
          episodeId: run.episodeId,
          id: item.id ?? item.drawing?.id,
        })),
      ),
    ).toEqual(board);
    const call = vi.fn().mockResolvedValue(JSON.stringify(response()));
    await writeWhiteboardEpisode(outline, call, { ...options, predecessorBoard: board });
    const user = call.mock.calls[0]![2];
    expect(user.indexOf(encoded)).toBeGreaterThan(0);
    expect(user.indexOf(encoded)).toBeLessThan(user.indexOf('Episode ID:'));
    expect(user).toContain('needsMeasurement');
  });

  it('keeps one teacher across subjects and varies only the expertise in the native prompt', async () => {
    async function persona(subjectCode?: string, version = 'g5.v16') {
      const call = vi.fn().mockResolvedValue(JSON.stringify(response()));
      await writeWhiteboardEpisode(outline, call, {
        ...options,
        subjectCode,
        flowContext: {
          teachingModelKey: 'g5',
          teachingModelVersion: version,
          stageKey: 'outcome_visual_explanations',
          flowIndex: 1,
          instructions: 'Teach the concept.',
        },
      });
      const system: string = call.mock.calls[0]![1];
      return system.split('Your mission is')[0]!;
    }
    const math = await persona('MATH');
    const mathField = 'Mathematics and Mathematics Education';
    expect(math).toContain('You specialize in ' + mathField);
    for (const [code, field] of Object.entries({
      PHYSICS: 'Physics and Physics Education',
      BIOLOGY: 'Biology and Biology Education',
      CHEMISTRY: 'Chemistry and Chemistry Education',
      ENGLISH: 'English and English Language Education',
      ARABIC: 'Arabic and Arabic Language Education',
      SOCIAL_STUDIES: 'Social Studies and Social Studies Education',
    })) {
      expect(await persona(code)).toBe(math.replace(mathField, field));
    }
    for (const phrase of [
      'Subject Matter Knowledge (SMK)',
      'General Pedagogical Knowledge (GPK)',
      'Pedagogical Content Knowledge (PCK)',
      'established research in learning science and your subject’s educational discipline',
      'charismatic, naturally funny, witty, playful, passionate, curious, expressive, spontaneous and confident',
      'Actively notice and create funny moments in what you teach',
      'warm, patient, supportive, empathetic, approachable and encouraging',
      'Vary your energy, emotion and delivery',
      'Saudi cultural context',
      'professional, scientifically accurate and intellectually honest',
      'Base every teaching decision on',
      'Ground academic claims in approved sources within the assigned curriculum',
      'Non-instructional humor and imagined situations need no source',
    ])
      expect(math.split(phrase), phrase).toHaveLength(2);
    expect(await persona(' math ')).toBe(math);
    expect(await persona('unknown')).toBe(await persona());
    expect(await persona()).toBe(math.replace(mathField, 'the subject you teach and its pedagogy'));
    expect(await persona('MATH', 'g5.v15')).not.toContain('the same teacher across lessons');
  });

  it('keeps the voice inside the standalone persona only for the selected spoken register', () => {
    const speech = { language: 'arabic', register: 'saudi-white-spoken' } as const;
    const curriculum = { name: 'Saudi National Curriculum' };
    const forGrade = (name: string) =>
      kafuoTeacherIdentityFor('g5.v16', 'MATH', speech, { curriculum, level: { name } })!.core;
    const math = forGrade('Grade 10');
    expect(forGrade('Grade 8')).toBe(math.replace('Grade 10', 'Grade 8'));
    expect(kafuoTeacherIdentityFor('g5.v16', 'MATH', speech, { curriculum })!.core).toBe(
      math.replace('Grade 10', 'the assigned grade'),
    );
    expect(math).not.toMatch(/genuinely amusing moment|each suitable explanation|\(SMK\) for/);
    expect(math.split('اللهجة النجدية المعاصرة')).toHaveLength(2);
    expect(math.match(/calculations, and proofs/g)).toHaveLength(1);
    expect(math).not.toMatch(
      /Board operations|Teaching Model Flow|Delivery examples only|written whiteboard|شقق مفروشة|مربّعين جنب بعض/,
    );
    for (const phrase of [
      'Mathematics and Mathematics Education',
      'the official Saudi Ministry of Education curriculum for Grade 10',
      'Subject Matter Knowledge (SMK)',
      'General Pedagogical Knowledge (GPK)',
      'Pedagogical Content Knowledge (PCK)',
      'Learning Science and Mathematics Education',
      'professional judgment',
      'magnetic classroom presence',
      'naturally funny, witty, and playful',
      'emerge naturally as a coherent whole, without trying to demonstrate every trait',
      'personification, comic exaggeration, self-deprecating humor, imagined situations, and callbacks',
      'Never mock learners or make their mistakes the target of humor, joke about religion, or reveal or hint at protected answers.',
      'Distinguish rhetorical questions, thinking questions, and interactive assessments.',
      'genuine thinking time before revealing permitted answers',
      'acknowledge students’ efforts, reassure anyone still unsure',
      'Respond to actual student input when available, without inventing responses or assuming understanding.',
      'Avoid scripted transitions, repetitive patterns, artificial hesitation, and unnecessary filler.',
      'Saudi cultural context',
      'modern Najdi Saudi Arabic',
      'Address students collectively using natural, inclusive plural forms appropriate for both boys and girls.',
      'Maintain your natural personality, spontaneity, student engagement, and Najdi speech even during complex technical explanations, calculations, and proofs, while keeping every step accurate and clear.',
      'natural Najdi grammar, vocabulary, and sentence structure',
      'Never imitate Najdi by adding Saudi words to formal Arabic.',
      'official textbook definitions and authorized quotations verbatim, then immediately resume natural Najdi speech',
      'Ground academic claims in approved sources within the assigned curriculum',
      'creative freedom in humor, storytelling, and imagined situations',
      'Respect assessment boundaries and student dignity',
    ])
      expect(math, phrase).toContain(phrase);
    for (const identity of [
      kafuoTeacherIdentityFor('g5.v16', 'MATH'),
      kafuoTeacherIdentityFor('g5.v16', 'MATH', { ...speech, register: 'msa' }),
      kafuoTeacherIdentityFor('g5.v16', 'PHYSICS', speech),
    ]) {
      expect(identity!.core).not.toContain('magnetic classroom presence');
      expect(identity!.core).not.toContain('Never imitate Najdi');
    }
    expect(kafuoTeacherIdentityFor('g5.v16', 'MATH')!.core).not.toContain('Najdi');
    const english = kafuoTeacherIdentityFor('g5.v16', 'ENGLISH', { language: 'other' })!.core;
    expect(english).not.toMatch(/Najdi|اللهجة النجدية/);
    const arabic = kafuoTeacherIdentityFor('g5.v16', 'ARABIC', {
      ...speech,
      register: 'msa',
    })!.core;
    expect(arabic).toContain('Modern Standard Arabic');
    expect(arabic).not.toMatch(/Najdi|اللهجة النجدية/);
    expect(kafuoTeacherIdentityFor('g5.v15', 'MATH', speech)).toBeNull();
  });

  it('uses the actual native prompt with the scene-actions route and no fallback model call', async () => {
    const call = vi.fn().mockResolvedValue(JSON.stringify(response()));
    await expect(
      writeWhiteboardEpisode(outline, call, {
        ...options,
        predecessorBoard: [{ id: 'prior' }],
        approvedSourceAssets: [{ ref: 'figure' }],
        correctiveContext: 'Use the second occurrence.',
      }),
    ).resolves.toMatchObject({ content: { type: 'whiteboard-episode' } });
    expect(call).toHaveBeenCalledOnce();
    const [stage, system, user] = call.mock.calls[0]!;
    expect(stage).toBe('scene-actions');
    expect(system).toContain('Return only one JSON object');
    for (const text of [
      'prior',
      'شكل ميزان',
      'يشرح المساواة',
      'Use the second occurrence.',
      'complete JSON object',
    ]) {
      expect(user).toContain(text);
    }
  });

  it('does not call the model for a slide outline', async () => {
    const call = vi.fn();
    await expect(
      writeWhiteboardEpisode({ ...outline, type: 'slide' }, call, options),
    ).rejects.toMatchObject({
      code: 'WHITEBOARD_WRITER_WRONG_EPISODE',
    });
    expect(call).not.toHaveBeenCalled();
  });
});

it('expands consecutive shared cues without aliasing or losing occurrence', () => {
  const parse = (ops: unknown[]) =>
    parseWhiteboardEpisodeResponse(JSON.stringify(response(ops)), options).content.program.steps[0]!
      .ops;
  const first = { ...shape, cue: { text: teachingCue.text, occurrence: 2 } };
  const ops = parse([first, { ...write, cue: 'same' }, { ...formula, cue: 'same' }]);
  expect(ops.map((op) => op.cue)).toEqual([teachingCue, teachingCue, teachingCue]);
  expect(ops[0]!.cue).not.toBe(ops[1]!.cue);
  expect(() => parse([{ ...write, cue: 'same' }])).toThrow();
  expect(() => parse([first, write, { ...formula, cue: 'same' }])).toThrow();
  expect(() =>
    parse([
      { ...shape, cue: { text: 'absent' } },
      { ...write, cue: 'same' },
    ]),
  ).toThrow();
});
