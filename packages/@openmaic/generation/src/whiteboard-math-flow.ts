import { clockMaterial, episodeMaterial } from './whiteboard-episode-guidance.js';
import { createHash } from 'node:crypto';
import type { SceneOutline } from './outline-types.js';
import { loadPromptAsset } from './prompts/loader.js';
import type { WhiteboardWriterOptions } from './whiteboard-writer.js';

// The reviewed projection covers this specific governed g5.v16 objective body.
// Only its generated objective opener and lesson-budget figures can vary. An
// amended/custom body is retained rather than interpreted by these topic rules.
const STANDARD_FLOW_HASH = '1a56b900717f834cd8f438d33ce366a0b379d7a8a908d6cc6f189530d61fc0ee';

function standardFlow(instructions: string): boolean {
  const normalized = instructions
    .replace(/\r\n/g, '\n')
    .trim()
    .replace(/^For Learning Objective\s+[^:\n]+:\s*(?:'[^']*'|"[^"]*")\.\s*/, '')
    .replace(
      /About \d+ scenes, slides and quizzes together/,
      'About N scenes, slides and quizzes together',
    )
    .replace(/about \d+ minutes of teaching/, 'about N minutes of teaching');
  return createHash('sha256').update(normalized).digest('hex') === STANDARD_FLOW_HASH;
}

const topicCues = {
  formula:
    /(?:قيم[ةه]|قيم)\s+(?:الدال[ةه]|التعبير|المقدار|العبار[ةه])|evaluat(?:e|ing|ion)\s+(?:the\s+)?(?:function|expression)|(?:متع(?:دد|دات)|كثير(?:[ةه]|ات))\s+الحدود|polynomial|معادل[ةه]\s+تربيعي[ةه]|quadratic\s+equation/iu,
  line: /ميل\s+(?:ال)?مستقيم|معادل[ةه]\s+(?:ال)?مستقيم|المقطع\s+الصادي|slope[- ]intercept|\by[- ]intercept\b|equation\s+of\s+(?:a\s+)?line/iu,
  conjecture: /تخمين|مثال\s+مضاد|conjecture|counterexample/iu,
  orderedSet:
    /اشهر\s+(?:السنه|السنة|الهجري[ةه]|الميلادي[ةه])|شهور|ايام\s+الاسبوع|حروف\s+الهجاء|\bmonths\b|\bweekdays\b|alphabetical\s+order/iu,
  clock:
    /الوقت|توقيت|الساع[ةه]|دقائق|صباح|مساء|[0-9٠-٩]{1,2}:[0-9٠-٩]{2}|clock\s+time|elapsed\s+time/iu,
  pattern:
    /نمط\s+(?:ال)?عددي|انماط\s+(?:ال)?عددي[ةه]|متتابع[ةه]|number\s+pattern|arithmetic\s+sequence|geometric\s+sequence/iu,
  estimate: /تقدير|تقريب|\b(?:estimate|estimation|rounding)\b/iu,
  property:
    /عدد\s+(?:ال)?(?:زوجي|فردي|اولي)|(?:زوايا|زاويتان)\s+(?:ال)?(?:متقابلتان|متقابل[ةه]|متتامتان|متتام[ةه]|متكاملتان|متكامل[ةه])|متقابلتان\s+بالراس|خاصي[ةه]\s+التعدي|\b(?:odd|even|prime)\s+number|vertical\s+angles|complementary\s+angles|transitive\s+equality/iu,
} as const;

type Topic = keyof typeof topicCues;
type SceneKind = 'worked' | 'concept' | 'check';

function normalized(text: string): string {
  return text.replace(/[ً-ٰٟـ]/g, '').replace(/[أإآ]/g, 'ا');
}

function topics(text: string): Topic[] {
  return (Object.keys(topicCues) as Topic[]).filter((topic) =>
    topicCues[topic].test(normalized(text)),
  );
}

const exampleKinds = new Set(['STANDARD_EXAMPLE', 'REAL_WORLD_EXAMPLE']);
const conceptKinds = new Set([
  'CORE_CONCEPT',
  'KEY_CONCEPT',
  'DEFINITION',
  'FORMULA',
  'RULE',
  'THEOREM',
]);
const checkKinds = new Set(['CHECK_UNDERSTANDING', 'EXERCISE']);

function sceneKind(subtype: string): SceneKind | undefined {
  if (exampleKinds.has(subtype)) return 'worked';
  if (conceptKinds.has(subtype)) return 'concept';
  if (checkKinds.has(subtype)) return 'check';
}

function kindMatchesRole(kind: SceneKind, role: SceneOutline['teachingRole']): boolean {
  if (kind === 'worked') return role === 'worked_example' || role === 'example';
  if (kind === 'concept') return role === 'explanation' || role === 'procedure';
  return role === 'check_understanding' || role === 'practice' || role === 'worked_example';
}

/** Select a topic only when every cited unit is complete, classified and agrees. */
function sceneSelection(outline: SceneOutline, options: WhiteboardWriterOptions) {
  const source = options.sourceContext;
  const ids = [...new Set(outline.sourceContentUnitIds ?? [])];
  const sections = source?.bookSections;
  if (
    !source?.hasSourceContext ||
    !ids.length ||
    source.clippedUnitIds.length ||
    source.shownUnitIds.length !== ids.length ||
    ids.some((id) => !source.shownUnitIds.includes(id)) ||
    sections?.length !== ids.length
  )
    return undefined;

  const kinds = ids.map((id) => {
    const subtype = options.readingSources?.find((unit) => unit.id === id)?.subtype;
    return sceneKind(subtype?.trim().toUpperCase() ?? '');
  });
  const kind = kinds[0];
  if (
    !kind ||
    kinds.some((value) => value !== kind) ||
    !kindMatchesRole(kind, outline.teachingRole)
  )
    return undefined;
  if (kind !== 'check' && options.independentAttempt) return undefined;

  const sectionTopics = sections.map(({ header, text }) =>
    topics(header.split('\n')[0] + '\n' + text),
  );
  const topic = sectionTopics[0]?.[0];
  if (!topic || sectionTopics.some((matches) => matches.length !== 1 || matches[0] !== topic))
    return undefined;

  const plan = [
    outline.title,
    outline.description,
    ...outline.keyPoints,
    ...(outline.narrationBeats ?? []),
    ...(outline.narrationPoints ?? []),
  ].join('\n');
  if (topics(plan).some((value) => value !== topic)) return undefined;

  // A complete worked function example positively identifies substitution in
  // both its subject and printed working, rather than just a keyword in a title.
  const book = sections.map(({ text }) => text).join('\n');
  const material = normalized(book + '\n' + plan);
  // The enclosing subtype does not prove that a unit has no embedded task,
  // definition, sidebar or supporting passage. Keep the full flow in that case.
  const supportCue =
    /لماذا[؟?]|تنبيه|ارشادات للدراس[ةه]|ربط (?:المفردات|مع الحيا[ةه])|قراء[ةه] الرياضيات|تاريخ الرياضيات|فكر[ةه] رئيس[ةه]|تحدي|(?:^|\n)\s*تحد(?=\s|[:!]|$)|نشاط|مختبر|study tip|caution|main idea|vocabulary|real.life link|lesson opener/iu;
  const taskCue =
    /تعريف|تحقق من فهمك|تمارين|تدرب|اختبر (?:نفسك|فهمك)|definition|check your understanding|exercise|practice/iu;
  if (supportCue.test(material) || (kind === 'worked' && taskCue.test(material))) return undefined;
  // A numeric colon can also represent a ratio. Retain all rules unless the
  // source itself establishes that a clock-time calculation is intended.
  if (
    topic === 'clock' &&
    !/الوقت|توقيت|الساع[ةه]|دقائق|صباح|مساء|clock\s+time|elapsed\s+time/iu.test(normalized(book))
  )
    return undefined;
  if (
    topic === 'formula' &&
    kind === 'worked' &&
    !/(?:عوض|تعويض|substitut|بسّ?ط|simplif|حل|solve)/iu.test(normalized(book))
  )
    return undefined;

  return { kind, topic, book, plan };
}

const formula =
  "- For formulas, explain what varies, what stays fixed and what each part means. Demonstrate each assigned use on the book's example, including the reverse process when required.";
const visible =
  '- Give each non-obvious step its own visible line. Restate a needed fact before use, with enough written support. Shorten routine arithmetic only when the reasoning stays visible.';
const visual =
  '- Use a meaningful visual, new or already on the board. Draw or label any figure needed for reasoning. Point to the relevant parts while explaining how to read them. A story cannot replace the visual.';

function sectionLine(section: string, prefix: string): string {
  return section.split('\n').find((line) => line.startsWith(prefix)) ?? '';
}

function specificRules(topic: Topic, section: string, flow: string): string[] | undefined {
  if (topic === 'line') {
    const rules = [
      sectionLine(section, '- When introducing the forms of a straight-line equation'),
      sectionLine(section, '- For a non-vertical line'),
      sectionLine(section, '- A story about a starting amount'),
    ];
    return rules.every(Boolean) ? rules : undefined;
  }
  if (topic === 'conjecture') {
    const rule = sectionLine(section, '- Before a counterexample');
    return rule ? [rule] : undefined;
  }

  const prefixes: Partial<Record<Topic, string>> = {
    orderedSet: 'terms from an ordered named set',
    clock: 'clock times are worked',
    pattern: 'a number pattern shows',
    estimate: 'an estimate from data shows',
    property: 'a recalled property',
  };
  const prefix = prefixes[topic];
  if (!prefix) return [];
  const subjectWorking =
    flow.match(
      /VISIBLE WORKING: terms from an ordered named set[\s\S]+?(?=LESSON CONTENT RULES:)/,
    )?.[0] ?? '';
  const clause = subjectWorking
    .replace(/^VISIBLE WORKING: /, '')
    .split('; ')
    .find((part) => part.startsWith(prefix));
  return clause
    ? ['- ' + clause[0]!.toUpperCase() + clause.slice(1).replace(/\.$/, '') + '.']
    : undefined;
}

function dataPrediction(text: string) {
  return /بيانات|احصا|جدول|عين[ةه]|نمط|استقصاء|data|survey results|pattern/iu.test(text) &&
    /خمن|توقع|predict|guess/iu.test(text);
}

function applies(topic: Topic, text: string) {
  if (topic === 'estimate')
    return /تقدير|قدر\s|تقريب\s+(?:العدد|الناتج)|\b(?:estimate|estimation|rounding)\b/iu.test(text)
      && /بيانات|جدول|عين[ةه]|احصا|مسح (?:ل|شمل)|data|sample|statistics/iu.test(text);
  if (topic === 'clock') return clockMaterial.test(text);
  if (topic === 'line') return topicCues.line.test(text) || /الميل|مقطع صادي|slope/iu.test(text);
  if (topic === 'conjecture') return topicCues.conjecture.test(text) || /ادعاء|claim/iu.test(text);
  if (topic === 'orderedSet') return topicCues.orderedSet.test(text) || /شهر|هجري|ميلادي/iu.test(text);
  return topicCues[topic].test(text);
}

// Only the known objective body reaches this projection. Keep general working
// and all unfamiliar clauses, including when mixed sources prevent compaction.
function topicRules(section: string, text: string) {
  const topicsByPrefix: [string, Topic][] = [
    ['terms from an ordered named set', 'orderedSet'],
    ['clock times are worked', 'clock'],
    ['a number pattern shows', 'pattern'],
    ['an estimate from data shows', 'estimate'],
  ];
  return section.split('\n').flatMap(line => {
    if (/^- (?:When introducing the forms of a straight-line equation|For a non-vertical line|A story about a starting amount)/.test(line) &&
        !applies('line', text)) return [];
    if (line.startsWith('- Before a counterexample') && !applies('conjecture', text)) return [];
    if (line.startsWith('CHECKS: for an item that asks to guess') && !dataPrediction(text)) return [];
    if (!line.startsWith('VISIBLE WORKING: terms from an ordered named set')) return [line];
    const retained = line.slice('VISIBLE WORKING: '.length).split('; ').filter(part =>
      !topicsByPrefix.some(([prefix, topic]) => part.startsWith(prefix) && !applies(topic, text)));
    return ['VISIBLE WORKING: ' + retained.join('; ')];
  }).join('\n');
}

export function compactMathFlowSection(
  system: string,
  outline: SceneOutline,
  options: WhiteboardWriterOptions,
  scoped = false,
): string {
  const flow = options.flowContext?.instructions;
  if (!flow) return system;
  const sectionPattern =
    /^## Teaching Model Flow — Teaching Requirements\n[\s\S]*?(?=^## |(?![\s\S]))/m;
  return system.replace(sectionPattern, (section) => {
    // An unrecognised or incomplete input retains the existing rendered Flow.
    // Do not interpret or append its arbitrary planning/quiz text.
    if (!standardFlow(flow)) return section;
    const local = scoped ? episodeMaterial(outline, options) : undefined;
    // Even mixed passages retain their role, visuals, side notes and assessment rules.
    if (local) section = topicRules(section, normalized(local));
    const selection = sceneSelection(outline, options);
    if (!selection) return section;
    const { kind, topic, book, plan } = selection;
    const material = book + '\n' + plan;
    const formulaApplies =
      topic === 'line' ||
      topic === 'formula' ||
      /(?:صيغه|قانون|معادل[ةه]|formula|equation|f\s*\()/iu.test(normalized(material));
    const specifics = local && !applies(topic, normalized(local)) ? [] : specificRules(topic, section, flow);
    if (!specifics) return section;
    const predicts = /خمن|توقع|predict|guess/iu.test(normalized(material)) &&
      (!local || dataPrediction(normalized(local)));
    const prediction = predicts
      ? flow.match(/CHECKS: for an item that asks to guess or predict[^.]+\./)?.[0]
      : undefined;
    if (predicts && !prediction) return section;
    const compare =
      kind === 'concept' || /قارن|مقارن[ةه]|compare|comparison/iu.test(normalized(material))
        ? '- When comparing established rules, explain when to use each in at most two steps.'
        : '';

    const approved = loadPromptAsset(
      'templates/whiteboard-episode/flow-worked-example-math-board-29.md',
    );
    if (kind === 'worked') {
      const result = approved.replace(formula + '\n', () =>
        [
          formulaApplies ? formula : '',
          ...specifics,
          prediction ? '- ' + prediction.slice('CHECKS: '.length) : '',
          compare,
        ]
          .filter(Boolean)
          .concat('')
          .join('\n'),
      );
      return result + '\n\n';
    }

    const intro = section.match(/### Introducing a Concept\n\n[\s\S]+?(?=\n\n### Visuals)/)?.[0];
    const context = section.match(
      /### Imagined Framing and Real-World Context\n\n[\s\S]+?(?=\n\n### Additional Textbook Requirements)/,
    )?.[0];
    if (!intro || !context) return section;
    const first = approved.slice(0, approved.indexOf('### Worked example')).trimEnd();
    const heading = kind === 'concept' ? intro : '### Learner task';
    const worked = approved.split('\n').find((line) => line.startsWith('- If the lesson part'));
    return (
      [
        first,
        heading,
        [
          kind === 'check' ? worked : '',
          formulaApplies ? formula : '',
          ...specifics,
          prediction ? '- ' + prediction.slice('CHECKS: '.length) : '',
          compare,
          kind === 'check' ? visible : '',
          visual,
        ]
          .filter(Boolean)
          .join('\n'),
        context,
      ]
        .filter(Boolean)
        .join('\n\n') + '\n\n'
    );
  });
}
