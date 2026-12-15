import { numberToArabicWords } from '@/lib/speech/scientific/numbers/ar-words';
import { LATIN_LETTER_READINGS } from './learner-first-narration';
// Only server-supplied units cited by the outline may establish a reading.
// Neither a writer's board nor its claims about what was quoted are evidence.
export type ReadingSource = { id: string; text: string; subtype?: string | null };
const labels = ['ألف', 'باء', 'جيم', 'دال', 'هاء', 'واو', 'زاي', 'حاء'];
const letters = 'أبجدهوزح';

// Expand only unambiguous notation in the trusted question. Never normalize
// an arbitrary spoken answer, reorder endpoints or discard a number/unit.
function spokenGeometry(line: string) {
  const names = (id: string) => [...id].map((c) => LATIN_LETTER_READINGS[c]).join(' ');
  const units: Record<string, string> = {
    mm: 'مليمتر',
    cm: 'سنتيمتر',
    m: 'متر',
    km: 'كيلومتر',
    in: 'إنش',
    ft: 'قدم',
  };
  const expanded = line
    .replace(/\\angle\s+([A-Z]{3})\b/gu, (_, id: string) => 'الزاوية ' + names(id))
    .replace(
      /\b([A-Z]{2})\s*=\s*(\d{1,12})(?:[.٫](\d{1,12}))?\s*(?:\\text\{\s*([a-z]{1,2})\s*\}|([a-z]{1,2})\b)/gu,
      (
        source,
        id: string,
        n: string,
        decimal: string | undefined,
        latex: string | undefined,
        plain: string,
      ) => {
        const unit = units[latex ?? plain];
        const value = numberToArabicWords(Number(n), decimal ?? null, 'فاصلة');
        return unit && value ? 'طول القطعة ' + names(id) + ' يساوي ' + value + ' ' + unit : source;
      },
    );
  return expanded.includes('طول القطعة ')
    ? expanded.replace(/\b([A-Z]{2})\b(?=\s*[؟?])/gu, (_, id: string) => 'طول القطعة ' + names(id))
    : expanded;
}

function canonicalDigits(text: string) {
  return text.replace(/[٠-٩]/gu, (c) => String(c.charCodeAt(0) - 0x660));
}

function normalize(text: string) {
  return (
    canonicalDigits(text)
      .normalize('NFC')
      .replace(/[ً-ْٰـ]/gu, '')
      .replace(
        /^\(?([a-hأبجدهوزح])\)\s*/gu,
        (_, letter: string) =>
          ' ' + labels[Math.max(letters.indexOf(letter), 'abcdefgh'.indexOf(letter))] + ' ',
      )
      // A dash bracketing a parenthetical Arabic clause, never a numeric sign.
      .replace(/\s-\s+(\p{Script=Arabic}{2,}\s+\p{Script=Arabic}{2,})\s+-\s/gu, ' $1 ')
      .replace(/(?<!\p{N})[،,؛:«»“”"]/gu, ' ')
      .replace(/[.؟?!]+$/u, '')
      .replace(/\s+/gu, ' ')
      .trim()
  );
}

export function citedReadings(
  outline: { sourceContentUnitIds?: readonly string[] },
  units?: readonly ReadingSource[],
) {
  const ids = new Set(outline.sourceContentUnitIds);
  return units?.filter((unit) => ids.has(unit.id));
}

// Match complete readings only. Keep row indices stable for anchored speech repairs.
export function teacherSpeech(texts: readonly string[], sources?: readonly ReadingSource[]) {
  if (!sources?.length) return texts;
  const readings = new Set<string>();
  for (const source of sources) {
    for (const line of source.text.split(/\n|(?<=\s)(?=\(?[a-hأبجدهوزح]\)\s)/u)) {
      const value = normalize(line.trim());
      if (value.split(' ').length < 4) continue;
      if (
        source.subtype === 'DEFINITION' ||
        source.subtype === 'THEOREM' ||
        /^(?:تعريف|نظرية|مسلمة)\s/u.test(value) ||
        /[؟?](?:\s*وض[ّ]?ح إجابتك[.]?)?\s*$/u.test(line) ||
        /^(?:(?:ألف|باء|جيم|دال|هاء|واو|زاي|حاء)\s+)?(?:(?:\p{Script=Arabic}+يا)\s+)?(?:سم|اكتب|ارسم|اذكر|حدد|قارن|اشرح|فسر|علل|بين|أوجد|أثبت|استنتج|احسب|صف|اختر|اقرأ|وضح|ناقش|استخرج)\s/u.test(
          value,
        )
      ) {
        readings.add(value);
        readings.add(normalize(spokenGeometry(canonicalDigits(line.trim()))));
      }
    }
  }
  return texts.map((text) => (readings.has(normalize(text.trim())) ? '' : text));
}
