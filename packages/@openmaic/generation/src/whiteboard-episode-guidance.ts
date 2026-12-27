import { LATIN_LETTER_READINGS, isLearnerTaskRole } from './learner-first.js';
import type { SceneOutline } from './outline-types.js';
import { parseIntentTags, stripIntentTags } from './teaching-intent.js';
import type { WhiteboardWriterOptions } from './whiteboard-writer.js';

const ARABIC_LETTER_READINGS: Readonly<Record<string, string>> = {
  أ: 'ألف',
  ا: 'ألف',
  ب: 'باء',
  ت: 'تاء',
  ث: 'ثاء',
  ج: 'جيم',
  ح: 'حاء',
  خ: 'خاء',
  د: 'دال',
  ذ: 'ذال',
  ر: 'راء',
  ز: 'زاي',
  س: 'سين',
  ش: 'شين',
  ص: 'صاد',
  ض: 'ضاد',
  ط: 'طاء',
  ظ: 'ظاء',
  ع: 'عين',
  غ: 'غين',
  ف: 'فاء',
  ق: 'قاف',
  ك: 'كاف',
  ل: 'لام',
  م: 'ميم',
  ن: 'نون',
  ه: 'هاء',
  و: 'واو',
  ي: 'ياء',
};

// Structural values are not mathematical labels; keep actual drawing text,
// equations, captions, table cells, semantic figure labels and replacements.
const boardMetadata = new Set([
  'id',
  'episodeId',
  'op',
  'groupId',
  'target',
  'from',
  'to',
  'sourceStep',
  'src',
  'relation',
  'role',
  'kind',
  'type',
  'style',
  'persistence',
  'color',
  'fill',
  'anchor',
  'd',
  'path',

  'region',
  'ref',
]);

function boardText(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(boardText);
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, entry]) =>
      boardMetadata.has(key) ? [] : boardText(entry),
    );
  }
  return [];
}

function planText(text: string): string[] {
  const tags = parseIntentTags(text);
  return [
    stripIntentTags(text),
    ...tags.opens.map(({ label }) => label),
    ...tags.threads.map(({ label }) => label),
    tags.visual ?? '',
    tags.board ?? '',
  ];
}

function completeText(outline: SceneOutline, options: WhiteboardWriterOptions): string | undefined {
  const source = options.sourceContext;
  const ids = [...new Set(outline.sourceContentUnitIds ?? [])];
  if (
    !source?.hasSourceContext ||
    !ids.length ||
    source.clippedUnitIds.length ||
    source.shownUnitIds.length !== ids.length ||
    ids.some((id) => !source.shownUnitIds.includes(id)) ||
    source.bookSections?.length !== ids.length ||
    (outline.predecessorEpisodeIds?.length && !options.predecessorBoard?.length) ||
    options.approvedSourceAssets?.length ||
    outline.sourceFigureIds?.length
  )
    return undefined;

  const ctx = options.ctx;
  return [
    ...source.bookSections.flatMap(({ header, text }) => [
      header.split('\n')[0]!.replace(/^Source section \d+(?::\s*)?/, ''),
      text,
    ]),
    ...[
      outline.title,
      outline.description,
      ...outline.keyPoints,
      ...(outline.narrationPoints ?? []),
      ...(outline.narrationBeats ?? []),
      ...(outline.boardNeeds ?? []),
      ...(outline.cameraNeeds ?? []),
      outline.teachingObjective ?? '',
      outline.transition ?? '',
      options.episodeContract?.context ?? '',
      options.correctiveContext ?? '',
      ...(options.episodeContract?.symbolMaterials ?? []),
    ].flatMap(planText),
    ...(ctx?.allTitles ?? []),
    ...(ctx?.previousSpeeches ?? []),
    ...(ctx?.previousPage ? [ctx.previousPage.title, ...ctx.previousPage.keyPoints] : []),
    ...(ctx?.taughtSoFar ?? []).flatMap(({ title, terms }) => [title, ...terms]),
    ...(ctx?.liveIntents?.open ?? []).map(({ label }) => label),
    ...(ctx?.liveIntents?.threadsHere ?? []).map(({ label }) => label),
    ...boardText(options.predecessorBoard),
  ]
    .filter(Boolean)
    .join('\n');
}

const recognizedLatinWords = new Set([
  'sin',
  'cos',
  'tan',
  'cot',
  'sec',
  'csc',
  'log',
  'ln',
  'lim',
  'min',
  'max',
  'sqrt',
  'cm',
  'mm',
  'km',
  'kg',
  'rad',
  'deg',
  'latex',
]);

function letterSubset(text: string) {
  const latin = new Set<string>();
  const arabic = new Set<string>();
  const withoutCommands = text.replace(/\\[A-Za-z]+/g, ' ');
  for (const match of withoutCommands.matchAll(/[A-Za-z]+/g)) {
    const letters = match[0];
    if (letters.length === 1) {
      latin.add(letters.toUpperCase());
    } else if (recognizedLatinWords.has(letters.toLowerCase())) {
      continue;
    } else if (/^[A-Z]{2,4}$/.test(letters)) {
      for (const letter of letters) latin.add(letter);
    } else if (
      letters.length <= 3 &&
      /[=+\-*/^0-9٠-٩]/.test(
        withoutCommands.slice(Math.max(0, match.index - 1), match.index) +
          withoutCommands.slice(match.index + letters.length, match.index + letters.length + 1),
      )
    ) {
      for (const letter of letters.toUpperCase()) latin.add(letter);
    } else {
      // Unrecognised Latin prose or a multi-letter symbolic convention may
      // contain a letter reading we cannot infer safely.
      return undefined;
    }
  }

  const normalized = withoutCommands.replace(/[ً-ٰٟـ]/g, '');
  for (const match of normalized.matchAll(/(?<!\p{L})[أ-ي](?!\p{L})/gu)) {
    const letter = match[0];
    if (!Object.hasOwn(ARABIC_LETTER_READINGS, letter)) continue;
    const before = normalized.slice(Math.max(0, match.index - 20), match.index);
    const after = normalized.slice(match.index + 1, match.index + 20);
    if (
      /[=+\-*/^0-9٠-٩]\s*$/.test(before) ||
      /^\s*[=+\-*/^]/.test(after) ||
      /^[0-9٠-٩)]/.test(after) ||
      /(?:النقطة|القطعة|الزاوية|المتغير|الحرف)\s*$/.test(before) ||
      !['و', 'ف', 'ب', 'ك', 'ل'].includes(letter)
    )
      arabic.add(letter);
  }
  return { latin, arabic };
}

// Topic evidence is local. A picture may require extra label readings, but never
// makes unrelated lesson titles, past narration or opaque IDs evidence of a topic.
export const clockMaterial = /توقيت|الساع[ةه]|دقائق|صباح|مساء|منتصف الليل|وقت (?:الوصول|الانطلاق|البداي[ةه])|clock|elapsed time|\b[ap]\.?m\b/iu;

export function episodeMaterial(outline: SceneOutline, options: WhiteboardWriterOptions) {
  const source = options.sourceContext;
  const ids = [...new Set(outline.sourceContentUnitIds ?? [])];
  // Orientation deliberately has no book excerpt. Its current plan still gives
  // the subject of the opener. Never use unrelated lesson history for it.
  if (!source?.hasSourceContext && outline.teachingRole === 'orientation')
    return [outline.title, outline.description, ...outline.keyPoints, ...(outline.narrationBeats ?? [])].join('\n');
  if (!source?.hasSourceContext || !ids.length || source.clippedUnitIds.length ||
      source.shownUnitIds.length !== ids.length || source.bookSections?.length !== ids.length ||
      ids.some(id => !source.shownUnitIds.includes(id))) return undefined;
  return [
    ...source.bookSections.flatMap(({header, text}) => [header.split('\n')[0]!, text]),
    ...[outline.title, outline.description, ...outline.keyPoints,
      ...(outline.narrationPoints ?? []), ...(outline.narrationBeats ?? []),
      ...(outline.boardNeeds ?? []), outline.teachingObjective ?? '',
      ...(options.episodeContract?.symbolMaterials ?? [])].flatMap(planText),
  ].join('\n')
    // This sentence is the guide's proof-fidelity instruction, not a
    // conjecture in the book. Strip only from the topic evidence.
    .replace(/\bgivens,\s*claims,\s*reasons and conclusion\b/giu, '');
}

function symbolRule(text: string | undefined, legacy: string, scoped = false): string {
  // Descriptive English captions are not labels. Preserve standalone variables,
  // geometric names and LaTeX commands in the same caption.
  const labels = scoped ? text?.replace(/\b[Aa]\s+(?=[a-z]{2,}\b)/g, ' ')
    .replace(/\b[a-zA-Z]{2,}\b/g, word => /^[A-Z]{2,4}$/.test(word) ? word : ' ')
    .replace(/\sو\s(?=\d|\\)/gu, ' ') : text;
  const selected = labels === undefined ? undefined : letterSubset(labels);
  if (!selected) return '- ' + legacy.replace(/^3\. /, '').replace('C/c = «سي»', 'C/c = «سِي»');
  const latin = Object.entries(LATIN_LETTER_READINGS)
    .filter(([letter]) => selected.latin.has(letter))
    .map(([letter, name]) => `${letter}/${letter.toLowerCase()} «${letter === 'C' ? 'سِي' : name}»`)
    .join('، ');
  const arabic = Object.entries(ARABIC_LETTER_READINGS)
    .filter(([letter]) => selected.arabic.has(letter))
    .map(([letter, name]) => `${letter} «${name}»`)
    .join('، ');
  return (
    '- Read symbols consistently. Use Arabic names for Arabic letters' +
    (arabic ? ` (${arabic})` : '') +
    ' and English names in Arabic script for Latin letters' +
    (latin ? ` (${latin})` : '') +
    '. Add a short noun if ambiguous.'
  );
}

export function compactEpisodeNarrationRules(
  legacy: string,
  outline: SceneOutline,
  options: WhiteboardWriterOptions,
  scoped = false,
): string {
  const lines = legacy.split('\n');
  const oldItem = lines.find((line) => line.startsWith('1. '));
  const oldSymbols = lines.find((line) => line.startsWith('3. '));
  if (!oldItem || !oldSymbols) return legacy;
  const text = scoped ? episodeMaterial(outline, options) : completeText(outline, options);
  const normalized = text?.replace(/[ً-ٰٟـ]/g, '').replace(/[أإآ]/g, 'ا');
  const conjecture =
    !normalized || /تخمين|مثال\s+مضاد|ادعاء|conjecture|counterexample|claim/iu.test(normalized);
  const clock = scoped && normalized ? clockMaterial.test(normalized) :
    !normalized ||
    /الوقت|الساع[ةه]|دقائق|صباح|مساء|clock|[0-9٠-٩]{1,2}:[0-9٠-٩]{2}/iu.test(normalized);
  const safar = scoped && normalized
    ? /هجري|هجريه|شهر\s+صفر|محرم|ربيع\s+الاول|safar|hijri/iu.test(normalized)
    : !normalized || /صفر|شهر|هجر|safar|hijri/iu.test(normalized);
  const detailedVisual =
    (scoped && Boolean(options.approvedSourceAssets?.length || outline.sourceFigureIds?.length)) ||
    !normalized || /شكل|رسم|مخطط|صورة|بياني|diagram|figure|graph|image/iu.test(normalized);
  const task = isLearnerTaskRole(outline.teachingRole);
  const item = task
    ? '- ' + oldItem.replace(/^1\. /, '')
    : '- Explain all items in order through their final answers, even when grouping related items.' +
      (options.independentAttempt ? ' Give solutions only at an authorized reveal.' : '');
  const visual = detailedVisual
    ? '- ' +
      (lines.find((line) => line.startsWith('4. '))?.replace(/^4\. /, '') ?? '') +
      ' Point only after the target appears.'
    : '';
  const additional = lines
    .filter(
      (line) =>
        (conjecture && /^5\. |^8\. /.test(line)) ||
        (clock && /^7\. /.test(line)) ||
        (safar && /^9\. /.test(line)),
    )
    .map((line) => line.replace(/^\d+\. /, '- '));

  return [
    item +
      " Use the episode's labels aloud. Never read printed question numbers or grey book tags.",
    '- Match visible names, numbers, directions and shapes. For what is on screen trust visible elements over conflicting key points. The textbook governs the science. Explain meaningful visual features, ignore decoration and point only after the target appears.',
    symbolRule(scoped && text ? [text, ...boardText(options.predecessorBoard),
      ...(options.approvedSourceAssets ?? []).map(a => a.alt ?? '')].join('\n') : text, oldSymbols, scoped),
    visual,
    ...(conjecture
      ? [
          '- Say the caution «الأمثلة لا تثبت التخمين» only where this episode is about a conjecture, at most once.',
        ]
      : []),
    ...additional,
  ]
    .filter(Boolean)
    .join('\n');
}
