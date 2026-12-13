import { describe, expect, it } from 'vitest';

import {
  detectBundle,
  formatBoundaryScoreMarkdown,
  parseBoundaryBundle,
  parseBoundaryLabels,
  scoreBoundaryDetector,
} from '@/scripts/gtp/boundary-score';

/**
 * GTP DG1-WP3 T3: the accuracy scorer on a tiny synthetic bundle and labels of its own
 * (never the blind labels). One clean check, one check with no cue, one exercise solution
 * after its attempt quiz, one plain slide.
 */

const ITEM = '1) اكتب معادلة المستقيم الذي ميله 2 ومقطعه 3.';
const slide = (id: string, order: number, role: string, units: string[], actions: unknown[]) => ({
  id,
  type: 'slide',
  order,
  title: id,
  outlineId: id,
  sourceContentUnitIds: units,
  content: {
    type: 'slide',
    contentRole: role,
    canvas: {
      elements: [
        { id: `${id}-item`, type: 'text', content: `<p>${ITEM}</p>` },
        { id: `${id}-answer`, type: 'latex', latex: 'y=2x+3' },
      ],
    },
  },
  actions,
});

const BUNDLE = JSON.stringify({
  stageId: 'stage-fixture',
  itemId: '900',
  teachingModel: { key: 'g5', version: 'g5.v13' },
  subjectCode: 'MATH',
  units: [
    { contentUnitId: 'u-check', element: 'try_it', text: ITEM },
    { contentUnitId: 'u-exercise', element: 'exercise', text: 'اكتب المعادلة.' },
  ],
  teacherGuide: {
    items: [
      {
        contentUnitId: 'u-check',
        status: 'approved',
        answer: { type: 'text', value: 'y = 2x + 3' },
      },
    ],
  },
  scenes: [
    slide('s-explain', 1, 'explanation', [], [{ id: 'e1', type: 'speech', text: 'شرح.' }]),
    slide(
      's-clean',
      2,
      'worked_example',
      ['u-check'],
      [
        { id: 'c0', type: 'spotlight', elementId: 's-clean-item' },
        {
          id: 'c1',
          type: 'speech',
          text: 'السؤال: اكتب معادلة المستقيم الذي ميله اثنين ومقطعه ثلاثة.',
        },
        { id: 'c2', type: 'speech', text: 'وقف الفيديو الحين وجرّب تحل بنفسك.' },
        { id: 'c3', type: 'spotlight', elementId: 's-clean-answer' },
        { id: 'c4', type: 'speech', text: 'نعوّض الميل والمقطع فتطلع المعادلة.' },
      ],
    ),
    slide(
      's-missing',
      3,
      'worked_example',
      ['u-check'],
      [{ id: 'm1', type: 'speech', text: 'نعوّض الميل والمقطع فتطلع المعادلة.' }],
    ),
    {
      id: 'q-attempt',
      type: 'quiz',
      order: 4,
      outlineId: 's-solution-attempt',
      sourceContentUnitIds: ['u-exercise'],
      // The attempt quiz poses the task the solution slide solves (R-119).
      content: { type: 'quiz', questions: [{ id: 'q1', question: ITEM }] },
      actions: [],
    },
    slide(
      's-solution',
      5,
      'worked_example',
      ['u-exercise'],
      [{ id: 'x1', type: 'speech', text: 'الحل.' }],
    ),
  ],
});

function detections() {
  return detectBundle(parseBoundaryBundle(BUNDLE, 'stage-fixture.json'));
}

describe('parseBoundaryLabels', () => {
  it('reads arrays, { labels } objects and JSON lines, with key and class aliases', () => {
    expect(
      parseBoundaryLabels(JSON.stringify([{ scene_id: 'a', label: 'Not Applicable' }])).labels,
    ).toEqual([{ sceneId: 'a', boundaryClass: 'not-applicable' }]);
    expect(
      parseBoundaryLabels(
        JSON.stringify({
          labels: [{ sceneId: 'b', class: 'clean', elementClass: 'unsafe_split', stageId: 'st' }],
        }),
      ).labels,
    ).toEqual([
      { sceneId: 'b', stageId: 'st', boundaryClass: 'unsafe-split', elementClass: 'unsafe-split' },
    ]);
    const lines = parseBoundaryLabels(
      '{"stageId":"st","order":2,"class":"mixed"}\nnot json\n{"sceneId":"c","class":"weird"}',
    );
    expect(lines.labels).toEqual([{ order: 2, stageId: 'st', boundaryClass: 'mixed' }]);
    expect(lines.rejected).toBe(2);
  });
});

describe('scoreBoundaryDetector', () => {
  it('detects the fixture as expected', () => {
    expect(detections().map((d) => [d.scene.id, d.result.boundaryClass])).toEqual([
      ['s-explain', 'not-applicable'],
      ['s-clean', 'clean'],
      ['s-missing', 'missing'],
      ['q-attempt', 'not-applicable'],
      ['s-solution', 'clean'],
    ]);
  });

  it('scores per class and finds no clean misclassification when labels agree', () => {
    const { labels } = parseBoundaryLabels(
      JSON.stringify([
        { sceneId: 's-explain', class: 'not-applicable' },
        { sceneId: 's-clean', class: 'clean', boundaryActionId: 'c3' },
        { stageId: 'stage-fixture', order: 3, class: 'missing' },
        { sceneId: 's-solution', class: 'clean' },
      ]),
    );
    const report = scoreBoundaryDetector(labels, detections());
    expect(report.labelsMatched).toBe(4);
    expect(report.accuracy).toBe(1);
    expect(report.cleanMisclassifications).toEqual([]);
    expect(report.perClass.clean).toMatchObject({
      support: 2,
      predicted: 2,
      precision: 1,
      recall: 1,
    });
    expect(report.perClass.missing).toMatchObject({ support: 1, recall: 1 });
    expect(report.perClass.mixed).toMatchObject({ support: 0, precision: null, recall: null });
  });

  it('counts every clean misclassification and the over-protection separately', () => {
    const { labels } = parseBoundaryLabels(
      JSON.stringify([
        // The detector would split it, the label says fully protect: unsafe.
        { sceneId: 's-clean', class: 'ambiguous' },
        // The labelled boundary is earlier than the detected one: unsafe.
        { sceneId: 's-solution', class: 'clean', boundaryActionId: 'x1' },
        // Labelled clean, detected missing: over-protection (safe direction).
        { sceneId: 's-missing', class: 'clean' },
        { sceneId: 'ghost', class: 'clean' },
      ]),
    );
    const report = scoreBoundaryDetector(labels, detections(), 1);
    expect(report.cleanMisclassifications.map((miss) => [miss.sceneId, miss.why])).toEqual([
      ['s-clean', 'labelled_not_clean'],
    ]);
    expect(report.cleanMisclassifications[0]).toMatchObject({
      candidate: 'one-slide-check',
      exposesBeforeRelease: true,
    });
    expect(report.cleanMissed).toBe(1);
    expect(report.labelsUnmatched).toEqual([{ sceneId: 'ghost', reason: 'no_scene' }]);
    expect(report.missedCandidates).toEqual([]);
    expect(report.labelsRead).toBe(5);
    expect(report.confusion.ambiguous!.clean).toBe(1);
    const earlier = scoreBoundaryDetector(
      parseBoundaryLabels(
        JSON.stringify([{ sceneId: 's-clean', class: 'clean', boundaryActionId: 'c2' }]),
      ).labels,
      detections(),
    );
    expect(earlier.cleanMisclassifications.map((miss) => miss.why)).toEqual([
      'labelled_boundary_earlier',
    ]);
    const markdown = formatBoundaryScoreMarkdown(report, {
      labelsFile: 'labels.json',
      exportsDir: 'exports',
      bundles: ['stage-fixture.json'],
      generatedAt: '2026-12-04T00:00:00.000Z',
    });
    expect(markdown).toContain('## Clean misclassifications: **1**');
    expect(markdown).toContain(
      '| stage-fixture | s-clean | 2 | one-slide-check | ambiguous | clean | yes | labelled_not_clean |',
    );
  });

  it('never picks the first of two Stages that share an outline id, and reports missed candidates', () => {
    // A second Stage whose plain slide carries the same outline id as the fixture's check.
    const other = detectBundle(
      parseBoundaryBundle(
        JSON.stringify({
          stageId: 'stage-other',
          scenes: [{ ...slide('o-1', 1, 'explanation', [], []), outlineId: 's-clean' }],
        }),
        'stage-other.json',
      ),
    );
    const all = [...detections(), ...other];
    const byOutline = scoreBoundaryDetector(
      parseBoundaryLabels(JSON.stringify([{ sceneId: 's-clean', class: 'clean' }])).labels,
      // Without the fixture's own scene, one outline id is left: a unique outline match.
      all.filter((detection) => detection.scene.id !== 's-clean'),
    );
    expect(byOutline.labelsMatched).toBe(1);
    expect(byOutline.labelsUnmatched).toEqual([]);
    const shared = all.map((detection) =>
      detection.scene.id === 's-clean'
        ? { ...detection, scene: { ...detection.scene, id: 'x-clean' } }
        : detection,
    );
    const ambiguous = scoreBoundaryDetector(
      parseBoundaryLabels(JSON.stringify([{ sceneId: 's-clean', class: 'clean' }])).labels,
      shared,
    );
    expect(ambiguous.labelsMatched).toBe(0);
    expect(ambiguous.labelsUnmatched).toEqual([{ sceneId: 's-clean', reason: 'ambiguous_match' }]);
    const scoped = scoreBoundaryDetector(
      parseBoundaryLabels(
        JSON.stringify([{ stageId: 'stage-other', sceneId: 's-clean', class: 'clean' }]),
      ).labels,
      shared,
    );
    expect(scoped.labelsMatched).toBe(1);
    // Labelled as a check, detected not-applicable: no protection at all.
    expect(scoped.missedCandidates).toEqual([
      { stageId: 'stage-other', sceneId: 'o-1', order: 1, labelled: 'clean' },
    ]);
    expect(scoped.cleanMisclassifications).toEqual([]);
    const markdown = formatBoundaryScoreMarkdown(ambiguous, {
      labelsFile: 'labels.json',
      exportsDir: 'exports',
      bundles: [],
      generatedAt: '2026-12-04T00:00:00.000Z',
    });
    expect(markdown).toContain('NO LABEL MATCHED ANY SCENE');
  });
});
