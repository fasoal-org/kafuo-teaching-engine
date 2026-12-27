import { describe, expect, it, vi } from 'vitest';
import { analyzeOutlines, blockingOutlineDiagnostics } from '@openmaic/generation';
import type { SceneOutline } from '@/lib/types/generation';
import type { AppScene } from '@/lib/types/stage';
import type { AppDocumentOutline } from '@/lib/document-store/persistence-types';
import { figureForTeacher } from '@/lib/server/teaching-package/whiteboard-episode/source-advisory';
import { boardSourceWarnings } from '@/lib/server/teaching-package/whiteboard-episode/board-source-warnings';
import { resolveGateWarnings } from '@/lib/server/teaching-package/gate-warnings';
import {
  appOutlineDiagnostics,
  diagnoseCandidateOutlines,
  type OutlineDiagnosisContext,
} from '@/lib/server/teaching-package/outline-correction';
import {
  bookPartMapFor,
  findBookOrderDiagnostics,
} from '@/lib/server/teaching-package/book-part-placement';
import {
  checkSubmitBookRules,
  bookOrderRefusal,
} from '@/lib/server/teaching-package/submit-book-rules';
import {
  boardSourceWarningSource,
  WARNING_SOURCES,
} from '@/lib/server/teaching-package/gate-warning-sources';

const store = vi.hoisted(() => ({ snapshot: {} as unknown, units: [] as unknown[] }));
vi.mock('@/lib/persistence/teaching-package', async (original) => ({
  ...(await original<typeof import('@/lib/persistence/teaching-package')>()),
  readRetainedVersionContext: async () => ({ inputSnapshot: store.snapshot }),
  readAllContentUnitsForVersion: async () => ({
    lineageStatus: 'resolved',
    resolvedAttemptId: 'attempt',
    units: store.units,
  }),
}));
vi.mock('@/lib/server/teaching-package/successor-model', async (original) => ({
  ...(await original<typeof import('@/lib/server/teaching-package/successor-model')>()),
  readSectionCoverageForVersion: async () => ({
    essentialContentUnitIds: [],
    gapContentUnitIds: [],
  }),
}));

const model = { key: 'g5', version: 'g5.v16' };
const fields = ['6873', '6894'];
const flow = fields.map(() => ({ stage: 'outcome_visual_explanations', instructions: 'Teach' }));
const objectives = fields.map((id, i) => ({
  objectiveRef: 'o' + i,
  snapshot: { statement: id },
  contentUnitIds: [id],
}));
const book = {
  templateVersionId: '4',
  rules: [],
  developmentModel: true,
  units: fields.map((id, i) => ({
    contentUnitId: id,
    kind: i ? 'WORKED_EXAMPLE' : 'LESSON_OPENER',
    element: i ? 'worked_example' : 'supporting',
    partIndex: i ? 3 : 1,
    required: false,
  })),
};
const images = fields.map((id, i) => ({
  id: i ? 'src-9' : 'src-1',
  pageNumber: 1,
  src: 'approved',
  sourceContentUnitIds: [id],
  sha256: i ? 'original' : 'other',
}));
const entry = {
  id: 'example-vertical-proof',
  type: 'whiteboard-episode',
  title: 'مثال ٣',
  description: 'proof',
  keyPoints: ['proof'],
  order: 2,
  teachingRole: 'worked_example',
  teachingStage: { key: flow[0]!.stage, flowIndex: 0 },
  sourceContentUnitIds: ['6873'],
  sourceFigureIds: ['src-1', 'src-9'],
  narrationBeats: ['proof'],
  boardNeeds: [],
  cameraNeeds: [],
  predecessorEpisodeIds: [],
} as SceneOutline;
const data = (outline: SceneOutline) =>
  ({ outlines: [outline], sourceVisuals: images }) as unknown as AppDocumentOutline;
const live = (o: SceneOutline) => [
  {
    ...o,
    id: 'scene',
    outlineId: o.id,
    actions: [],
    content: { type: o.type },
  } as unknown as AppScene,
];
const map = bookPartMapFor(model, book as never, objectives as never, flow as never)!;
const context = {
  flow,
  governed: false,
  contentUnitIds: fields,
  sourceImages: images,
  bookStructure: book,
  bookParts: map,
} as unknown as OutlineDiagnosisContext;
const version = {
  id: 'v',
  currentStageId: 's',
  tenantId: 't',
  teachingMode: 'whiteboard',
  teachingModel: model,
} as const;

describe('teacher review of cross-unit whiteboard figures', () => {
  it('defers only approved mismatches at correction and final validation', () => {
    const issues = (o: SceneOutline) =>
      blockingOutlineDiagnostics(
        analyzeOutlines([o], { teachingMode: 'whiteboard', sourceImages: images }),
      );
    expect(issues(entry).filter(figureForTeacher)).toHaveLength(1);
    expect(issues(entry).filter((x) => !figureForTeacher(x))).toEqual([]);
    expect(
      diagnoseCandidateOutlines([entry], context).blocking.filter(
        (x) => x.field === 'sourceFigureIds',
      ),
    ).toEqual([]);
    const missing = { ...entry, sourceFigureIds: ['src-9', 'missing'] };
    expect(issues(missing).filter(figureForTeacher)).toHaveLength(2);
    expect(diagnoseCandidateOutlines([missing], context).blocking
      .some(d => d.field === 'sourceFigureIds')).toBe(false);
    for (const ids of [['src-9', 'src-9'], ['']]) {
      const bad = { ...entry, sourceFigureIds: ids };
      expect(issues(bad).filter((x) => !figureForTeacher(x)).length).toBeGreaterThan(0);
      expect(
        diagnoseCandidateOutlines([bad], context).blocking.some(
          (d) => d.field === 'sourceFigureIds',
        ),
      ).toBe(true);
    }
    expect(issues({ ...entry, sourceContentUnitIds: [] }).some(figureForTeacher)).toBe(false);
  });
  it('requires a teacher decision for the specific scene, image and citations', () => {
    const plan = data(entry);
    const warnings = boardSourceWarnings('submit', live(entry), plan, []);
    expect(warnings).toHaveLength(1);
    const w = warnings[0]!;
    expect(w).toMatchObject({
      code: 'WHITEBOARD_FIGURE_UNIT_MISMATCH',
      accepterRole: 'teacher',
      params: { figure: 'src-9' },
    });
    const decision = { ...w, acceptanceId: 'accepted' };
    expect(resolveGateWarnings(warnings, [])[0]?.accepted).toBe(false);
    expect(resolveGateWarnings(warnings, [decision])[0]?.accepted).toBe(true);
    const changed = structuredClone(plan);
    changed.sourceVisuals![1]!.sha256 = 'changed';
    expect(
      resolveGateWarnings(boardSourceWarnings('submit', live(entry), changed, []), [decision])[0]
        ?.accepted,
    ).toBe(false);
    expect(
      boardSourceWarnings('submit', live({ ...entry, sourceContentUnitIds: fields }), plan, []),
    ).toEqual([]);
    expect(boardSourceWarnings('submit', live({ ...entry, type: 'quiz' }), plan, [])).toEqual([]);
  });
  it('moves a mixed objective reference to the review gate while preserving the plan', async () => {
    const both = { ...entry, sourceContentUnitIds: fields };
    const scenes = live(both);
    const plan = data(both);
    const matches = (d: { code: string }) => d.code === 'SLIDE_OUT_OF_BOOK_ORDER';
    expect(findBookOrderDiagnostics([both], map, context.flow).some(matches)).toBe(true);
    expect(appOutlineDiagnostics([both], context).some(matches)).toBe(false);
    expect(appOutlineDiagnostics([{ ...both, type: 'slide' }], context).some(matches)).toBe(true);
    store.snapshot = {
      teachingModel: model,
      subjectCode: 'MATH',
      resolvedTeachingMode: 'whiteboard',
      bookStructure: book,
      learningObjectives: objectives,
      teachingFlow: flow,
    };
    store.units = fields.map((unitId, i) => ({
      unitId,
      orderIndex: i + 1,
      role: 'instructional',
      normalizedText: 'proof',
    }));
    const check = await checkSubmitBookRules({} as never, version as never, scenes, plan);
    expect(bookOrderRefusal(check)).toBeNull();
    expect(check?.mixedBoards).toEqual(['scene']);
    expect(WARNING_SOURCES.submit).toContain(boardSourceWarningSource);
    const warnings = await boardSourceWarningSource({
      version: version as never,
      gate: 'submit',
      scenes: async () => scenes,
      queryable: { query: async () => ({ rows: [{ data: plan }] }) } as never,
    });
    expect(warnings).toMatchObject([{ code: 'SLIDE_OUT_OF_BOOK_ORDER', accepterRole: 'teacher' }]);
    expect(both.sourceFigureIds).toEqual(['src-1', 'src-9']);
  });
});
