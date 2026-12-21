// Mathematics teaching experience plan (20 Dec 2026), Phase 5. The drawing patterns the
// `math-board-2` board text names are written here as native replies and read by the
// existing parser and the existing board checker. Nothing in either is changed: these
// fixtures show that every pattern and every fallback is a form the system already accepts.
import type { WhiteboardEpisodeContent } from '@openmaic/dsl';
import { parseWhiteboardEpisodeResponse } from '@openmaic/generation';
import { describe, expect, it } from 'vitest';
import { checkWhiteboardEpisode } from '@/lib/server/teaching-package/whiteboard-episode/checker';
import { WHITEBOARD_CHECKER_CODES as CODE } from '@/lib/server/teaching-package/whiteboard-episode/checker-codes';

type Op = Record<string, unknown>;
type Part = { text: string; ops?: Op[] };

const say = (text: string, ...ops: Op[]): Part => (ops.length ? { text, ops } : { text });
let counter = 0;
const step = (title: string, ...sentences: Part[][]) => ({
  id: 'step-' + ++counter,
  title,
  sentences: sentences.map((parts, i) => ({ id: 'sentence-' + counter + '-' + i, parts })),
});
const reply = (episodeId: string, title: string, steps: ReturnType<typeof step>[]) =>
  JSON.stringify({
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: { episodeId, lang: 'ar-SA', title, steps },
  });

const figure = '/approved/lesson-225/src_10';

function read(
  raw: string,
  episodeId: string,
  predecessors: readonly WhiteboardEpisodeContent[] = [],
) {
  const { content } = parseWhiteboardEpisodeResponse(raw, {
    episodeId,
    language: 'ar-SA',
    approvedSourceRefs: new Set([figure]),
    predecessorObjectIds: predecessors.flatMap((episode) =>
      episode.program.steps.flatMap((s) => s.ops.flatMap((op) => ('id' in op ? [op.id] : []))),
    ),
  });
  const { findings } = checkWhiteboardEpisode(content, { predecessors });
  return { content, errors: findings.filter((finding) => finding.severity === 'error') };
}

const kinds = (content: WhiteboardEpisodeContent) =>
  content.program.steps.flatMap((s) => s.ops.map((op) => op.op));

// S2 of the plan, as the predecessor whose statement box later episodes refer to.
const definition = () =>
  reply('definition', 'تعريف المتباينة', [
    step(
      'التعريف',
      [
        say(
          'نقرا التعريف كامل.',
          { op: 'rect', id: 'def-box', x: 860, y: 60, w: 680, h: 190 },
          {
            op: 'write',
            id: 'def-text',
            x: 1200,
            y: 90,
            size: 32,
            anchor: 'middle',
            text: 'لأي عددين حقيقيين a و b:\na > b إذا وفقط إذا وجد عدد موجب c\nبحيث a = b + c',
          },
        ),
      ],
      [
        say('يعني إيه تساوي بي زائد عدد موجب.', {
          op: 'equation',
          id: 'def-eq',
          x: 200,
          y: 100,
          latex: 'a = b + c',
        }),
      ],
    ),
  ]);

describe('S3: properties, a linking term and a prediction', () => {
  const raw = reply('properties', 'خصائص المتباينة', [
    step('الخصائص', [
      say('هذي خصائص المتباينة كما في الكتاب.', {
        op: 'table',
        id: 'props',
        x: 760,
        y: 80,
        size: 30,
        rows: [
          ['الخاصية', 'الصيغة'],
          ['التعدي', 'a < b , b < c'],
          ['الجمع', 'a > b'],
          ['الطرح', 'a > b'],
        ],
      }),
    ]),
    step(
      'التعدي بأرقام',
      [
        say('نجرّبها بأرقام:'),
        say('اثنين أصغر من ثلاثة،', { op: 'equation', id: 't1', x: 160, y: 120, latex: '2 < 3' }),
        say('وثلاثة أصغر من خمسة.', { op: 'equation', id: 't2', x: 260, y: 220, latex: '3 < 5' }),
      ],
      [
        say('الثلاثة هي اللي ربطت بينهم.', {
          op: 'ellipse',
          id: 'link-3',
          cx: 275,
          cy: 190,
          rx: 46,
          ry: 96,
          color: 'blue',
        }),
      ],
      [
        say('فنقدر نقول مباشرة:'),
        say(
          'اثنين أصغر من خمسة.',
          { op: 'erase', ids: ['link-3'] },
          { op: 'equation', id: 't3', x: 160, y: 340, latex: '2 < 5', color: 'green' },
        ),
      ],
    ),
    step(
      'سؤال قبل النتيجة',
      [say('خمسة أكبر من اثنين.', { op: 'equation', id: 'a1', x: 160, y: 480, latex: '5 > 2' })],
      [
        say('لو زدنا ثلاثة على الطرفين،'),
        say('أي واحد أكبر؟', {
          op: 'equation',
          id: 'a2',
          x: 160,
          y: 570,
          latex: '5 + 3 \\;\\; ? \\;\\; 2 + 3',
        }),
      ],
    ),
    step('النتيجة', [
      say('ثمانية أكبر من خمسة.', {
        op: 'equation',
        id: 'a3',
        x: 160,
        y: 660,
        latex: '8 > 5',
        color: 'green',
      }),
    ]),
  ]);

  it('is a valid program on the existing operations', () => {
    const { content, errors } = read(raw, 'properties');
    expect(errors).toEqual([]);
    expect(new Set(kinds(content))).toEqual(new Set(['table', 'equation', 'ellipse', 'erase']));
  });

  it('keeps the result out of the step that asks for the prediction', () => {
    const { content } = read(raw, 'properties');
    const question = content.program.steps[2]!;
    expect(question.ops.map((op) => ('id' in op ? op.id : op.op))).toEqual(['a1', 'a2']);
    expect(JSON.stringify(question)).not.toContain('8 > 5');
    expect(content.program.steps[3]!.ops).toMatchObject([{ id: 'a3', color: 'green' }]);
  });

  it('accepts the fallback: equation rows with labels instead of one table', () => {
    const rows = ['التعدي', 'الجمع', 'الطرح'].flatMap((label, i) => [
      {
        op: 'write',
        id: 'row-label-' + i,
        x: 1300,
        y: 100 + i * 110,
        text: label,
        anchor: 'middle',
      },
      { op: 'equation', id: 'row-eq-' + i, x: 760, y: 100 + i * 110, latex: 'a > b' },
      { op: 'line', id: 'row-rule-' + i, x1: 700, y1: 180 + i * 110, x2: 1500, y2: 180 + i * 110 },
    ]);
    const fallback = reply('properties', 'خصائص المتباينة', [
      step('الخصائص', [say('نكتب الخصائص صف صف.', ...rows)]),
    ]);
    expect(read(fallback, 'properties').errors).toEqual([]);
  });
});

describe('S4: a schematic the text fully specifies, with a carried statement box', () => {
  const raw = reply('exterior', 'متباينة الزاوية الخارجية', [
    step('نص النظرية', [
      say(
        'نقرا النظرية كاملة.',
        { op: 'rect', id: 'ext-box', x: 860, y: 420, w: 680, h: 150 },
        {
          op: 'write',
          id: 'ext-text',
          x: 1200,
          y: 445,
          size: 32,
          anchor: 'middle',
          text: 'قياس الزاوية الخارجية لمثلث أكبر من قياس\nأي من الزاويتين الداخليتين البعيدتين عنها',
        },
      ),
    ]),
    step(
      'الشكل',
      [
        say(
          'نرسم مثلث',
          { op: 'line', id: 'tri-a', x1: 160, y1: 860, x2: 520, y2: 860 },
          { op: 'line', id: 'tri-b', x1: 520, y1: 860, x2: 380, y2: 620 },
          { op: 'line', id: 'tri-c', x1: 380, y1: 620, x2: 160, y2: 860 },
        ),
        say('ونمدّ ضلع.', {
          op: 'line',
          id: 'ext-ray',
          x1: 520,
          y1: 860,
          x2: 740,
          y2: 860,
          arrow: true,
        }),
      ],
      [
        say(
          'هذي الزاوية الخارجية،',
          {
            op: 'path',
            id: 'arc-1',
            d: 'M 580 860 A 60 60 0 0 0 490 808',
            color: 'blue',
          },
          { op: 'write', id: 'lab-1', x: 596, y: 780, text: '1', size: 32, color: 'blue' },
        ),
        say(
          'وهذي البعيدتين عنها.',
          { op: 'path', id: 'arc-2', d: 'M 357 645 A 34 34 0 0 0 397 649' },
          { op: 'write', id: 'lab-2', x: 370, y: 670, text: '2', size: 32 },
          { op: 'path', id: 'arc-3', d: 'M 210 860 A 50 50 0 0 0 194 823' },
          { op: 'write', id: 'lab-3', x: 226, y: 806, text: '3', size: 32 },
        ),
      ],
    ),
    step(
      'من التعريف',
      [
        say('قياس الخارجية يساوي مجموع البعيدتين.', {
          op: 'equation',
          id: 'ext-eq',
          x: 860,
          y: 640,
          latex: 'm\\angle 1 = m\\angle 2 + m\\angle 3',
        }),
      ],
      [
        say('نرجع للتعريف اللي في الصندوق،', { op: 'refer', ids: ['def-box'] }),
        say(
          'فالأول أكبر.',
          {
            op: 'equation',
            id: 'ext-r1',
            x: 860,
            y: 740,
            latex: 'm\\angle 1 > m\\angle 2',
            color: 'green',
          },
          {
            op: 'equation',
            id: 'ext-r2',
            x: 860,
            y: 830,
            latex: 'm\\angle 1 > m\\angle 3',
            color: 'green',
          },
        ),
      ],
    ),
  ]);

  it('is valid on a board that carries the earlier definition box', () => {
    const before = read(definition(), 'definition');
    expect(before.errors).toEqual([]);
    const { content, errors } = read(raw, 'exterior', [before.content]);
    expect(errors).toEqual([]);
    expect(new Set(kinds(content))).toEqual(
      new Set(['rect', 'write', 'line', 'path', 'equation', 'refer']),
    );
  });

  it('still refuses a reference to a statement box that is no longer live', () => {
    const erased = reply('definition', 'تعريف المتباينة', [
      step(
        'التعريف',
        [say('نقرا التعريف.', { op: 'rect', id: 'def-box', x: 860, y: 60, w: 680, h: 190 })],
        [say('نمسح الصندوق.', { op: 'erase', ids: ['def-box'] })],
      ),
    ]);
    const before = read(erased, 'definition');
    expect(before.errors).toEqual([]);
    expect(read(raw, 'exterior', [before.content]).errors.map((finding) => finding.code)).toEqual([
      CODE.REFERENCE_NOT_LIVE,
    ]);
  });

  it('accepts the fallback: the book image whole, parts named aloud, no focus', () => {
    const fallback = reply('exterior', 'متباينة الزاوية الخارجية', [
      step('الشكل', [
        say('هذا شكل الكتاب.', {
          op: 'image',
          id: 'ext-fig',
          x: 160,
          y: 560,
          w: 520,
          h: 320,
          src: figure,
          alt: 'مثلث وزاويته الخارجية',
        }),
        say('الزاوية واحد خارجية، والاثنين والثلاثة بعيدتين عنها.', {
          op: 'spotlight',
          target: 'ext-fig',
        }),
      ]),
    ]);
    const { content, errors } = read(fallback, 'exterior');
    expect(errors).toEqual([]);
    expect(content.program.steps[0]!.ops[1]).not.toHaveProperty('focus');
  });
});

describe('S7: the proof construction', () => {
  const raw = reply('proof', 'برهان النظرية', [
    step('المعطى والمطلوب', [
      say('نكتب المعطى والمطلوب.', {
        op: 'write',
        id: 'pf-given',
        x: 1200,
        y: 70,
        size: 34,
        anchor: 'middle',
        text: 'المعطى: AB > BC\nالمطلوب: m∠C > m∠A',
      }),
    ]),
    step(
      'الشكل والبناء',
      [
        say(
          'نرسم المثلث.',
          { op: 'line', id: 'pf-ab', x1: 160, y1: 560, x2: 640, y2: 560 },
          { op: 'line', id: 'pf-bc', x1: 640, y1: 560, x2: 500, y2: 300 },
          { op: 'line', id: 'pf-ca', x1: 500, y1: 300, x2: 160, y2: 560 },
          { op: 'write', id: 'pf-A', x: 120, y: 566, text: 'A', size: 30 },
          { op: 'write', id: 'pf-B', x: 652, y: 566, text: 'B', size: 30 },
          { op: 'write', id: 'pf-C', x: 492, y: 250, text: 'C', size: 30 },
        ),
      ],
      [
        say(
          'ناخذ على الضلع نقطة دي،',
          { op: 'write', id: 'pf-D', x: 338, y: 572, text: 'D', size: 30 },
          { op: 'line', id: 'pf-tick1', x1: 490, y1: 546, x2: 490, y2: 574 },
          { op: 'line', id: 'pf-tick2', x1: 583, y1: 422, x2: 557, y2: 436 },
        ),
        say('ونوصل سي دي.', {
          op: 'line',
          id: 'pf-cd',
          x1: 500,
          y1: 300,
          x2: 345,
          y2: 560,
          color: 'gray',
          dash: true,
        }),
      ],
      [
        say(
          'هذي زاويتي القاعدة.',
          { op: 'path', id: 'pf-a1', d: 'M 385 560 A 40 40 0 0 0 366 526', color: 'blue' },
          { op: 'write', id: 'pf-l1', x: 392, y: 500, text: '1', size: 28, color: 'blue' },
          { op: 'path', id: 'pf-a2', d: 'M 480 334 A 40 40 0 0 0 519 335', color: 'blue' },
          { op: 'write', id: 'pf-l2', x: 486, y: 350, text: '2', size: 28, color: 'blue' },
        ),
      ],
    ),
    step('الخطوات', [
      say(
        'قياس الزاوية بي سي إيه أكبر من قياس اثنين،',
        { op: 'equation', id: 'pf-s1', x: 800, y: 220, latex: 'm\\angle BCA > m\\angle 2' },
        { op: 'write', id: 'pf-r1', x: 1380, y: 224, text: 'جزء منها', size: 28, anchor: 'middle' },
      ),
      say(
        'وقياس اثنين يساوي قياس واحد،',
        { op: 'equation', id: 'pf-s2', x: 800, y: 310, latex: 'm\\angle 2 = m\\angle 1' },
        {
          op: 'write',
          id: 'pf-r2',
          x: 1380,
          y: 314,
          text: 'زاويتا قاعدة',
          size: 28,
          anchor: 'middle',
        },
      ),
      say(
        'وقياس واحد أكبر من قياس الزاوية إيه.',
        { op: 'equation', id: 'pf-s3', x: 800, y: 400, latex: 'm\\angle 1 > m\\angle A' },
        {
          op: 'write',
          id: 'pf-r3',
          x: 1380,
          y: 404,
          text: 'زاوية خارجية',
          size: 28,
          anchor: 'middle',
        },
      ),
    ]),
    step('النتيجة', [
      say(
        'نربطهم بالتعدّي.',
        { op: 'rect', id: 'pf-box', x: 780, y: 500, w: 420, h: 90, color: 'green' },
        {
          op: 'equation',
          id: 'pf-qed',
          x: 800,
          y: 520,
          latex: 'm\\angle BCA > m\\angle A',
          color: 'green',
        },
      ),
    ]),
  ]);

  it('is a valid program on the existing operations', () => {
    const { content, errors } = read(raw, 'proof');
    expect(errors).toEqual([]);
    expect(new Set(kinds(content))).toEqual(new Set(['write', 'line', 'path', 'equation', 'rect']));
    // One justified step per line: each equation of the chain has its reason beside it.
    const chain = content.program.steps[2]!.ops.map((op) => op.op);
    expect(chain).toEqual(['equation', 'write', 'equation', 'write', 'equation', 'write']);
  });

  it('uses only the five existing colours, each with a second distinction', () => {
    const { content } = read(raw, 'proof');
    const ops = content.program.steps.flatMap((s) => s.ops);
    const colours = new Set(ops.flatMap((op) => ('color' in op && op.color ? [op.color] : [])));
    expect([...colours].sort()).toEqual(['blue', 'gray', 'green']);
    // Gray is the auxiliary construction and is dashed. Green is the boxed result.
    expect(ops.filter((op) => 'color' in op && op.color === 'gray')).toMatchObject([
      { op: 'line', dash: true },
    ]);
    expect(ops.filter((op) => 'color' in op && op.color === 'green').map((op) => op.op)).toEqual([
      'rect',
      'equation',
    ]);
  });

  it('accepts the fallback: the book image of the proof, whole', () => {
    const fallback = reply('proof', 'برهان النظرية', [
      step('الشكل', [
        say('هذا شكل البرهان من الكتاب.', {
          op: 'image',
          id: 'pf-fig',
          x: 160,
          y: 240,
          w: 520,
          h: 340,
          src: figure,
        }),
      ]),
    ]);
    expect(read(fallback, 'proof').errors).toEqual([]);
  });
});

describe('the supported ways named in the board text', () => {
  it('recolours by erasing and drawing again under a new id', () => {
    const raw = reply('recolour', 'النتيجة', [
      step(
        'النتيجة',
        [say('نكتب الخطوة.', { op: 'equation', id: 'line-1', x: 200, y: 120, latex: 'x = 4' })],
        [
          say(
            'وهذي النتيجة.',
            { op: 'erase', ids: ['line-1'] },
            { op: 'equation', id: 'line-1-result', x: 200, y: 120, latex: 'x = 4', color: 'green' },
          ),
        ],
      ),
    ]);
    expect(read(raw, 'recolour').errors).toEqual([]);
  });

  it('rewrites a line as an equivalent line with one transform', () => {
    const raw = reply('equivalent', 'تبسيط', [
      step(
        'تبسيط',
        [say('نكتب المعادلة.', { op: 'equation', id: 'eq', x: 200, y: 120, latex: '2x = 8' })],
        [
          say('نقسم الطرفين على اثنين.', {
            op: 'transform',
            target: 'eq',
            kind: 'equivalence',
            latex: 'x = 4',
          }),
        ],
      ),
    ]);
    expect(read(raw, 'equivalent').errors).toEqual([]);
  });

  it('still refuses a guessed focus outside the image', () => {
    const raw = reply('guess', 'الشكل', [
      step('الشكل', [
        say('هذا الشكل.', { op: 'image', id: 'fig', x: 160, y: 120, w: 400, h: 300, src: figure }),
        say('هنا الزاوية.', {
          op: 'spotlight',
          target: 'fig',
          focus: { x: 0.9, y: 0.8, w: 0.2, h: 0.3 },
        }),
      ]),
    ]);
    expect(() => read(raw, 'guess')).toThrowError(
      expect.objectContaining({ code: 'WHITEBOARD_WRITER_INVALID_PROGRAM' }),
    );
  });
});

// Negative test N2: nothing requires a native drawing. An episode that shows the book's
// images and writes its text is as valid as it is today.
describe('an episode with images only', () => {
  it('passes the parser and the board checker with no native drawing', () => {
    const raw = reply('images', 'المثال', [
      step(
        'المثال',
        [
          say('هذا شكل المثال من الكتاب.', {
            op: 'image',
            id: 'ex-fig',
            x: 160,
            y: 120,
            w: 520,
            h: 340,
            src: figure,
          }),
        ],
        [
          say('المطلوب مكتوب جنبه.', {
            op: 'write',
            id: 'ex-task',
            x: 1200,
            y: 160,
            anchor: 'middle',
            text: 'رتّب زوايا المثلث من الأصغر إلى الأكبر',
          }),
        ],
        [say('نشوف الشكل كامل.', { op: 'spotlight', target: 'ex-fig' })],
      ),
    ]);
    const { content, errors } = read(raw, 'images');
    expect(errors).toEqual([]);
    expect(kinds(content)).toEqual(['image', 'write', 'spotlight']);
  });
});
