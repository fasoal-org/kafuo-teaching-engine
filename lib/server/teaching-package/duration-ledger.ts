/**
 * GTP DG1-WP3 T2 (Global Teaching Performance V1.1, D9 + D10): the lesson duration ledger
 * and the per-version policy table. **Reporting only** (owner DEC-01 (b)): nothing here
 * trims, refuses, pauses or warns. The pinned budget (`lesson-budget.ts`,
 * `narration-style-meter.ts`, the runner's 2 Dec estimate-based diagnostic
 * `evaluateRunnerLessonBudget`) applies its own policy to the same scenes.
 *
 * Categories (DEC-02 (a)), each reported separately with its estimate, its measured value
 * and its measured coverage:
 * - counted: slide and whiteboard episode narration, quiz narration, question reading,
 *   authored pauses, and interactive / PBL narration on its own line;
 * - excluded: post-attempt solution narration (the meter's `isSolutionAfterAttemptSlide`),
 *   a one-slide check's solution after a `clean` boundary (`attempt-boundary.ts`);
 * - excluded, student-controlled, runtime only (never estimated here): student pauses,
 *   timers, response time, extensions, replay / interruption.
 *
 * Measured values come from stored audio (`durationSeconds` per speech action, measured
 * native run provenance, or `audioDurationSeconds` for a scene whose speech falls in one
 * category). The measured total is `null` unless every counted item is measured. The
 * basis stays the estimate (D10), with measured time reported beside
 * it. Scene counts are reported apart from minutes (mandatory condition 5).
 */
import {
  isSolutionAfterAttemptSlide,
  lessonBudgetLimits,
  measureNarrationStyle,
  measuredSpeechDurationSeconds,
  WORDS_PER_MINUTE_ESTIMATE,
  type MeterActionInput,
  type MeterSceneInput,
} from '@/lib/server/speech/narration-style-meter';
import {
  detectSceneAttemptBoundary,
  type BoundaryDetectorContext,
  type BoundarySceneInput,
} from '@/lib/server/teaching-package/attempt-boundary';
import { authoredPauseMs } from '@/lib/choreography/pause';

/**
 * The g5.v13/g5.v14 identity (`LESSON_BUDGET_TEACHING_MODEL` and
 * `LESSON_BUDGET_V14_TEACHING_MODEL`, `book-coverage.ts`), restated so this module stays
 * free of `@openmaic/generation` and runs under `tsx` scripts. `isLessonBudgetModel` is the
 * wider family (g5.v13-g5.v16); a test pins this identity to the two registered constants
 * and every family member to its own row (GT-14).
 */
function isLessonBudgetIdentity(
  model: { key?: string | null; version?: string | null } | null | undefined,
): boolean {
  return model?.key === 'g5' && (model.version === 'g5.v13' || model.version === 'g5.v14');
}

// ---------------------------------------------------------------- policy table (D9)

export type DurationPolicyId =
  | 'g5.v13-v14-non-math'
  | 'g5.v13-v14-math'
  | 'g5.v15-math'
  | 'g5.v15-non-math'
  | 'development-math'
  | 'development-non-math'
  | 'g5.v12-and-older';

export interface DurationLimit {
  /** `initiative`: the 20-minute rule; `experiment`: the owner's MATH 30 / 30 (1 Dec 2026). */
  name: 'initiative' | 'experiment';
  minutes: number;
}

export interface DurationPolicyRow {
  id: DurationPolicyId;
  versions: readonly string[];
  subjects: 'MATH' | 'non-MATH' | 'any';
  existingBehavior: string;
  confirmedPolicy: string;
  requiredCorrection: string;
  affectsGeneration: string;
  compatibility: string;
  decisionBeforeEnforcement: string;
  /** What enforces today: the pinned code, unchanged (DEC-01 (b)). */
  enforcement: 'existing-unchanged' | 'none';
  /** The ledger never enforces on any row until the owner decides (DEC-01). */
  ledgerEnforces: false;
  /** The scene maximum the pinned code uses, reported beside the minutes; `null` when none. */
  maxScenes: number | null;
  /** The limits the counted total is reported against. */
  limits: readonly DurationLimit[];
}

const INITIATIVE: DurationLimit = { name: 'initiative', minutes: 20 };
const EXPERIMENT_MATH: DurationLimit = { name: 'experiment', minutes: 30 };

/** D9, row for row. g5.v15 rows describe TE-J (not on staging, run log F-01). */
export const DURATION_POLICY_TABLE: readonly DurationPolicyRow[] = [
  {
    id: 'g5.v13-v14-non-math',
    versions: ['g5.v13', 'g5.v14'],
    subjects: 'non-MATH',
    existingBehavior:
      '20 scenes / 20 min; minutes = slide speech only; trim and insert refusal enforce; over budget is a warning (2 Dec)',
    confirmedPolicy: '20 min, slides + quizzes, solutions excluded',
    requiredCorrection: 'Count quiz narration; report',
    affectsGeneration: 'Only if enforcement uses the corrected total (more trim/refusal)',
    compatibility: 'Reporting has no effect',
    decisionBeforeEnforcement: 'DEC-01 (enforce corrected total on pinned?) and DEC-02 (quiz time)',
    enforcement: 'existing-unchanged',
    ledgerEnforces: false,
    maxScenes: 20,
    limits: [INITIATIVE],
  },
  {
    id: 'g5.v13-v14-math',
    versions: ['g5.v13', 'g5.v14'],
    subjects: 'MATH',
    existingBehavior: '30/30 owner experiment; one-slide solutions counted as explanation',
    confirmedPolicy: 'Overlap with initiative 20-min rule unresolved',
    requiredCorrection: 'Exclude clean one-slide solutions; report both readings',
    affectsGeneration: 'Same',
    compatibility: 'Same',
    decisionBeforeEnforcement: 'DEC-01',
    enforcement: 'existing-unchanged',
    ledgerEnforces: false,
    maxScenes: 30,
    limits: [EXPERIMENT_MATH, INITIATIVE],
  },
  {
    id: 'g5.v15-math',
    versions: ['g5.v15'],
    subjects: 'MATH',
    existingBehavior: 'Reference-only warning; no trim, no refusal (D4/D5)',
    confirmedPolicy: 'D4/D5 approved',
    requiredCorrection: 'Report only; never enforce',
    affectsGeneration: 'No',
    compatibility: '—',
    decisionBeforeEnforcement: 'DEC-01 records applicability; D4 not reopened',
    enforcement: 'existing-unchanged',
    ledgerEnforces: false,
    maxScenes: 30,
    limits: [EXPERIMENT_MATH, INITIATIVE],
  },
  {
    id: 'g5.v15-non-math',
    versions: ['g5.v15'],
    subjects: 'non-MATH',
    existingBehavior: 'As g5.v14 (X1)',
    confirmedPolicy: 'As g5.v14',
    requiredCorrection: 'As g5.v14',
    affectsGeneration: 'As g5.v14',
    compatibility: '—',
    decisionBeforeEnforcement: 'DEC-01',
    enforcement: 'existing-unchanged',
    ledgerEnforces: false,
    maxScenes: 20,
    limits: [INITIATIVE],
  },
  // GT-14 (challenge 2): what g5.v16 actually inherits today, MATH and non-MATH apart
  // (`isLessonBudgetModel` and `isMathV5Path` both include g5.v16). Its final enforcement
  // policy is still the owner's (d-21 open); generation is not changed here.
  {
    id: 'development-math',
    versions: ['g5.v16'],
    subjects: 'MATH',
    existingBehavior:
      'Inherits g5.v15 MATH (isLessonBudgetModel, isMathV5Path): 30-scene plan cap and 30-min duration as reference-only warnings; no narration trim, no insertion refusal (D4/D5)',
    confirmedPolicy: 'Not decided: the g5.v16 enforcement policy is the owner’s (d-21 open)',
    requiredCorrection:
      'Report what is inherited; the ledger is the enforcement basis once decided',
    affectsGeneration: 'Yes, inherited: the plan scene cap and its warning',
    compatibility: 'New version only',
    decisionBeforeEnforcement: 'd-21 (DEC-01, DEC-02; set before g5.v16 approval, condition 5)',
    enforcement: 'existing-unchanged',
    ledgerEnforces: false,
    maxScenes: 30,
    limits: [EXPERIMENT_MATH, INITIATIVE],
  },
  {
    id: 'development-non-math',
    versions: ['g5.v16'],
    subjects: 'non-MATH',
    existingBehavior:
      'Inherits g5.v15 non-MATH (= g5.v14, isLessonBudgetModel): 20 scenes / 20 min; narration trim (runner postNarrationTrim) and insertion refusal enforce; over budget is a warning',
    confirmedPolicy: 'Not decided: the g5.v16 enforcement policy is the owner’s (d-21 open)',
    requiredCorrection:
      'Report what is inherited; the ledger is the enforcement basis once decided',
    affectsGeneration: 'Yes, inherited: the scene cap, its warning and the narration trim',
    compatibility: 'New version only',
    decisionBeforeEnforcement: 'd-21 (DEC-01, DEC-02; set before g5.v16 approval, condition 5)',
    enforcement: 'existing-unchanged',
    ledgerEnforces: false,
    maxScenes: 20,
    limits: [INITIATIVE],
  },
  {
    id: 'g5.v12-and-older',
    versions: [],
    subjects: 'any',
    existingBehavior: 'Earlier budgets',
    confirmedPolicy: 'Unchanged',
    requiredCorrection: 'Report only',
    affectsGeneration: 'No',
    compatibility: '—',
    decisionBeforeEnforcement: '—',
    enforcement: 'existing-unchanged',
    ledgerEnforces: false,
    maxScenes: null,
    limits: [INITIATIVE],
  },
];

function row(id: DurationPolicyId): DurationPolicyRow {
  return DURATION_POLICY_TABLE.find((entry) => entry.id === id)!;
}

/** The policy row of a Teaching Model and subject (unknown or older versions: the last row). */
export function durationPolicyFor(
  model: { key?: string | null; version?: string | null } | null | undefined,
  subjectCode: string | null | undefined,
): DurationPolicyRow {
  const math = (subjectCode ?? '').trim().toUpperCase() === 'MATH';
  if (isLessonBudgetIdentity(model)) return row(math ? 'g5.v13-v14-math' : 'g5.v13-v14-non-math');
  // GT-14: like the g5.v13/g5.v14 identity, the g5.v15 and development rows are the `g5`
  // Teaching Model's own; another key with a `g5.vN` version string is not in the family.
  if (model?.key !== 'g5') return row('g5.v12-and-older');
  const number = /^g5\.v(\d+)$/.exec(model?.version ?? '')?.[1];
  if (number === '15') return row(math ? 'g5.v15-math' : 'g5.v15-non-math');
  if (number !== undefined && Number(number) >= 16) {
    return row(math ? 'development-math' : 'development-non-math');
  }
  return row('g5.v12-and-older');
}

// ---------------------------------------------------------------- the ledger (D9)

export type DurationCategoryKey =
  | 'slideNarration'
  | 'whiteboardEpisodeNarration'
  | 'quizNarration'
  | 'questionReading'
  | 'authoredPauses'
  | 'otherSceneNarration'
  | 'postAttemptSolutionNarration'
  | 'oneSlideCheckSolution'
  | 'studentPauses'
  | 'timers'
  | 'responseTime'
  | 'extensions'
  | 'replayInterruption';

type ExistingDurationCategoryKey = Exclude<DurationCategoryKey, 'whiteboardEpisodeNarration'>;

export type DurationCoverage = 'full' | 'partial' | 'none' | 'empty' | 'not-applicable';

export interface DurationLedgerCategory {
  key: DurationCategoryKey;
  /** Counted toward the duration total (DEC-02 (a)). */
  counted: boolean;
  scenes: number;
  words: number;
  /** Words at 135 a minute (pauses: their authored length); `null` when not estimable. */
  estimatedSeconds: number | null;
  /** Stored audio, only when every item is measured; `null` otherwise. */
  measuredSeconds: number | null;
  /** The measured items' sum, reported for a partial category; never used in a total. */
  measuredKnownSeconds: number;
  measuredItems: number;
  totalItems: number;
  coverage: DurationCoverage;
  note?: string;
}

export interface DurationLimitReading extends DurationLimit {
  estimateOver: boolean;
  /** `null` when the counted total has no full measured coverage. */
  measuredOver: boolean | null;
}

export interface DurationLedger {
  policy: DurationPolicyRow;
  /** D10: the estimate stays the basis; measured is reported beside it. */
  basis: 'estimate';
  sceneCount: {
    total: number;
    slides: number;
    whiteboardEpisodes?: number;
    quizzes: number;
    other: number;
    max: number | null;
    over: boolean | null;
  };
  categories: Record<ExistingDurationCategoryKey, DurationLedgerCategory> & {
    whiteboardEpisodeNarration?: DurationLedgerCategory;
  };
  counted: {
    estimatedMinutes: number;
    measuredMinutes: number | null;
    coverage: 'full' | 'partial' | 'none';
    limits: DurationLimitReading[];
  };
  /** The pinned narration reading, excluding solutions after an attempt. */
  legacy: {
    maxExplanationMinutes: number;
    explanationEstimatedMinutes: number;
    explanationMeasuredMinutes: number | null;
    solutionEstimatedMinutes: number;
    overBudget: boolean;
    reasons: string[];
  };
  /** One-slide checks, by boundary class (the `clean` ones' solutions are excluded). */
  oneSlideChecks: Record<string, number>;
}

export interface LedgerActionInput extends MeterActionInput {
  id?: string;
  elementId?: unknown;
  /** Authored pause length (GTP DG5-WP1 `pause`). */
  durationMs?: number | null;
  /** GTP DG5-WP1: how a `pause` ends; `learner` pauses are student-controlled (not counted). */
  resume?: string | null;
}

export interface LedgerSceneInput extends MeterSceneInput {
  content?: BoundarySceneInput['content'];
  actions?: LedgerActionInput[];
}

export interface DurationLedgerInput {
  scenes: readonly LedgerSceneInput[];
  teachingModel?: { key?: string | null; version?: string | null } | null;
  subjectCode?: string | null;
  /** The run's book map and guide answers, for the one-slide check boundary. */
  boundaryContext?: BoundaryDetectorContext;
}

const COUNTED: Readonly<Record<DurationCategoryKey, boolean>> = {
  slideNarration: true,
  quizNarration: true,
  questionReading: true,
  authoredPauses: true,
  otherSceneNarration: true,
  postAttemptSolutionNarration: false,
  oneSlideCheckSolution: false,
  studentPauses: false,
  timers: false,
  responseTime: false,
  extensions: false,
  replayInterruption: false,
  whiteboardEpisodeNarration: true,
};

const RUNTIME_ONLY: ReadonlySet<DurationCategoryKey> = new Set([
  'studentPauses',
  'timers',
  'responseTime',
  'extensions',
  'replayInterruption',
]);

const NOTES: Partial<Record<DurationCategoryKey, string>> = {
  questionReading:
    'No read-aloud path for quiz questions exists on staging; quiz speech is quiz narration',
  authoredPauses:
    'Automatic `pause` intervals (DG5-WP1, DEC-02 a); only a development Teaching Model version generates them, so pinned packages report 0',
  otherSceneNarration: 'Speech of interactive / PBL scenes, reported on its own line',
  oneSlideCheckSolution: 'Solution speech after a clean one-slide check boundary',
  studentPauses: 'Student-controlled; runtime only',
  timers: 'Student-controlled; runtime only',
  responseTime: 'Student-controlled; runtime only',
  extensions: 'Student-controlled; runtime only',
  replayInterruption: 'Student-controlled; runtime only',
};

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** The meter's word count (diacritics out, whitespace split). */
function countWords(text: string): number {
  const cleaned = text.replace(/[ؐ-ًؚ-ٰٟۖ-ۭـ]/g, '').trim();
  return cleaned ? cleaned.split(/\s+/).filter(Boolean).length : 0;
}

interface Accumulator {
  scenes: Set<number>;
  words: number;
  estimatedSeconds: number;
  measuredKnownSeconds: number;
  measuredItems: number;
  totalItems: number;
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function speechOf(scene: LedgerSceneInput): Array<{ action: LedgerActionInput; index: number }> {
  return (scene.actions ?? [])
    .map((action, index) => ({ action, index }))
    .filter(
      ({ action }) =>
        action?.type === 'speech' && typeof action.text === 'string' && action.text.trim() !== '',
    );
}

function boundaryInput(scene: LedgerSceneInput): BoundarySceneInput {
  const contentRole =
    (scene.content as { contentRole?: string } | null | undefined)?.contentRole ??
    scene.contentRole;
  return {
    id: scene.id ?? scene.outlineId ?? '',
    ...(scene.type !== undefined ? { type: scene.type } : {}),
    ...(scene.title !== undefined ? { title: scene.title } : {}),
    ...(scene.order !== undefined ? { order: scene.order } : {}),
    ...(scene.outlineId !== undefined ? { outlineId: scene.outlineId } : {}),
    sourceContentUnitIds: scene.sourceContentUnitIds ?? [],
    content: {
      ...(scene.content ?? {}),
      type: scene.content?.type ?? scene.type ?? 'slide',
      ...(contentRole !== undefined ? { contentRole } : {}),
    },
    actions: (scene.actions ?? []).map((action) => ({ ...action, type: action.type ?? '' })),
  };
}

/** D9: the duration ledger of one lesson (reporting only). */
export function buildDurationLedger(input: DurationLedgerInput): DurationLedger {
  const policy = durationPolicyFor(input.teachingModel, input.subjectCode);
  const scenes = input.scenes;
  const meterScenes = scenes as MeterSceneInput[];
  const boundaryScenes = scenes.map(boundaryInput);
  const episodeCount = scenes.filter((scene) => scene.type === 'whiteboard-episode').length;
  // The existing classifier works on slides. Use its speech boundary, for this report
  // only, on native worked examples with a real book-map context.
  const episodeBoundaries =
    episodeCount && input.boundaryContext?.units?.length
      ? boundaryScenes.map((scene, index) => {
          const episode = scenes[index]!;
          if (episode.type !== 'whiteboard-episode' || episode.teachingRole !== 'worked_example') {
            return scene;
          }
          return {
            ...scene,
            type: 'slide',
            content: { type: 'slide', contentRole: episode.teachingRole },
          };
        })
      : boundaryScenes;
  const totals = new Map<DurationCategoryKey, Accumulator>(
    (Object.keys(COUNTED) as DurationCategoryKey[])
      .filter((key) => key !== 'whiteboardEpisodeNarration' || episodeCount > 0)
      .map((key) => [
        key,
        {
          scenes: new Set<number>(),
          words: 0,
          estimatedSeconds: 0,
          measuredKnownSeconds: 0,
          measuredItems: 0,
          totalItems: 0,
        },
      ]),
  );
  const oneSlideChecks: Record<string, number> = {};
  let slides = 0;
  let quizzes = 0;
  let other = 0;

  scenes.forEach((scene, sceneIndex) => {
    const kind = scene.type === undefined || scene.type === 'slide' ? 'slide' : scene.type;
    const nativeEpisode = kind === 'whiteboard-episode';
    if (kind === 'slide') slides += 1;
    else if (kind === 'quiz') quizzes += 1;
    else if (!nativeEpisode) other += 1;

    // Which category each speech action of this scene belongs to.
    let categoryAt: (actionIndex: number) => DurationCategoryKey;
    if (kind === 'quiz') categoryAt = () => 'quizNarration';
    else if (kind !== 'slide' && !nativeEpisode) categoryAt = () => 'otherSceneNarration';
    else if (isSolutionAfterAttemptSlide(meterScenes, sceneIndex)) {
      categoryAt = () => 'postAttemptSolutionNarration';
    } else {
      const boundary = detectSceneAttemptBoundary(
        nativeEpisode ? episodeBoundaries : boundaryScenes,
        sceneIndex,
        input.boundaryContext ?? {},
      );
      if (boundary.candidate === 'one-slide-check') {
        oneSlideChecks[boundary.speechClass] = (oneSlideChecks[boundary.speechClass] ?? 0) + 1;
      }
      const cut =
        boundary.candidate === 'one-slide-check' &&
        boundary.speechClass === 'clean' &&
        boundary.boundaryActionIndex !== null
          ? boundary.boundaryActionIndex
          : null;
      const narration = nativeEpisode ? 'whiteboardEpisodeNarration' : 'slideNarration';
      categoryAt = (actionIndex) =>
        cut !== null && actionIndex >= cut ? 'oneSlideCheckSolution' : narration;
    }

    const speech = speechOf(scene).map(({ action, index }) => ({
      action,
      index,
      measuredSeconds: measuredSpeechDurationSeconds(action, nativeEpisode),
    }));
    const categories = new Set(speech.map(({ index }) => categoryAt(index)));
    const sceneMeasured =
      finite(scene.audioDurationSeconds) && categories.size === 1
        ? scene.audioDurationSeconds
        : null;
    const everyActionMeasured = speech.every(({ measuredSeconds }) => measuredSeconds !== null);
    speech.forEach(({ action, index, measuredSeconds }) => {
      const key = categoryAt(index);
      const bucket = totals.get(key)!;
      const count = countWords(action.text as string);
      bucket.scenes.add(sceneIndex);
      bucket.words += count;
      bucket.estimatedSeconds += (count / WORDS_PER_MINUTE_ESTIMATE) * 60;
      bucket.totalItems += 1;
      if (measuredSeconds !== null) {
        bucket.measuredItems += 1;
        bucket.measuredKnownSeconds += measuredSeconds;
      } else if (sceneMeasured !== null) {
        // The scene's stored audio covers all of its speech, all in this one category.
        bucket.measuredItems += 1;
      }
    });
    if (sceneMeasured !== null && !everyActionMeasured) {
      // The scene total, less what its measured actions already added.
      const actionKnown = speech.reduce(
        (sum, { measuredSeconds }) => sum + (measuredSeconds ?? 0),
        0,
      );
      totals.get([...categories][0]!)!.measuredKnownSeconds += Math.max(
        0,
        sceneMeasured - actionKnown,
      );
    }
    // Authored pauses (GTP DG5-WP1 `pause`, DEC-02 a): an AUTOMATIC pause's own interval is
    // both estimate and measure (`authoredPauseMs`, the engine's rule). A learner-resumed
    // pause is student-controlled time: never counted here (runtime only).
    (scene.actions ?? []).forEach((action) => {
      if (action?.type !== 'pause') return;
      const ms = authoredPauseMs({
        resume: action.resume === 'learner' ? 'learner' : 'auto',
        durationMs: finite(action.durationMs) ? action.durationMs : undefined,
      });
      if (ms <= 0) return;
      const seconds = ms / 1000;
      const bucket = totals.get('authoredPauses')!;
      bucket.scenes.add(sceneIndex);
      bucket.estimatedSeconds += seconds;
      bucket.measuredKnownSeconds += seconds;
      bucket.measuredItems += 1;
      bucket.totalItems += 1;
    });
  });

  const categories = {} as DurationLedger['categories'];
  for (const [key, bucket] of totals) {
    const runtimeOnly = RUNTIME_ONLY.has(key);
    const coverage: DurationCoverage = runtimeOnly
      ? 'not-applicable'
      : bucket.totalItems === 0
        ? 'empty'
        : bucket.measuredItems === bucket.totalItems
          ? 'full'
          : bucket.measuredItems === 0
            ? 'none'
            : 'partial';
    categories[key] = {
      key,
      counted: COUNTED[key],
      scenes: bucket.scenes.size,
      words: bucket.words,
      estimatedSeconds: runtimeOnly ? null : round(bucket.estimatedSeconds),
      measuredSeconds: runtimeOnly
        ? null
        : coverage === 'full' || coverage === 'empty'
          ? round(bucket.measuredKnownSeconds)
          : null,
      measuredKnownSeconds: round(bucket.measuredKnownSeconds),
      measuredItems: bucket.measuredItems,
      totalItems: bucket.totalItems,
      coverage,
      ...(NOTES[key] ? { note: NOTES[key] } : {}),
    };
  }

  const counted = Object.values(categories).filter((category) => category.counted);
  const estimatedMinutes = round(
    counted.reduce((sum, category) => sum + (category.estimatedSeconds ?? 0), 0) / 60,
  );
  const withItems = counted.filter((category) => category.coverage !== 'empty');
  const countedCoverage: 'full' | 'partial' | 'none' =
    withItems.length === 0 || withItems.every((category) => category.coverage === 'full')
      ? 'full'
      : withItems.every((category) => category.coverage === 'none')
        ? 'none'
        : 'partial';
  const measuredMinutes =
    countedCoverage === 'full'
      ? round(counted.reduce((sum, category) => sum + (category.measuredSeconds ?? 0), 0) / 60)
      : null;

  const legacyLimits = lessonBudgetLimits(policy.subjects === 'MATH' ? 'MATH' : null);
  const legacy = measureNarrationStyle(meterScenes, legacyLimits);
  const total = slides + episodeCount + quizzes + other;
  return {
    policy,
    basis: 'estimate',
    sceneCount: {
      total,
      slides,
      ...(episodeCount ? { whiteboardEpisodes: episodeCount } : {}),
      quizzes,
      other,
      max: policy.maxScenes,
      over: policy.maxScenes === null ? null : total > policy.maxScenes,
    },
    categories,
    counted: {
      estimatedMinutes,
      measuredMinutes,
      coverage: countedCoverage,
      limits: policy.limits.map((limit) => ({
        ...limit,
        estimateOver: estimatedMinutes > limit.minutes,
        measuredOver: measuredMinutes === null ? null : measuredMinutes > limit.minutes,
      })),
    },
    legacy: {
      maxExplanationMinutes: legacyLimits.maxExplanationMinutes,
      explanationEstimatedMinutes: legacy.explanation.duration.estimatedMinutes,
      explanationMeasuredMinutes: legacy.explanation.duration.measuredMinutes,
      solutionEstimatedMinutes: legacy.solution.duration.estimatedMinutes,
      overBudget: legacy.budget.overBudget,
      reasons: legacy.budget.reasons,
    },
    oneSlideChecks,
  };
}
