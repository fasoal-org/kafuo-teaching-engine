// Mathematics teaching experience plan (20 Dec 2026), Phase 2: the offline source-figure
// report. Each rule has a case it must flag and a case it must not.
import { readFileSync } from 'node:fs';

import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import {
  clippingOf,
  edgeInkOf,
  figureReport,
  isLowResolution,
  LOW_RESOLUTION_PIXELS_PER_UNIT,
  renderFigureReport,
  unitsContinuingIntoNextSection,
  type FigurePlacement,
  type StoredFigure,
} from '../../scripts/whiteboard-figure-report';

const lesson225 = JSON.parse(
  readFileSync('tests/fixtures/whiteboard-math-225/figures.json', 'utf8'),
) as { figures: StoredFigure[]; placements: FigurePlacement[] };

describe('the figure table', () => {
  const rows = figureReport(lesson225.figures, lesson225.placements);
  const row = (id: string) => rows.find((candidate) => candidate.id === id)!;

  it('lists every stored figure with its pixels, its largest displayed size and its units', () => {
    expect(rows).toHaveLength(21);
    expect(row('src-2')).toMatchObject({
      fileName: 'src_2_a8682f77.jpg',
      pixels: { width: 268, height: 179 },
      pageNumber: 1,
      citedByUnitIds: ['6715'],
      shownInScenes: [6],
      displayed: { width: 670, height: 447.5 },
      pixelsPerUnit: 0.4,
    });
    // Drawn twice in scene 7: the larger placement decides.
    expect(row('src-4')).toMatchObject({
      shownInScenes: [7],
      displayed: { width: 526, height: 608 },
      pixelsPerUnit: 0.5,
    });
  });

  it('flags the five most enlarged figures of lesson 225 as low resolution', () => {
    expect(LOW_RESOLUTION_PIXELS_PER_UNIT).toBe(0.45);
    expect(
      rows.filter((candidate) => candidate.lowResolution).map((candidate) => candidate.id),
    ).toEqual(['src-2', 'src-3', 'src-10', 'src-14', 'src-17']);
    // Just above the gap, and comfortably above it.
    expect(row('src-12')).toMatchObject({ pixelsPerUnit: 0.461, lowResolution: false });
    expect(row('src-4').lowResolution).toBe(false);
    expect(row('src-1').lowResolution).toBe(false);
  });

  it('never calls a figure clipped without recorded page geometry', () => {
    // The stored source records no page box for any figure of lesson 225.
    expect(new Set(rows.map((candidate) => candidate.clipping))).toEqual(new Set(['unknown']));
  });

  it('renders a table a person can read', () => {
    const text = renderFigureReport('stage-x', rows.slice(0, 2), [
      { unitId: '6717', trailingCharacters: 412 },
    ]);
    expect(text).toContain('| src-2 | src_2_a8682f77.jpg | 268×179 | 1 | 6715 | 6 |');
    expect(text).toContain('| yes | unknown |');
    expect(text).toContain('- unit 6717: 412 characters');
    expect(renderFigureReport('stage-x', [], [])).toContain('- none found');
  });
});

describe('the low-resolution rule', () => {
  it('compares source pixels with the displayed width', () => {
    expect(isLowResolution(268, 670)).toBe(true);
    expect(isLowResolution(341, 740)).toBe(false);
    // The same file shown smaller is not low resolution.
    expect(isLowResolution(268, 500)).toBe(false);
    expect(isLowResolution(268, 0)).toBe(false);
  });
});

describe('the clipping rule', () => {
  const frame = { width: 1217, height: 1568 };

  it('reports a box that reaches the page frame', () => {
    expect(
      clippingOf({ pageBox: { x: 300, y: 1400, width: 400, height: 165 }, pageFrame: frame }),
    ).toBe('possible');
    expect(
      clippingOf({ pageBox: { x: 4, y: 500, width: 300, height: 200 }, pageFrame: frame }),
    ).toBe('possible');
  });

  it('does not report a box well inside the frame', () => {
    expect(
      clippingOf({ pageBox: { x: 300, y: 600, width: 400, height: 300 }, pageFrame: frame }),
    ).toBe('not_detected');
  });

  it('says unknown, never clipped, when either measurement is missing or unusable', () => {
    expect(clippingOf({})).toBe('unknown');
    expect(clippingOf({ pageBox: { x: 0, y: 0, width: 10, height: 10 } })).toBe('unknown');
    expect(clippingOf({ pageFrame: frame })).toBe('unknown');
    expect(
      clippingOf({ pageBox: { x: 0, y: 0, width: Number.NaN, height: 10 }, pageFrame: frame }),
    ).toBe('unknown');
  });
});

describe('the edge-ink measurement', () => {
  async function measured(draw: (pixels: Buffer, width: number, height: number) => void) {
    const width = 120;
    const height = 80;
    const pixels = Buffer.alloc(width * height, 255);
    draw(pixels, width, height);
    // Through a real encoder and decoder, as the tool reads stored files.
    const png = await sharp(pixels, { raw: { width, height, channels: 1 } })
      .png()
      .toBuffer();
    const { data, info } = await sharp(png).greyscale().raw().toBuffer({ resolveWithObject: true });
    return edgeInkOf({ data, width: info.width, height: info.height });
  }

  it('measures a stroke that runs off the bottom edge', async () => {
    const ink = await measured((pixels, width, height) => {
      for (let y = 20; y < height; y += 1)
        for (let x = 40; x < 52; x += 1) pixels[y * width + x] = 0;
    });
    expect(ink).toEqual({ top: 0, right: 0, bottom: 12, left: 0 });
  });

  it('measures nothing for a figure with a clear margin', async () => {
    const ink = await measured((pixels, width) => {
      for (let y = 20; y < 60; y += 1) for (let x = 30; x < 90; x += 1) pixels[y * width + x] = 0;
    });
    expect(ink).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
  });
});

describe('check units that continue into the next section', () => {
  // Shapes modelled on lesson 225. Placeholder wording, not the book's text.
  const tail =
    'نص شارح طويل يكمل الفقرة التالية من الكتاب بعد عنوانها مباشرة ويشرح العلاقة الجديدة بالتفصيل.';
  const units = [
    {
      unitId: '6717',
      role: 'UNDERSTANDING_CHECK',
      text: ['✓ تحقق من فهمك', '1A) بند أول', '1B) بند ثانٍ', 'عنوان القسم التالي: ' + tail].join(
        '\n',
      ),
    },
    // A sentence after the task with no section opening.
    {
      unitId: '6725',
      role: 'UNDERSTANDING_CHECK',
      text: ['تحقق من فهمك', '(3) اكتب المطلوب مرتبًا.', 'ويمكنك استعمال العلاقات لحل مسائل.'].join(
        '\n',
      ),
    },
    // The task's own line carries a title.
    {
      unitId: '6727',
      role: 'UNDERSTANDING_CHECK',
      text: ['تحقق من فهمك', '(4) عنوان المسألة: ' + tail].join('\n'),
    },
    { unitId: '6723', role: 'UNDERSTANDING_CHECK', text: 'تحقق من فهمك\n(2 اكتب المطلوب.' },
    // The same shape on a unit that is not a check.
    {
      unitId: '6719',
      role: 'CONCEPT_EXPLANATION',
      text: ['1) بند', 'عنوان القسم التالي: ' + tail].join('\n'),
    },
  ];

  it('lists only the check whose text opens a new section after its last task', () => {
    expect(unitsContinuingIntoNextSection(units)).toEqual([
      { unitId: '6717', trailingCharacters: ('عنوان القسم التالي: ' + tail).length },
    ]);
  });

  it('ignores a short remark and a unit with no numbered task', () => {
    expect(
      unitsContinuingIntoNextSection([
        { unitId: 'a', role: 'UNDERSTANDING_CHECK', text: '1) بند\nملاحظة: قصيرة.' },
        { unitId: 'b', role: 'UNDERSTANDING_CHECK', text: 'عنوان القسم التالي: ' + tail },
      ]),
    ).toEqual([]);
  });
});
