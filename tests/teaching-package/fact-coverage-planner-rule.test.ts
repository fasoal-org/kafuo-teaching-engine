/**
 * F-W1 (fact-coverage plan, 28 Nov 2026): the planner is asked for one teaching slide per
 * paragraph group, with the group's printed facts named.
 *
 * Shaped after the teacher's report on chemistry lesson 309 «قصة مادتين» (approved snapshot
 * 59): unit 5693 is kind-less and prints, in one unit, how ozone forms, how it is measured,
 * the scientist Dobson, the unit DU and the «ozone hole». One slide on how ozone forms cited
 * it and the unit counted as taught.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  annotateBookMarkers,
  findBookCoverageGaps,
  IDEAS_MERGED,
  ideasMergedSlides,
  requireTaughtUnits,
  teacherParityBook,
} from '@/lib/server/teaching-package/book-coverage';
import {
  bookPartMapFor,
  bookPartsRequirement,
  findBookOrderDiagnostics,
  listedPartUnitIds,
  placeOutlinesByBookPart,
} from '@/lib/server/teaching-package/book-part-placement';
import { paragraphCountOf, paragraphGroupsOf } from '@/lib/server/teaching-package/book-paragraphs';
import type { SceneOutline } from '@/lib/types/generation';
import type {
  KafuoBookStructure,
  KafuoBookStructureUnit,
  LearningObjectiveRef,
  TeachingFlowEntry,
} from '@/lib/types/teaching-package';

interface Lesson309 {
  rules: KafuoBookStructure['rules'];
  units: KafuoBookStructureUnit[];
  objectives: LearningObjectiveRef[];
  texts: Record<string, string>;
}

const lesson = (): Lesson309 =>
  JSON.parse(
    readFileSync(
      join(__dirname, '..', 'fixtures', 'fact-coverage', 'lesson-309-book.json'),
      'utf8',
    ),
  ) as Lesson309;

const BOOK = (): KafuoBookStructure => ({
  templateVersionId: '7',
  rules: lesson().rules,
  units: lesson().units,
});

// g5.v11/v12 flow: the opener, then each objective's slides and its quiz.
const FLOW: TeachingFlowEntry[] = [
  { stage: 'lesson_opener', instructions: 'cover' },
  { stage: 'outcome_visual_explanations', instructions: 'O1' },
  { stage: 'outcome_check_understanding', instructions: 'Q1' },
  { stage: 'outcome_visual_explanations', instructions: 'O2' },
  { stage: 'outcome_check_understanding', instructions: 'Q2' },
  { stage: 'outcome_visual_explanations', instructions: 'O3' },
  { stage: 'outcome_check_understanding', instructions: 'Q3' },
] as TeachingFlowEntry[];

const V12 = { key: 'g5', version: 'g5.v12' } as const;
const V11 = { key: 'g5', version: 'g5.v11' } as const;

/** The rule, word for word as the backend's v12 core text says it (`g5_v12.py`). */
const RULE =
  'A listed unit with several paragraphs, or with headed sub-sections, gets one teaching ' +
  "slide per paragraph group, in book order. Each slide's keyPoints name that group's " +
  'printed facts: numbers with their units, names, methods, lists and definitions.';

/** The planner text of a run on this lesson, the way `generation-runner` assembles it. */
function plannerText(model: typeof V12 | typeof V11): string {
  const { objectives, texts } = lesson();
  const map = bookPartMapFor(model, BOOK(), objectives, FLOW);
  if (!map) return '';
  const units = new Map(Object.entries(texts));
  return bookPartsRequirement(
    map,
    FLOW,
    new Set(units.keys()),
    new Map([...units].map(([id, text]) => [id, paragraphCountOf(text)] as const)),
  );
}

/** Paragraph groups: the book's printed blocks, a cut sentence joined, a description left out. */
describe('paragraph groups of a unit', () => {
  it('counts the printed blocks of lesson 309 and joins a sentence the book cut', () => {
    const { texts } = lesson();
    // 5693: formation, discovery, Dobson and the methods, the figure 4-1 caption, the
    // figure 5-1 caption, the 1990 team, the «ozone hole». Its picture's English description
    // prints nothing the lesson teaches and is no group.
    expect(
      paragraphGroupsOf(texts['5693']!).map((group) => group.split('\n')[0]!.slice(0, 12)),
    ).toEqual([
      'تكوُّن الأوز',
      'تم اكتشاف غا',
      'في عشرينيات ',
      'الشكل 4-1 يس',
      'الشكل 5-1 أك',
      'وجد فريق بحث',
      'ورغم أن تقلّ',
    ]);
    // The caption the book cut in two is one sentence, so one group.
    expect(paragraphGroupsOf(texts['5693']!)[3]!.split('\n')).toHaveLength(2);
    // 5688: its title (a question), two paragraphs, two figure captions.
    expect(paragraphCountOf(texts['5688']!)).toBe(5);
    expect(paragraphCountOf(texts['5692']!)).toBe(1);
  });
});

describe('F-W1: one slide per paragraph group, the facts named (g5.v12 only)', () => {
  it('shows the sentence in a g5.v12 planner prompt, once, with each long unit’s paragraph count', () => {
    // The rule is printed on the rule block's own lines; read here as one sentence.
    const text = plannerText(V12).replace(/\n {2}/g, ' ');
    expect(text.split(`- ${RULE}`).length).toBe(2);
    expect(text).toContain('5691 (5 paragraphs)');
    expect(text).toContain('5693 (7 paragraphs)');
    // One paragraph shows no count.
    expect(text).toContain('5692, 5693 (7 paragraphs)');
    // The rules it already had are still there.
    expect(text).toContain('EVERY LISTED UNIT IS TAUGHT');
    expect(text).toContain('ONE IDEA PER SLIDE');
  });

  it('shows a g5.v11 planner none of it: byte for byte, the parts list is not even built', () => {
    expect(plannerText(V11)).toBe('');
    expect(plannerText(V11)).not.toContain(RULE);
    expect(bookPartMapFor(V11, BOOK(), lesson().objectives, FLOW)).toBeNull();
  });

  it('shows the count on the unit’s own marker on g5.v12, and never without it', () => {
    const source =
      '[[CONTENT_UNIT id=5693 order=11 role=CONCEPT_EXPLANATION]]\n' +
      '[[CONTENT_UNIT id=5692 order=10 role=UNDERSTANDING_CHECK subtype=CHECK_UNDERSTANDING]]\n' +
      '[[CONTENT_UNIT id=5688 order=6 role=CONCEPT_EXPLANATION subtype=CORE_CONCEPT]]';
    const before = annotateBookMarkers(source, BOOK());
    const after = annotateBookMarkers(
      source,
      BOOK(),
      new Map([
        ['5693', 7],
        ['5692', 1],
      ]),
    );
    expect(after).toContain('id=5693 order=11 role=CONCEPT_EXPLANATION part=2 paragraphs=7]]');
    // One paragraph shows no count; the earlier models' markers are unchanged.
    expect(after).toContain('kind=UNDERSTANDING_CHECK element=try_it part=2]]');
    expect(before).not.toContain('paragraphs=');
    expect(after.replace(' paragraphs=7', '')).toBe(before);
  });

  it('keeps the parts list of every earlier caller byte for byte (no counts given)', () => {
    const map = bookPartMapFor(V12, BOOK(), lesson().objectives, FLOW)!;
    const withText = new Set(Object.keys(lesson().texts));
    const before = bookPartsRequirement(map, FLOW, withText);
    expect(bookPartsRequirement(map, FLOW, withText, null)).toBe(before);
    expect(before).not.toContain('paragraphs)');
  });
});

describe('F-W1: several slides on one unit, in book order', () => {
  const coverageBook = () => {
    const map = bookPartMapFor(V12, BOOK(), lesson().objectives, FLOW)!;
    return {
      map,
      book: teacherParityBook(requireTaughtUnits(BOOK(), listedPartUnitIds(map)), V12, undefined)!,
    };
  };

  const slide = (id: string, title: string, keyPoints: string[]): SceneOutline =>
    ({
      id,
      type: 'slide',
      slideType: 'content',
      contentRole: 'explanation',
      title,
      keyPoints,
      sourceContentUnitIds: ['5693'],
      teachingStage: { key: 'outcome_visual_explanations', flowIndex: 3 },
    }) as SceneOutline;

  it('the coverage gate passes a plan that gives 5693 three slides, one per group', () => {
    const { map, book } = coverageBook();
    const plan = [
      slide('a', 'تكوُّن الأوزون', ['يتكون غاز الأوزون O₃ في الستراتوسفير']),
      slide('b', 'قياس الأوزون', [
        'بدأ العالم دوبسون قياس كمية الأوزون',
        'تقاس كمية الأوزون عن طريق بالونات أو أقمار اصطناعية أو صواريخ',
      ]),
      slide('c', 'وحدة الدوبسون', ['300 دوبسون (DU) هو المستوى الطبيعي']),
    ];
    expect(
      findBookCoverageGaps(plan, book).filter((gap) => gap.unit.contentUnitId === '5693'),
    ).toEqual([]);
    // One idea per slide still holds: each slide teaches one unit, the same one.
    expect(ideasMergedSlides(plan, book)).toEqual([]);
    expect(findBookOrderDiagnostics(plan, map, FLOW)).toEqual([]);
    const placed = placeOutlinesByBookPart(plan, map, FLOW);
    const order = (placed?.outlines ?? plan).map((outline) => outline.id);
    expect(order).toEqual(['a', 'b', 'c']);
  });

  it('still reports two ideas on one slide (IDEAS_MERGED), so one unit per slide holds', () => {
    const { book } = coverageBook();
    const merged = {
      ...slide('m', 'الأوزون', ['x']),
      sourceContentUnitIds: ['5693', '5691'],
    } as SceneOutline;
    expect(ideasMergedSlides([merged], book).map((group) => group.outline.id)).toEqual(['m']);
    expect(IDEAS_MERGED).toBe('IDEAS_MERGED');
  });
});
