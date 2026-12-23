/**
 * Deterministic stand-ins for the models of a mathematics Planner V3 run: a plan that follows
 * the pair's contract, made from the data the request carries, and a quiz written from the
 * reference block of its own request. They prove the path between the calls. They say nothing
 * about what a real model would plan or write.
 */
import type { MathPlannerAssessmentRecord, MathPlannerV3Input } from '@openmaic/generation';
import type { GenerateClassroomInput } from '@/lib/server/classroom-generation';

/** The records a careful Planner would choose: the required ones, else each skill's best. */
export function chosenRecords(
  records: readonly MathPlannerAssessmentRecord[],
): MathPlannerAssessmentRecord[] {
  const best = new Map<string, MathPlannerAssessmentRecord>();
  for (const record of records) {
    const held = best.get(record.skill);
    if (!held || record.priority < held.priority) best.set(record.skill, record);
  }
  const top = Math.min(...records.map(({ priority }) => priority));
  return records.filter(
    (record) => record.required || (best.get(record.skill) === record && record.priority === top),
  );
}

/** One episode a unit in the book's order, one quiz an objective, the closing block last. */
export function v3PlanFor(input: MathPlannerV3Input, choose = chosenRecords) {
  const outlines: Record<string, unknown>[] = [];
  /** The pictures the request attaches to these units, which a careful Planner selects. */
  const picturesOf = (units: string[]) => [
    ...new Set(input.unitMap.flatMap((unit) => (units.includes(unit.id) ? unit.figureIds : []))),
  ];
  const board = (id: string, teachingRole: string, units: string[], extra: object = {}) =>
    outlines.push({
      ...(picturesOf(units).length > 0 ? { sourceFigureIds: picturesOf(units) } : {}),
      id,
      type: 'whiteboard-episode',
      title: `عنوان ${id}`,
      description: 'غرض الحلقة',
      keyPoints: ['نقطة'],
      teachingRole,
      sourceContentUnitIds: units,
      narrationBeats: ['خطوة'],
      boardNeeds: ['رسم'],
      cameraNeeds: [],
      predecessorEpisodeIds: [],
      ...extra,
    });
  const taught = input.unitMap.filter(
    (unit) => unit.objectiveRef && unit.required && unit.participation !== 'engine_attempt',
  );
  board('open', 'orientation', [input.unitMap[0]!.id], {
    teachingSkills: {
      classification: 'instructional',
      primary: { skillId: 'understanding-by-design', version: 'v1' },
    },
  });
  for (const { ref } of input.objectiveMap) {
    for (const unit of taught) {
      if (unit.objectiveRef !== ref || unit.headingOf) continue;
      const role = unit.assignedRole === 'worked_example' ? 'worked_example' : 'explanation';
      board(`u-${unit.id}`, role, [...(unit.headings ?? []), unit.id]);
    }
    if (ref === input.objectiveMap.at(-1)!.ref) {
      for (const entry of input.tailOrder) {
        if (entry === 'summary') board('summary', 'summary', [taught.at(-1)!.id]);
        else
          for (const group of input.exerciseGroups)
            board(`group-${group.order}`, 'worked_example', group.citedUnitIds);
      }
    }
    const pool = input.assessmentRecords.find(({ objectiveRef }) => objectiveRef === ref);
    const records = choose(pool?.records ?? []);
    outlines.push({
      id: `quiz-${ref}`,
      type: 'quiz',
      title: 'اختبار الهدف',
      description: 'المهارة',
      keyPoints: records.map((record) => `[${record.ref}] ${record.skill}`),
      sourceContentUnitIds: [
        ...new Set(records.flatMap((record) => record.unitIds ?? [record.unitId])),
      ],
      quizConfig: {
        questionCount: records.length,
        difficulty: 'medium',
        questionTypes: ['single'],
      },
    });
  }
  return { courseTitle: 'درس تجريبي', outlines };
}

export interface AskedEntry {
  tag: string;
  question: string;
  answer: string;
}

/** The entries of the reference block a quiz request carries, as its writer reads them. */
export function referencesIn(request: string): AskedEntry[] {
  return [
    ...request.matchAll(
      /^- ((?:ITEM|FACT)_\d+) \(.*\)(?:\n {3}(?:Book question|Printed fact): ([\s\S]*?))?\n {3}Approved answer: (.*)$/gm,
    ),
  ].map(([, tag, question, answer]) => ({
    tag: tag!,
    question: (question ?? '').trim(),
    answer: answer!.trim(),
  }));
}

/** A question on each entry, in the book's own words, keyed on the approved answer. */
export function quizFrom(entries: readonly AskedEntry[]) {
  return entries.map(({ tag, question, answer }, index) => ({
    id: `q${index + 1}`,
    type: 'single',
    question,
    options: [answer, 'خيار أول', 'خيار ثان', 'خيار ثالث'],
    answer: ['A'],
    analysis: 'من نص الكتاب.',
    reference: tag,
  }));
}

/** The reply of whichever quiz-stage model is asked; `write` stands in for the quiz writer. */
export function quizStageReply(
  system: string,
  user: string,
  write: (entries: AskedEntry[]) => unknown = quizFrom,
): unknown {
  if (system.includes('Blind mathematics solver'))
    return { choice: 1, reason: 'the rule', unique: true, grounded: true };
  if (system.includes('Independent mathematics verifier')) return [{ question: 1, issues: [] }];
  return write(referencesIn(user));
}

// ── A whole lesson ───────────────────────────────────────────────────────────────────
//
// `quizStageReply` answers a quiz tied to book items. The replies below also write the other
// quizzes a run asks for, and a board for each episode, so a lesson can reach its end.

const between = (text: string, start: string, end: RegExp) => {
  const from = text.indexOf(start);
  if (from < 0) return '';
  const rest = text.slice(from + start.length);
  const to = rest.search(end);
  return (to < 0 ? rest : rest.slice(0, to)).trim();
};

/** The passages a quiz request carries, in order, without the section names. */
export function passagesIn(request: string): string[] {
  return between(
    request,
    '## Approved textbook source these questions test',
    /\n\nWrite every question and every option/,
  )
    .split(/^Source section \d+.*$/mu)
    .map((passage) => passage.trim())
    .filter(Boolean);
}

const single = (index: number, question: string, right: string) => ({
  id: `q${index + 1}`,
  type: 'single',
  question,
  options: [right, 'خيار أول', 'خيار ثان', 'خيار ثالث'],
  answer: ['A'],
  analysis: 'من نص الكتاب.',
});

/** What a book's box prints around its text, which states nothing: one parse misspells one. */
const BOX = /^(?:مفهوم أساسي|أضف إلى مط(?:وي|وب)تك|أضف إلى|مط(?:وي|وب)تك|التعبير اللفظي\s*:)\s*/u;

/** A line that ends inside its statement: «… إذا وفقط إذا كان», with the rest on the next. */
const GOES_ON = /(?<=(?<!\p{L})(?:إذا|كانت?|يكون|تكون|أن|هو|هي|حيث))[^\S\n]*\n\s*/gu;
/** What stands before a statement: its label («مثال:», «تمييز الدالة:»), or «إذ», «تذكّر أن». */
const LEAD = /^(?:.*التعبير اللفظي\s*:|[^:،]{3,25}:)\s*|^(?:إذ|تذكّر أن)\s+/u;

/**
 * The statements a passage prints, each whole though it runs over its line's end. One that
 * points at what stands before it («هذه المجموعات») cannot be asked alone, so it comes last.
 */
function statementsIn(passages: readonly string[]): string[] {
  const statements = passages
    .map((passage) => passage.replace(GOES_ON, ' ').replace(/،\s*\n\s*|\n\s*(?=و\s)/gu, '، '))
    .flatMap((passage) => passage.split(/\n+|(?<=[.!؟?؛])\s+/u))
    .map((line) => line.trim().replace(BOX, '').replace(LEAD, '').replace(LEAD, ''))
    .filter((statement) => statement.split(/\s+/u).length >= 4);
  const leans = (statement: string) => /(?<!\p{L})(?:هذه|هذا|تلك|ذلك)(?!\p{L})/u.test(statement);
  return [...statements.filter((one) => !leans(one)), ...statements.filter(leans)];
}

/**
 * A statement of the passages that asks for the fact it prints, or nothing when none does: a
 * value is asked for as one, and anything else is a gap in the book's own words. A fact printed
 * twice is asked for once, or «180°» could be any value.
 */
function askingFor(passages: readonly string[], fact: string): string | undefined {
  const [number] = /\d+(?:\.\d+)?/u.exec(fact) ?? [];
  const escaped = fact.replace(/[.*+?^()|[\]\\{}]/gu, '\\$&');
  // As a whole («0°» is not the end of «180°»), else by its number: «180°» can stand in the
  // passage as «180^\circ».
  const printed = [escaped, ...(number ? [`${number}(?:\\^\\\\circ)?(?!\\.?\\d|\\^)`] : [])];
  for (const form of printed.map((pattern) => new RegExp(`(?<![\\d.])${pattern}`, 'u')))
    for (const whole of statementsIn(passages)) {
      // «…، حيث تُسمى A مجال العلاقة»: what only explains the letters after it is left out.
      const [own = whole] = whole.split(/،\s*حيث(?!\p{L})/u);
      const statement = form.test(own) ? own : whole;
      const asked = statement.replace(form, number ? 'أي قيمة' : '……');
      if (asked !== statement) return `${asked.replace(/[.:،؛]+$/u, '')}؟`;
    }
  return undefined;
}

/** Like `quizFrom`, but a printed fact is asked for by the book's own sentence of it. */
export function boundQuizFrom(entries: readonly AskedEntry[], passages: readonly string[]) {
  return entries.map((entry, index) => {
    if (!entry.tag.startsWith('FACT')) return { ...quizFrom([entry])[0]!, id: `q${index + 1}` };
    const asked = askingFor(passages, entry.answer);
    if (!asked) throw new Error(`no passage of the request prints ${entry.tag}`);
    return { ...single(index, asked, entry.answer), reference: entry.tag };
  });
}

/** An example: its whole line, or up to the number of the next theorem on it. */
const EXAMPLE = /(?:^مثال(?!\p{L})|(?<=^|\s)(?:مثال|نموذج)\s*:).*?(?=\s\d+\.\d+\s|$)/gu;

/** The lines of a passage that teach: no box label, no example, nothing under one's title. */
function taughtLines(passage: string): string[] {
  const lines = passage
    .replace(GOES_ON, ' ')
    .split('\n')
    .map((line) => line.trim());
  const example = lines.findIndex((line) => /^(?:مثال|نموذج)\s*:?$/u.test(line));
  return lines
    .slice(0, example < 0 ? undefined : example)
    .map((line) => line.replace(BOX, '').replace(EXAMPLE, ' ').trim())
    .filter((line) => line !== '');
}
const isTitle = (line: string) =>
  line.split(/\s+/u).length <= 8 && !/[.:؟?،]$|[=<>\d\\]/u.test(line);
const inSentences = (line = '') => line.split(/(?<=[.!؟?])\s+/u).map((part) => part.trim());
/** A table the parse put on one line, by its rows of values that go on: it states nothing. */
const isTable = (line: string) => /\.\s\.\s\./u.test(line);

/**
 * One conceptual question that asks one statement of the passages, whole and in the book's
 * words: the statement right under its title, else what follows from a printed condition, else
 * a statement that stands alone. Of a table of sets it asks which one a row's symbol names.
 * Passages that print none of these throw: that is a finding about them, not a question to make
 * up.
 */
export function conceptFrom(passages: readonly string[]) {
  const ask = (question: string, right: string) => [
    single(0, question, right.replace(/[.\s]+$/u, '')),
  ];
  const lines = passages.map(taughtLines);
  const taught = lines.map((own) => own.filter((line) => !isTable(line)));
  for (const own of taught)
    for (const [at, title] of own.entries()) {
      const [stated = ''] = inSentences(own[at + 1]);
      if (isTitle(title) && !isTitle(stated) && stated.split(/\s+/u).length >= 4)
        return ask(`أي عبارة تصف ${title.replace(/^تعريف\s+/u, '')}؟`, stated);
    }
  const sentences = taught.flat().flatMap(inSentences);
  for (const sentence of sentences) {
    const [, given, follows] = /(?:^|[\d):]\s*)(إذا\s.+?)،\s*فإنّ?\s*(.+)$/u.exec(sentence) ?? [];
    if (given && follows) return ask(`${given}، فأي عبارة صحيحة؟`, follows);
  }
  const alone = sentences.find(
    (sentence) => sentence.endsWith('.') && sentence.split(/\s+/u).length >= 4,
  );
  if (alone) return ask('أي العبارات الآتية صحيحة؟', alone.replace(/^\d+(?:\.\d+)*\s+/u, ''));
  const table = lines.flat().filter(isTable).join('\n');
  const [, symbol, name] = /(?<=^|\s)([A-Z])\s+((?:ال\p{L}+\s+)+)(?=[-\d])/u.exec(table) ?? [];
  if (symbol && name) return ask(`أي مجموعة رمزها ${symbol}؟`, name);
  throw new Error('the conceptual request prints no whole statement');
}

/** The practice attempt the engine puts before a solution: a question an item, as listed. */
export function attemptFrom(request: string) {
  const items = between(request, 'Test Points: ', /\nQuestion Count:/).split(/\n(?=\d+\. )/u);
  const answers = new Map(
    [...request.matchAll(/^- question (\d+) \(book item [^)]*\): (.*)$/gmu)].map(
      ([, number, answer]) => [Number(number), answer!.trim()],
    ),
  );
  return items.map((item, index) =>
    single(index, item.replace(/^\d+\. /u, ''), answers.get(index + 1) ?? 'الإجابة الصحيحة'),
  );
}

export type QuizRequestKind = 'solver' | 'verifier' | 'attempt' | 'bound' | 'conceptual';

/** Which quiz-stage model a request is for, and what it asks of the writer. */
export function quizRequestKind(system: string, user: string): QuizRequestKind {
  if (system.includes('Blind mathematics solver')) return 'solver';
  if (system.includes('Independent mathematics verifier')) return 'verifier';
  if (user.includes('Practice attempt for the learner')) return 'attempt';
  return referencesIn(user).length > 0 ? 'bound' : 'conceptual';
}

export interface QuizWriters {
  bound?: (entries: AskedEntry[], passages: string[]) => unknown;
  conceptual?: (passages: string[]) => unknown;
  /** The practice attempt before an exercise group, from its whole request. */
  attempt?: (request: string) => unknown;
}

/**
 * The reply of whichever quiz-stage model a whole lesson asks. The two checking models approve
 * everything: they prove that the path asks them, never that a question is right.
 */
export function lessonQuizReply(system: string, user: string, write: QuizWriters = {}): unknown {
  switch (quizRequestKind(system, user)) {
    case 'solver':
      return { choice: 1, reason: 'the rule', unique: true, grounded: true };
    case 'verifier': {
      // One line of data. With pictures, what each one is follows it.
      const { questions } = JSON.parse(user.split('\n', 1)[0]!) as { questions: unknown[] };
      return questions.map((_, index) => ({ question: index + 1, issues: [] }));
    }
    case 'attempt':
      return (write.attempt ?? attemptFrom)(user);
    case 'bound':
      return (write.bound ?? boundQuizFrom)(referencesIn(user), passagesIn(user));
    case 'conceptual':
      return (write.conceptual ?? conceptFrom)(passagesIn(user));
  }
}

/** One turn of a board: what it says and writes, and whether the lesson stops after it. */
export interface BoardTurn {
  id: string;
  say: string;
  write?: string;
  /** Approved pictures it shows, by the reference the board request gives for each. */
  show?: readonly string[];
  stop?: true;
}

/** The episode a board request is for: its data line, or the older wording of the request. */
export const episodeIn = (request: string) =>
  (/^\{"episodeId":"([^"]+)","language"/mu.exec(request) ??
    /^Episode ID: (.+)$/mu.exec(request))?.[1]?.trim();

/** The references of the pictures a board request approves for its episode. */
export const approvedPicturesIn = (request: string): string[] => {
  const list = /"approvedImages":(\[.*?\]),"sourceHeadersInOrder"/u.exec(request)?.[1];
  return list ? (JSON.parse(list) as { ref: string }[]).map(({ ref }) => ref) : [];
};

/** A small valid board in the Writer's wire format: a step a turn. */
export function boardReply(episodeId: string, turns: readonly BoardTurn[]) {
  const place = { relation: 'next', target: null };
  return {
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: {
      episodeId,
      title: `لوح ${episodeId}`,
      lang: 'ar-SA',
      steps: turns.map(({ id, say, write, show = [] }) => ({
        id,
        title: 'خطوة',
        sentences: [
          {
            id: `${id}-said`,
            parts: [
              {
                text: say,
                ops: [
                  {
                    op: 'write',
                    id: `${episodeId}-${id}-ink`,
                    text: write ?? say,
                    color: null,
                    underline: null,
                    place,
                    role: 'body',
                  },
                  ...show.map((src, index) => ({
                    op: 'image',
                    id: `${episodeId}-${id}-picture-${index + 1}`,
                    src,
                    alt: null,
                    crop: null,
                    place,
                  })),
                ],
              },
            ],
          },
        ],
      })),
    },
    checks: turns.filter(({ stop }) => stop).map(({ id }) => ({ afterStepId: id, think: true })),
    scientificIssueReports: null,
  };
}

/** An episode that teaches: no task, no stop. */
export const teachingBoard = (episodeId: string, show: readonly string[] = []) =>
  boardReply(episodeId, [{ id: 'teach', say: 'نشرح الفكرة خطوة خطوة.', show }]);

/**
 * An episode that sets a task: the whole task with its pictures, the learner's own turn, and
 * then its solution.
 */
export const taskBoard = (
  episodeId: string,
  task: string,
  solution = 'نرجع لقاعدة الدرس ونطبقها على المعطيات.',
  show: readonly string[] = [],
) =>
  boardReply(episodeId, [
    { id: 'ask', say: 'هذا سؤال الكتاب، حاولوا فيه أول.', write: task, show, stop: true },
    { id: 'solve', say: 'والحين نشوف الحل مع بعض.', write: solution },
  ]);

type Outlines = Parameters<NonNullable<GenerateClassroomInput['embeddedCheckUnitsOf']>>[1];

/**
 * The board of an episode of the plan `v3PlanFor` makes: the printed check it hosts, or the
 * check it cites, set whole before the learner's turn. Any other episode teaches. `show` are
 * the pictures its request approves.
 */
export function lessonBoard(
  episodeId: string,
  execution: GenerateClassroomInput,
  show: readonly string[] = [],
  solution?: string,
) {
  const input = execution.mathPlannerV3!;
  const outlines = v3PlanFor(input).outlines as unknown as Outlines;
  const outline = outlines.find(({ id }) => id === episodeId);
  if (!outline) return teachingBoard(episodeId, show);
  const [embedded] = execution.embeddedCheckUnitsOf?.(outline, outlines) ?? [];
  const attempted = input.unitMap.find(
    ({ id, participation }) =>
      participation === 'required_attempt' && outline.sourceContentUnitIds?.includes(id),
  );
  const task =
    embedded?.text ?? execution.sourceUnits?.find(({ id }) => id === attempted?.id)?.text;
  if (task) return taskBoard(episodeId, task, solution, show);
  // A mock explanation must still teach its cited topic. Omit exercises and checks.
  if (episodeId.startsWith('group-') || !episodeId.startsWith('u-'))
    return teachingBoard(episodeId, show);
  const topics = execution.sourceUnits
    ?.filter((unit) => outline.sourceContentUnitIds?.includes(unit.id))
    .map((unit) =>
      unit.text
        .split('تحقق من فهمك')[0]!
        .split('\n')
        .filter((line) => !/\d/u.test(line))
        .slice(0, 2)
        .join(' ')
        .trim(),
    )
    .filter(Boolean)
    .join(' ');
  const topic = topics
    ?.match(/[\u0621-\u064A]{2,}/gu)
    ?.slice(0, 7)
    .join(' ');
  return topic
    ? boardReply(episodeId, [{ id: 'teach', say: 'نشرح الفكرة خطوة خطوة.', write: topic, show }])
    : teachingBoard(episodeId, show);
}

export interface LessonWriters extends QuizWriters {
  plan?: (input: MathPlannerV3Input) => unknown;
  board?: (
    episodeId: string,
    execution: GenerateClassroomInput,
    show: readonly string[],
  ) => unknown;
  /** The verdict of the independent solution of a conceptual quiz. */
  solver?: unknown;
}

/**
 * The reply of every model a whole V3 lesson asks, by the stage of the call: the plan, each
 * quiz and practice attempt with its two checks, each board, and what is said over a quiz.
 * `execution` is what the runner handed to `generateClassroom`. The board Writer is only asked
 * on an OpenAI route, so `resolveModel` has to answer with one.
 */
export function lessonReply(
  stage: string,
  system: string,
  user: string,
  execution: GenerateClassroomInput,
  write: LessonWriters = {},
): unknown {
  if (stage === 'scene-outlines-stream')
    return user.includes('# Mathematics lesson request')
      ? (write.plan ?? v3PlanFor)(execution.mathPlannerV3!)
      : { ops: [] }; // The plan review: it has nothing to change.
  if (stage === 'scene-content:quiz')
    return write.solver !== undefined && quizRequestKind(system, user) === 'solver'
      ? write.solver
      : lessonQuizReply(system, user, write);
  if (stage !== 'scene-actions') return {};
  const request = `${system}\n${user}`;
  const episodeId = episodeIn(request);
  return episodeId
    ? (write.board ?? lessonBoard)(episodeId, execution, approvedPicturesIn(request))
    : [{ type: 'text', content: 'خلونا نشوف وش فهمنا من الدرس، وجاوبوا بأنفسكم.' }];
}
