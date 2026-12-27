/**
 * The attempt's own evidence behind a mathematics Planner V3 binding: what it was authorized
 * with, whether that still stands, and the exact passages its quiz may be written from.
 *
 * The binding is read by quiz id. Its evidence is read again from the attempt each time and
 * compared with the digest it was authorized with, so a changed source, answer or owner gives
 * no evidence at all, never a wider one.
 */
import { factGroupsOf, type FactUnit } from '@/lib/server/teaching-package/book-fact-coverage';
import {
  factQuizReferences,
  factReferenceText,
  type CheckQuizReference,
} from '@/lib/server/teaching-package/check-quiz-keys';
import type {
  KeyedGuideItem,
  ResolvedTeacherGuide,
} from '@/lib/server/teaching-package/guide-answers';
import type { QuizBinding } from '@/lib/server/teaching-package/math-planner-assessment';
import type {
  AssessmentFigure,
  TaskFigureEntry,
} from '@/lib/server/teaching-package/math-planner-figures';
import type { EmbeddedHold } from '@/lib/server/teaching-package/math-planner-holds';
import type {
  AssessmentIdentity,
  BoundAssessment,
} from '@/lib/server/teaching-package/math-planner-pools';
import {
  checkHeadingsOf,
  printedItemOf,
  shortDigest,
  taskSpanOf,
  westernDigits,
  type PrintedItem,
} from '@/lib/server/teaching-package/math-planner-items';
import { isEngineAttempt } from '@/lib/server/teaching-package/math-planner-counts';
import { hasTaskMarker } from '@/lib/server/teaching-package/whiteboard-profile-coverage';
import type { SceneOutline } from '@/lib/types/generation';
import type { GenerationInputSnapshot, KafuoTeacherGuideItem } from '@/lib/types/teaching-package';

// ── What an item is authorized with ─────────────────────────────────────────────────

/** What a quiz item was authorized with. A change of any part makes the binding stale. */
export function itemEvidence(
  item: Pick<KeyedGuideItem, 'contentUnitId' | 'label' | 'answer'>,
  printed: PrintedItem,
  owner: { objectiveRef: string; part?: number },
): string {
  return shortDigest([
    'item',
    String(item.contentUnitId),
    item.label,
    printed.text,
    item.answer,
    owner.objectiveRef,
    owner.part ?? null,
  ]);
}

/** The same for a printed fact. */
export function factEvidence(
  fact: { unitId: string; text: string },
  owner: { objectiveRef: string; part?: number },
): string {
  return shortDigest(['fact', fact.unitId, fact.text, owner.objectiveRef, owner.part ?? null]);
}

/** The same for the sole conceptual question: the passages it may be written from. */
export function conceptEvidence(
  units: readonly { id: string; text: string }[],
  owner: { objectiveRef: string },
): string {
  return shortDigest(['concept', units.map(({ id, text }) => [id, text]), owner.objectiveRef]);
}

// ── What stands now ─────────────────────────────────────────────────────────────────

/** The attempt's own evidence, read again wherever a binding is used. */
export interface AssessmentEvidence {
  guide: Pick<ResolvedTeacherGuide, 'keyed'> | null;
  /** Every record of the guide as sent, held and unresolved ones included. */
  guideItems: readonly (Pick<KafuoTeacherGuideItem, 'contentUnitId' | 'label' | 'status'> &
    Partial<Pick<KafuoTeacherGuideItem, 'answer' | 'modelAnswer'>>)[];
  /** The units' prompt text. */
  unitTexts: ReadonlyMap<string, string>;
  factUnits: readonly FactUnit[];
  /** The lesson's approved figures as their own source records them. */
  figures?: readonly AssessmentFigure[];
  /** The content revision the lesson was read from. */
  sourceRevision?: string | null;
}

/** An entry as it is authorized, before its reference and its digest exist. */
export type AssessmentEntry = Omit<BoundAssessment, 'ref' | 'evidence'>;

/** The objective a quiz assesses and the flow position it stands at. */
export interface AssessmentOwner {
  objectiveRef: string;
  assessmentPosition: number;
}

/** What the entry prints and answers now, or null when the lesson does not say it. */
function wordsOf(
  { identity, unitIds, part }: AssessmentEntry,
  { objectiveRef }: AssessmentOwner,
  lesson: AssessmentEvidence,
): { digest: string; reference: BoundReference | null } | null {
  const owner = { objectiveRef, ...(part !== undefined ? { part } : {}) };
  if (identity.kind === 'item') {
    const bound = boundItemOf(identity, lesson);
    return (
      bound && {
        digest: itemEvidence(bound.item, bound.printed, owner),
        reference: { item: bound.item, question: bound.printed.text },
      }
    );
  }
  if (identity.kind === 'fact') {
    const found = factReferencesOf(identity.unitId, lesson).find(
      (reference) => reference.fact && shortDigest(reference.fact.text) === identity.fact,
    );
    return found?.fact
      ? {
          digest: factEvidence(found.fact, owner),
          reference: { item: found.item, question: found.question, fact: found.fact },
        }
      : null;
  }
  const units = unitIds.flatMap((id) => {
    const text = lesson.unitTexts.get(id);
    return text === undefined ? [] : [{ id, text }];
  });
  return units.length === unitIds.length
    ? { digest: conceptEvidence(units, { objectiveRef }), reference: null }
    : null;
}

/** Each figure by its bytes, its place in the source and the words printed with it. */
function figuresOf(ids: readonly string[], lesson: AssessmentEvidence): unknown[] | null {
  const found = ids.map((id) => (lesson.figures ?? []).filter((figure) => figure.id === id));
  if (found.some((figures) => figures.length !== 1)) return null;
  return found.map(([figure]) => [
    figure!.id,
    figure!.sha256 ?? null,
    [...(figure!.sourceContentUnitIds ?? [])].map(String).sort(),
    [...(figure!.sourceBlockIds ?? [])].map(String).sort(),
    figure!.figureLabel ?? null,
    figure!.caption ?? null,
  ]);
}

/**
 * The one reading of an entry's evidence: the pool authorizes with it, and every later reader
 * calls it again on the lesson it holds and compares the digests. It covers everything the
 * entry was authorized as, so no field can be changed under a digest that was kept. Null when
 * the lesson no longer proves the entry.
 */
export function evidenceOf(
  entry: AssessmentEntry,
  owner: AssessmentOwner,
  lesson: AssessmentEvidence,
): { digest: string; reference: BoundReference | null } | null {
  const words = wordsOf(entry, owner, lesson);
  const figures = figuresOf(entry.figureIds ?? [], lesson);
  if (!words || !figures) return null;
  return {
    digest: shortDigest([
      words.digest,
      owner.assessmentPosition,
      entry.identity,
      entry.unitIds,
      entry.priority,
      entry.use,
      entry.skillUnitId ?? null,
      entry.skillUnitIds ?? null,
      figures,
      lesson.sourceRevision ?? null,
    ]),
    // With its own proved pictures, so a name only they show is read from them and no other.
    reference:
      words.reference && entry.figureIds?.length
        ? { ...words.reference, figureIds: entry.figureIds }
        : words.reference,
  };
}

export const recordsOf = (unitId: string, evidence: AssessmentEvidence) =>
  evidence.guideItems.filter((record) => String(record.contentUnitId) === unitId);

const keyedItemOf = (
  identity: Extract<AssessmentIdentity, { kind: 'item' }>,
  evidence: AssessmentEvidence,
): KeyedGuideItem | undefined =>
  evidence.guide?.keyed.find(
    (item) =>
      String(item.contentUnitId) === identity.unitId &&
      item.label === identity.label &&
      item.answer.type !== 'choice',
  );

/**
 * Whether a person approved this item's answer. `settled` says how a doubt was closed and not
 * that the answer was approved (owner, 22 Dec 2026), and two records of one item do not say
 * which of them holds. Today's Planner reads both statuses as before.
 */
export function isApprovedItem(
  { unitId, label }: Extract<AssessmentIdentity, { kind: 'item' }>,
  evidence: AssessmentEvidence,
): boolean {
  const records = recordsOf(unitId, evidence).filter((record) => record.label === label);
  return records.length === 1 && records[0]!.status === 'approved';
}

/** The bound item with its exact range, or null when either is gone. */
function boundItemOf(
  identity: Extract<AssessmentIdentity, { kind: 'item' }>,
  evidence: AssessmentEvidence,
): { item: KeyedGuideItem; printed: PrintedItem } | null {
  const item = isApprovedItem(identity, evidence) ? keyedItemOf(identity, evidence) : undefined;
  const text = evidence.unitTexts.get(identity.unitId);
  const printed =
    item && text ? printedItemOf(text, item, recordsOf(identity.unitId, evidence)) : null;
  return item && printed ? { item, printed } : null;
}

const factReferencesOf = (unitId: string, evidence: AssessmentEvidence) =>
  factQuizReferences(
    evidence.factUnits.filter(({ unit }) => String(unit.contentUnitId) === unitId),
    new Set(),
  );

export type BoundReference = Omit<CheckQuizReference, 'tag'>;

/** A digest of the binding as a whole: which items, in which order, and what each is for. */
const sealOf = (binding: QuizBinding) =>
  shortDigest([
    binding.outlineId,
    binding.objectiveRef,
    binding.assessmentPosition,
    binding.items.map(({ ref, evidence }) => [ref, evidence]),
    binding.points,
    binding.addedRequired ?? 0,
  ]);

/** The binding as it was accepted, so a later loss, repeat or change of order shows. */
export const sealed = (binding: QuizBinding): QuizBinding => ({
  ...binding,
  seal: sealOf(binding),
});

/** A binding without its seal is not known to be the accepted one. */
export const isSealed = (binding: QuizBinding) => binding.seal === sealOf(binding);

/** What a lesson owes besides its quizzes: checks printed in an example, and task figures. */
export interface RetainedDuties {
  embeddedHolds: EmbeddedHold[];
  taskFigures: TaskFigureEntry[];
}

const dutiesSealOf = ({ embeddedHolds, taskFigures }: RetainedDuties) =>
  // As the store gives it back: a field that is undefined is not there.
  shortDigest(JSON.parse(JSON.stringify(['duties', embeddedHolds, taskFigures])));

/** What an attempt retains of them. A lesson that has none says so: silence proves nothing. */
export const sealedDuties = (duties: RetainedDuties) => ({
  ...duties,
  dutiesSeal: dutiesSealOf(duties),
});

/** Whether a retained record still says all that the lesson owes, as its run wrote it. */
export const dutiesStand = (
  record: (Partial<RetainedDuties> & { dutiesSeal?: string }) | null | undefined,
): boolean =>
  Array.isArray(record?.embeddedHolds) &&
  Array.isArray(record.taskFigures) &&
  record.dutiesSeal === dutiesSealOf(record as RetainedDuties);

/**
 * The evidence of every bound entry, in order, or null when the evidence of any one is not
 * exactly what it was authorized with. A concept has no reference of its own (`null` entry).
 */
export function currentEvidence(
  binding: QuizBinding,
  evidence: AssessmentEvidence,
): Array<BoundReference | null> | null {
  if (binding.items.length === 0) return null;
  if (!isSealed(binding)) return null;
  const found: Array<BoundReference | null> = [];
  for (const item of binding.items) {
    const now = evidenceOf(item, binding, evidence);
    if (!now || now.digest !== item.evidence) return null;
    found.push(now.reference);
  }
  return found;
}

/**
 * Whether the binding still stands on the evidence it was authorized with. An empty reference
 * list alone does not say: the conceptual fallback never has one.
 */
export function isBindingCurrent(
  binding: QuizBinding | undefined,
  evidence: AssessmentEvidence,
): binding is QuizBinding {
  return binding !== undefined && currentEvidence(binding, evidence) !== null;
}

/**
 * The exact references of a bound quiz, in its own order. Empty when it has no binding, is
 * the conceptual fallback, or any entry's source, answer, objective or part changed: a quiz is
 * never written from fewer or other items than it was bound to.
 */
export function boundQuizReferences(
  binding: QuizBinding | undefined,
  evidence: AssessmentEvidence,
): CheckQuizReference[] {
  let items = 0;
  let facts = 0;
  return ((binding && currentEvidence(binding, evidence)) || []).flatMap((reference) =>
    reference
      ? [
          {
            tag: reference.fact ? `FACT_${(facts += 1)}` : `ITEM_${(items += 1)}`,
            ...reference,
          },
        ]
      : [],
  );
}

/** The only quiz that may be written without a keyed answer: the bound conceptual one. */
export function isConceptualFallback(binding: QuizBinding | undefined): boolean {
  return binding?.items.length === 1 && binding.items[0]!.identity.kind === 'concept';
}

/** The approved figures the bound tasks need: the only ones their quiz may show. */
export function boundQuizFigureIds(binding: Pick<QuizBinding, 'items'> | undefined): string[] {
  return [...new Set((binding?.items ?? []).flatMap((item) => item.figureIds ?? []))];
}

// ── The retained plan ───────────────────────────────────────────────────────────────

/** What an attempt retains of a V3 plan, as every reader after the run finds it. */
type RetainedPlan = Pick<GenerationInputSnapshot, 'mathPlannerAssessment' | 'mathPlannerCounts'>;

export const retainedBindingOf = (
  outlineId: string,
  plan: RetainedPlan | undefined,
): QuizBinding | undefined =>
  plan?.mathPlannerAssessment?.bindings.find((entry) => entry.outlineId === outlineId);

/**
 * Whether a quiz of a V3 lesson must stand on a binding: every quiz but the attempts the
 * engine recorded as its own. One added after the plan has none, and is no attempt because its
 * id looks like one: where nobody recorded who wrote it, it owes one.
 */
export function owesBinding(outlineId: string, plan: RetainedPlan | undefined): boolean {
  if (retainedBindingOf(outlineId, plan)) return true;
  const origins = plan?.mathPlannerCounts?.origins;
  return origins === undefined || !isEngineAttempt(outlineId, origins);
}

/** Whether a plan entry still asks for what the quiz was bound to: its points and its units. */
export function carriesBinding(
  entry: Pick<SceneOutline, 'keyPoints' | 'sourceContentUnitIds'> | undefined,
  binding: QuizBinding,
): boolean {
  const points = entry?.keyPoints ?? [];
  const bound = binding.points ?? [];
  return (
    points.length === bound.length &&
    points.every((point, index) => point === bound[index]) &&
    citesBinding(entry?.sourceContentUnitIds ?? [], binding)
  );
}

/** Whether these are exactly the units the bound items are printed in. */
export function citesBinding(unitIds: readonly string[], binding: QuizBinding): boolean {
  const cited = new Set(unitIds.map(String));
  const owned = new Set(binding.items.flatMap((item) => item.unitIds));
  return cited.size === owned.size && [...owned].every((id) => cited.has(id));
}

// ── What it is written from ─────────────────────────────────────────────────────────

/** A numbered or lettered task at a line's start. */
const NUMBERED_TASK = /^\s*\(?\s*\d{1,3}\s*[A-Ha-hأ-د]?\s*\)|^\s*\(\s*\d{1,3}\s/u;

/** A unit's teaching, without a check printed inside it and without a numbered task. */
function withoutTasks(text: string): string {
  let kept = '';
  let from = 0;
  for (const heading of checkHeadingsOf(text)) {
    if (heading.from < from) continue;
    kept += text.slice(from, heading.from);
    const next = checkHeadingsOf(text).find((other) => other.from > heading.from)?.from;
    const passage = text.slice(heading.to, next);
    const span = taskSpanOf(passage);
    // A title with no question under it names a check another unit prints. Otherwise the
    // passage goes on where the task's own words end, when that is printed.
    from = span
      ? heading.to + (span.exact ? (span.after ?? passage.length) : passage.length)
      : heading.to;
  }
  kept += text.slice(from);
  return kept
    .split('\n')
    .filter((line) => !(NUMBERED_TASK.test(westernDigits(line)) && hasTaskMarker(line)))
    .join('\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();
}

export const flat = (text: string) => westernDigits(text).replace(/\s+/gu, ' ').trim();

/** The passage that states a fact: the unit's teaching, or the fact's own sentence alone. */
function factPassage(
  identity: Extract<AssessmentIdentity, { kind: 'fact' }>,
  text: string,
  evidence: AssessmentEvidence,
): string {
  const facts = evidence.factUnits.find(
    ({ unit }) => String(unit.contentUnitId) === identity.unitId,
  )?.facts;
  const fact = facts?.find((entry) => shortDigest(factReferenceText(entry)) === identity.fact);
  if (!fact) return '';
  const taught = withoutTasks(text);
  // The fact reader keeps its sentence without the notation of the page (`∠`, `≅`, `^\circ`), so
  // the teaching is read as it reads it. Its own plain form is no text to write from.
  if (
    flat(taught).includes(flat(fact.sentence)) ||
    flat(taught).includes(flat(fact.text)) ||
    factGroupsOf(taught).some((group) => flat(group.text).includes(flat(fact.sentence)))
  )
    return taught;
  return hasTaskMarker(fact.sentence) ? '' : fact.sentence;
}

/**
 * The passages a bound quiz may be written from. An item gives its own printed range and what
 * it shares, a fact the passage that states it, the conceptual question its units' teaching: a
 * reserved question, another item or a check printed inside a unit never reaches the writer.
 */
export function boundQuizSourceUnits<Unit extends { id: string | number; text: string }>(
  binding: QuizBinding,
  units: readonly Unit[],
  evidence: AssessmentEvidence,
): Unit[] {
  if (!isBindingCurrent(binding, evidence)) return [];
  return units.flatMap((unit) => {
    const id = String(unit.id);
    const text = binding.items
      .filter((item) => item.unitIds.includes(id))
      .map(({ identity }) => {
        if (identity.kind === 'item')
          return identity.unitId === id
            ? (boundItemOf(identity, evidence)?.printed.text ?? '')
            : '';
        return identity.kind === 'fact'
          ? factPassage(identity, unit.text, evidence)
          : withoutTasks(unit.text);
      })
      .filter((own, index, all) => own !== '' && all.indexOf(own) === index)
      .join('\n\n');
    return text ? [{ ...unit, text }] : [];
  });
}

/**
 * The units of an episode with each check printed inside another unit offered as a check of its
 * own. Every reader of the units keeps the LAST entry of an id, so the check goes right before
 * the full unit, which stays what it was.
 */
export function withEmbeddedCheckUnits<
  Unit extends { id: string | number; text: string; subtype?: string | null },
>(units: readonly Unit[], holds: readonly { unitId: string; text: string }[]): Unit[] {
  return units.flatMap((unit) => [
    ...holds
      .filter((hold) => hold.unitId === String(unit.id))
      .map((hold) => ({ ...unit, text: hold.text, subtype: 'CHECK_UNDERSTANDING' })),
    unit,
  ]);
}
