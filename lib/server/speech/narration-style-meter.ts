export interface MeterActionInput {
  type?: string;
  text?: string;
}

export interface MeterSceneInput {
  id?: string;
  order?: number;
  type?: string;
  title?: string;
  actions?: MeterActionInput[];
  speechSegments?: string[];
}

export interface PhraseMetric {
  phrase: string;
  occurrences: number;
  slideCount: number;
}

export interface RepeatedOpeningEntry {
  prefix: string;
  count: number;
  slideOrders: number[];
}

export interface CrossSlideRepeatPair {
  slideAOrder: number;
  slideBOrder: number;
  slideAId?: string;
  slideBId?: string;
  shared6GramCount: number;
  sample6Grams: string[];
}

export interface NarrationStyleReport {
  slideCount: number;
  endQuestions: {
    count: number;
    share: number;
    slideOrders: number[];
  };
  questionsPerSlide: {
    total: number;
    avg: number;
    max: number;
  };
  repeatedFirst3WordOpenings: {
    distinctPrefixes: number;
    totalSlidesInRepeatedGroups: number;
    entries: RepeatedOpeningEntry[];
  };
  recapOpenings: {
    slideCount: number;
    share: number;
    byPhrase: PhraseMetric[];
  };
  fixedLeadIns: {
    slideCount: number;
    share: number;
    maxSinglePhraseSlideCount: number;
    byPhrase: PhraseMetric[];
  };
  halNoPairs: {
    occurrences: number;
    slideCount: number;
  };
  wordsPerSlide: {
    total: number;
    avg: number;
    min: number;
    max: number;
  };
  crossSlideRepeats: {
    pairCount: number;
    uniqueShared6Grams: number;
    maxOverlapBetweenPair: number;
    topPairs: CrossSlideRepeatPair[];
  };
}

const ARABIC_DIACRITICS_RE = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g;
const PUNCTUATION_RE = /[^\p{L}\p{N}\s]+/gu;
const QUESTION_MARK_RE = /[؟?]/g;
const HAL_NO_PAIR_RE = /هل[^؟?\n]{1,180}[؟?]\s*لا(?=[،,.\s!]|$)/gu;

interface PhraseSpec {
  label: string;
  pattern: RegExp;
  useNormalized?: boolean;
}

const RECAP_OPENING_SPECS: PhraseSpec[] = [
  { label: 'عرفنا إن', pattern: /(?<![\p{L}\p{N}])عرفنا\s+ان(?![\p{L}\p{N}])/gu, useNormalized: true },
  { label: 'بعد ما عرفنا', pattern: /(?<![\p{L}\p{N}])بعد\s+ما\s+عرفنا(?![\p{L}\p{N}])/gu, useNormalized: true },
  { label: 'زي ما قلنا', pattern: /(?<![\p{L}\p{N}])زي\s+ما\s+قلنا(?![\p{L}\p{N}])/gu, useNormalized: true },
  { label: 'قبل شوي', pattern: /(?<![\p{L}\p{N}])قبل\s+شوي(?![\p{L}\p{N}])/gu, useNormalized: true },
];

const FIXED_LEAD_IN_SPECS: PhraseSpec[] = [
  { label: 'خلونا', pattern: /(?<![\p{L}\p{N}])خلونا(?![\p{L}\p{N}])/gu, useNormalized: true },
  { label: 'ننتقل', pattern: /(?<![\p{L}\p{N}])ننتقل(?![\p{L}\p{N}])/gu, useNormalized: true },
  { label: 'ونكمل الحين', pattern: /(?<![\p{L}\p{N}])ونكمل\s+الحين(?![\p{L}\p{N}])/gu, useNormalized: true },
  { label: 'للتأكد', pattern: /(?<![\p{L}\p{N}])للتاكد(?![\p{L}\p{N}])/gu, useNormalized: true },
  { label: 'طيب،', pattern: /(?<![\p{L}\p{N}])طيب\s*[،,]/gu, useNormalized: false },
];

export function normalizeArabicForMeter(text: string): string {
  return text
    .replace(ARABIC_DIACRITICS_RE, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(PUNCTUATION_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function normalizeKeepHamzaStripped(text: string): string {
  return text
    .replace(ARABIC_DIACRITICS_RE, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeWords(text: string): string[] {
  const normalized = normalizeArabicForMeter(text);
  return normalized ? normalized.split(' ') : [];
}

function countRawWords(text: string): number {
  const cleaned = text.replace(ARABIC_DIACRITICS_RE, '').trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}

function extractSpeechSegments(scene: MeterSceneInput): string[] {
  if (Array.isArray(scene.speechSegments)) {
    return scene.speechSegments.map((s) => s.trim()).filter((s) => s.length > 0);
  }
  if (!Array.isArray(scene.actions)) return [];
  return scene.actions
    .filter((action) => action?.type === 'speech' && typeof action.text === 'string')
    .map((action) => (action.text as string).trim())
    .filter((text) => text.length > 0);
}

function countMatches(text: string, regex: RegExp): number {
  const fresh = new RegExp(regex.source, regex.flags);
  let count = 0;
  while (fresh.exec(text) !== null) {
    count += 1;
  }
  return count;
}

function round(value: number, digits = 3): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function build6Grams(words: string[]): Set<string> {
  const grams = new Set<string>();
  if (words.length < 6) return grams;
  for (let i = 0; i <= words.length - 6; i += 1) {
    grams.add(words.slice(i, i + 6).join(' '));
  }
  return grams;
}

export function measureNarrationStyle(scenes: MeterSceneInput[]): NarrationStyleReport {
  const slideEntries = scenes
    .filter((scene) => scene.type === undefined || scene.type === 'slide')
    .map((scene, idx) => ({
      id: scene.id,
      order: typeof scene.order === 'number' ? scene.order : idx + 1,
      segments: extractSpeechSegments(scene),
    }))
    .filter((entry) => entry.segments.length > 0);

  const slideCount = slideEntries.length;

  const endQuestionOrders: number[] = [];
  let totalQuestions = 0;
  let maxQuestions = 0;

  const openingPrefixMap = new Map<string, number[]>();

  const recapCounts = RECAP_OPENING_SPECS.map((spec) => ({
    phrase: spec.label,
    occurrences: 0,
    slideCount: 0,
  }));
  let recapSlideCount = 0;

  const leadInCounts = FIXED_LEAD_IN_SPECS.map((spec) => ({
    phrase: spec.label,
    occurrences: 0,
    slideCount: 0,
  }));
  let leadInSlideCount = 0;

  let halNoOccurrences = 0;
  let halNoSlideCount = 0;

  let totalWords = 0;
  let minWords = slideCount > 0 ? Number.POSITIVE_INFINITY : 0;
  let maxWords = 0;

  const slide6Grams: Array<{ order: number; id?: string; grams: Set<string> }> = [];

  for (const slide of slideEntries) {
    const fullText = slide.segments.join(' ');
    const firstSegment = slide.segments[0] ?? '';
    const lastSegment = slide.segments[slide.segments.length - 1] ?? '';

    if (/[؟?]/.test(lastSegment)) {
      endQuestionOrders.push(slide.order);
    }

    const qCount = countMatches(fullText, QUESTION_MARK_RE);
    totalQuestions += qCount;
    if (qCount > maxQuestions) maxQuestions = qCount;

    const firstWords = tokenizeWords(firstSegment);
    if (firstWords.length >= 3) {
      const prefix = firstWords.slice(0, 3).join(' ');
      const list = openingPrefixMap.get(prefix) ?? [];
      list.push(slide.order);
      openingPrefixMap.set(prefix, list);
    }

    const normalizedOpening = normalizeArabicForMeter(firstSegment);
    const strippedOpening = normalizeKeepHamzaStripped(firstSegment);
    let hasRecap = false;
    RECAP_OPENING_SPECS.forEach((spec, i) => {
      const target = spec.useNormalized ? normalizedOpening : strippedOpening;
      const matches = countMatches(target, spec.pattern);
      if (matches > 0) {
        recapCounts[i].occurrences += matches;
        recapCounts[i].slideCount += 1;
        hasRecap = true;
      }
    });
    if (hasRecap) recapSlideCount += 1;

    const normalizedFull = normalizeArabicForMeter(fullText);
    const strippedFull = normalizeKeepHamzaStripped(fullText);
    let hasLeadIn = false;
    FIXED_LEAD_IN_SPECS.forEach((spec, i) => {
      const target = spec.useNormalized ? normalizedFull : strippedFull;
      const matches = countMatches(target, spec.pattern);
      if (matches > 0) {
        leadInCounts[i].occurrences += matches;
        leadInCounts[i].slideCount += 1;
        hasLeadIn = true;
      }
    });
    if (hasLeadIn) leadInSlideCount += 1;

    const halMatches = countMatches(strippedFull, HAL_NO_PAIR_RE);
    if (halMatches > 0) {
      halNoOccurrences += halMatches;
      halNoSlideCount += 1;
    }

    const words = countRawWords(fullText);
    totalWords += words;
    if (words < minWords) minWords = words;
    if (words > maxWords) maxWords = words;

    slide6Grams.push({
      order: slide.order,
      id: slide.id,
      grams: build6Grams(tokenizeWords(fullText)),
    });
  }

  const repeatedEntries: RepeatedOpeningEntry[] = Array.from(openingPrefixMap.entries())
    .filter(([, orders]) => orders.length >= 2)
    .map(([prefix, slideOrders]) => ({
      prefix,
      count: slideOrders.length,
      slideOrders,
    }))
    .sort((a, b) => b.count - a.count || a.prefix.localeCompare(b.prefix));

  const totalSlidesInRepeatedGroups = repeatedEntries.reduce((sum, entry) => sum + entry.count, 0);

  const uniqueShared6Grams = new Set<string>();
  const overlapPairs: CrossSlideRepeatPair[] = [];
  let maxOverlapBetweenPair = 0;

  for (let i = 0; i < slide6Grams.length; i += 1) {
    const a = slide6Grams[i];
    if (a.grams.size === 0) continue;
    for (let j = i + 1; j < slide6Grams.length; j += 1) {
      const b = slide6Grams[j];
      if (b.grams.size === 0) continue;
      const shared: string[] = [];
      for (const gram of a.grams) {
        if (b.grams.has(gram)) {
          shared.push(gram);
          uniqueShared6Grams.add(gram);
        }
      }
      if (shared.length > 0) {
        if (shared.length > maxOverlapBetweenPair) maxOverlapBetweenPair = shared.length;
        overlapPairs.push({
          slideAOrder: a.order,
          slideBOrder: b.order,
          slideAId: a.id,
          slideBId: b.id,
          shared6GramCount: shared.length,
          sample6Grams: shared.slice(0, 3),
        });
      }
    }
  }

  overlapPairs.sort(
    (a, b) =>
      b.shared6GramCount - a.shared6GramCount ||
      a.slideAOrder - b.slideAOrder ||
      a.slideBOrder - b.slideBOrder,
  );

  const safeDiv = (num: number, den: number): number => (den > 0 ? round(num / den, 3) : 0);

  return {
    slideCount,
    endQuestions: {
      count: endQuestionOrders.length,
      share: safeDiv(endQuestionOrders.length, slideCount),
      slideOrders: endQuestionOrders,
    },
    questionsPerSlide: {
      total: totalQuestions,
      avg: safeDiv(totalQuestions, slideCount),
      max: maxQuestions,
    },
    repeatedFirst3WordOpenings: {
      distinctPrefixes: repeatedEntries.length,
      totalSlidesInRepeatedGroups,
      entries: repeatedEntries,
    },
    recapOpenings: {
      slideCount: recapSlideCount,
      share: safeDiv(recapSlideCount, slideCount),
      byPhrase: recapCounts,
    },
    fixedLeadIns: {
      slideCount: leadInSlideCount,
      share: safeDiv(leadInSlideCount, slideCount),
      maxSinglePhraseSlideCount: leadInCounts.reduce((m, item) => Math.max(m, item.slideCount), 0),
      byPhrase: leadInCounts,
    },
    halNoPairs: {
      occurrences: halNoOccurrences,
      slideCount: halNoSlideCount,
    },
    wordsPerSlide: {
      total: totalWords,
      avg: safeDiv(totalWords, slideCount),
      min: minWords,
      max: maxWords,
    },
    crossSlideRepeats: {
      pairCount: overlapPairs.length,
      uniqueShared6Grams: uniqueShared6Grams.size,
      maxOverlapBetweenPair,
      topPairs: overlapPairs.slice(0, 10),
    },
  };
}

export function formatNarrationStyleTable(report: NarrationStyleReport): string {
  const pct = (share: number): string => `${Math.round(share * 1000) / 10}%`;
  const recapSummary = report.recapOpenings.byPhrase
    .map((p) => `${p.phrase}: ${p.slideCount}`)
    .join(', ');
  const leadInSummary = report.fixedLeadIns.byPhrase
    .map((p) => `${p.phrase}: ${p.occurrences} (${p.slideCount} slides)`)
    .join(', ');

  const rows: Array<[string, string]> = [
    ['Slides measured', String(report.slideCount)],
    [
      'Last-segment question',
      `${report.endQuestions.count}/${report.slideCount} (${pct(report.endQuestions.share)})`,
    ],
    [
      'Questions per slide',
      `avg ${report.questionsPerSlide.avg}, max ${report.questionsPerSlide.max} (total ${report.questionsPerSlide.total})`,
    ],
    [
      'Repeated first-3-word openings',
      `${report.repeatedFirst3WordOpenings.distinctPrefixes} prefixes across ${report.repeatedFirst3WordOpenings.totalSlidesInRepeatedGroups} slides`,
    ],
    [
      'Recap openings',
      `${report.recapOpenings.slideCount}/${report.slideCount} (${pct(report.recapOpenings.share)}) [${recapSummary}]`,
    ],
    [
      'Fixed lead-ins',
      `${report.fixedLeadIns.slideCount}/${report.slideCount} (${pct(report.fixedLeadIns.share)}), max single=${report.fixedLeadIns.maxSinglePhraseSlideCount} [${leadInSummary}]`,
    ],
    [
      '«هل…؟ لا،» pairs',
      `${report.halNoPairs.occurrences} occurrences (${report.halNoPairs.slideCount} slides)`,
    ],
    [
      'Words per slide',
      `avg ${report.wordsPerSlide.avg}, min ${report.wordsPerSlide.min}, max ${report.wordsPerSlide.max}`,
    ],
    [
      'Cross-slide 6-gram repeats',
      `${report.crossSlideRepeats.pairCount} slide pairs, ${report.crossSlideRepeats.uniqueShared6Grams} unique 6-grams (max pair=${report.crossSlideRepeats.maxOverlapBetweenPair})`,
    ],
  ];

  const colWidth = Math.max(...rows.map(([k]) => k.length)) + 2;
  return [
    `${'Metric'.padEnd(colWidth)}| Value`,
    `${'-'.repeat(colWidth)}+${'-'.repeat(40)}`,
    ...rows.map(([k, v]) => `${k.padEnd(colWidth)}| ${v}`),
  ].join('\n');
}
