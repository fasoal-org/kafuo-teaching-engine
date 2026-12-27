/**
 * The mathematics Planner V3 pair (`whiteboard-math-lesson-planner-v3`).
 *
 * The wording of both messages is owned outside this package's code and is packaged byte
 * for byte. This module only binds data to it: a caller that has already decided the lesson
 * is eligible passes one typed {@link MathPlannerV3Input}, and the pair is rendered from it
 * with the ordinary loader. Nothing here selects the pair, reads a requirement text or adds
 * an instruction.
 *
 * Every required binding is checked before the pair is rendered. A missing or impossible
 * one is a {@link MathPlannerInputError} that names the binding and never its value, so no
 * partly filled request is ever sent and no lesson text reaches a log.
 *
 * {@link readMathPlannerAnswer} reads the answer the same strict way: against the output
 * contract the System message states, before anything is filled in or repaired.
 */
import type { OutlineDiagnostic } from './outline-diagnostics.js';
import type { PdfImage, SceneOutline } from './outline-types.js';
import { loadPrompt, renderPrompt } from './prompts/loader.js';
import { PROMPT_IDS } from './prompts/index.js';
import { sacredTextVars, type SacredTextPromptContext } from './sacred-text-policy.js';

/** The Planner version an attempt is pinned to when it plans with this pair. */
export const MATH_PLANNER_V3 = PROMPT_IDS.WHITEBOARD_MATH_LESSON_PLANNER_V3;

/** The seven core guidance blocks of the System message, in their printed order. */
export const MATH_PLANNER_CORE_FLAGS = [
  'useDefinitions',
  'useProperties',
  'useTheorems',
  'useGeometry',
  'useProof',
  'useFormulas',
  'useApplications',
] as const;

/** The ten topic rules of the System message, in their printed order. */
export const MATH_PLANNER_TOPIC_FLAGS = [
  'useInequalities',
  'useExteriorAngles',
  'useStraightLines',
  'useConjectures',
  'useCounterexamples',
  'usePredictions',
  'useDataEstimates',
  'useNumberPatterns',
  'useNamedSets',
  'useClockTimes',
] as const;

/** All seventeen guidance tags, core first. */
export const MATH_PLANNER_GUIDANCE_FLAGS = [
  ...MATH_PLANNER_CORE_FLAGS,
  ...MATH_PLANNER_TOPIC_FLAGS,
] as const;

export type MathPlannerGuidanceFlag = (typeof MATH_PLANNER_GUIDANCE_FLAGS)[number];
export type MathPlannerGuidance = Record<MathPlannerGuidanceFlag, boolean>;

export interface MathPlannerLessonIdentity {
  title: string;
  /** The subject code the lesson is routed by. */
  subject: string;
  /** The instruction language (BCP-47). */
  language: string;
  unitTitle?: string;
  curriculum?: string;
}

/** Where a passage starts and ends, by its own first and last printed words. */
export interface MathPlannerRange {
  startsWith: string;
  endsWith: string;
}

export interface MathPlannerObjective {
  ref: string;
  /** 1 for the first objective of the lesson. */
  order: number;
  statement: string;
  /** The book parts this objective owns, in book order. */
  parts: number[];
  teachingPosition: number;
  assessmentPosition: number;
  /** The teaching roles an episode of this objective may take. */
  teachingRoles: string[];
  /**
   * Only a gate the request itself authors. Not supplied today: no structured source states
   * one. System 229 asks for a gate only where one is authored, so while no objective has one
   * a gate of the plan is left out and recorded: a quiz that is dropped for want of a verified
   * key would hold its episode for ever, and no person could let it go.
   */
  submissionGate?: string;
}

/** What the learner is asked to do with a passage. */
export type MathPlannerParticipation =
  /** Taught or read, with no turn the plan must hold. */
  | 'none'
  /** A printed check: one native attempt inside its episode, then its solution. */
  | 'required_attempt'
  /** An assigned exercise: the engine places the attempt before the group's solution. */
  | 'engine_attempt'
  /** A supporting question printed at its own place. */
  | 'supporting_task';

/** A book check printed inside the passage of another unit (an example, usually). */
export interface MathPlannerEmbeddedCheck {
  taskId: string;
  range: MathPlannerRange;
  /** The check's own item labels, when it prints any. */
  items: string[];
  participation: 'required_attempt';
}

export interface MathPlannerUnit {
  id: string;
  order: number;
  title?: string;
  /** The book part it belongs to. Absent for lesson-wide material. */
  part?: number;
  /** The objective that owns the part. */
  objectiveRef?: string;
  element?: string;
  subtype?: string;
  required: boolean;
  /** A task-free side note the plan may leave out when it is irrelevant. */
  optionalNote?: true;
  assignedRole: string;
  participation: MathPlannerParticipation;
  /** The exercise group (1-based) that solves it. */
  group?: number;
  range?: MathPlannerRange;
  /** The labelled items of a printed check. */
  items?: string[];
  embeddedChecks?: MathPlannerEmbeddedCheck[];
  /** Teaching the book prints after a check's own task, inside the same unit. */
  teachingAfterTask?: MathPlannerRange;
  /** A unit that prints only the heading of the unit it names. */
  headingOf?: string;
  /** Heading units whose task this unit prints. */
  headings?: string[];
  /** The unit whose unfinished task or proof this one continues. */
  continues?: string;
  /** Printed references to earlier examples. They introduce no new worked example. */
  marginReferences?: string[];
  /** Approved figures of this unit. Only an attached one can be selected. */
  figureIds: string[];
  /** Set by the builder: approved figures of this unit that are not attached. */
  figuresNotAttached?: number;
}

export interface MathPlannerExerciseItem {
  /** The continuous label the group prints for it. */
  label: string;
  unitId: string;
  /** The printed question number, or null for a unit that is one question. */
  question: number | null;
  bookReference?: string;
  /** The steps the book leaves hidden in this exact item. Never the working itself. */
  hiddenSteps?: string[];
  /** The lettered parts the book prints under this question, when it has any. */
  subparts?: string[];
}

export interface MathPlannerExerciseGroup {
  order: number;
  title: string;
  items: MathPlannerExerciseItem[];
  /** Exactly what the group's solution may cite. */
  citedUnitIds: string[];
  pairedInstructionUnitIds: string[];
  continuationUnitIds: string[];
}

export type MathPlannerTail = readonly ('summary' | 'groups')[];

/** What the teacher guide holds about one item, without any answer. */
export interface MathPlannerGuideRecord {
  unitId: string;
  label: string;
  question: number | null;
  subpart: string | null;
  /** The guide's own status word, never inferred. */
  status: string;
  /** Whether the engine could match the record to one item of this lesson. */
  matched: boolean;
}

/** The approved assessment tiers. Tier 2 is not implemented and is always refused. */
export type MathPlannerAssessmentPriority = 1 | 3 | 4 | 5;

export interface MathPlannerAssessmentRecord {
  /** Opaque. The Planner returns it in square brackets and can change nothing with it. */
  ref: string;
  priority: MathPlannerAssessmentPriority;
  use: 'application' | 'printed_fact' | 'recall' | 'conceptual_fallback';
  part?: number;
  unitId: string;
  /** Every unit of the authorized scope, when it is more than `unitId` alone. */
  unitIds?: string[];
  /** The exact task or fact, named without its answer. */
  task: string;
  skill: string;
  /** A record the objective's assessment must include. */
  required?: true;
}

export interface MathPlannerAssessmentPool {
  objectiveRef: string;
  assessmentPosition: number;
  records: MathPlannerAssessmentRecord[];
}

/** Everything the pair needs besides the language policy, the Skill policy and the figures. */
export interface MathPlannerV3Input {
  lessonIdentity: MathPlannerLessonIdentity;
  learnerLevel?: string | null;
  objectiveMap: MathPlannerObjective[];
  unitMap: MathPlannerUnit[];
  /** Consecutive applications allowed to share an episode, in book order. */
  applicationGroups: string[][];
  exerciseGroups: MathPlannerExerciseGroup[];
  tailOrder: MathPlannerTail;
  /** Present, even empty, only when a guide exists for the lesson. */
  teacherGuideRecords?: MathPlannerGuideRecord[];
  assessmentRecords: MathPlannerAssessmentPool[];
  guidance: MathPlannerGuidance;
  /** The approved text with its CONTENT_UNIT markers. */
  sourceText: string;
  /** Units whose whole passage must be in the text that is sent. */
  requiredPassageIds: string[];
  /**
   * Checked, never shown apart: each unit's own text by its id, so a passage that lost a line
   * between its two markers is not taken for a whole one.
   */
  passageTexts?: Record<string, string>;
  /**
   * Checked, never shown to the model: the teaching roles the assigned work itself needs at
   * each flow position. Derived from the tasks and the closing order, not from the policy, so
   * a policy that lost a role cannot confirm itself.
   */
  requiredRoles: Array<{ position: number; roles: string[] }>;
  /** Checked, never shown apart: the figures an assigned task or a record cannot do without. */
  requiredFigureIds: string[];
  /**
   * Checked, never shown: assigned tasks that need a figure nobody can prove is theirs, with
   * or without a figure id. Any one of them stops the request.
   */
  unprovenFigureTasks?: Array<{ unitId: string; taskId?: string; reason: string }>;
}

/** What the outline generator supplies from its own trusted context. */
export interface MathPlannerPromptServices {
  /** From the retained instruction profile, never from supplied lesson text. */
  arabicProofreading?: boolean;
  authoritativeLanguageDirective: string | undefined;
  skillPolicyText: string;
  sacredText: SacredTextPromptContext | undefined;
  /** The figures the call really attaches, after its byte budget. */
  attachedFigures: readonly PdfImage[];
  /** The longest source text a planning request carries. */
  maxSourceChars: number;
  /** Tests only. */
  promptsDir?: string;
}

export const MATH_PLANNER_INPUT_INVALID = 'MATH_PLANNER_INPUT_INVALID';

/** A required binding that is missing or cannot be right. Asking the model again never helps. */
export class MathPlannerInputError extends Error {
  readonly code = MATH_PLANNER_INPUT_INVALID;
  readonly retryable = false;
  constructor(
    readonly binding: string,
    readonly reason: string,
  ) {
    super(`${MATH_PLANNER_INPUT_INVALID}: ${binding}: ${reason}`);
    this.name = 'MathPlannerInputError';
  }
}

/** Refuse the input unless `ok`. `reason` names ids and counts only. */
export function requireMathPlannerInput(ok: unknown, binding: string, reason: string): asserts ok {
  if (!ok) throw new MathPlannerInputError(binding, reason);
}

const need: typeof requireMathPlannerInput = requireMathPlannerInput;
const text = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
const texts = (value: unknown): value is string[] => Array.isArray(value) && value.every(text);
const count = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** A reference the Planner can copy into square brackets without ambiguity. */
export const MATH_PLANNER_REF = /^[A-Za-z0-9_-]{1,40}$/;

function checkObjectives(input: MathPlannerV3Input): void {
  const objectives: MathPlannerObjective[] = input.objectiveMap;
  need(Array.isArray(objectives) && objectives.length > 0, 'objectiveMap', 'no objective');
  need(
    new Set(objectives.map((objective) => objective.ref)).size === objectives.length,
    'objectiveMap',
    'an objective reference is repeated',
  );
  objectives.forEach((objective, index) => {
    const at = `objective ${index + 1}`;
    need(text(objective.ref) && text(objective.statement), 'objectiveMap', `${at} is incomplete`);
    need(objective.order === index + 1, 'objectiveMap', `${at} is out of order`);
    need(
      objective.teachingPosition === 2 * index + 1 &&
        objective.assessmentPosition === 2 * index + 2,
      'objectiveMap',
      `${at} does not own its two flow positions`,
    );
    need(
      Array.isArray(objective.parts) && objective.parts.length > 0 && objective.parts.every(count),
      'objectiveMap',
      `${at} owns no book part`,
    );
    need(
      objective.submissionGate === undefined || text(objective.submissionGate),
      'objectiveMap',
      `${at} states an empty submission gate`,
    );
    need(
      texts(objective.teachingRoles) && objective.teachingRoles.length > 0,
      'objectiveMap',
      `${at} permits no teaching role`,
    );
  });
}

function checkUnits(input: MathPlannerV3Input): void {
  const units = input.unitMap;
  need(Array.isArray(units) && units.length > 0, 'unitMap', 'no Content Unit');
  const ids = new Set(units.map((unit) => unit.id));
  need(
    units.every((unit) => text(unit.id)) && ids.size === units.length,
    'unitMap',
    'a unit id is missing or repeated',
  );
  const refs = new Set(input.objectiveMap.map((objective) => objective.ref));
  for (const unit of units) {
    need(
      text(unit.assignedRole) && text(unit.participation),
      'unitMap',
      `unit ${unit.id} has no assignment`,
    );
    need(Array.isArray(unit.figureIds), 'unitMap', `unit ${unit.id} has no figure list`);
    need(
      unit.objectiveRef === undefined || refs.has(unit.objectiveRef),
      'unitMap',
      `unit ${unit.id} names an unknown objective`,
    );
  }
}

function checkGroups(input: MathPlannerV3Input): void {
  const groups = input.exerciseGroups;
  need(Array.isArray(groups), 'exerciseGroups', 'the assignment is not an explicit list');
  const ids = new Set(input.unitMap.map((unit) => unit.id));
  groups.forEach((group, index) => {
    const at = `group ${index + 1}`;
    need(group.order === index + 1 && text(group.title), 'exerciseGroups', `${at} is incomplete`);
    need(Array.isArray(group.items) && group.items.length > 0, 'exerciseGroups', `${at} is empty`);
    need(
      group.items.every((item) => text(item.label) && ids.has(item.unitId)),
      'exerciseGroups',
      `${at} names an item outside the unit map`,
    );
    need(
      texts(group.citedUnitIds) &&
        group.items.every((item) => group.citedUnitIds.includes(item.unitId)),
      'exerciseGroups',
      `${at} does not cite its own units`,
    );
  });
  const tail = input.tailOrder;
  need(
    Array.isArray(tail) &&
      (groups.length === 0
        ? tail.length === 1 && tail[0] === 'summary'
        : tail.length === 2 &&
          new Set(tail).size === 2 &&
          tail.every((entry) => entry === 'summary' || entry === 'groups')),
    'tailOrder',
    'the closing order does not match the exercise groups',
  );
}

function checkAssessments(input: MathPlannerV3Input): void {
  const pools = input.assessmentRecords;
  need(
    Array.isArray(pools) && pools.length === input.objectiveMap.length,
    'assessmentRecords',
    'every objective needs its own pool',
  );
  const refs = new Set<string>();
  const units = new Set(input.unitMap.map((unit) => unit.id));
  pools.forEach((pool, index) => {
    const objective = input.objectiveMap[index]!;
    const at = `objective ${index + 1}`;
    need(
      pool.objectiveRef === objective.ref &&
        pool.assessmentPosition === objective.assessmentPosition,
      'assessmentRecords',
      `the pool of ${at} belongs to another objective`,
    );
    need(
      Array.isArray(pool.records) && pool.records.length > 0,
      'assessmentRecords',
      `${at} has no authorized assessment evidence`,
    );
    for (const record of pool.records) {
      need(
        MATH_PLANNER_REF.test(record.ref ?? '') && !refs.has(record.ref),
        'assessmentRecords',
        `${at} has an unusable or repeated reference`,
      );
      refs.add(record.ref);
      need(
        ([1, 3, 4, 5] as number[]).includes(record.priority),
        'assessmentRecords',
        `${at} offers a priority that is not enabled`,
      );
      need(
        text(record.unitId) && text(record.task) && text(record.skill),
        'assessmentRecords',
        `${at} has an incomplete record`,
      );
      need(
        record.unitIds === undefined ||
          (texts(record.unitIds) &&
            record.unitIds.includes(record.unitId) &&
            record.unitIds.every((id) => units.has(id))),
        'assessmentRecords',
        `${at} has a record whose units are not its own or not in the unit map`,
      );
    }
    const fallbacks = pool.records.filter((record) => record.priority === 5).length;
    need(
      fallbacks === 0 || pool.records.length === 1,
      'assessmentRecords',
      `the conceptual fallback of ${at} is offered beside other evidence`,
    );
  });
}

/** Every line of a unit's own text, in its order, whatever the source prints between them. */
function printsAll(body: string, passage: string): boolean {
  const flat = (value: string) => value.replace(/\s+/gu, ' ').trim();
  const printed = flat(body);
  let at = 0;
  return passage.split('\n').every((line) => {
    const wanted = flat(line);
    const found = printed.indexOf(wanted, at);
    at = found + wanted.length;
    return found >= 0;
  });
}

/**
 * The units whose whole passage is in the first `limit` characters: the opening marker, the
 * text and its own closing marker. A marker or a title alone is not a passage, and one that
 * lost its end does not borrow the next unit's. `passages` is the text a unit has to print.
 */
export function visiblePassageIds(
  sourceText: string,
  limit: number,
  passages: Readonly<Record<string, string>> = {},
): Set<string> {
  const visible = new Set<string>();
  const cut = new Set<string>();
  const source = sourceText.slice(0, limit);
  for (const match of sourceText.matchAll(/\[\[CONTENT_UNIT id=([^\s\]]+)[^\]]*\]\]/g)) {
    const id = match[1]!;
    const start = match.index + match[0].length;
    const end = source.indexOf('[[/CONTENT_UNIT]]', start);
    const next = source.indexOf('[[CONTENT_UNIT ', start);
    const body = end < start || (next >= 0 && next < end) ? '' : source.slice(start, end);
    const whole =
      /[\p{L}\p{N}]/u.test(body.replace(/^\s*TITLE:[^\n]*/u, '')) &&
      printsAll(body, passages[id] ?? '');
    (whole ? visible : cut).add(id);
  }
  for (const id of cut) visible.delete(id);
  return visible;
}

function checkSource(input: MathPlannerV3Input, limit: number): void {
  need(text(input.sourceText), 'pdfContent', 'no approved text');
  need(
    Array.isArray(input.requiredPassageIds),
    'pdfContent',
    'the required passages are not listed',
  );
  const visible = visiblePassageIds(input.sourceText, limit, input.passageTexts);
  const missing = input.requiredPassageIds.filter((id) => !visible.has(id));
  need(
    missing.length === 0,
    'pdfContent',
    `required passage(s) not fully sent: ${missing.join(', ')}`,
  );
}

/**
 * What the assigned work needs of the run, judged apart from what the run offers. The roles
 * come from the tasks and the closing order, so a position policy that lost one is refused
 * even when the objective map lost it too. Quiz positions hold no teaching role.
 */
export function requireMathPlannerWork(
  input: MathPlannerV3Input,
  /** The roles each flow position hosts, by position. A position that states none hosts none. */
  hosted: ReadonlyArray<readonly string[] | undefined>,
  attachedFigures: readonly PdfImage[],
): void {
  const required = input.requiredRoles;
  need(
    Array.isArray(required) &&
      required.every((entry) => count(entry?.position) && texts(entry.roles) && entry.roles.length),
    'requiredRoles',
    'the roles the assigned work needs are not listed',
  );
  const listed = new Set(required.map((entry) => entry.position));
  need(listed.size === required.length, 'requiredRoles', 'a flow position is listed twice');
  hosted.forEach((_, position) => {
    const teaches = position === 0 || position % 2 === 1;
    need(
      listed.has(position) === teaches,
      'requiredRoles',
      `flow position ${position} ${teaches ? 'has no required role' : 'is an assessment and teaches nothing'}`,
    );
  });
  for (const { position, roles } of required) {
    need(position < hosted.length, 'requiredRoles', `there is no flow position ${position}`);
    need(
      roles.every((role) => hosted[position]?.includes(role)),
      'requiredRoles',
      `flow position ${position} does not permit a role the assigned work needs`,
    );
  }
  need(
    texts(input.requiredFigureIds),
    'requiredFigureIds',
    'the figures the assigned work needs are not listed',
  );
  const attached = new Set(attachedFigures.map((image) => image.id));
  const missing = input.requiredFigureIds.filter((id) => !attached.has(id));
  need(
    missing.length === 0,
    'requiredFigureIds',
    `required figure(s) not attached: ${missing.join(', ')}`,
  );
  const unproven = (input.unprovenFigureTasks ?? []).map(
    // Only a code is repeated: this message reaches a log.
    ({ unitId, taskId, reason }) =>
      `${taskId ?? unitId}${/^[\w-]{1,60}$/.test(reason) ? ` (${reason})` : ''}`,
  );
  need(
    unproven.length === 0,
    'unprovenFigureTasks',
    `task(s) whose figure is not proved: ${unproven.join(', ')}`,
  );
}

/** The names a template asks for, in conditions and in placeholders. */
function templateNames(template: string): string[] {
  return [...template.matchAll(/\{\{(?:#if )?(\w+)\}\}/g)].map((match) => match[1]!);
}

function figureRecord(image: PdfImage): Record<string, unknown> {
  return {
    id: image.id,
    page: image.pageNumber,
    ...(image.sourceContentUnitIds?.length ? { contentUnitIds: image.sourceContentUnitIds } : {}),
    ...(image.figureLabel ? { label: image.figureLabel } : {}),
    ...(image.caption ? { caption: image.caption } : {}),
    ...(image.description ? { automatedDescription: image.description } : {}),
    ...(image.width && image.height ? { width: image.width, height: image.height } : {}),
  };
}

/** Render the pair. The same input always gives the same two messages. */
export function buildMathPlannerPrompt(
  input: MathPlannerV3Input,
  services: MathPlannerPromptServices,
): { system: string; user: string } {
  const identity = input.lessonIdentity;
  need(
    text(identity?.title) && text(identity.subject) && text(identity.language),
    'lessonIdentity',
    'the title, subject or language is missing',
  );
  checkObjectives(input);
  checkUnits(input);
  checkGroups(input);
  checkAssessments(input);
  checkSource(input, services.maxSourceChars);
  need(
    input.teacherGuideRecords === undefined || Array.isArray(input.teacherGuideRecords),
    'teacherGuideRecords',
    'the guide index is not a list',
  );
  need(
    MATH_PLANNER_GUIDANCE_FLAGS.every((flag) => typeof input.guidance?.[flag] === 'boolean'),
    'guidance',
    'a guidance flag is not decided',
  );
  need(
    MATH_PLANNER_CORE_FLAGS.some((flag) => input.guidance[flag]),
    'guidance',
    'no core guidance is selected',
  );
  need(
    text(services.authoritativeLanguageDirective),
    'authoritativeLanguageDirective',
    'the server language directive is missing',
  );
  need(text(services.skillPolicyText), 'skillPolicyText', 'the Skill policy is missing');

  const attached = new Set(services.attachedFigures.map((image) => image.id));
  // A unit's figure that is not attached stays named as missing, never as selectable.
  const unitMap = input.unitMap.map((unit) => {
    const figureIds = unit.figureIds.filter((id) => attached.has(id));
    const notAttached = unit.figureIds.length - figureIds.length + (unit.figuresNotAttached ?? 0);
    const { figuresNotAttached: _given, ...rest } = unit;
    return { ...rest, figureIds, ...(notAttached > 0 ? { figuresNotAttached: notAttached } : {}) };
  });

  const sacred = sacredTextVars(services.sacredText, null);
  const guidance = Object.fromEntries(
    MATH_PLANNER_GUIDANCE_FLAGS.map((flag) => [flag, input.guidance[flag]]),
  );
  const arabicProofreading =
    services.arabicProofreading === true && /^ar(?:[-_]|$)/i.test(identity.language);
  const variables: Record<string, unknown> = {
    arabicProofreading,
    originalPlannerLanguage: !arabicProofreading,
    authoritativeLanguageDirective: services.authoritativeLanguageDirective.trim(),
    skillPolicyText: services.skillPolicyText,
    hasSacredTextPolicy: sacred.hasSacredTextPolicy === true,
    hasSacredTextShortLine: sacred.hasSacredTextShortLine === true,
    sacredQuotesText: sacred.sacredQuotesText ?? '',
    ...guidance,
    hasTopicRules: MATH_PLANNER_TOPIC_FLAGS.some((flag) => input.guidance[flag]),
    lessonIdentity: identity,
    learnerLevel: input.learnerLevel?.trim() ?? '',
    objectiveMap: input.objectiveMap,
    unitMap,
    applicationGroups: input.applicationGroups ?? [],
    exerciseGroups: input.exerciseGroups,
    tailOrder: input.tailOrder,
    hasTeacherGuide: input.teacherGuideRecords !== undefined,
    teacherGuideRecords: input.teacherGuideRecords ?? [],
    assessmentRecords: input.assessmentRecords,
    pdfContent: input.sourceText.slice(0, services.maxSourceChars),
    availableImages: {
      attached: services.attachedFigures.map(figureRecord),
      notAttached: unitMap.flatMap((unit) =>
        unit.figuresNotAttached ? [{ contentUnitId: unit.id, count: unit.figuresNotAttached }] : [],
      ),
    },
  };

  const prompt = loadPrompt(MATH_PLANNER_V3, services.promptsDir);
  need(prompt && text(prompt.systemPrompt), 'system.md', 'the packaged System message is missing');
  // The loader reads a missing user.md as an empty body. This pair needs both.
  need(text(prompt.userPromptTemplate), 'user.md', 'the packaged User message is missing');
  // Checked on the templates, before any data is placed: braces inside the book's own text
  // are data and are never read as an unresolved name.
  for (const name of [
    ...templateNames(prompt.systemPrompt),
    ...templateNames(prompt.userPromptTemplate),
  ]) {
    need(variables[name] !== undefined, name, 'the template asks for a binding nobody supplies');
  }
  const pair = renderPrompt(prompt, variables);
  // The passages were checked in the source. They count only as the message prints them.
  need(
    pair.user.includes(variables.pdfContent as string),
    'pdfContent',
    'the User message does not carry the checked text as it is',
  );
  return pair;
}

/** A reference as the server mints it: the objective's ordinal and ten hexadecimal digits. */
const MINTED_REFERENCE = 'q\\d+-[0-9a-f]{10}';
/**
 * Formatting that a page draws as a space or as nothing, though it is spelled with letters,
 * digits or a backslash. Each reads as one space, so it separates and never joins. Only the
 * command itself is one: what a group holds is read like any other text, so nothing hides in
 * it. A raw JSON answer doubles the backslash.
 */
const FORMATTING = [
  // `\,` `\;` `\ ` `\(` `\]` `\{` and the like, and a line break. A quote ends a JSON string.
  String.raw`\\{1,2}[^\p{L}\p{N}"\\]`,
  String.raw`\\\\(?![\p{L}\p{N}"\\])`,
  // A length can only be a short number with its unit, and a color only a plain name.
  String.raw`\\{1,2}[hv]space\*?\s*\{\s*-?\d{0,4}\.?\d{0,4}\s*[a-z]{2}\s*\}`,
  String.raw`\\{1,2}(?:m?kern|[mh]skip)\s*-?\d{0,4}\.?\d{0,4}\s*(?:mu|pt|em|ex|cm|mm|in|pc|bp|sp)`,
  String.raw`\\{1,2}(?:text)?color\s*\{[a-z]{1,9}\}`,
  // Commands that space, then those that only set how their group looks. With more letters
  // behind it, it is another word.
  String.raw`\\{1,2}(?:q?quad|(?:neg)?(?:thin|med|thick)space|en(?:space|skip)|(?:nobreak)?space)(?![a-z])`,
  String.raw`\\{1,2}(?:text(?:rm|bf|it|sf|tt|up|md|sc|sl|normal)?|math(?:rm|bf|it|sf|tt|bb|cal|frak|scr|normal))(?![a-z])`,
  String.raw`\\{1,2}(?:[mhf]box|boxed|operatorname|emph|underline|overline|boldsymbol|bm)(?![a-z])`,
  String.raw`\\{1,2}(?:rm|bf|it|sf|tt|(?:display|text|script|scriptscript)style)(?![a-z])`,
  // The same in HTML. A tag with attributes is not one: they could hide a reference.
  String.raw`<\/?[a-z]{1,9}\s*\/?>`,
  '&(?:nbsp|zwnj|zwj|lrm|rlm|shy|thinsp|ensp|emsp);',
].join('|');
/** One character as written: a JSON escape of a raw answer is one too. */
const WRITTEN = new RegExp(String.raw`\\u([0-9a-f]{4})|(${FORMATTING})|\\[nrt]|[\s\S]`, 'giu');
/** What nobody sees, and the stroke that only lengthens an Arabic word. */
const UNSEEN = /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}\u0640]/u;
/** What may stand between the characters of an issued reference. A quote ends a JSON string. */
const BETWEEN = '[^\\p{L}\\p{N}"\\\\]*';
const spread = (part: string) => (part.match(/[\p{L}\p{N}]/gu) ?? []).join(BETWEEN);

/**
 * The issued references with any separators or none, a minted one by its ten digits alone too,
 * and then the general form. Null when there is nothing to look for.
 */
function referencePattern(issued: readonly string[], general = true): RegExp | null {
  const refs = [...new Set(issued.map((ref) => ref.toLowerCase()))].sort(
    (a, b) => b.length - a.length,
  );
  const digits = refs.flatMap((ref) => /^q\d+-([0-9a-f]{10})$/.exec(ref)?.[1] ?? []);
  const patterns = [
    ...refs.filter((ref) => !/^q\d+-[0-9a-f]{10}$/.test(ref)).map(spread),
    // One prefix for all of them: a whole prompt is read with every reference of the lesson.
    digits.length > 0 ? `(?:q${BETWEEN}\\d+${BETWEEN})?(?:${digits.map(spread).join('|')})` : '',
    general ? MINTED_REFERENCE : '',
  ].filter((pattern) => pattern !== '');
  return patterns.length > 0 ? new RegExp(patterns.join('|'), 'gu') : null;
}

/**
 * Where a text names a private reference, however it is written: attached to a letter, a digit
 * or an Arabic word, in another case, with Arabic digits, or split by what nobody sees. An
 * issued one is known, so it is also read loosely, through any separator or formatting ({@link referencePattern}). Of the general
 * form that would catch arithmetic («q1 - 1234567890»). The one reading for finding and
 * removing.
 */
function referenceSpans(value: string, pattern: RegExp | null): Array<[number, number]> {
  if (!pattern) return [];
  // Read attributes too. On the second pass blank just the markup, retaining UTF-16
  // offsets so both readings refer to the original string, including JSON escapes.
  const raw = scanReferences(value, pattern);
  if (!value.includes('<')) return raw;
  const visible = value.replace(/<\/?[a-z][\w:-]*\s+[^<>]*>/giu, (tag) => ' '.repeat(tag.length));
  if (visible === value) return raw;
  const merged: Array<[number, number]> = [];
  for (const span of [...raw, ...scanReferences(visible, pattern)].sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && span[0] < last[1]) last[1] = Math.max(last[1], span[1]);
    else merged.push(span);
  }
  return merged;
}

function scanReferences(value: string, pattern: RegExp): Array<[number, number]> {
  let read = '';
  const from: number[] = [];
  const to: number[] = [];
  for (const { 0: written, 1: code, 2: formatting, index } of value.matchAll(WRITTEN)) {
    const char = code
      ? String.fromCharCode(parseInt(code, 16))
      : formatting || (written.length > 1 && written[0] === '\\')
        ? ' '
        : written;
    let plain = char;
    if (/[^\S\ufeff]/u.test(char)) plain = ' ';
    else if (UNSEEN.test(char)) plain = '';
    else if (char > '~')
      plain = char
        .normalize('NFKC')
        .replace(/[\p{Pd}\u2212]/gu, '-')
        .replace(/[\u0660-\u0669\u06f0-\u06f9]/gu, (digit) => `${digit.charCodeAt(0) & 0xf}`);
    plain = plain.toLowerCase();
    read += plain;
    for (let unit = 0; unit < plain.length; unit += 1) {
      from.push(index);
      to.push(index + written.length);
    }
  }
  return [...read.matchAll(pattern)].map(({ 0: found, index }) => [
    from[index]!,
    to[index + found.length - 1]!,
  ]);
}

/** Whether any name or string of a value holds one of the lesson's private references. */
export function holdsMathPlannerReference(value: unknown, issued: readonly string[]): boolean {
  const pattern = referencePattern(issued);
  return stringsOf(value).some((entry) => referenceSpans(entry, pattern).length > 0);
}

/**
 * Take every reference out of a text that a model, a log, a stored copy or a person will see.
 * The word left in its place keeps the pieces around it from joining into another one.
 */
export function redactMathPlannerReferences(value: string, issued: readonly string[] = []): string {
  let kept = '';
  let at = 0;
  const pattern = referencePattern(issued);
  if (!pattern) return value;
  for (const [start, end] of referenceSpans(value, pattern)) {
    kept += `${value.slice(at, start)}ref`;
    // A reference can cross cells or styling boundaries. Preserve the surrounding
    // element structure without restoring any hidden copy in an attribute.
    for (const [tag] of value.slice(start, end).matchAll(/<\/?[a-z][\w:-]*(?:\s+[^<>]*)?\/?>/giu)) {
      kept += scanReferences(tag, pattern).length ? tag.replace(/\s+[^<>]*(?=>)/u, '') : tag;
    }
    at = end;
  }
  return kept + value.slice(at);
}

/** An extra field of an episode, left out because the contract does not name it. */
export const MATH_PLANNER_FIELD_DROPPED = 'MATH_PLANNER_FIELD_DROPPED';

export interface MathPlannerAnswer {
  /** Empty for a usable answer. Positions and codes only: no id, reference or lesson text. */
  problems: string[];
  /** The outlines as answered, without the extra episode fields named in `dropped`. */
  outlines: SceneOutline[];
  dropped: OutlineDiagnostic[];
}

// The output contract, by line of `whiteboard-math-lesson-planner-v3/system.md`.
const COMMON_FIELDS = [
  'id',
  'type',
  'title',
  'description',
  'keyPoints',
  'sourceContentUnitIds',
] as const; // 217
const EPISODE_FIELDS: readonly string[] = [
  ...COMMON_FIELDS,
  'teachingRole', // 225
  'narrationBeats', // 226
  'boardNeeds', // 226
  'cameraNeeds', // 227
  'predecessorEpisodeIds', // 227
  'transition', // 229
  'prerequisiteQuizOutlineIds', // 229
  'sourceFigureIds', // 229
  'teachingSkills', // 231
];
const QUIZ_FIELDS: readonly string[] = [...COMMON_FIELDS, 'quizConfig']; // 241
const SERVER_FIELDS = ['languageDirective', 'teachingStage', 'order', 'languageNote']; // 213
const QUIZ_CONFIG_FIELDS = ['questionCount', 'difficulty', 'questionTypes']; // 243
const OPENING_REFERENCE = /^\s*\[\s*([A-Za-z0-9_-]{1,40})\s*\]/;

type Fields = Record<string, unknown>;
const fields = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const distinct = (value: unknown): value is string[] =>
  texts(value) && new Set(value).size === value.length;
const skillRef = (value: unknown): boolean =>
  fields(value) && text(value.skillId) && text(value.version);

/** Every string of a value, field names included. */
function stringsOf(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(stringsOf);
  if (fields(value)) return [...Object.keys(value), ...Object.values(value).flatMap(stringsOf)];
  return [];
}

function episodeProblems(entry: Fields, opener: boolean): string[] {
  const skills = entry.teachingSkills;
  const checks: Array<[boolean, string]> = [
    // 79, 225: one orientation opens the lesson. Which other role fits is the position's policy.
    [text(entry.teachingRole), 'invalid teachingRole'],
    [!opener || entry.teachingRole === 'orientation', 'opener_role'],
    // 226
    ...(['narrationBeats', 'boardNeeds'] as const).map((field): [boolean, string] => [
      texts(entry[field]) && entry[field].length > 0,
      `invalid ${field}`,
    ]),
    // 227
    [texts(entry.cameraNeeds), 'invalid cameraNeeds'],
    [distinct(entry.predecessorEpisodeIds), 'invalid predecessorEpisodeIds'],
    // 229
    [!('transition' in entry) || text(entry.transition), 'invalid transition'],
    ...(['prerequisiteQuizOutlineIds', 'sourceFigureIds'] as const).map(
      (field): [boolean, string] => [
        !(field in entry) || distinct(entry[field]),
        `invalid ${field}`,
      ],
    ),
    // 231
    [opener || !('teachingSkills' in entry), 'skills_outside_opener'],
    [
      !opener ||
        (fields(skills) &&
          skills.classification === 'instructional' &&
          skillRef(skills.primary) &&
          (!('supporting' in skills) ||
            (Array.isArray(skills.supporting) && skills.supporting.every(skillRef)))),
      'invalid teachingSkills',
    ],
  ];
  return checks.flatMap(([ok, code]) => (ok ? [] : [code]));
}

function quizProblems(entry: Fields): string[] {
  const points = entry.keyPoints;
  const config = entry.quizConfig;
  const known = fields(config);
  const types = known ? config.questionTypes : undefined;
  const checks: Array<[boolean, string]> = [
    [Object.keys(entry).every((key) => QUIZ_FIELDS.includes(key)), 'unexpected_field'], // 241
    // 241: a reference opens the point. Which one it is, whether it is repeated and what a
    // point with no wording means is the server's judgement: it holds the pools.
    [
      !texts(points) || points.every((point) => OPENING_REFERENCE.test(point)),
      'reference_not_opening',
    ],
    [
      known &&
        Object.keys(config).length === QUIZ_CONFIG_FIELDS.length &&
        QUIZ_CONFIG_FIELDS.every((key) => key in config),
      'invalid quizConfig',
    ], // 243
    [
      !known ||
        (count(config.questionCount) &&
          config.questionCount > 0 &&
          Array.isArray(points) &&
          config.questionCount === points.length),
      'question_count',
    ], // 245
    [!known || ['easy', 'medium', 'hard'].includes(config.difficulty as string), 'difficulty'], // 246
    [
      !known || (Array.isArray(types) && types.length === 1 && types[0] === 'single'),
      'question_types',
    ], // 247
  ];
  return checks.flatMap(([ok, code]) => (ok ? [] : [code]));
}

/**
 * Judge a parsed answer against the output contract, as the model wrote it: before an id is
 * synthesized, a title defaulted or a field filled. Nothing is repaired. An extra field of an
 * episode changes nothing and is left out and recorded; everything else is a problem.
 */
export function readMathPlannerAnswer(
  answer: unknown,
  input: MathPlannerV3Input,
): MathPlannerAnswer {
  const refused = (code: string): MathPlannerAnswer => ({
    problems: [`answer: ${code}`],
    outlines: [],
    dropped: [],
  });
  if (!fields(answer)) return refused('not_an_object'); // 213
  if (!Array.isArray(answer.outlines)) return refused('no_outline_array'); // 213
  const problems: string[] = [];
  const outlines: SceneOutline[] = [];
  const dropped: OutlineDiagnostic[] = [];
  const references = input.assessmentRecords.flatMap((pool) =>
    pool.records.map((record) => record.ref),
  );
  const strays = (value: unknown) => holdsMathPlannerReference(value, references);
  // 241: a reference stands once, where its quiz point opens. A token there that is none of
  // them is the server's to judge, unless one of them is hidden inside it.
  const afterOpening = (point: string) => {
    const [opening = '', token = ''] = OPENING_REFERENCE.exec(point) ?? [];
    const hides =
      !references.includes(token) &&
      referenceSpans(token, referencePattern(references, false)).length > 0;
    return hides ? point : point.slice(opening.length);
  };
  if (Object.keys(answer).some((key) => key !== 'courseTitle' && key !== 'outlines'))
    problems.push('answer: unexpected_key'); // 213, 249
  if (!text(answer.courseTitle))
    problems.push('answer: invalid courseTitle'); // 213
  else if (strays(answer.courseTitle)) problems.push('answer: stray_reference');

  const isReserved = (id: string) => id.trim().endsWith('-attempt');
  const gated = input.objectiveMap.some(({ submissionGate }) => submissionGate !== undefined);
  const ids = new Set<string>();
  const quizzes = new Set<string>();
  answer.outlines.forEach((entry: unknown, index) => {
    const at = (code: string) => void problems.push(`entry #${index + 1}: ${code}`);
    if (!fields(entry)) return at('not_an_object');
    if ('outlines' in entry) return at('nested_answer');
    const quiz = entry.type === 'quiz';
    const episode = entry.type === 'whiteboard-episode';
    if (!quiz && !episode) at('invalid type'); // 223, 241
    if (index === 0 && !episode) at('opener_type'); // 79
    if (SERVER_FIELDS.some((field) => field in entry)) at('server_field'); // 213
    // 217
    for (const field of ['id', 'title', 'description'] as const)
      if (!text(entry[field])) at(`invalid ${field}`);
    if (text(entry.id)) {
      if (isReserved(entry.id)) at('reserved_id');
      if (ids.has(entry.id)) at('repeated_id');
      ids.add(entry.id);
    }
    if (!texts(entry.keyPoints)) at('invalid keyPoints');
    if (!distinct(entry.sourceContentUnitIds) || entry.sourceContentUnitIds.length === 0)
      at('invalid sourceContentUnitIds'); // 217, 219
    if (quiz) quizProblems(entry).forEach(at);
    const { prerequisiteQuizOutlineIds: waitsFor, ...ungated } = entry;
    if (episode) episodeProblems(gated ? entry : ungated, index === 0).forEach(at);
    // 229: a gate waits for earlier quizzes of this answer. Whether it is delivered is judged at
    // the end. One that no objective authored is left out below, a wrong one too.
    if (gated && episode && distinct(waitsFor) && !waitsFor.every((id) => quizzes.has(id)))
      at('gate_not_an_earlier_quiz');
    if (quiz && text(entry.id) && !isReserved(entry.id)) quizzes.add(entry.id);
    const { keyPoints, ...others } = entry;
    const points = quiz && texts(keyPoints) ? keyPoints.map(afterOpening) : keyPoints;
    if (strays([others, points])) at('stray_reference');

    const kept = { ...entry };
    const isEmpty = Array.isArray(waitsFor) && waitsFor.length === 0;
    if (!gated && episode && waitsFor !== undefined && !isEmpty) {
      delete kept.prerequisiteQuizOutlineIds;
      dropped.push({
        code: MATH_PLANNER_FIELD_DROPPED,
        disposition: 'repaired',
        outlineIndex: index,
        ...(text(entry.id) ? { outlineId: entry.id } : {}),
        field: 'prerequisiteQuizOutlineIds',
        message: 'no objective of the lesson asks for a submission gate, so it was left out',
      });
    }
    for (const key of Object.keys(entry)) {
      if (!episode || EPISODE_FIELDS.includes(key) || SERVER_FIELDS.includes(key)) continue;
      delete kept[key];
      // A field name is the model's own text too: only a plain identifier is repeated.
      const name = /^[A-Za-z]\w{0,40}$/.test(key) ? key : undefined;
      dropped.push({
        code: MATH_PLANNER_FIELD_DROPPED,
        disposition: 'repaired',
        outlineIndex: index,
        ...(text(entry.id) ? { outlineId: entry.id } : {}),
        ...(name ? { field: name } : {}),
        message: `${name ?? 'a field'} is not part of a whiteboard episode and was left out`,
      });
    }
    outlines.push(kept as unknown as SceneOutline);
  });
  return { problems, outlines, dropped };
}
