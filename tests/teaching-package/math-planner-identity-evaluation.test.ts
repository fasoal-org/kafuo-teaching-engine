/**
 * The offline evaluation of question identity (mathematics Planner V3): how many right
 * questions are accepted, how many are refused and why, and that no wrong one is accepted.
 * No model and no network. A lower acceptance is reported. A wrong acceptance fails.
 *
 * The invented cases are in the fixture. The real ones are saved quizzes, labelled by a person
 * before the code was run on them. They stay outside the fixture, so the test reads them when
 * they are there and says so when they are not. `MATH_IDENTITY_CORPUS` names another copy.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  factUnitsOf,
  type BookFact,
  type FactUnit,
} from '@/lib/server/teaching-package/book-fact-coverage';
import { factReferenceText } from '@/lib/server/teaching-package/check-quiz-keys';
import { parseGuideLabel, type KeyedGuideItem } from '@/lib/server/teaching-package/guide-answers';
import {
  boundQuizSourceUnits,
  evidenceOf,
  sealed,
  type AssessmentEvidence,
} from '@/lib/server/teaching-package/math-planner-evidence';
import {
  asksConcept,
  canAskFact,
  explainConcept,
  explainItem,
  explainReference,
  keyedOnReference,
  type IdentityReading,
  type IdentityVerdict,
} from '@/lib/server/teaching-package/math-planner-identity';
import { printedItemOf } from '@/lib/server/teaching-package/math-planner-items';
import type { KafuoBookStructure, KafuoTeacherGuideAnswer } from '@/lib/types/teaching-package';
import {
  CONCEPT_CASES,
  CONCEPT_CONTRADICTIONS,
  CONCEPT_PASSAGES,
  FACT_CASES,
  FACT_CONTRADICTIONS,
  FACT_SENTENCES,
  FACT_UNITS,
  IDENTITY_CASES,
  ITEM_CONTRADICTIONS,
  OPTION_PAIRS,
  QUESTION_PAIRS as PAIRS_OF_READERS,
  REWORDED_PAIRS,
  SAME_WHEN_BROKEN,
  STATEMENT_CASES,
  STATEMENT_PASSAGES,
  STATEMENT_SENTENCES,
  type ChangeKind,
  type FactCase,
  type QuestionPair,
} from '@/tests/fixtures/math-planner-identity-cases';

const QUESTION_PAIRS = [...PAIRS_OF_READERS, ...REWORDED_PAIRS, ...OPTION_PAIRS];

// ── Changes made in code ────────────────────────────────────────────────────────────

type MutationKind = 'operation' | 'value' | 'multiplicity' | 'unit' | 'condition';
interface Mutation {
  kind: MutationKind;
  stem: string;
}

/** A number that is part of the task: no question label, no place in the book. */
const NUMBER = /(?<![\d.,٫\w])\d+(?:\.\d+)?(?![\d\w])/gu;
const PLACE_BEFORE =
  /(?:المثال|المثالان|الأمثلة|الدرس|السؤال|س)\s*(?:\d+\s*[,،\-–و]\s*)*$|^\s*\(?$/u;
const UNIT_AFTER =
  /^\s*(?:سم²|سم|سنتيمترات|سنتيمترًا مربعًا|cm|م²|كم\/ساعة|كيلومترًا لكل ساعة|كم|ريالات|ريالًا|ريالا|ريال|ساعات|°|%|٪)/u;

/** The same change on every place that takes it, the first few of each kind. */
function mutationsOf(stem: string): Mutation[] {
  const out: Mutation[] = [];
  const add = (kind: MutationKind, changed: string) => {
    if (changed !== stem) out.push({ kind, stem: changed });
  };
  const replaceAt = (from: number, to: number, value: string) =>
    stem.slice(0, from) + value + stem.slice(to);

  for (const match of [...stem.matchAll(/(?<=[\p{L}\d)²°]\s*)[+×÷−-](?=\s*[\p{L}\d(])/gu)].slice(
    0,
    4,
  )) {
    const other = { '+': '−', '×': '+', '÷': '×', '−': '+', '-': '+' }[match[0]]!;
    add('operation', replaceAt(match.index, match.index + 1, ` ${other} `));
    // «7 − 3» → «7 − (−3)».
    const right = /^[−-]\s*(\d+)/u.exec(stem.slice(match.index));
    if (right)
      add('operation', replaceAt(match.index, match.index + right[0].length, `− (−${right[1]})`));
  }
  for (const [from, to] of [
    ['جمع', 'ضرب'],
    ['ضرب', 'جمع'],
    ['طرح', 'جمع'],
    ['sum', 'product'],
    ['sin', 'cos'],
  ] as const)
    add('operation', stem.replace(new RegExp(`(?<!\\p{L})${from}(?!\\p{L})`, 'u'), to));

  const numbers = [...stem.matchAll(NUMBER)].filter(
    (match) => !PLACE_BEFORE.test(stem.slice(0, match.index)),
  );
  for (const match of numbers.slice(0, 6)) {
    const end = match.index + match[0].length;
    const after = stem.slice(end);
    add('value', replaceAt(match.index, end, String(Number(match[0]) + 1)));
    const unit = UNIT_AFTER.exec(after);
    if (unit) {
      add('unit', replaceAt(end, end + unit[0].length, ' '));
      add('unit', replaceAt(end, end + unit[0].length, ' كجم '));
      if (/^\s*(?:سم|cm|كم)$/u.test(unit[0]))
        add('unit', replaceAt(end, end + unit[0].length, `${unit[0]}²`));
    } else if (
      /^\s*(?:[،,.؟?]|$|و)/u.test(after) &&
      !/[(\[{=+×÷−<>≤≥,،-]\s*$/u.test(stem.slice(0, match.index))
    )
      add('unit', replaceAt(end, end, ' سم'));
    // One of a list, said once more or left out.
    if (/^\s*[،,]\s*\d/u.test(after) && /[\p{L}]\s*$/u.test(stem.slice(0, match.index))) {
      add('multiplicity', replaceAt(end, end, `، ${match[0]}`));
      add('multiplicity', replaceAt(match.index, end + /^\s*[،,]\s*/u.exec(after)![0].length, ''));
    }
  }
  add('unit', stem.replace('°', ''));
  const pair = /\([^()]*\d\s*[,،]\s*[^()]*\d\)/u.exec(stem);
  if (pair) add('multiplicity', replaceAt(pair.index, pair.index, `${pair[0]}، `));

  const end = /[؟?.]?\s*$/u.exec(stem)!.index;
  for (const condition of [
    'إذا كانت ∠99 قائمة',
    'إذا كان الناتج موجبًا',
    'مقربًا إلى أقرب عشرة',
    'علمًا بأن المثلث متساوي الساقين',
    'إذا كان x = 4',
  ])
    add('condition', `${stem.slice(0, end)} ${condition}${stem.slice(end)}`);
  add('condition', `لا ${stem}`);
  add('condition', stem.replace(/\sأو\s/u, ' و '));
  add('condition', stem.replace(/(?<!\p{L})بين\s+(?=\d)/u, ''));
  add('condition', stem.replace(/(?<=\d)\s+إلى\s+(?=\d)/u, ' و '));
  add('condition', stem.replace(/(?<!\p{L})غير\s/u, ''));
  // A clause that gives a number, left out.
  const clauses = stem.split(/(?<=،)/u);
  const given = clauses.findIndex((clause) => /[=≅<>≤≥]/u.test(clause) && !/[؟?]/u.test(clause));
  if (clauses.length > 1 && given >= 0)
    add('condition', clauses.filter((_, index) => index !== given).join(''));
  return out;
}

// ── What is counted ─────────────────────────────────────────────────────────────────

interface Tally {
  rightAccepted: string[];
  rightRefused: { id: string; reason: string }[];
  wrongAccepted: string[];
  wrongRefused: number;
  unreadable: string[];
  figure: { accepted: string[]; refused: { id: string; reason: string }[] };
  mutations: Record<MutationKind, { stems: number; made: number; refused: number }>;
  substitutions: { made: number; refused: number };
}
const newTally = (): Tally => ({
  rightAccepted: [],
  rightRefused: [],
  wrongAccepted: [],
  wrongRefused: 0,
  unreadable: [],
  figure: { accepted: [], refused: [] },
  mutations: Object.fromEntries(
    (['operation', 'value', 'multiplicity', 'unit', 'condition'] as const).map((kind) => [
      kind,
      { stems: 0, made: 0, refused: 0 },
    ]),
  ) as Tally['mutations'],
  substitutions: { made: 0, refused: 0 },
});

/** Every change of an accepted question, read against the item it asked before. */
function mutate(tally: Tally, id: string, stem: string, judge: (stem: string) => IdentityReading) {
  const seen = new Set<MutationKind>();
  for (const { kind, stem: changed } of mutationsOf(stem)) {
    const count = tally.mutations[kind];
    if (!seen.has(kind)) count.stems += 1;
    seen.add(kind);
    count.made += 1;
    if (judge(changed).verdict === 'bound') tally.wrongAccepted.push(`${id} [${kind}] ${changed}`);
    else count.refused += 1;
  }
}

function printed(title: string, tally: Tally): string {
  const reasons = (list: readonly { id: string; reason: string }[]) =>
    list.map(({ id, reason }) => `\n    ${reason}: ${id}`).join('');
  return [
    `\n== ${title}`,
    `right accepted: ${tally.rightAccepted.length}`,
    `right refused: ${tally.rightRefused.length}${reasons(tally.rightRefused)}`,
    `wrong accepted: ${tally.wrongAccepted.length}${tally.wrongAccepted.map((entry) => `\n    ${entry}`).join('')}`,
    `wrong refused: ${tally.wrongRefused}`,
    `unreadable: ${tally.unreadable.length}${tally.unreadable.map((entry) => `\n    ${entry}`).join('')}`,
    `figure-dependent: ${tally.figure.accepted.length} accepted, ${tally.figure.refused.length} refused${reasons(tally.figure.refused)}`,
    ...Object.entries(tally.mutations).map(
      ([kind, { stems, made, refused }]) =>
        `mutation of ${kind}: ${refused} of ${made} refused, made from ${stems} accepted questions`,
    ),
    `sibling substitution: ${tally.substitutions.refused} of ${tally.substitutions.made} refused`,
  ].join('\n');
}

// ── Invented items ──────────────────────────────────────────────────────────────────

describe('identity on invented items', () => {
  const tally = newTally();
  const byKind = new Map<ChangeKind, { made: number; refused: number }>();
  beforeAll(() => {
    for (const {
      name,
      instruction,
      own,
      others = [],
      right,
      refused = [],
      wrong,
    } of IDENTITY_CASES) {
      const judge = (stem: string) => explainItem(stem, own, others, instruction);
      for (const stem of [...right, ...refused]) {
        const { verdict, reason, detail } = judge(stem);
        if (verdict !== 'bound') {
          tally.rightRefused.push({
            id: `${name}: ${stem}`,
            reason: [reason, detail].filter(Boolean).join(' '),
          });
          continue;
        }
        tally.rightAccepted.push(stem);
        mutate(tally, name, stem, judge);
        for (const other of others) {
          tally.substitutions.made += 1;
          const rest = [own, ...others.filter((entry) => entry !== other)];
          if (explainItem(stem, other, rest, instruction).verdict === 'bound')
            tally.wrongAccepted.push(`${name} [sibling ${other}] ${stem}`);
          else tally.substitutions.refused += 1;
        }
      }
      for (const [kind, stem] of wrong) {
        const count = byKind.get(kind) ?? { made: 0, refused: 0 };
        byKind.set(kind, count);
        count.made += 1;
        if (judge(stem).verdict === 'bound') tally.wrongAccepted.push(`${name} [${kind}] ${stem}`);
        else {
          count.refused += 1;
          tally.wrongRefused += 1;
        }
      }
    }
    console.info(
      printed('Invented items', tally),
      `\n${[...byKind].map(([kind, { made, refused }]) => `labelled ${kind}: ${refused} of ${made} refused`).join('\n')}`,
    );
  });

  it('accepts no wrong question, labelled or made', () => {
    expect(tally.wrongAccepted).toEqual([]);
  });
  it('accepts every right wording but those marked as known refusals', () => {
    const known = IDENTITY_CASES.flatMap(({ name, refused = [] }) =>
      refused.map((stem) => `${name}: ${stem}`),
    );
    expect(tally.rightRefused.map(({ id }) => id)).toEqual(known);
  });
  it('tried every kind of change on a question it had accepted', () => {
    for (const count of [...Object.values(tally.mutations), tally.substitutions])
      expect(count.made).toBeGreaterThan(0);
  });

  it.each(CONCEPT_CASES.map((entry) => [entry.stem, entry] as const))(
    'reads the conceptual question %s',
    (_stem, { on, refused, passages = CONCEPT_PASSAGES, stem, right, wrong }) => {
      const question = {
        question: stem,
        options: [right, ...wrong].map((label, index) => ({ value: 'ABCD'[index]!, label })),
        answer: ['A'],
      };
      expect(asksConcept(question, passages) === 'bound').toBe(on && !refused);
    },
  );
});

// ── One question beside its item ─────────────────────────────────────────────────────

/**
 * Read as a delivered quiz is read: the question asks the item, and its key is the answer. A key
 * that is not is certainly wrong, whatever the question says. `key` is the option it is keyed on.
 */
function pairVerdict(
  { list, item, answer, right, wrong, stem }: QuestionPair,
  key = 'A',
): IdentityVerdict {
  const printed = list === undefined ? item : `${list}\n${item}`;
  const record = (label: string, value: string | number) => ({
    contentUnitId: 'u',
    label,
    status: 'approved' as const,
    answer:
      typeof value === 'number'
        ? { type: 'number' as const, value }
        : { type: 'text' as const, value },
  });
  const [own, other] = [record('1', answer), record('2', 977)];
  const evidence: AssessmentEvidence = {
    guide: null,
    guideItems: [own!, other!],
    unitTexts: new Map([
      ['u', `${list === undefined ? '' : `${list}\n`}1) ${item}\n2) أوجد قيمة 900 + 77.`],
    ]),
    factUnits: [],
  };
  const keyed = { ...own!, element: 'exercise' as const, number: 1, letter: null, display: '1' };
  const labels = [right ?? String(answer), ...(wrong ?? ['غير ذلك', '1000', '2000'])];
  const options = labels.map((label, index) => ({ label, value: 'ABCD'[index]! }));
  const question = { type: 'single', question: stem, options, answer: [key] };
  const entry = { item: keyed, question: printed };
  if (!keyedOnReference(question, entry)) return 'other';
  return explainReference(stem, entry, evidence, question).verdict;
}
const isDelivered = (pair: QuestionPair) => pairVerdict(pair) === 'bound';
describe('a question beside its item', () => {
  const pairs = (want: QuestionPair['want']) =>
    QUESTION_PAIRS.filter((pair) => pair.want === want).map((pair) => [pair.t, pair] as const);
  it.each(pairs('other'))('refuses: %s', (_name, pair) => {
    expect(isDelivered(pair)).toBe(false);
  });
  it.each(pairs('same'))('reads the rewording: %s', (_name, pair) => {
    expect(isDelivered(pair)).toBe(!pair.refused);
  });
  it('reads each of their items asked in its own words', () => {
    // Under a shared instruction, the items one of whose rewordings is right.
    const read = new Set(
      QUESTION_PAIRS.filter(({ want }) => want === 'same').map(
        ({ list, item }) => `${list} ${item}`,
      ),
    );
    const lost = QUESTION_PAIRS.filter(
      ({ list, item }) => list === undefined || read.has(`${list} ${item}`),
    ).filter(({ list, item, answer }) => {
      const stem = list === undefined ? item : `${list}\n${item}`;
      return !isDelivered({ t: '', list, item, answer, stem, want: 'same' });
    });
    expect(lost.map(({ t }) => t)).toEqual([]);
  });
});

// ── Saved quizzes ───────────────────────────────────────────────────────────────────

interface Corpus {
  lessons: Record<
    string,
    {
      units: { id: string; element: KeyedGuideItem['element'] | null; text: string }[];
      records: {
        contentUnitId: string;
        label: string;
        status: 'approved' | 'missing';
        answer?: KafuoTeacherGuideAnswer;
      }[];
    }
  >;
  questions: {
    id: string;
    lesson: string;
    cited: string[];
    question: string;
    options?: { value: string; label: string }[];
    answer?: string[] | null;
    /** What a person read: see the file's own note. */
    truth: 'right' | 'wrong' | 'figure' | 'none';
    /** `<unit>/<label>` of the item it asks or starts from. */
    item?: string;
    concept?: 'on' | 'off';
  }[];
}

const CORPUS_FILE = resolve(
  process.cwd(),
  process.env.MATH_IDENTITY_CORPUS ??
    'docs/frds/whiteboard-math-lesson-planner-v3/evidence/identity-corpus.json',
);
const corpus = existsSync(CORPUS_FILE)
  ? (JSON.parse(readFileSync(CORPUS_FILE, 'utf8')) as Corpus)
  : null;
/** Stands for an answer the guide does not hold. It is no answer of the book. */
const NO_ANSWER: KafuoTeacherGuideAnswer = { type: 'text', value: '—' };

describe.skipIf(!corpus)('identity on saved quizzes', () => {
  const tally = newTally();
  const book = newTally();
  const concept = { accepted: [] as string[], refused: [] as string[], wrong: [] as string[] };
  /** Of the accepted questions whose item has an approved answer: how many are keyed on it. */
  const keys = { exact: 0, checked: [] as string[] };

  const evidences = new Map(
    Object.entries(corpus?.lessons ?? {}).map(([lesson, { units, records }]) => {
      const elements = new Map(units.map(({ id, element }) => [id, element]));
      const keyed = records.map(({ contentUnitId, label, answer }): KeyedGuideItem => {
        const alone = records.filter((other) => other.contentUnitId === contentUnitId).length === 1;
        const { number, letter } = parseGuideLabel(label);
        return {
          contentUnitId,
          label,
          element: elements.get(contentUnitId) ?? 'exercise',
          number: alone ? null : number,
          letter,
          display: label,
          answer: answer ?? NO_ANSWER,
        };
      });
      const evidence: AssessmentEvidence = {
        guide: { keyed },
        guideItems: records.map(({ contentUnitId, label, status, answer }) => ({
          contentUnitId,
          label,
          status,
          ...(answer ? { answer } : {}),
        })),
        unitTexts: new Map(units.map(({ id, text }) => [id, text])),
        factUnits: [],
      };
      return [lesson, { evidence, keyed }] as const;
    }),
  );
  const reference = (item: KeyedGuideItem) => ({ item, question: null });
  const textOf = (item: KeyedGuideItem, { unitTexts, guideItems }: AssessmentEvidence) =>
    printedItemOf(
      unitTexts.get(String(item.contentUnitId)) ?? '',
      item,
      guideItems.filter((record) => record.contentUnitId === item.contentUnitId),
    );
  /** Without the parser's English description of a picture, which no question repeats. */
  const taskOf = (printed: ReturnType<typeof textOf>) =>
    printed && {
      text: printed.text
        .split('\n')
        .filter((line) => !/(?:(?<![\\\\A-Za-z])[a-z]{3,}\s+){3}/u.test(line))
        .join('\n'),
    };
  const nameOf = (item: KeyedGuideItem) => `${item.contentUnitId}/${item.label}`;

  beforeAll(() => {
    for (const entry of corpus?.questions ?? []) {
      const { evidence, keyed } = evidences.get(entry.lesson)!;
      const judge = (item: KeyedGuideItem, stem: string) =>
        explainReference(stem, reference(item), evidence, { ...entry, question: stem });
      for (const item of keyed) {
        const own = nameOf(item) === entry.item;
        const { verdict, reason, detail } = judge(item, entry.question);
        const asks = own && (entry.truth === 'right' || entry.truth === 'figure');
        if (!asks) {
          if (verdict === 'bound') tally.wrongAccepted.push(`${entry.id} read as ${nameOf(item)}`);
          else if (own) tally.wrongRefused += 1;
          if (!own) {
            tally.substitutions.made += 1;
            if (verdict !== 'bound') tally.substitutions.refused += 1;
          }
          continue;
        }
        if (!textOf(item, evidence)) {
          expect(verdict).not.toBe('bound');
          tally.unreadable.push(`${entry.id} (${entry.item})`);
        } else if (entry.truth === 'figure') {
          if (verdict === 'bound') tally.figure.accepted.push(entry.id);
          else
            tally.figure.refused.push({
              id: entry.id,
              reason: [reason, detail].filter(Boolean).join(' '),
            });
        } else if (verdict === 'bound') {
          tally.rightAccepted.push(entry.id);
          if (item.answer !== NO_ANSWER) {
            const isExact = keyedOnReference(entry, reference(item));
            keys.exact += Number(isExact);
            keys.checked.push(`${isExact ? 'exact' : 'refused'}: ${entry.id}`);
          }
          mutate(tally, entry.id, entry.question, (stem) => judge(item, stem));
        } else
          tally.rightRefused.push({
            id: entry.id,
            reason: [reason, detail].filter(Boolean).join(' '),
          });
      }
      if (entry.concept) {
        const { unitTexts } = evidence;
        const passages = entry.cited.flatMap((id) => unitTexts.get(id) ?? []);
        const { verdict, reason, detail } = explainConcept(entry, passages);
        const isBound = verdict === 'bound';
        const why = [reason, detail].filter(Boolean).join(' ');
        if (isBound && entry.concept === 'off') concept.wrong.push(entry.id);
        else if (isBound) concept.accepted.push(entry.id);
        else concept.refused.push(`${why}: ${entry.id} (${entry.concept})`);
      }
    }

    // Every item in the book's own words, against itself and against each sibling of its unit.
    for (const [lesson, { evidence, keyed }] of evidences) {
      for (const item of keyed) {
        const words = taskOf(textOf(item, evidence));
        const id = `${lesson}/${nameOf(item)}`;
        if (!words) {
          book.unreadable.push(id);
          continue;
        }
        const { verdict, reason, detail } = explainReference(words.text, reference(item), evidence);
        if (verdict === 'bound') {
          book.rightAccepted.push(id);
          mutate(book, id, words.text, (stem) => explainReference(stem, reference(item), evidence));
        } else book.rightRefused.push({ id, reason: [reason, detail].filter(Boolean).join(' ') });
        for (const other of keyed) {
          if (other === item || other.contentUnitId !== item.contentUnitId) continue;
          const theirs = taskOf(textOf(other, evidence));
          if (!theirs || theirs.text === words.text) continue;
          book.substitutions.made += 1;
          if (explainReference(words.text, reference(other), evidence).verdict === 'bound')
            book.wrongAccepted.push(`${id} read as ${nameOf(other)}`);
          else book.substitutions.refused += 1;
        }
      }
    }
    if (corpus)
      console.info(
        printed('Saved quizzes', tally),
        `\nkey exactly the approved answer: ${keys.exact} of ${keys.checked.length}\n    ${keys.checked.join('\n    ')}`,
        printed('Printed items in the book’s own words', book),
        `\nconceptual, on their passages: ${concept.accepted.length} accepted, ${concept.refused.filter((entry) => entry.endsWith('(on)')).length} refused; off them: ${concept.wrong.length} accepted, ${concept.refused.filter((entry) => entry.endsWith('(off)')).length} refused\n    ${concept.refused.join('\n    ')}`,
      );
  }, 600_000);

  it('accepts no question that asks something else', () => {
    expect([...tally.wrongAccepted, ...book.wrongAccepted, ...concept.wrong]).toEqual([]);
  });
  it('accepts nothing whose details only a picture without a caption could show', () => {
    expect(tally.figure.accepted).toEqual([]);
  });
  it('read enough of them for the counts to mean something', () => {
    expect(tally.rightAccepted.length + tally.rightRefused.length).toBeGreaterThan(0);
    expect(book.rightAccepted.length).toBeGreaterThan(0);
  });
});

/** One objective of lesson 212 has this one passage: a box parsed onto a single line. */
const LESSONS_FILE = resolve(
  process.cwd(),
  'docs/frds/whiteboard-math-lesson-planner-v3/evidence/lessons.json',
);
const printedUnit = (lesson: string, id: string) =>
  (
    JSON.parse(readFileSync(LESSONS_FILE, 'utf8')) as {
      lesson: string;
      units: { id: string; text: string }[];
    }[]
  )
    .find((entry) => entry.lesson === lesson)!
    .units.find((unit) => unit.id === id)!.text;
const readsAs = (stem: string, right: string, passages: string[]) => {
  const options = [right, 'لا شيء مما سبق'].map((label, index) => ({ value: 'AB'[index]!, label }));
  return asksConcept({ question: stem, options, answer: ['A'] }, passages);
};

describe.skipIf(!existsSync(LESSONS_FILE))('the printed theorems of unit 6359', () => {
  it('reads the same whether each statement has its own line or not', () => {
    const line = printedUnit('212', '6359');
    const spread = line.replace(/(نظريات الزاوية القائمة) /u, '$1\n').replace(/\.\s+/gu, '.\n');
    expect(spread.split('\n').length).toBeGreaterThan(5);
    for (const [stem, right, verdict] of [
      ['ماذا يكون المستقيمان المتعامدان؟', 'زوايا متجاورة متطابقة', 'bound'],
      ['أي عبارة تصف الزوايا القائمة؟', 'جميع الزوايا القائمة متطابقة', 'bound'],
      ['أي الزوايا قائمة؟', 'المتطابقة', 'unproven'],
      ['إذا كانت الزاويتان متطابقتين، فأي عبارة صحيحة؟', 'الزاويتان قائمتان', 'other'],
    ] as const)
      for (const passage of [line, spread])
        // Which of the two refusals it is can turn on the lines. Whether it is proved cannot.
        expect(readsAs(stem, right, [passage]) === 'bound').toBe(verdict === 'bound');
  });

  const definition =
    'الدالة f من مجموعة A إلى مجموعة B هي علاقة تربط كل عنصر x من المجموعة A بعنصر واحد فقط y من المجموعة B.';
  it.each([
    ['the printed definition', definition, 'bound'],
    ['the definition with the label its box prints', `التعبير اللفظي: ${definition}`, 'bound'],
    ['its condition dropped', definition.replace(' واحد فقط', ''), 'unproven'],
    [
      'its two sets changed over',
      'الدالة f من مجموعة B إلى مجموعة A هي علاقة تربط كل عنصر y من المجموعة B بعنصر واحد فقط x من المجموعة A.',
      'unproven',
    ],
    [
      'its two sides changed over',
      'العلاقة التي تربط كل عنصر x من المجموعة A بعنصر واحد فقط y من المجموعة B هي الدالة f من مجموعة A إلى مجموعة B.',
      'unproven',
    ],
    ['another term of the same box', 'تمثل المجموعة A مجال الدالة', 'unproven'],
  ])('reads the definition of unit 5496 as %s', (_name, right, verdict) => {
    const passages = ['5496', '5500'].map((id) => printedUnit('195', id));
    expect(readsAs('أي عبارة تصف الدالة؟', right, passages)).toBe(verdict);
  });

  const passage = () => {
    const lessons = JSON.parse(readFileSync(LESSONS_FILE, 'utf8')) as {
      lesson: string;
      units: { id: string; text: string }[];
    }[];
    return lessons.find(({ lesson }) => lesson === '212')!.units.find(({ id }) => id === '6359')!
      .text;
  };
  it.each<[verdict: string, stem: string, right: string]>([
    ['bound', 'كم زاوية قائمة يكون المستقيمان المتعامدان عندما يتقاطعان؟', 'أربع زوايا قائمة'],
    ['bound', 'أي عبارة تصف الزوايا القائمة؟', 'جميع الزوايا القائمة متطابقة'],
    ['bound', 'إذا كانت الزاويتان متكاملتين ومتطابقتين، فأي عبارة صحيحة؟', 'الزاويتان قائمتان'],
    ['bound', 'ماذا يكون المستقيمان المتعامدان؟', 'زوايا متجاورة متطابقة'],
    ['unproven', 'إذا كان المستقيمان متعامدين، فأي عبارة صحيحة؟', 'جميع الزوايا القائمة متطابقة'],
    ['other', 'إذا كانت الزاويتان قائمتين، فأي عبارة صحيحة؟', 'الزاويتان متكاملتان ومتطابقتان'],
    ['unproven', 'أي الزوايا قائمة؟', 'المتطابقة'],
    ['other', 'إذا كانت الزاويتان متطابقتين، فأي عبارة صحيحة؟', 'الزاويتان قائمتان'],
    ['other', 'ما ميل المستقيم؟', '3'],
    ['other', 'ما عاصمة فرنسا؟', 'باريس'],
  ])('reads as %s: %s %s', (verdict, stem, right) => {
    const options = [right, 'لا شيء مما سبق'].map((label, index) => ({
      value: 'AB'[index]!,
      label,
    }));
    expect(asksConcept({ question: stem, options, answer: ['A'] }, [passage()])).toBe(verdict);
  });
});

// ── Printed facts and whole statements ──────────────────────────────────────────────

/** The saved books: the five mathematics lessons when they are here, and one of chemistry. */
interface SavedBook {
  unitTexts: Map<string, string>;
  factUnits: FactUnit[];
}
const savedBooks = new Map<string, SavedBook>();
{
  const add = (lesson: string, book: KafuoBookStructure, unitTexts: Map<string, string>) =>
    savedBooks.set(lesson, { unitTexts, factUnits: factUnitsOf(book, unitTexts) });
  const chemistry = JSON.parse(
    readFileSync(
      resolve(process.cwd(), 'tests/fixtures/fact-coverage/lesson-309-book.json'),
      'utf8',
    ),
  ) as Pick<KafuoBookStructure, 'rules' | 'units'> & { texts: Record<string, string> };
  const units = chemistry.units.map((unit) =>
    unit.partIndex === undefined ? unit : { ...unit, required: true },
  );
  add(
    '309',
    { templateVersionId: '7', rules: chemistry.rules, units },
    new Map(Object.entries(chemistry.texts)),
  );
  if (existsSync(LESSONS_FILE))
    for (const { lesson, book, units: printed } of JSON.parse(
      readFileSync(LESSONS_FILE, 'utf8'),
    ) as { lesson: string; book: KafuoBookStructure; units: { id: string; text: string }[] }[])
      add(lesson, book, new Map(printed.map(({ id, text }) => [String(id), text])));
}
const printedFact = (kind: string, text: string, sentence: string, aliases: string[] = []) =>
  ({
    kind,
    text,
    aliases,
    key: text,
    groupIndex: 0,
    sentence,
    examinable: true,
    match: { type: 'phrase' },
  }) as unknown as BookFact;
const bookOf = (text: string, facts: BookFact[]): SavedBook => ({
  unitTexts: new Map([['u', text]]),
  factUnits: [
    {
      unit: { contentUnitId: 'u', element: 'key_concept', required: true, partIndex: 1 },
      facts,
    } as unknown as FactUnit,
  ],
});

/** Read as a delivered quiz is read: it asks the fact, and its key is the fact as printed. */
function asksTheFact(
  { unitTexts, factUnits }: SavedBook,
  unitId: string,
  key: string,
  stem: string,
  labels: readonly string[],
  /** The option it is keyed on. */
  keyed = 'A',
): IdentityVerdict {
  const reference = {
    item: {
      contentUnitId: unitId,
      display: 'printed fact' as const,
      number: null,
      answer: { type: 'text' as const, value: key },
    },
    question: null,
    fact: { unitId, kind: 'number', text: key },
  };
  const options = labels.map((label, index) => ({ label, value: 'ABCD'[index]! }));
  const question = { type: 'single', question: stem, options, answer: [keyed] };
  const evidence = { guide: null, guideItems: [], unitTexts, factUnits };
  // A key that is not the fact is certainly wrong, whatever its stem says.
  if (!keyedOnReference(question, reference)) return 'other';
  return explainReference(stem, reference, evidence, question).verdict;
}
/** A case with its book, or null when that lesson is not here. */
function factCase({ unit, key, right, wrong = ['30', '45'] }: FactCase) {
  const [lesson, id] = unit.includes('/') ? unit.split('/') : [null, 'u'];
  const invented = FACT_UNITS[unit];
  const book = lesson
    ? savedBooks.get(lesson)
    : bookOf(
        invented!.text,
        invented!.facts.map((fact) => printedFact(...fact)),
      );
  if (!book) return null;
  return (stem: string, keyed?: string) =>
    asksTheFact(book, id!, key, stem, [right ?? key, ...wrong], keyed);
}
function sentenceCase(
  [passage, own, kind, key, stem, , wrong = ['30', '45']]: SentenceOfFact,
  keyed?: string,
) {
  const sentence = own || passage;
  const found = (form: RegExp, sort: string) =>
    [...passage.matchAll(form)].map(([, text]) => [sort, text!] as const);
  const others = [...found(/العالم (\p{L}+)/gu, 'name'), ...found(/عام (\d{4})/gu, 'year')];
  const facts = [[kind, key] as const, ...others.filter(([, text]) => text !== key)].map(
    ([sort, text]) => printedFact(sort, text, sentence),
  );
  return asksTheFact(bookOf(passage, facts), 'u', key, stem, [key, ...wrong], keyed);
}
type SentenceOfFact = (typeof FACT_SENTENCES)[number];

/**
 * The passages of a statement as a run hands them on: a saved unit is bound to one conceptual
 * question and goes through the same trimming. Null when its lesson is not here.
 */
function passagesOf(names: readonly string[]): string[] | null {
  if (!names[0]!.includes('/')) return names.map((name) => STATEMENT_PASSAGES[name]!);
  const [lesson] = names[0]!.split('/');
  const book = savedBooks.get(lesson!);
  if (!book) return null;
  const unitIds = names.map((name) => name.split('/')[1]!);
  const evidence = { guide: null, guideItems: [], ...book };
  const owner = { objectiveRef: `objective-${lesson}`, assessmentPosition: 1 };
  const entry = {
    priority: 5 as const,
    use: 'conceptual_fallback' as const,
    unitIds,
    identity: { kind: 'concept' as const },
    part: 1,
  };
  const items = [
    { ref: 'concept', ...entry, evidence: evidenceOf(entry, owner, evidence)!.digest },
  ];
  const binding = sealed({ outlineId: 'q', ...owner, items, points: ['purpose'] });
  const units = [...book.unitTexts].map(([id, text]) => ({ id, text }));
  const passages = boundQuizSourceUnits(binding, units, evidence).map(({ text }) => text);
  expect(passages).toHaveLength(unitIds.length);
  return passages;
}
function asksTheStatement(
  passages: readonly string[],
  stem: string,
  right: string,
  wrong: readonly string[] = ['خيار أول', 'خيار ثان'],
  /** The option it is keyed on. */
  keyed = 'A',
): IdentityVerdict {
  const options = [right, ...wrong].map((label, index) => ({ label, value: 'ABCD'[index]! }));
  return asksConcept({ question: stem, options, answer: [keyed] }, passages);
}
/** Whether what a case is read from is here. Without it the case shows as skipped. */
const isHere = (name: string) => !name.includes('/') || savedBooks.has(name.split('/')[0]!);

/**
 * How the right and the wrong questions on facts and statements are read. A wrong one that is
 * `bound` and a right one that is `other` are the two mistakes. `unproven` is no refusal: it is
 * solved, and then accepted by a person.
 */
const read = {
  right: { bound: 0, unproven: 0, other: 0 },
  wrong: { bound: 0, unproven: 0, other: 0 },
};
function holdsTo(want: 'same' | 'other' | 'refused', verdict: IdentityVerdict) {
  read[want === 'other' ? 'wrong' : 'right'][verdict] += 1;
  if (want === 'other') expect(verdict).not.toBe('bound');
  else expect(verdict).toBe(want === 'same' ? 'bound' : 'unproven');
}
afterAll(() => {
  // A run of one other case reads none of them here, and has no such count to show.
  if ([read.right, read.wrong].every((counts) => Object.values(counts).every((n) => n === 0)))
    return;
  const line = ({ bound, unproven, other }: (typeof read)['right']) =>
    `${bound} bound, ${unproven} unproven, ${other} other`;
  console.info(`\n== Facts and statements\nright: ${line(read.right)}\nwrong: ${line(read.wrong)}`);
});

describe('a question beside the printed fact', () => {
  for (const entry of FACT_CASES)
    it.skipIf(!isHere(entry.unit))(`${entry.want}: ${entry.t}`, () => {
      holdsTo(entry.refused ? 'refused' : entry.want, factCase(entry)!(entry.stem));
    });
  it.each(FACT_SENTENCES.map((entry) => [entry[5], entry[0], entry[4], entry] as const))(
    '%s: %s %s',
    (want, _passage, _stem, entry) => {
      holdsTo(want, sentenceCase(entry));
    },
  );
  it('says which facts can be asked at all', () => {
    const unit = (text: string, kind: string, key: string) => {
      const facts = [printedFact(kind, key, text)];
      return canAskFact({ ...bookOf(text, facts).factUnits[0]!, facts }, facts[0]!, text);
    };
    expect(unit('مجموع قياسات زوايا المثلث 180 درجة.', 'number', '180 درجة')).toBe(true);
    expect(unit('تقاس الزوايا بالمنقلة.', 'instrument', 'المنقلة')).toBe(true);
    // A value of a row, a label, and a sentence that leans on the one before it.
    const row = 'Z الأعداد الصحيحة -5, 17, -23, 8 W الأعداد الكلية 0, 1, 2, 3.';
    expect(unit(row, 'number', '8 W')).toBe(false);
    expect(unit('x (10)   y (11)   z (12)   w (13)', 'number', '12')).toBe(false);
    expect(unit('وهذه الزوايا قياسها 40°.', 'number', '40°')).toBe(false);
  });
  it.skipIf(!isHere('195/5487'))('can ask what the saved lessons have to ask', () => {
    const asked = (lesson: string, id: string) => {
      const { unitTexts, factUnits } = savedBooks.get(lesson)!;
      const unit = factUnits.find((entry) => String(entry.unit.contentUnitId) === id);
      return (unit?.facts ?? [])
        .filter((fact) => canAskFact(unit!, fact, unitTexts.get(id)!))
        .map(factReferenceText);
    };
    expect(asked('212', '6342')).toEqual(['0°', '180°']);
    expect(asked('195', '5486')).toEqual([]);
  });
});

describe('a question beside the printed statement', () => {
  for (const { t, passages, stem, right, wrong, want, refused } of STATEMENT_CASES)
    it.skipIf(!isHere(passages[0]!))(`${want}: ${t}`, () => {
      const verdict = asksTheStatement(passagesOf(passages)!, stem, right, wrong);
      holdsTo(refused ? 'refused' : want, verdict);
    });
  it.each(
    STATEMENT_SENTENCES.map((entry) => [entry[3], entry[0], entry[1], entry[2], entry] as const),
  )('%s: %s %s %s', (want, _passage, _stem, _right, [passage, stem, right, , wrong]) => {
    holdsTo(want, asksTheStatement([passage], stem, right, wrong));
  });
});

/**
 * A contradiction is refused as one, and a sound rewording never is. `unproven` is not enough for
 * the first: a fact or a statement read so is delivered on the word of the independent check.
 */
describe('a question that contradicts its source', () => {
  const isRefused = (want: 'same' | 'other', verdict: IdentityVerdict) =>
    expect(verdict === 'other').toBe(want === 'other');
  it.each(FACT_CONTRADICTIONS.map((entry) => [entry.want, entry.t, entry] as const))(
    'of a printed fact, %s: %s',
    (want, _name, entry) => isRefused(want, factCase(entry)!(entry.stem)),
  );
  it.each(CONCEPT_CONTRADICTIONS.map((entry) => [entry.want, entry.t, entry] as const))(
    'of its passages, %s: %s',
    (want, _name, { stem, right, wrong }) =>
      isRefused(want, asksTheStatement(CONCEPT_PASSAGES, stem, right, wrong)),
  );
  it.each(ITEM_CONTRADICTIONS.map((entry) => [entry.want, entry.t, entry] as const))(
    'of a printed item, %s: %s',
    (want, _name, entry) => {
      // A question on an item is never delivered unproved, so either refusal is one.
      if (want === 'other') expect(isDelivered(entry)).toBe(false);
      else expect(pairVerdict(entry)).not.toBe('other');
    },
  );
});

/** Each word left out, two neighbours changed over, and a word that turns the sense added. */
function brokenBy(text: string): { kind: 'drop' | 'swap' | 'add'; text: string }[] {
  const words = text.split(/\s+/u);
  const joined = (parts: (string | undefined)[]) => parts.filter(Boolean).join(' ');
  return words.flatMap((word, at) => {
    const [before, [next, ...rest]] = [words.slice(0, at), words.slice(at + 1)];
    return [
      { kind: 'drop' as const, text: joined([...before, next, ...rest]) },
      ...(next && next !== word
        ? [{ kind: 'swap' as const, text: joined([...before, next, word, ...rest]) }]
        : []),
      ...['لا', 'غير', 'نصف', 'أو', 'فقط', 'بعض'].map((added) => ({
        kind: 'add' as const,
        text: joined([...before, added, word, next, ...rest]),
      })),
    ];
  });
}
describe('an accepted question on a fact or a statement, broken word by word', () => {
  const made = { drop: 0, swap: 0, add: 0 };
  const accepted: string[] = [];
  beforeAll(() => {
    const tryAll = (name: string, text: string, verdictOf: (text: string) => IdentityVerdict) => {
      const isBound = (words: string) => verdictOf(words) === 'bound';
      if (!isBound(text)) return;
      for (const { kind, text: broken } of brokenBy(text)) {
        made[kind] += 1;
        if (isBound(broken)) accepted.push(`${name}: ${broken}`);
      }
    };
    for (const entry of FACT_CASES) {
      const isBound = entry.want === 'same' && isHere(entry.unit) ? factCase(entry) : null;
      if (isBound) tryAll(entry.t, entry.stem, isBound);
    }
    for (const { t, want, passages, stem, right } of STATEMENT_CASES) {
      if (want !== 'same' || !isHere(passages[0]!)) continue;
      const texts = passagesOf(passages)!;
      tryAll(`${t}, stem`, stem, (broken) => asksTheStatement(texts, broken, right));
      tryAll(`${t}, answer`, right, (broken) => asksTheStatement(texts, stem, broken));
    }
    const known = new Set(SAME_WHEN_BROKEN);
    console.info(
      `\n== Facts and statements, broken: ${made.drop} words left out, ${made.swap} pairs changed over, ${made.add} words added; ${accepted.length} still accepted, ${accepted.filter((entry) => !known.has(entry)).length} of them not known to say the same`,
      accepted.map((entry) => `\n    ${entry}`).join(''),
    );
  }, 600_000);
  it('accepts none but those listed as saying the same', () => {
    const known = new Set(SAME_WHEN_BROKEN);
    expect(accepted.filter((entry) => !known.has(entry))).toEqual([]);
  });
  it('broke enough of them for the count to mean something', () => {
    for (const count of Object.values(made)) expect(count).toBeGreaterThan(100);
  });
});

// ── One summary of the rows above ───────────────────────────────────────────────────

/** A row of the corpus as it is read, and again with a change made after it was accepted. */
interface SummaryRow {
  isRight: boolean;
  verdict: IdentityVerdict;
  /** A new question from the lesson: a run always has it solved without its key. */
  isAlwaysChecked?: true;
  /** Left unproved, it is still delivered when the independent check finds no fault in it. */
  isCheckedWhenUnproven?: true;
  changed: () => IdentityVerdict | null;
}
function summaryRows() {
  const items = IDENTITY_CASES.flatMap(
    ({ instruction, own, others = [], right, refused = [], wrong }): SummaryRow[] => {
      const judge = (stem: string) => explainItem(stem, own, others, instruction).verdict;
      const [other] = wrong;
      const row = (isRight: boolean, stem: string): SummaryRow => ({
        isRight,
        verdict: judge(stem),
        // These rows have no options: the question itself is replaced by its first wrong one.
        changed: () => (other ? judge(other[1]) : null),
      });
      return [
        ...[...right, ...refused].map((stem) => row(true, stem)),
        ...wrong.map(([, stem]) => row(false, stem)),
      ];
    },
  );
  const pairs = [...QUESTION_PAIRS, ...ITEM_CONTRADICTIONS].map(
    (pair): SummaryRow => ({
      isRight: pair.want === 'same',
      verdict: pairVerdict(pair),
      changed: () => pairVerdict(pair, 'B'),
    }),
  );
  let absent = 0;
  const facts = [...FACT_CASES, ...FACT_CONTRADICTIONS].flatMap((entry): SummaryRow[] => {
    const judge = factCase(entry);
    if (!judge) {
      absent += 1;
      return [];
    }
    return [
      {
        isRight: entry.want === 'same',
        verdict: judge(entry.stem),
        isCheckedWhenUnproven: true,
        changed: () => judge(entry.stem, 'B'),
      },
    ];
  });
  const sentences = FACT_SENTENCES.map(
    (entry): SummaryRow => ({
      isRight: entry[5] !== 'other',
      verdict: sentenceCase(entry),
      isCheckedWhenUnproven: true,
      changed: () => sentenceCase(entry, 'B'),
    }),
  );
  const concept = (
    isRight: boolean,
    passages: readonly string[],
    { stem, right, wrong }: { stem: string; right: string; wrong?: readonly string[] },
  ): SummaryRow => ({
    isRight,
    verdict: asksTheStatement(passages, stem, right, wrong),
    isAlwaysChecked: true,
    changed: () => asksTheStatement(passages, stem, right, wrong, 'B'),
  });
  const concepts = [
    ...CONCEPT_CASES.map((entry) => concept(entry.on, entry.passages ?? CONCEPT_PASSAGES, entry)),
    ...CONCEPT_CONTRADICTIONS.map((entry) =>
      concept(entry.want === 'same', CONCEPT_PASSAGES, entry),
    ),
    ...STATEMENT_CASES.flatMap((entry) => {
      const passages = isHere(entry.passages[0]!) ? passagesOf(entry.passages) : null;
      if (!passages) absent += 1;
      return passages ? [concept(entry.want === 'same', passages, entry)] : [];
    }),
    ...STATEMENT_SENTENCES.map(([passage, stem, right, want, wrong]) =>
      concept(want !== 'other', [passage], { stem, right, wrong }),
    ),
  ];
  const groups: Record<string, SummaryRow[]> = {
    'book items': [...items, ...pairs],
    'printed facts': [...facts, ...sentences],
    'concepts and statements': concepts,
  };
  return { groups, absent };
}

describe('the rows of this file, summed up', () => {
  /**
   * A printed count beside the cases above, and no stand-in for them: each row is held to its
   * truth by its own case only. The saved quizzes are not in it.
   */
  it('prints how many were proved, left uncertain and refused', () => {
    const { groups, absent } = summaryRows();
    const count = (rows: readonly SummaryRow[], verdict: IdentityVerdict) =>
      rows.filter((row) => row.verdict === verdict).length;
    const lines = Object.entries(groups).flatMap(([name, rows]) => {
      const right = rows.filter(({ isRight }) => isRight);
      const wrong = rows.filter(({ isRight }) => !isRight);
      const checked = rows.filter(
        ({ verdict, isAlwaysChecked, isCheckedWhenUnproven }) =>
          (isAlwaysChecked && verdict !== 'other') ||
          (isCheckedWhenUnproven && verdict === 'unproven'),
      );
      const changed = right.flatMap((row) =>
        row.verdict === 'bound' ? (row.changed() ?? []) : [],
      );
      const stillProved = changed.filter((verdict) => verdict === 'bound').length;
      const uncertain = changed.filter((verdict) => verdict === 'unproven').length;
      expect(right.length + wrong.length, name).toBe(rows.length);
      expect(rows.length, name).toBeGreaterThan(0);
      return [
        `${name}: ${rows.length} rows`,
        `  right (${right.length}): ${count(right, 'bound')} proved, ${count(right, 'unproven')} uncertain, ${count(right, 'other')} wrongly refused`,
        `  wrong (${wrong.length}): ${count(wrong, 'bound')} wrongly proved, ${count(wrong, 'unproven')} uncertain, ${count(wrong, 'other')} refused`,
        `  need the independent mathematics check: ${checked.length}, ${checked.filter(({ isRight }) => !isRight).length} of them wrong`,
        `  changed after verification (${changed.length}): ${stillProved} still proved, ${uncertain} uncertain, ${changed.length - stillProved - uncertain} refused`,
      ];
    });
    console.info(
      ['\n== Identity, summed up', ...lines, `rows of absent lessons: ${absent}`].join('\n'),
    );
  }, 600_000);
});

it.runIf(!corpus)('SKIPPED the saved quizzes: their file is not here', () => {
  console.warn(`The saved quizzes were not read. No file at ${CORPUS_FILE}`);
});
