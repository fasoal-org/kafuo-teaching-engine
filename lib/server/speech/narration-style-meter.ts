import { sanitizeAudioProvenance } from '@/lib/types/action';

export const LESSON_BUDGET_MAX_SCENES = 20;
export const LESSON_BUDGET_MAX_EXPLANATION_MINUTES = 20;
/**
 * Experiment (owner, 2 Dec 2026): the estimate converts narration words at 135 words a
 * minute (was 120; the C5.3 audio measured about 122). Stored audio, when every slide has
 * it, still wins over this estimate.
 */
export const WORDS_PER_MINUTE_ESTIMATE = 135;

/**
 * Experiment (owner, 1 Dec 2026): a MATH lesson's maximum is 30 scenes and 30 minutes.
 * These are maximums, not targets; every other subject keeps 20 / 20.
 */
export const LESSON_BUDGET_MATH_MAX_SCENES = 30;
export const LESSON_BUDGET_MATH_MAX_EXPLANATION_MINUTES = 30;

export interface LessonBudgetLimits {
  maxScenes: number;
  maxExplanationMinutes: number;
}

export const DEFAULT_LESSON_BUDGET_LIMITS: LessonBudgetLimits = {
  maxScenes: LESSON_BUDGET_MAX_SCENES,
  maxExplanationMinutes: LESSON_BUDGET_MAX_EXPLANATION_MINUTES,
};

/** The g5.v13 lesson budget maximums for a subject (MATH 30 / 30, others 20 / 20). */
export function lessonBudgetLimits(subjectCode: string | null | undefined): LessonBudgetLimits {
  return (subjectCode ?? '').trim().toUpperCase() === 'MATH'
    ? {
        maxScenes: LESSON_BUDGET_MATH_MAX_SCENES,
        maxExplanationMinutes: LESSON_BUDGET_MATH_MAX_EXPLANATION_MINUTES,
      }
    : DEFAULT_LESSON_BUDGET_LIMITS;
}

export interface MeterActionInput {
  type?: string;
  text?: string;
  /** Optional measured audio duration in seconds for this speech action. */
  durationSeconds?: number | null;
  audioProvenance?: unknown;
}

export interface MeterSceneInput {
  id?: string;
  outlineId?: string;
  order?: number;
  type?: string;
  title?: string;
  contentRole?: string;
  teachingRole?: string;
  sourceContentUnitIds?: string[];
  /** Native episodes align each role with its corresponding source unit ID. */
  sourceContentUnitRoles?: string[];
  /** Optional explicit override when caller already classified solution slides. */
  isSolutionSlide?: boolean;
  /** Optional total measured audio duration in seconds for this scene. */
  audioDurationSeconds?: number | null;
  actions?: MeterActionInput[];
  speechSegments?: string[];
}

export interface DurationEstimate {
  measuredSeconds: number | null;
  measuredMinutes: number | null;
  measuredSceneCount: number;
  estimatedMinutes: number;
  effectiveMinutes: number;
  effectiveSource: 'measured' | 'estimated';
}

export interface NarrationBucketMetrics {
  slideCount: number;
  words: number;
  slideOrders: number[];
  duration: DurationEstimate;
}

export interface LessonBudgetReport {
  maxScenes: number;
  maxExplanationMinutes: number;
  overBudget: boolean;
  overSceneBudget: boolean;
  overDurationBudget: boolean;
  reasons: string[];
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
  sceneCount: {
    total: number;
    slides: number;
    whiteboardEpisodes?: number;
    quizzes: number;
    other: number;
  };
  explanation: NarrationBucketMetrics;
  solution: NarrationBucketMetrics;
  budget: LessonBudgetReport;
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
    slideOrders: number[];
    byPhrase: PhraseMetric[];
  };
  openingMentionsPrevTitle: {
    slideCount: number;
    share: number;
    slideOrders: number[];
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
  {
    label: 'عرفنا إن',
    pattern: /(?<![\p{L}\p{N}])(?:و)?عرفنا\s+ان(?![\p{L}\p{N}])/gu,
    useNormalized: true,
  },
  {
    label: 'بعد ما عرفنا',
    pattern: /(?<![\p{L}\p{N}])بعد\s+ما\s+عرفنا(?![\p{L}\p{N}])/gu,
    useNormalized: true,
  },
  {
    label: 'زي ما قلنا',
    pattern: /(?<![\p{L}\p{N}])(?:و)?زي\s+ما\s+قلنا(?![\p{L}\p{N}])/gu,
    useNormalized: true,
  },
  {
    label: 'قبل شوي',
    pattern: /(?<![\p{L}\p{N}])قبل\s+شوي(?![\p{L}\p{N}])/gu,
    useNormalized: true,
  },
  {
    label: 'تكلمنا',
    pattern: /(?<![\p{L}\p{N}])(?:و)?تكلمنا(?![\p{L}\p{N}])/gu,
    useNormalized: true,
  },
  { label: 'شفنا', pattern: /(?<![\p{L}\p{N}])(?:و)?شفنا(?![\p{L}\p{N}])/gu, useNormalized: true },
  {
    label: 'تعرفنا',
    pattern: /(?<![\p{L}\p{N}])(?:و)?تعرفنا(?![\p{L}\p{N}])/gu,
    useNormalized: true,
  },
  {
    label: 'عرفناها',
    pattern: /(?<![\p{L}\p{N}])(?:و)?عرفناها(?![\p{L}\p{N}])/gu,
    useNormalized: true,
  },
  {
    label: 'اللي عرفناه',
    pattern: /(?<![\p{L}\p{N}])اللي\s+عرفناه(?![\p{L}\p{N}])/gu,
    useNormalized: true,
  },
  {
    label: 'ومثل ما شفنا',
    pattern: /(?<![\p{L}\p{N}])(?:و)?مثل\s+ما\s+شفنا(?![\p{L}\p{N}])/gu,
    useNormalized: true,
  },
  {
    label: 'بعد ما + فعل ماضٍ',
    pattern: /(?<![\p{L}\p{N}])بعد\s+ما\s+[\p{L}]{2,}(?:نا|ناه|ناها|ت|تم)(?![\p{L}\p{N}])/gu,
    useNormalized: true,
  },
];

const TITLE_STOP_WORDS = new Set([
  'في',
  'من',
  'علي',
  'الي',
  'عن',
  'ما',
  'هو',
  'هي',
  'ان',
  'مع',
  'بين',
  'كيف',
  'لماذا',
  'ماذا',
  'هل',
  'هذا',
  'هذه',
  'التي',
  'الذي',
  'او',
  'و',
  'لا',
  'كل',
  'درس',
  'مثال',
  'تطبيق',
  'سوال',
  'تحقق',
  'فهمك',
]);

function stemArabicToken(token: string): string {
  if (token.startsWith('وال') && token.length >= 6) return token.slice(3);
  if (token.startsWith('بال') && token.length >= 6) return token.slice(3);
  if (token.startsWith('كال') && token.length >= 6) return token.slice(3);
  if (token.startsWith('لل') && token.length >= 5) return token.slice(2);
  if (token.startsWith('ال') && token.length >= 5) return token.slice(2);
  return token;
}

function titleContentTokens(title: string | undefined): Set<string> {
  if (!title) return new Set();
  const tokens = tokenizeWords(title)
    .map(stemArabicToken)
    .filter((t) => t.length >= 3 && !TITLE_STOP_WORDS.has(t));
  return new Set(tokens);
}

const FIXED_LEAD_IN_SPECS: PhraseSpec[] = [
  { label: 'خلونا', pattern: /(?<![\p{L}\p{N}])خلونا(?![\p{L}\p{N}])/gu, useNormalized: true },
  { label: 'ننتقل', pattern: /(?<![\p{L}\p{N}])ننتقل(?![\p{L}\p{N}])/gu, useNormalized: true },
  {
    label: 'ونكمل الحين',
    pattern: /(?<![\p{L}\p{N}])ونكمل\s+الحين(?![\p{L}\p{N}])/gu,
    useNormalized: true,
  },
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

const SOLUTION_UNIT_ROLES = new Set([
  'try_it',
  'exercise',
  'understanding_check',
  'check_understanding',
  'practice_set',
]);

/** Read the measured duration of a hold-bounded native audio asset once. */
export function measuredSpeechDurationSeconds(
  action: MeterActionInput,
  nativeEpisode: boolean,
): number | null {
  const { durationSeconds } = action;
  if (typeof durationSeconds === 'number' && Number.isFinite(durationSeconds)) {
    return durationSeconds;
  }
  if (!nativeEpisode) return null;
  const ms = sanitizeAudioProvenance(action.audioProvenance)?.measuredDurationMs;
  return typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms / 1000 : null;
}

function extractSceneAudioDurationSeconds(scene: MeterSceneInput): number | null {
  if (
    typeof scene.audioDurationSeconds === 'number' &&
    Number.isFinite(scene.audioDurationSeconds)
  ) {
    return scene.audioDurationSeconds;
  }
  if (!Array.isArray(scene.actions)) return null;
  const speechActions = scene.actions.filter(
    (action) =>
      action?.type === 'speech' && typeof action.text === 'string' && action.text.trim().length > 0,
  );
  if (speechActions.length === 0) return null;
  let sum = 0;
  for (const action of speechActions) {
    const duration = measuredSpeechDurationSeconds(action, scene.type === 'whiteboard-episode');
    if (duration === null) return null;
    sum += duration;
  }
  return sum;
}

function isSolutionUnitRole(role: string | undefined): boolean {
  return typeof role === 'string' && SOLUTION_UNIT_ROLES.has(role.trim().toLowerCase());
}

function citesTryItOrExerciseUnit(scene: MeterSceneInput): boolean {
  if (!Array.isArray(scene.sourceContentUnitRoles) || scene.sourceContentUnitRoles.length === 0) {
    return false;
  }
  return scene.sourceContentUnitRoles.some(isSolutionUnitRole);
}

function isAttemptQuizForScene(
  candidate: MeterSceneInput,
  targetUnitIds: Set<string>,
  nativeEpisode: boolean,
): boolean {
  if (candidate.type !== 'quiz') return false;
  if (targetUnitIds.size > 0 && Array.isArray(candidate.sourceContentUnitIds)) {
    if (candidate.sourceContentUnitIds.some((id) => targetUnitIds.has(id))) {
      return true;
    }
  }
  return (
    !nativeEpisode &&
    typeof candidate.outlineId === 'string' &&
    candidate.outlineId.endsWith('-attempt')
  );
}

function isNarratedTeachingScene(scene: MeterSceneInput): boolean {
  return scene.type === undefined || scene.type === 'slide' || scene.type === 'whiteboard-episode';
}

function narrationRole(scene: MeterSceneInput): string | undefined {
  return scene.type === 'whiteboard-episode' ? scene.teachingRole : scene.contentRole;
}

/**
 * A solution is a worked example citing a try-it or exercise unit and preceded by
 * its attempt quiz (plan §5 W0).
 */
export function isSolutionAfterAttemptSlide(scenes: MeterSceneInput[], index: number): boolean {
  const scene = scenes[index];
  if (!scene) return false;
  if (typeof scene.isSolutionSlide === 'boolean') return scene.isSolutionSlide;
  if (!isNarratedTeachingScene(scene) || narrationRole(scene) !== 'worked_example') return false;
  if (!citesTryItOrExerciseUnit(scene)) return false;

  const nativeEpisode = scene.type === 'whiteboard-episode';
  const unitIds = scene.sourceContentUnitIds ?? [];
  const roles = scene.sourceContentUnitRoles;
  const targetUnits = new Set(
    nativeEpisode
      ? unitIds.filter((_, at) => roles?.length === unitIds.length && isSolutionUnitRole(roles[at]))
      : unitIds,
  );
  if (nativeEpisode && targetUnits.size === 0) return false;
  for (let i = index - 1; i >= 0; i -= 1) {
    const prev = scenes[i];
    if (!prev) continue;
    if (prev.type === 'quiz') {
      return isAttemptQuizForScene(prev, targetUnits, nativeEpisode);
    }
    // Allow consecutive solution slides after a shared attempt quiz (e.g. grouped checks).
    if (
      narrationRole(prev) === 'worked_example' &&
      citesTryItOrExerciseUnit(prev) &&
      (targetUnits.size === 0 ||
        (prev.sourceContentUnitIds ?? []).some((id) => targetUnits.has(id)))
    ) {
      continue;
    }
    return false;
  }
  return false;
}

function buildDurationEstimate(
  words: number,
  slideCount: number,
  measuredSecondsSum: number,
  measuredSceneCount: number,
): DurationEstimate {
  const estimatedMinutes = round(words / WORDS_PER_MINUTE_ESTIMATE, 2);
  const hasFullMeasured = slideCount > 0 && measuredSceneCount === slideCount;
  const measuredSeconds = hasFullMeasured ? round(measuredSecondsSum, 2) : null;
  const measuredMinutes = measuredSeconds !== null ? round(measuredSeconds / 60, 2) : null;
  if (measuredMinutes !== null) {
    return {
      measuredSeconds,
      measuredMinutes,
      measuredSceneCount,
      estimatedMinutes,
      effectiveMinutes: measuredMinutes,
      effectiveSource: 'measured',
    };
  }
  return {
    measuredSeconds: measuredSceneCount > 0 ? round(measuredSecondsSum, 2) : null,
    measuredMinutes: measuredSceneCount > 0 ? round(measuredSecondsSum / 60, 2) : null,
    measuredSceneCount,
    estimatedMinutes,
    effectiveMinutes: estimatedMinutes,
    effectiveSource: 'estimated',
  };
}

export function measureNarrationStyle(
  scenes: MeterSceneInput[],
  limits: LessonBudgetLimits = DEFAULT_LESSON_BUDGET_LIMITS,
): NarrationStyleReport {
  let totalSlides = 0;
  let totalWhiteboardEpisodes = 0;
  let totalQuizzes = 0;
  let totalOther = 0;
  for (const scene of scenes) {
    if (scene.type === undefined || scene.type === 'slide') totalSlides += 1;
    else if (scene.type === 'whiteboard-episode') totalWhiteboardEpisodes += 1;
    else if (scene.type === 'quiz') totalQuizzes += 1;
    else totalOther += 1;
  }

  const slideEntries = scenes
    .map((scene, rawIndex) => ({ scene, rawIndex }))
    .filter(({ scene }) => isNarratedTeachingScene(scene))
    .map(({ scene, rawIndex }, idx) => ({
      id: scene.id,
      order: typeof scene.order === 'number' ? scene.order : idx + 1,
      title: scene.title,
      segments: extractSpeechSegments(scene),
      isSolution: isSolutionAfterAttemptSlide(scenes, rawIndex),
      audioDurationSeconds: extractSceneAudioDurationSeconds(scene),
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
  const recapSlideOrders: number[] = [];
  const prevTitleMentionOrders: number[] = [];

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

  let explanationWords = 0;
  const explanationOrders: number[] = [];
  let explanationMeasuredSeconds = 0;
  let explanationMeasuredCount = 0;

  let solutionWords = 0;
  const solutionOrders: number[] = [];
  let solutionMeasuredSeconds = 0;
  let solutionMeasuredCount = 0;

  const slide6Grams: Array<{ order: number; id?: string; grams: Set<string> }> = [];

  for (let slideIdx = 0; slideIdx < slideEntries.length; slideIdx += 1) {
    const slide = slideEntries[slideIdx]!;
    const prevSlide = slideIdx > 0 ? slideEntries[slideIdx - 1] : undefined;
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

    const opening20Words = tokenizeWords(fullText).slice(0, 20);
    const normalizedOpening = opening20Words.join(' ');
    const strippedOpening = normalizeKeepHamzaStripped(firstSegment)
      .split(/\s+/)
      .slice(0, 20)
      .join(' ');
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
    if (hasRecap) {
      recapSlideCount += 1;
      recapSlideOrders.push(slide.order);
    }

    if (prevSlide?.title) {
      const prevTokens = titleContentTokens(prevSlide.title);
      const currTokens = titleContentTokens(slide.title);
      const uniquePrevTokens = Array.from(prevTokens).filter((t) => !currTokens.has(t));
      if (uniquePrevTokens.length > 0) {
        const openingStems = new Set(opening20Words.map(stemArabicToken));
        if (uniquePrevTokens.some((t) => openingStems.has(t))) {
          prevTitleMentionOrders.push(slide.order);
        }
      }
    }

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

    if (slide.isSolution) {
      solutionWords += words;
      solutionOrders.push(slide.order);
      if (slide.audioDurationSeconds !== null) {
        solutionMeasuredSeconds += slide.audioDurationSeconds;
        solutionMeasuredCount += 1;
      }
    } else {
      explanationWords += words;
      explanationOrders.push(slide.order);
      if (slide.audioDurationSeconds !== null) {
        explanationMeasuredSeconds += slide.audioDurationSeconds;
        explanationMeasuredCount += 1;
      }
    }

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

  const explanationDuration = buildDurationEstimate(
    explanationWords,
    explanationOrders.length,
    explanationMeasuredSeconds,
    explanationMeasuredCount,
  );
  const solutionDuration = buildDurationEstimate(
    solutionWords,
    solutionOrders.length,
    solutionMeasuredSeconds,
    solutionMeasuredCount,
  );

  const totalSceneCount = totalSlides + totalWhiteboardEpisodes + totalQuizzes + totalOther;
  const overSceneBudget = totalSceneCount > limits.maxScenes;
  const overDurationBudget = explanationDuration.effectiveMinutes > limits.maxExplanationMinutes;
  const budgetReasons: string[] = [];
  if (overSceneBudget) {
    budgetReasons.push(`scenes ${totalSceneCount} > ${limits.maxScenes}`);
  }
  if (overDurationBudget) {
    budgetReasons.push(
      `explanation ${explanationDuration.effectiveMinutes} min (${explanationDuration.effectiveSource}) > ${limits.maxExplanationMinutes} min`,
    );
  }

  return {
    slideCount,
    sceneCount: {
      total: totalSceneCount,
      slides: totalSlides,
      ...(totalWhiteboardEpisodes ? { whiteboardEpisodes: totalWhiteboardEpisodes } : {}),
      quizzes: totalQuizzes,
      other: totalOther,
    },
    explanation: {
      slideCount: explanationOrders.length,
      words: explanationWords,
      slideOrders: explanationOrders,
      duration: explanationDuration,
    },
    solution: {
      slideCount: solutionOrders.length,
      words: solutionWords,
      slideOrders: solutionOrders,
      duration: solutionDuration,
    },
    budget: {
      maxScenes: limits.maxScenes,
      maxExplanationMinutes: limits.maxExplanationMinutes,
      overBudget: overSceneBudget || overDurationBudget,
      overSceneBudget,
      overDurationBudget,
      reasons: budgetReasons,
    },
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
      slideOrders: recapSlideOrders,
      byPhrase: recapCounts,
    },
    openingMentionsPrevTitle: {
      slideCount: prevTitleMentionOrders.length,
      share: safeDiv(prevTitleMentionOrders.length, slideCount),
      slideOrders: prevTitleMentionOrders,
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
  const episodes = report.sceneCount.whiteboardEpisodes ?? 0;
  const teachingSceneLabel = episodes ? 'teaching scenes' : 'slides';
  const singleTeachingSceneLabel = episodes ? 'teaching scene' : 'slide';
  const pct = (share: number): string => `${Math.round(share * 1000) / 10}%`;
  const recapSummary = report.recapOpenings.byPhrase
    .filter((p) => p.slideCount > 0)
    .map((p) => `${p.phrase}: ${p.slideCount}`)
    .join(', ');
  const leadInSummary = report.fixedLeadIns.byPhrase
    .map((p) => `${p.phrase}: ${p.occurrences} (${p.slideCount} ${teachingSceneLabel})`)
    .join(', ');

  const formatDuration = (d: DurationEstimate): string => {
    const measured =
      d.measuredMinutes !== null ? `measured ${d.measuredMinutes} min` : 'measured n/a';
    return `${measured}, estimated ${d.estimatedMinutes} min (words/${episodes ? WORDS_PER_MINUTE_ESTIMATE : 120})`;
  };

  const rows: Array<[string, string]> = [
    [
      episodes ? 'Scenes' : 'Scenes (slides + quizzes)',
      `${report.sceneCount.total} (${report.sceneCount.slides} slides + ${report.sceneCount.quizzes} quizzes${episodes ? ` + ${episodes} whiteboard episodes + ${report.sceneCount.other} other` : ''})`,
    ],
    [episodes ? 'Teaching scenes with narration' : 'Slides measured', String(report.slideCount)],
    [
      'Explanation narration',
      `${report.explanation.slideCount} ${teachingSceneLabel}, ${report.explanation.words} words (${formatDuration(report.explanation.duration)})`,
    ],
    [
      'Solution narration',
      `${report.solution.slideCount} ${teachingSceneLabel}, ${report.solution.words} words (${formatDuration(report.solution.duration)})`,
    ],
    [
      'Over budget',
      report.budget.overBudget
        ? `yes (${report.budget.reasons.join('; ')})`
        : `no (<= ${report.budget.maxScenes} scenes, <= ${report.budget.maxExplanationMinutes} min explanation)`,
    ],
    [
      'Last-segment question',
      `${report.endQuestions.count}/${report.slideCount} (${pct(report.endQuestions.share)})`,
    ],
    [
      `Questions per ${singleTeachingSceneLabel}`,
      `avg ${report.questionsPerSlide.avg}, max ${report.questionsPerSlide.max} (total ${report.questionsPerSlide.total})`,
    ],
    [
      'Repeated first-3-word openings',
      `${report.repeatedFirst3WordOpenings.distinctPrefixes} prefixes across ${report.repeatedFirst3WordOpenings.totalSlidesInRepeatedGroups} ${teachingSceneLabel}`,
    ],
    [
      'Recap openings',
      `${report.recapOpenings.slideCount}/${report.slideCount} (${pct(report.recapOpenings.share)}) [${recapSummary}]`,
    ],
    [
      'Opening mentions prev title',
      `${report.openingMentionsPrevTitle.slideCount}/${report.slideCount} (${pct(report.openingMentionsPrevTitle.share)})`,
    ],
    [
      'Fixed lead-ins',
      `${report.fixedLeadIns.slideCount}/${report.slideCount} (${pct(report.fixedLeadIns.share)}), max single=${report.fixedLeadIns.maxSinglePhraseSlideCount} [${leadInSummary}]`,
    ],
    [
      '«هل…؟ لا،» pairs',
      `${report.halNoPairs.occurrences} occurrences (${report.halNoPairs.slideCount} ${teachingSceneLabel})`,
    ],
    [
      `Words per ${singleTeachingSceneLabel}`,
      `avg ${report.wordsPerSlide.avg}, min ${report.wordsPerSlide.min}, max ${report.wordsPerSlide.max}`,
    ],
    [
      episodes ? 'Cross-scene 6-gram repeats' : 'Cross-slide 6-gram repeats',
      `${report.crossSlideRepeats.pairCount} ${singleTeachingSceneLabel} pairs, ${report.crossSlideRepeats.uniqueShared6Grams} unique 6-grams (max pair=${report.crossSlideRepeats.maxOverlapBetweenPair})`,
    ],
  ];

  const colWidth = Math.max(...rows.map(([k]) => k.length)) + 2;
  return [
    `${'Metric'.padEnd(colWidth)}| Value`,
    `${'-'.repeat(colWidth)}+${'-'.repeat(40)}`,
    ...rows.map(([k, v]) => `${k.padEnd(colWidth)}| ${v}`),
  ].join('\n');
}
