import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isWhiteboardEpisodeContent, whiteboardOpError } from '@openmaic/dsl';
import { parseWhiteboardEpisodeResponse } from '@openmaic/generation';
import { describe, expect, it, vi } from 'vitest';
import {
  boardContract,
  boardSchema,
  episodeFormat,
} from '@/lib/server/teaching-package/whiteboard-episode/writer-output';
import { cleanWriterFields } from '@/lib/server/teaching-package/whiteboard-episode/writer-fields';
import {
  assertApprovedCancellation,
  resolveApprovedImageRegion,
  scopeMarkApprovals,
} from '@/lib/server/teaching-package/whiteboard-episode/mark-approvals';
import { loadReviewedMarkApprovals } from '@/lib/server/teaching-package/whiteboard-episode/reviewed-mark-approvals';
import { generateClassroomWhiteboardEpisode } from '@/lib/server/classroom-generation';
import { resolveSpeechRegisterPolicy } from '@/lib/server/speech/register-policy';

const selector = {
  id: 'eq',
  math: '6',
  occurrence: 2,
  text: null,
  row: null,
  column: null,
  region: null,
};
const mark = {
  op: 'mark',
  id: 'pen',
  style: 'circle',
  target: selector,
  persistence: 'persistent',
};
const wire = (op: unknown) => ({
  type: 'whiteboard-episode',
  formatVersion: 1,
  program: {
    episodeId: 'e',
    title: 'العدد',
    lang: 'ar-SA',
    steps: [
      {
        id: 'step',
        title: 'العدد',
        sentences: [{ id: 's', parts: [{ text: 'هذا العدد.', ops: [op] }] }],
      },
    ],
  },
});
const savedTarget = { id: 'eq', math: '6', occurrence: 2 };
const withCue = { ...mark, target: savedTarget, cue: { sentenceId: 's', text: 'هذا' } };
const saved = {
  type: 'whiteboard-episode',
  formatVersion: 1,
  program: {
    episodeId: 'e',
    title: 'العدد',
    lang: 'ar-SA',
    penGestures: true,
    steps: [
      {
        id: 'step',
        title: 'العدد',
        say: 'هذا العدد.',
        sentences: [{ id: 's', text: 'هذا العدد.' }],
        ops: [withCue],
      },
    ],
  },
};

describe('semantic pen Writer and saved contract', () => {
  it('has four separate strict formats and accepts only applicable mark shape fields', async () => {
    for (const [checks, reports, format] of [
      [false, false, 'episode_placed_blocks_figures_marks'],
      [true, false, 'episode_placed_blocks_figures_marks_checks'],
      [false, true, 'episode_placed_blocks_figures_marks_reports'],
      [true, true, 'episode_placed_blocks_figures_marks_checks_reports'],
    ] as const)
      expect(episodeFormat(checks, reports, true, true, true, true)).toBe(format);
    const format = 'episode_placed_blocks_figures_marks';
    expect((await boardContract(format).output.responseFormat)?.type).toBe('json');
    const schema = boardSchema(format);
    expect(schema.safeParse(wire(mark)).success).toBe(true);
    expect(
      schema.safeParse(wire({ ...mark, style: 'arrow', to: { ...selector, id: 'next' } })).success,
    ).toBe(true);
    expect(
      schema.safeParse(wire({ ...mark, style: 'cancel', sourceStep: 'approved' })).success,
    ).toBe(true);
    expect(schema.safeParse(wire({ ...mark, style: 'arrow' })).success).toBe(false);
    expect(schema.safeParse(wire({ ...mark, sourceStep: 'forged' })).success).toBe(false);
    expect(
      schema.safeParse(wire({ ...mark, target: { ...selector, area: { x: 0, y: 0, w: 1, h: 1 } } }))
        .success,
    ).toBe(false);
    expect(schema.safeParse(wire({ op: 'spotlight', target: 'eq', focus: null })).success).toBe(
      false,
    );
    expect(schema.safeParse(wire({ op: 'laser', target: 'eq', part: selector })).success).toBe(
      true,
    );
    expect(boardSchema('episode_placed_blocks_figures').safeParse(wire(mark)).success).toBe(false);
  });
  it('cleans null placeholders without removing forbidden model geometry or capability', () => {
    expect(cleanWriterFields(wire(mark), false, vi.fn(), true, true, true)).toEqual(
      wire({ ...mark, target: savedTarget }),
    );
    const injected = wire({
      ...mark,
      target: { ...selector, members: ['x'], area: { x: 0, y: 0, w: 1, h: 1 } },
    });
    const result = cleanWriterFields(
      { ...injected, program: { ...injected.program, penGestures: true } },
      false,
      vi.fn(),
      true,
      true,
      true,
    );
    expect(result).toMatchObject({
      program: {
        penGestures: true,
        steps: [
          {
            sentences: [
              {
                parts: [
                  { ops: [{ target: { members: ['x'], area: { x: 0, y: 0, w: 1, h: 1 } } }] },
                ],
              },
            ],
          },
        ],
      },
    });
  });
  it('validates saved marks with a cue and trusted capability only', () => {
    expect(whiteboardOpError(withCue)).toBeNull();
    expect(whiteboardOpError({ ...withCue, target: { id: 'eq', occurrence: 1 } })).not.toBeNull();
    expect(whiteboardOpError({ ...withCue, style: 'cancel' })).not.toBeNull();
    expect(
      whiteboardOpError({ ...withCue, target: { id: 'image', region: 'curve' } }),
    ).not.toBeNull();
    expect(
      whiteboardOpError({
        ...withCue,
        style: 'trace',
        target: { id: 'image', region: 'curve', area: { x: 0, y: 0, w: 1, h: 1 } },
      }),
    ).not.toBeNull();
    expect(whiteboardOpError({ ...withCue, target: { id: 'eq', row: -1 } })).not.toBeNull();
    expect(
      whiteboardOpError({ op: 'laser', target: 'eq', part: { id: 'wrong' }, cue: withCue.cue }),
    ).not.toBeNull();
    expect(isWhiteboardEpisodeContent(saved)).toBe(true);
    expect(
      isWhiteboardEpisodeContent({
        ...saved,
        program: { ...saved.program, penGestures: undefined },
      }),
    ).toBe(false);
    expect(() =>
      parseWhiteboardEpisodeResponse(JSON.stringify(saved), { episodeId: 'e', language: 'ar-SA' }),
    ).toThrow();
    expect(
      parseWhiteboardEpisodeResponse(JSON.stringify(saved), {
        episodeId: 'e',
        language: 'ar-SA',
        penGestures: true,
      }).content,
    ).toEqual(saved);
  });
  it('refuses an unavailable mark target after exactly one writer call', async () => {
    const primary = { skillId: 'mathematics-academic-teaching', version: 'v6' };
    const writer = vi.fn(async () => JSON.stringify(wire(mark)));
    const review = vi.fn();
    await expect(
      generateClassroomWhiteboardEpisode(
        {
          id: 'e',
          title: 'العدد',
          order: 1,
          type: 'whiteboard-episode',
          description: 'العدد',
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
          whiteboardInstructionProfile: 'math-board-11',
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
});

describe('reviewed mark evidence', () => {
  const source = { id: 'unit', text: 'Approved printed solution', contentRevisionId: 'revision' };
  const sourceTextSha256 = createHash('sha256').update(source.text).digest('hex');
  const equationLatex = '\\frac{6x}{6}';
  const region = {
    assetRef: '/approved/figure',
    region: 'path',
    area: { x: 0.2, y: 0.2, w: 0.4, h: 0.4 },
    path: [
      { x: 0.2, y: 0.2 },
      { x: 0.6, y: 0.6 },
    ],
  };
  const cancellation = {
    id: 'step',
    sourceUnitId: 'unit',
    equationLatex,
    terms: [
      { math: '6', occurrence: 1 },
      { math: '6', occurrence: 2 },
    ],
  };
  const approvals = { imageRegions: [region], solutionSteps: [cancellation] };
  it('resolves only the verified image region and path into the actual crop', () => {
    const result = resolveApprovedImageRegion(approvals, region.assetRef, region.region, {
      x: 0.1,
      y: 0.1,
      w: 0.8,
      h: 0.8,
    });
    expect(result.area?.x).toBeCloseTo(0.125);
    expect(result.area?.w).toBeCloseTo(0.5);
    expect(result.path?.at(-1)?.x).toBeCloseTo(0.625);
    expect(() => resolveApprovedImageRegion(approvals, '/wrong', region.region)).toThrow();
    expect(() => resolveApprovedImageRegion(approvals, region.assetRef, 'unknown')).toThrow();
    expect(() =>
      resolveApprovedImageRegion(approvals, region.assetRef, region.region, {
        x: 0.3,
        y: 0,
        w: 0.5,
        h: 1,
      }),
    ).toThrow();
    expect(() =>
      resolveApprovedImageRegion(
        { imageRegions: [region, region] },
        region.assetRef,
        region.region,
      ),
    ).toThrow();
  });
  it('requires the exact live equation, approved term pair, and repeated occurrence', () => {
    expect(() =>
      assertApprovedCancellation(approvals, 'step', savedTarget, equationLatex),
    ).not.toThrow();
    expect(() =>
      assertApprovedCancellation(approvals, 'step', { id: 'eq', math: '6' }, equationLatex),
    ).toThrow();
    expect(() =>
      assertApprovedCancellation(
        approvals,
        'step',
        { ...savedTarget, occurrence: 3 },
        equationLatex,
      ),
    ).toThrow();
    expect(() => assertApprovedCancellation(approvals, 'step', savedTarget, '6+6')).toThrow();
    expect(() =>
      assertApprovedCancellation(undefined, 'step', savedTarget, equationLatex),
    ).toThrow();
    expect(scopeMarkApprovals(approvals, new Set(), new Set())).toEqual({
      imageRegions: [],
      solutionSteps: [],
    });
  });
  it('admits operator file evidence only for the cited book revision, source digest and approved asset digest', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mark-approvals-'));
    try {
      const path = join(dir, 'reviewed.json');
      const assetSha256 = 'a'.repeat(64);
      const common = { contentRevisionId: 'revision', sourceUnitId: 'unit', sourceTextSha256 };
      writeFileSync(
        path,
        JSON.stringify({
          formatVersion: 1,
          imageRegions: [
            {
              ...common,
              contentResourceId: 'pdf',
              assetId: 'figure',
              assetSha256,
              region: 'path',
              area: region.area,
              path: region.path,
            },
          ],
          cancellationSteps: [{ ...common, ...cancellation }],
        }),
      );
      const visual = {
        id: 'figure',
        contentResourceId: 'pdf',
        pageNumber: 1,
        mimeType: 'image/png',
        sha256: assetSha256,
        servingPath: region.assetRef,
        contentRevisionId: 'revision',
        sourceContentUnitIds: ['unit'],
      };
      const env = { WHITEBOARD_MARK_APPROVALS_FILE: path };
      expect(loadReviewedMarkApprovals([source], [visual], ['unit'], env)).toEqual(approvals);
      expect(
        loadReviewedMarkApprovals([{ ...source, text: 'Changed' }], [visual], ['unit'], env),
      ).toEqual({ imageRegions: [], solutionSteps: [] });
      expect(
        loadReviewedMarkApprovals([source], [{ ...visual, sha256: 'b'.repeat(64) }], ['unit'], env)
          ?.imageRegions,
      ).toEqual([]);
      expect(loadReviewedMarkApprovals([source], [visual], [], env)).toEqual({
        imageRegions: [],
        solutionSteps: [],
      });
      expect(loadReviewedMarkApprovals([source], [visual], ['unit'], {})).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

it('imports reviewed regions and cancellation terms through the real classroom Writer and placement', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mark-authoring-'));
  try {
    const path = join(dir, 'reviewed.json');
    const assetSha256 = 'a'.repeat(64);
    const equationLatex = '\\frac{6x}{6}';
    const source = {
      id: 'unit',
      text: 'Printed equation and approved diagram.',
      contentRevisionId: 'revision',
    };
    const common = {
      contentRevisionId: 'revision',
      sourceUnitId: 'unit',
      sourceTextSha256: createHash('sha256').update(source.text).digest('hex'),
    };
    const visual = {
      id: 'figure',
      contentResourceId: 'source',
      pageNumber: 1,
      mimeType: 'image/png',
      sha256: assetSha256,
      servingPath: '/approved/figure',
      contentRevisionId: 'revision',
      sourceContentUnitIds: ['unit'],
    };
    writeFileSync(
      path,
      JSON.stringify({
        formatVersion: 1,
        imageRegions: [
          {
            ...common,
            contentResourceId: 'source',
            assetId: 'figure',
            assetSha256,
            region: 'curve',
            area: { x: 0.2, y: 0.2, w: 0.4, h: 0.4 },
            path: [
              { x: 0.2, y: 0.2 },
              { x: 0.6, y: 0.6 },
            ],
          },
        ],
        cancellationSteps: [
          {
            ...common,
            id: 'cancel-step',
            equationLatex,
            terms: [
              { math: '6', occurrence: 1 },
              { math: '6', occurrence: 2 },
            ],
          },
        ],
      }),
    );
    vi.stubEnv('WHITEBOARD_MARK_APPROVALS_FILE', path);
    const primary = { skillId: 'mathematics-academic-teaching', version: 'v6' };
    const next = { relation: 'next', target: null };
    const response = wire(mark);
    response.program.steps[0]!.sentences = [
      {
        id: 's1',
        parts: [
          {
            text: 'هذا الرسم.',
            ops: [
              {
                op: 'image',
                id: 'image',
                src: visual.servingPath,
                crop: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 },
                alt: null,
                place: next,
              },
            ],
          },
        ],
      },
      {
        id: 's2',
        parts: [
          {
            text: 'نتتبع هذا المنحنى.',
            ops: [
              {
                op: 'mark',
                id: 'trace',
                style: 'trace',
                persistence: 'temporary',
                target: { ...selector, id: 'image', math: null, occurrence: null, region: 'curve' },
              },
            ],
          },
        ],
      },
      {
        id: 's3',
        parts: [
          {
            text: 'نكتب الكسر.',
            ops: [
              {
                op: 'equation',
                id: 'eq',
                latex: equationLatex,
                color: null,
                role: 'body',
                place: next,
              },
            ],
          },
        ],
      },
      {
        id: 's4',
        parts: [
          {
            text: 'نختصر عامل الستة.',
            ops: [1, 2].map((occurrence) => ({
              op: 'mark',
              id: 'cancel-' + occurrence,
              style: 'cancel',
              persistence: 'persistent',
              target: { ...selector, occurrence },
              sourceStep: 'cancel-step',
            })),
          },
        ],
      },
    ];
    const writer = vi.fn(async (_stage, system: string, _user, format) => {
      expect(format).toBe('episode_placed_blocks_figures_marks');
      expect(system).toContain('"region":"curve"');
      expect(system).toContain('"id":"cancel-step"');
      expect(system).not.toContain('"area":{"x":0.2');
      expect(boardSchema('episode_placed_blocks_figures_marks').safeParse(response).success).toBe(
        true,
      );
      return JSON.stringify(response);
    });
    const result = await generateClassroomWhiteboardEpisode(
      {
        id: 'e',
        title: 'العدد',
        order: 1,
        type: 'whiteboard-episode',
        description: 'العدد',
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
        whiteboardInstructionProfile: 'math-board-11',
        approvedSourceAssets: [{ ref: visual.servingPath, width: 600, height: 300 }],
        reviewedMarkSource: { sourceUnits: [source], visuals: [visual] },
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
      },
    );
    expect(writer).toHaveBeenCalledTimes(1);
    expect(result.content.program.penGestures).toBe(true);
    const marks = result.content.program.steps
      .flatMap((step) => step.ops)
      .filter((op) => op.op === 'mark');
    expect(marks.map((op) => [op.id, op.style, op.cue.sentenceId])).toEqual([
      ['trace', 'trace', 's2'],
      ['cancel-1', 'cancel', 's4'],
      ['cancel-2', 'cancel', 's4'],
    ]);
    expect(marks[0]?.target.area?.x).toBeCloseTo(0.125);
    expect(marks[0]?.target.path?.at(-1)?.x).toBeCloseTo(0.625);
    expect(marks.slice(1).map((op) => op.target.occurrence)).toEqual([1, 2]);
  } finally {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});
