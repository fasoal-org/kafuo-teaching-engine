import { describe, expect, it } from 'vitest';

import type {
  BoundAssessment,
  QuizBinding,
} from '@/lib/server/teaching-package/math-planner-assessment';
import type { InsertionSource } from '@/lib/server/teaching-package/math-planner-counts';
import {
  boundQuizFigureIds,
  boundQuizReferences,
  boundQuizSourceUnits,
  dutiesStand,
  evidenceOf,
  isBindingCurrent,
  isConceptualFallback,
  owesBinding,
  sealed,
  sealedDuties,
  withEmbeddedCheckUnits,
  type AssessmentEvidence,
} from '@/lib/server/teaching-package/math-planner-evidence';
import type { AssessmentFigure } from '@/lib/server/teaching-package/math-planner-figures';
import { LONG_PASSAGE, lessonUnits, mathLesson } from '@/tests/fixtures/math-planner-lesson';

const lesson = mathLesson();
const evidence: AssessmentEvidence = lesson.evidence;

const OWNER = { objectiveRef: 'lo-1', assessmentPosition: 2 };
/** An item bound the way the pools authorize it: the whole entry, by the one reading of it. */
function boundItem(
  unitId: string,
  label: string,
  from: AssessmentEvidence = evidence,
  rest: Partial<BoundAssessment> = {},
): BoundAssessment {
  const entry = {
    priority: 1 as const,
    use: 'application' as const,
    unitIds: [unitId],
    identity: { kind: 'item' as const, unitId, label },
    part: 1,
    ...rest,
  };
  return {
    ref: `ref-${unitId}-${label}`,
    ...entry,
    evidence: evidenceOf(entry, OWNER, from)!.digest,
  };
}
const bindingOf = (...items: BoundAssessment[]): QuizBinding =>
  sealed({
    outlineId: 'q-1',
    ...OWNER,
    items,
    points: items.map((_, index) => `purpose ${index + 1}`),
  });

describe('what a bound quiz is written from', () => {
  it('reads the approved answer of exactly the bound items, in the quiz’s order', () => {
    const references = boundQuizReferences(
      bindingOf(boundItem('practice-1', '8'), boundItem('check-1', '1A')),
      evidence,
    );
    expect(references.map(({ tag, item }) => [tag, 'label' in item ? item.label : null])).toEqual([
      ['ITEM_1', '8'],
      ['ITEM_2', '1A'],
    ]);
    // The instruction the item shares, and never another item of the unit.
    expect(references[0]!.question).toContain('أوجد ميل المستقيم');
    expect(references[0]!.question).toContain('(41, 43)');
    expect(references[0]!.question).not.toContain('(31, 33)');
  });

  it.each<[string, (from: AssessmentEvidence) => AssessmentEvidence, Partial<QuizBinding>?]>([
    [
      'its answer changed',
      (from) => ({
        ...from,
        guide: {
          keyed: from.guide!.keyed.map((entry) =>
            entry.label === '8'
              ? { ...entry, answer: { type: 'number' as const, value: 9 } }
              : entry,
          ),
        },
      }),
    ],
    [
      'its answer is no longer approved',
      (from) => ({
        ...from,
        guide: { keyed: from.guide!.keyed.filter((entry) => entry.label !== '8') },
      }),
    ],
    [
      'its printed words changed',
      (from) => ({
        ...from,
        unitTexts: new Map(from.unitTexts).set(
          'practice-1',
          from.unitTexts.get('practice-1')!.replace('(42, 46)', '(42, 47)'),
        ),
      }),
    ],
    ['its unit is gone', (from) => ({ ...from, unitTexts: new Map() })],
    ['another objective owns it', (from) => from, { objectiveRef: 'lo-2' }],
  ])('gives no reference and no passage when %s', (_name, change, owner = {}) => {
    const now = change(evidence);
    const binding = {
      ...bindingOf(boundItem('check-1', '1A'), boundItem('practice-1', '8')),
      ...owner,
    };
    expect(isBindingCurrent(binding, now)).toBe(false);
    expect(boundQuizReferences(binding, now)).toEqual([]);
    expect(boundQuizSourceUnits(binding, lesson.input.units, now)).toEqual([]);
  });

  it('gives nothing to a quiz moved to another part, without a binding, or bound before digests', () => {
    const bound = boundItem('practice-1', '8');
    const { evidence: _digest, ...old } = bound;
    for (const binding of [
      bindingOf({ ...bound, part: 2 }),
      bindingOf(old as BoundAssessment),
      bindingOf(),
      undefined,
    ])
      expect(boundQuizReferences(binding, evidence)).toEqual([]);
  });

  // Second review, blocker 4: the digest covered the words, the answer, the part and the
  // objective only, so the rest could be changed under a binding that still looked proved.
  describe('every field an item was authorized with', () => {
    const FIGURE: AssessmentFigure = {
      id: 'src-1',
      sha256: 'a'.repeat(64),
      sourceContentUnitIds: ['practice-1'],
      sourceBlockIds: ['b-1'],
      figureLabel: 'شكل 8',
      caption: 'مستقيم',
    };
    const withFigure: AssessmentEvidence = {
      ...evidence,
      figures: [FIGURE, { ...FIGURE, id: 'src-2' }],
      sourceRevision: 'rev-1',
    };
    const bound = boundItem('practice-1', '8', withFigure, {
      skillUnitId: 'example-1',
      figureIds: ['src-1'],
    });

    it('stands while the lesson and the binding are what they were', () => {
      expect(isBindingCurrent(bindingOf(bound), withFigure)).toBe(true);
      // The same lesson read back in another order of its lists.
      const again = { ...withFigure, figures: [...withFigure.figures!].reverse() };
      expect(isBindingCurrent(bindingOf(bound), again)).toBe(true);
    });

    it.each<[string, Partial<BoundAssessment>]>([
      ['figure', { figureIds: ['src-2'] }],
      ['figure, taken away', { figureIds: undefined }],
      ['skill unit', { skillUnitId: 'example-2' }],
      ['set of skill units', { skillUnitIds: ['example-1', 'example-2'] }],
      ['priority', { priority: 4 }],
      ['use', { use: 'recall' }],
      ['cited unit', { unitIds: ['practice-1', 'rule-1'] }],
      ['part', { part: 2 }],
      ['item', { identity: { kind: 'item', unitId: 'practice-1', label: '7' } }],
    ])('does not stand with another %s under the digest it kept', (_name, edit) => {
      expect(isBindingCurrent(bindingOf({ ...bound, ...edit }), withFigure)).toBe(false);
    });

    it('does not stand at another flow position under the digest it kept', () => {
      const moved = { ...bindingOf(bound), assessmentPosition: 4 };
      expect(isBindingCurrent(moved, withFigure)).toBe(false);
    });

    it.each<[string, Partial<AssessmentFigure> | null]>([
      ['has other bytes', { sha256: 'b'.repeat(64) }],
      ['is linked to another unit', { sourceContentUnitIds: ['practice-2'] }],
      ['stands in another block', { sourceBlockIds: ['b-9'] }],
      ['has another label', { figureLabel: 'شكل 7' }],
      ['has another caption', { caption: 'مثلث' }],
      ['is not in the lesson', null],
    ])('does not stand when its figure %s', (_name, change) => {
      const figures = change ? [{ ...FIGURE, ...change }] : [];
      expect(isBindingCurrent(bindingOf(bound), { ...withFigure, figures })).toBe(false);
    });

    it('does not stand where nobody can say which figures the lesson has', () => {
      expect(isBindingCurrent(bindingOf(bound), { ...withFigure, figures: undefined })).toBe(false);
      // An item that needs none is not asked for them.
      const plain = boundItem('practice-1', '8', evidence);
      expect(isBindingCurrent(bindingOf(plain), { ...evidence, figures: [] })).toBe(true);
    });

    it('does not stand on another content revision', () => {
      const later = { ...withFigure, sourceRevision: 'rev-2' };
      expect(isBindingCurrent(bindingOf(bound), later)).toBe(false);
    });
  });

  // Owner decision G: a guide answer that is only settled was never approved for V3.
  it('is no evidence for an answer that is settled and not approved', () => {
    const statusOf = (status: 'approved' | 'settled'): AssessmentEvidence => ({
      ...evidence,
      guideItems: evidence.guideItems.map((record) =>
        record.contentUnitId === 'practice-1' && record.label === '8'
          ? { ...record, status }
          : record,
      ),
    });
    const entry = boundItem('practice-1', '8');
    const owner = { objectiveRef: 'lo-1', assessmentPosition: 2 };
    expect(evidenceOf(entry, owner, statusOf('approved'))).not.toBeNull();
    expect(evidenceOf(entry, owner, statusOf('settled'))).toBeNull();
    expect(boundQuizReferences(bindingOf(entry), statusOf('settled'))).toEqual([]);
    // Two records of one item: nobody can say which of them was approved.
    const twice = statusOf('settled').guideItems.filter(({ label }) => label === '8');
    expect(
      evidenceOf(entry, owner, { ...evidence, guideItems: [...evidence.guideItems, ...twice] }),
    ).toBeNull();
  });

  // Second review, blocker 4: `owesBinding('staff-attempt', {})` said no.
  it('is owed by every quiz the engine did not record as its own attempt', () => {
    const recorded = (inserted: Record<string, InsertionSource>) =>
      ({ mathPlannerCounts: { origins: { planned: ['q-1'], inserted } } }) as never;
    expect(owesBinding('s-1-attempt', recorded({ 's-1-attempt': 'attempt' }))).toBe(false);
    expect(owesBinding('s-1-attempt', recorded({ 's-1-attempt': 'person' }))).toBe(true);
    expect(owesBinding('s-1-attempt', recorded({}))).toBe(true);
    // No record of who wrote it: the end of an id is no proof.
    for (const plan of [undefined, {}]) expect(owesBinding('staff-attempt', plan)).toBe(true);
  });

  it('is not shortened, repeated or put in another order after it was sealed', () => {
    const [seventh, eighth] = [boundItem('practice-1', '7'), boundItem('practice-1', '8')];
    const whole = sealed(bindingOf(seventh, eighth));
    expect(isBindingCurrent(whole, evidence)).toBe(true);
    const edits: Partial<QuizBinding>[] = [
      { items: [eighth, seventh] },
      { items: [seventh], points: ['purpose 1'] },
      { items: [seventh, seventh] },
      { points: ['purpose 2', 'purpose 1'] },
      { outlineId: 'q-2' },
    ];
    for (const edit of edits) expect(isBindingCurrent({ ...whole, ...edit }, evidence)).toBe(false);
    // Without its seal nobody can say what was accepted: the whole one included.
    for (const edit of [{}, ...edits])
      expect(isBindingCurrent({ ...whole, ...edit, seal: undefined }, evidence)).toBe(false);
  });

  it('comes with the whole list of what else the lesson owes, an empty one included', () => {
    const hold = { unitId: 'example-1', taskId: 'example-1#1', text: '1) أوجد الميل' };
    const picture = { unitId: 'example-1', figures: [{ id: 'src-1' }], attempt: false };
    const kept = sealedDuties({ embeddedHolds: [hold], taskFigures: [picture] });
    // As the store gives it back.
    expect(dutiesStand(JSON.parse(JSON.stringify(kept)))).toBe(true);
    expect(dutiesStand(sealedDuties({ embeddedHolds: [], taskFigures: [] }))).toBe(true);
    for (const lost of [
      { embeddedHolds: undefined },
      { embeddedHolds: [] },
      { embeddedHolds: [{ ...hold, text: '1) أوجد القاطع' }] },
      { taskFigures: undefined },
      { taskFigures: [] },
      { dutiesSeal: undefined },
      { embeddedHolds: undefined, taskFigures: undefined, dutiesSeal: undefined },
    ])
      expect(dutiesStand({ ...kept, ...lost })).toBe(false);
    expect(dutiesStand(undefined)).toBe(false);
  });

  it('cuts a unit down to the bound question, so another one never reaches the writer', () => {
    const units = lesson.input.units.map(({ id, text }) => ({ id, text }));
    const cut = boundQuizSourceUnits(bindingOf(boundItem('practice-1', '8')), units, evidence);
    expect(cut.map(({ id }) => id)).toEqual(['practice-1']);
    expect(cut[0]!.text).toContain('أوجد ميل المستقيم');
    expect(cut[0]!.text).toContain('(41, 43)');
    expect(cut[0]!.text).not.toMatch(/\(2, 4\)|\(31, 33\)/);
  });

  it('lets only the sole conceptual question be written without a keyed answer', () => {
    const text =
      'المستقيمات المتوازية لها الميل نفسه.\nتحقق من فهمك\n4) أوجد ميل المستقيم المار بالنقطتين (1, 1)، (2, 2).';
    const from = { ...evidence, unitTexts: new Map([['idea', text]]) };
    const entry = {
      priority: 5 as const,
      use: 'conceptual_fallback' as const,
      unitIds: ['idea'],
      identity: { kind: 'concept' as const },
    };
    const concept = bindingOf({
      ref: 'ref-idea',
      ...entry,
      evidence: evidenceOf(entry, OWNER, from)!.digest,
    });
    expect(isConceptualFallback(concept)).toBe(true);
    expect(isConceptualFallback(bindingOf(boundItem('practice-1', '8')))).toBe(false);
    expect(isConceptualFallback(undefined)).toBe(false);
    // No reference of its own, and still told apart from a stale binding.
    expect(boundQuizReferences(concept, from)).toEqual([]);
    expect(isBindingCurrent(concept, from)).toBe(true);
    expect(isBindingCurrent(concept, { ...from, unitTexts: new Map([['idea', 'غيره']]) })).toBe(
      false,
    );
    // Its passage teaches; the check printed inside it is no material for its question.
    const [unit] = boundQuizSourceUnits(concept, [{ id: 'idea', text }], from);
    expect(unit!.text).toContain('المستقيمات المتوازية لها الميل نفسه');
    expect(unit!.text).not.toMatch(/تحقق من فهمك|\(1, 1\)/);
  });

  // The shape of lesson 212's unit 6348: the writer was sent «mangle 1 + mangle 2 = 180°».
  it('gives the quiz on a printed fact the sentence as the book prints it', () => {
    const printed =
      'إذا كان m\\angle 1 + m\\angle 2 = 180^\\circ، وكان m\\angle 2 + m\\angle 3 = 180^\\circ، فإن \\angle 1 \\cong \\angle 3.';
    const from = mathLesson({
      units: lessonUnits().map((unit) =>
        unit.id === 'rule-1'
          ? {
              ...unit,
              text: `المكملتان لزاوية واحدة\n${LONG_PASSAGE}\n${printed}\nتحقق من فهمك\n4) أوجد m\\angle 5.`,
            }
          : unit,
      ),
    });
    const fact = from.projection.pools.objectives
      .flatMap(({ records }) => records)
      .find(({ identity }) => identity.kind === 'fact' && identity.unitId === 'rule-1')!;
    const [unit] = boundQuizSourceUnits(
      sealed({ outlineId: 'q-1', ...OWNER, items: [fact], points: ['purpose 1'] }),
      from.input.units.map(({ id, text }) => ({ id, text })),
      from.evidence,
    );
    expect(unit!.text).toContain(printed);
    expect(unit!.text).not.toMatch(/mangle|تحقق من فهمك|angle 5/);
  });

  it('names only the figures the bound tasks need', () => {
    const [a, b] = [boundItem('practice-1', '7'), boundItem('practice-1', '8')];
    expect(
      boundQuizFigureIds(bindingOf({ ...a, figureIds: ['f1', 'f2'] }, { ...b, figureIds: ['f2'] })),
    ).toEqual(['f1', 'f2']);
    expect(boundQuizFigureIds(bindingOf(a, b))).toEqual([]);
    expect(boundQuizFigureIds(undefined)).toEqual([]);
  });

  it('offers a check printed inside a unit right before the unit, which stays whole', () => {
    const units = [
      { id: 'a', text: 'مثال كامل', subtype: 'WORKED_EXAMPLE' },
      { id: 'b', text: 'مفهوم', subtype: null },
    ];
    expect(withEmbeddedCheckUnits(units, [{ unitId: 'a', text: '1) أوجد x.' }])).toEqual([
      { id: 'a', text: '1) أوجد x.', subtype: 'CHECK_UNDERSTANDING' },
      units[0],
      units[1],
    ]);
    expect(withEmbeddedCheckUnits(units, [])).toEqual(units);
  });
});
