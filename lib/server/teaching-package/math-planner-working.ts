import type { SceneOutline } from '@/lib/types/generation';
import type { CoverageBookStructure } from './book-coverage';
import { detectHiddenStepTypes, normalizeBookText, showsWorkingStep } from './hidden-step-types';
import { printedQuestionOf } from './math-planner-items';

const HIJRI = [
  'محرم',
  'صفر',
  'ربيع الأول',
  'ربيع الآخر',
  'جمادى الأولى',
  'جمادى الآخرة',
  'رجب',
  'شعبان',
  'رمضان',
  'شوال',
  'ذو القعدة',
  'ذو الحجة',
];

// Supply a reference cycle, never a guessed next term. A generic mention of a
// month (or zero) does not establish which calendar the exercise is using.
function calendarStep(text: string) {
  const names = normalizeBookText(text)
    .split(/[:،,؛\n]/u)
    .map((v) => v.trim());
  if (HIJRI.filter((month) => names.includes(normalizeBookText(month))).length < 3) return;
  return (
    'ترتيب الشهور الهجرية: ' +
    HIJRI.map((name, i) => name + ' = ' + (i + 1)).join('، ') +
    '. بعد الشهر 12 نعود إلى الشهر 1.'
  );
}

// Only an explicit, equally spaced sequence. Bare ratios, mixed periods,
// irregular intervals and an unrelated time elsewhere cannot supply a step.
function timeStep(source: string) {
  const text = normalizeBookText(source);
  const times = [
    ...text.matchAll(/(?<![\d:])(1[012]|0?[1-9]):([0-5]\d)\s*(صباحا|مساء)(?!\p{L})/gu),
  ];
  if (times.length < 3 || (text.match(/\d+:\d+/gu) ?? []).length !== times.length) return;
  if (
    !/^[،,\s]*(?:(?:\.\s*){2,}|…)/u.test(text.slice(times.at(-1)!.index + times.at(-1)![0].length))
  )
    return;
  const values = times.map(
    (m) => (Number(m[1]) % 12) * 60 + Number(m[2]) + (m[3] === 'مساء' ? 720 : 0),
  );
  const delta = values[1]! - values[0]!;
  if (delta <= 0 || delta >= 720) return;
  for (let i = 1; i < times.length; i++) {
    const a = times[i - 1]!,
      b = times[i]!;
    if (
      !/^\s*[،,]\s*$/u.test(text.slice(a.index + a[0].length, b.index)) ||
      values[i]! - values[i - 1] !== delta
    )
      return;
  }
  const fmt = (t: number) =>
    (Math.floor(t / 60) % 12 || 12) +
    ':' +
    String(t % 60).padStart(2, '0') +
    (t < 720 ? ' صباحًا' : ' مساءً');
  const last = values.at(-1)!;
  if (last + delta >= 1440) return;
  const crossing =
    last < 720 && last + delta > 720
      ? ' نضيف ' + (720 - last) + ' دقيقة حتى 12:00 ظهرًا، ثم ' + (last + delta - 720) + ' دقيقة.'
      : '';
  return (
    'من ' +
    fmt(values[0]!) +
    ' إلى ' +
    fmt(values[1]!) +
    ' الفرق ' +
    delta +
    ' دقيقة، ويتكرر نفس الفرق. من ' +
    fmt(last) +
    ' نضيف ' +
    delta +
    ' دقيقة.' +
    crossing +
    ' الموعد التالي ' +
    fmt(last + delta) +
    '.'
  );
}

type Group = { items: readonly { unitId: string; question: number | null }[] };

/** Complete only the solution's missing working before the normal coverage
 * validation. Leave incomplete evidence to the existing gate. */
export function withMathWorking(
  outlines: SceneOutline[],
  book: CoverageBookStructure,
  texts: ReadonlyMap<string, string>,
  groups: readonly Group[],
) {
  const result = outlines.slice();
  for (const unit of book.units) {
    if (unit.element !== 'try_it' && unit.element !== 'exercise') continue;
    const id = unit.contentUnitId;
    const types = book.unitFacts?.[id]?.hiddenSteps;
    if (!types?.length) continue;
    const cites = (o: SceneOutline) =>
      o.type === 'whiteboard-episode' && o.sourceContentUnitIds?.includes(id);
    const ask = result.findIndex((o) => cites(o) && o.teachingRole === 'check_understanding');
    const solutions = result.filter(
      (o, i) => i > ask && cites(o) && o.teachingRole === 'worked_example',
    );
    if (solutions.length !== 1) continue;
    const target = solutions[0]!;
    const original = texts.get(id) ?? '';
    const selected = groups.flatMap((g) => g.items.filter((item) => item.unitId === id));
    const passages =
      unit.element === 'try_it'
        ? [original]
        : selected.map(({ question }) =>
            question === null ? original : (printedQuestionOf(original, question)?.text ?? ''),
          );
    const keys = [...(target.keyPoints ?? [])];
    for (const step of types) {
      if (showsWorkingStep(step, [target.title, ...keys].join('\n'))) continue;
      const matches = passages.filter((text) => detectHiddenStepTypes(text).includes(step));
      if (matches.length !== 1) continue;
      const detail =
        step === 'ordered_named_set'
          ? calendarStep(matches[0]!)
          : step === 'clock_time' &&
              /(?:الحد|الموعد|الوقت) التالي(?:\s|[.،:؟]|$)/u.test(normalizeBookText(original))
            ? timeStep(matches[0]!)
            : undefined;
      if (detail && showsWorkingStep(step, detail)) keys.push(detail);
    }
    if (keys.length > (target.keyPoints?.length ?? 0))
      result[result.indexOf(target)] = { ...target, keyPoints: keys };
  }
  return result;
}
