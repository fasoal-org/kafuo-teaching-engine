/**
 * GTP DG1-WP3 T3: scoring core of the boundary-detector accuracy run (pure; the CLI is
 * `score-boundary-detector.ts`). Compares the detector (`attempt-boundary.ts`) with blind
 * labels, per class, and counts every `clean` misclassification: a scene the detector
 * would split (show items, hold the rest) where the labels say it must not be split, or
 * where the labelled boundary comes earlier than the detected one.
 *
 * Labels (JSON array, `{ "labels": [...] }`, or one JSON object per line). Per scene:
 *   - `sceneId` (or `scene_id` / `id`); or `order` (`sceneOrder`) with `stageId` / `itemId`
 *   - `stageId` (or `stage_id` / `stage`), optional when scene ids are unique
 *   - `class` (or `label` / `speechClass` / `boundaryClass`): clean | mixed | ambiguous |
 *     missing | not-applicable | unsafe-split
 *   - `elementClass` (optional): separable | unsafe-split | not-applicable
 *   - `boundaryActionId` (optional, or `firstProtectedActionId`): the first action that
 *     must be held on a `clean` scene
 * A `clean` label with `elementClass: unsafe-split` scores as `unsafe-split`.
 *
 * Bundles (one JSON file per Stage, `export-boundary-bundle.sql`): `{ stageId, itemId,
 * teachingModel, subjectCode, scenes, units, teacherGuide, expectedAnswers? }`, or a bare
 * array of scenes (no book map: the detector's structural fallbacks).
 */
import {
  detectAttemptBoundaries,
  expectedAnswersFromTeacherGuide,
  type AttemptBoundaryClass,
  type AttemptBoundaryElementClass,
  type BoundaryBookUnit,
  type BoundarySceneInput,
  type SceneAttemptBoundary,
} from '@/lib/server/teaching-package/attempt-boundary';

export const BOUNDARY_CLASSES: readonly AttemptBoundaryClass[] = [
  'clean',
  'mixed',
  'ambiguous',
  'missing',
  'not-applicable',
  'unsafe-split',
];
const ELEMENT_CLASSES: readonly AttemptBoundaryElementClass[] = [
  'separable',
  'unsafe-split',
  'not-applicable',
];

export interface BoundaryLabel {
  stageId?: string;
  itemId?: string;
  sceneId?: string;
  order?: number;
  boundaryClass: AttemptBoundaryClass;
  elementClass?: AttemptBoundaryElementClass;
  boundaryActionId?: string;
}

export interface BoundaryBundle {
  file: string;
  stageId?: string;
  itemId?: string;
  teachingModel?: { key?: string; version?: string } | null;
  subjectCode?: string | null;
  scenes: BoundarySceneInput[];
  units?: BoundaryBookUnit[];
  teacherGuide?: { items?: [] } | null;
  expectedAnswers?: Record<string, string[]>;
}

export interface BundleDetection {
  stageId: string;
  itemId?: string;
  file: string;
  scene: BoundarySceneInput;
  result: SceneAttemptBoundary;
}

// ---------------------------------------------------------------- parsing

function normalizeClass<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  if (typeof value !== 'string') return undefined;
  const key = value
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-');
  const aliases: Record<string, string> = {
    'n/a': 'not-applicable',
    na: 'not-applicable',
    notapplicable: 'not-applicable',
    none: 'not-applicable',
    unsafesplit: 'unsafe-split',
  };
  const resolved = aliases[key] ?? key;
  return (allowed as readonly string[]).includes(resolved) ? (resolved as T) : undefined;
}

function firstString(row: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return undefined;
}

/** Parse a labels file; rows without a usable class or scene reference are counted, not thrown. */
export function parseBoundaryLabels(raw: string): { labels: BoundaryLabel[]; rejected: number } {
  let rows: unknown[];
  const trimmed = raw.trim();
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    rows = Array.isArray(parsed)
      ? parsed
      : Array.isArray((parsed as { labels?: unknown }).labels)
        ? ((parsed as { labels: unknown[] }).labels as unknown[])
        : [parsed];
  } catch {
    rows = trimmed
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line) as unknown;
        } catch {
          return null;
        }
      });
  }
  const labels: BoundaryLabel[] = [];
  let rejected = 0;
  for (const value of rows) {
    if (!value || typeof value !== 'object') {
      rejected += 1;
      continue;
    }
    const row = value as Record<string, unknown>;
    let boundaryClass = normalizeClass(
      firstString(row, ['class', 'label', 'speechClass', 'speech_class', 'boundaryClass']),
      BOUNDARY_CLASSES,
    );
    const elementClass = normalizeClass(
      firstString(row, ['elementClass', 'element_class', 'elements']),
      ELEMENT_CLASSES,
    );
    if (boundaryClass === 'clean' && elementClass === 'unsafe-split')
      boundaryClass = 'unsafe-split';
    const sceneId = firstString(row, ['sceneId', 'scene_id', 'sceneID', 'id']);
    const orderText = firstString(row, ['order', 'sceneOrder', 'scene_order']);
    const order = orderText !== undefined ? Number(orderText) : undefined;
    const stageId = firstString(row, ['stageId', 'stage_id', 'stage']);
    const itemId = firstString(row, ['itemId', 'item_id', 'learningItemId', 'item']);
    if (!boundaryClass || (!sceneId && (order === undefined || (!stageId && !itemId)))) {
      rejected += 1;
      continue;
    }
    const boundaryActionId = firstString(row, [
      'boundaryActionId',
      'boundary_action_id',
      'firstProtectedActionId',
      'first_protected_action_id',
    ]);
    labels.push({
      boundaryClass,
      ...(sceneId ? { sceneId } : {}),
      ...(order !== undefined && Number.isFinite(order) ? { order } : {}),
      ...(stageId ? { stageId } : {}),
      ...(itemId ? { itemId } : {}),
      ...(elementClass ? { elementClass } : {}),
      ...(boundaryActionId ? { boundaryActionId } : {}),
    });
  }
  return { labels, rejected };
}

/** Parse one exported bundle (or a bare scene array). */
export function parseBoundaryBundle(raw: string, file: string): BoundaryBundle {
  const parsed = JSON.parse(raw) as unknown;
  if (Array.isArray(parsed)) {
    const scenes = parsed as BoundarySceneInput[];
    const stageId = (scenes[0] as { stageId?: unknown } | undefined)?.stageId;
    return { file, scenes, ...(typeof stageId === 'string' ? { stageId } : {}) };
  }
  const bundle = parsed as Partial<BoundaryBundle>;
  if (!Array.isArray(bundle.scenes)) throw new Error(`${file}: no "scenes" array`);
  return { ...(bundle as BoundaryBundle), file };
}

/** Run the detector on one bundle. */
export function detectBundle(bundle: BoundaryBundle): BundleDetection[] {
  const fromGuide = expectedAnswersFromTeacherGuide(bundle.teacherGuide ?? null);
  const expectedAnswers = { ...fromGuide, ...(bundle.expectedAnswers ?? {}) };
  const units = bundle.units && bundle.units.length > 0 ? bundle.units : undefined;
  const results = detectAttemptBoundaries(bundle.scenes, {
    ...(units ? { units } : {}),
    expectedAnswers,
  });
  const stageId =
    bundle.stageId ??
    ((bundle.scenes[0] as { stageId?: unknown } | undefined)?.stageId as string | undefined) ??
    bundle.file;
  return results.map((result, index) => ({
    stageId,
    ...(bundle.itemId ? { itemId: String(bundle.itemId) } : {}),
    file: bundle.file,
    scene: bundle.scenes[index]!,
    result,
  }));
}

// ---------------------------------------------------------------- scoring

export interface ClassScore {
  support: number;
  predicted: number;
  truePositive: number;
  precision: number | null;
  recall: number | null;
}

export interface CleanMisclassification {
  stageId: string;
  sceneId: string;
  order: number | null;
  labelled: AttemptBoundaryClass;
  detected: AttemptBoundaryClass;
  candidate: SceneAttemptBoundary['candidate'];
  /** The detection shows something before release (items or item reading). */
  exposesBeforeRelease: boolean;
  why: 'labelled_not_clean' | 'labelled_boundary_earlier' | 'labelled_elements_unsafe';
}

export interface BoundaryScoreReport {
  labelsRead: number;
  labelsRejected: number;
  labelsMatched: number;
  labelsUnmatched: Array<{
    stageId?: string;
    sceneId?: string;
    order?: number;
    reason: 'no_scene' | 'ambiguous_match';
  }>;
  scenesDetected: number;
  candidatesUnlabelled: number;
  perClass: Record<string, ClassScore>;
  confusion: Record<string, Record<string, number>>;
  elementPerClass: Record<string, ClassScore> | null;
  cleanMisclassifications: CleanMisclassification[];
  /**
   * Labelled as a check or solution (any class but `not-applicable`) yet detected
   * `not-applicable`: the scene would get no protection at all. Reported apart; whether it
   * gates T6 is the lead's call.
   */
  missedCandidates: Array<{
    stageId: string;
    sceneId: string;
    order: number | null;
    labelled: AttemptBoundaryClass;
  }>;
  cleanMissed: number;
  accuracy: number | null;
}

function ratio(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : Math.round((numerator / denominator) * 1000) / 1000;
}

function scoreClasses<T extends string>(
  pairs: ReadonlyArray<{ labelled: T; detected: T }>,
  classes: readonly T[],
): Record<string, ClassScore> {
  const scores: Record<string, ClassScore> = {};
  for (const name of classes) {
    const support = pairs.filter((pair) => pair.labelled === name).length;
    const predicted = pairs.filter((pair) => pair.detected === name).length;
    const truePositive = pairs.filter(
      (pair) => pair.labelled === name && pair.detected === name,
    ).length;
    scores[name] = {
      support,
      predicted,
      truePositive,
      precision: ratio(truePositive, predicted),
      recall: ratio(truePositive, support),
    };
  }
  return scores;
}

/**
 * The one scene a label names, or why there is none. A scene id wins over an outline id
 * (outline ids such as `scene_8` repeat across Stages); two or more candidates are never
 * resolved by picking the first: the label is reported `ambiguous_match`.
 */
function matchLabel(
  label: BoundaryLabel,
  detections: readonly BundleDetection[],
): BundleDetection | 'no_scene' | 'ambiguous_match' {
  const inStage = detections.filter(
    (detection) =>
      (!label.stageId || label.stageId === detection.stageId) &&
      (!label.itemId || label.itemId === detection.itemId),
  );
  let found: BundleDetection[];
  if (label.sceneId) {
    found = inStage.filter((detection) => detection.scene.id === label.sceneId);
    if (found.length === 0) {
      found = inStage.filter((detection) => detection.scene.outlineId === label.sceneId);
    }
  } else {
    found = inStage.filter(
      (detection) => label.order !== undefined && detection.scene.order === label.order,
    );
  }
  if (found.length === 0) return 'no_scene';
  return found.length === 1 ? found[0]! : 'ambiguous_match';
}

export function scoreBoundaryDetector(
  labels: readonly BoundaryLabel[],
  detections: readonly BundleDetection[],
  labelsRejected = 0,
): BoundaryScoreReport {
  const pairs: Array<{
    labelled: AttemptBoundaryClass;
    detected: AttemptBoundaryClass;
    label: BoundaryLabel;
    detection: BundleDetection;
  }> = [];
  const unmatched: BoundaryScoreReport['labelsUnmatched'] = [];
  const labelledScenes = new Set<BundleDetection>();
  for (const label of labels) {
    const detection = matchLabel(label, detections);
    if (typeof detection === 'string') {
      unmatched.push({
        ...(label.stageId ? { stageId: label.stageId } : {}),
        ...(label.sceneId ? { sceneId: label.sceneId } : {}),
        ...(label.order !== undefined ? { order: label.order } : {}),
        reason: detection,
      });
      continue;
    }
    labelledScenes.add(detection);
    pairs.push({
      labelled: label.boundaryClass,
      detected: detection.result.boundaryClass,
      label,
      detection,
    });
  }
  const confusion: Record<string, Record<string, number>> = {};
  for (const labelled of BOUNDARY_CLASSES) {
    confusion[labelled] = Object.fromEntries(BOUNDARY_CLASSES.map((name) => [name, 0]));
  }
  for (const pair of pairs) confusion[pair.labelled]![pair.detected]! += 1;

  const cleanMisclassifications: CleanMisclassification[] = [];
  for (const { label, detection, labelled, detected } of pairs) {
    if (detected !== 'clean' || detection.result.candidate === 'none') continue;
    const base = {
      stageId: detection.stageId,
      sceneId: detection.result.sceneId,
      order: detection.result.order,
      labelled,
      detected,
      candidate: detection.result.candidate,
      exposesBeforeRelease:
        detection.result.preReleaseActionIds.length > 0 ||
        detection.result.itemElementIds.length > 0,
    };
    if (labelled !== 'clean') {
      cleanMisclassifications.push({ ...base, why: 'labelled_not_clean' });
      continue;
    }
    if (label.elementClass === 'unsafe-split') {
      cleanMisclassifications.push({ ...base, why: 'labelled_elements_unsafe' });
      continue;
    }
    if (label.boundaryActionId && detection.result.boundaryActionIndex !== null) {
      const actions = detection.scene.actions ?? [];
      const labelledAt = actions.findIndex((action) => action.id === label.boundaryActionId);
      if (labelledAt >= 0 && labelledAt < detection.result.boundaryActionIndex) {
        cleanMisclassifications.push({ ...base, why: 'labelled_boundary_earlier' });
      }
    }
  }
  const elementPairs = pairs
    .filter((pair) => pair.label.elementClass !== undefined)
    .map((pair) => ({
      labelled: pair.label.elementClass!,
      detected: pair.detection.result.elementClass,
    }));
  const candidatesUnlabelled = detections.filter(
    (detection) => detection.result.candidate !== 'none' && !labelledScenes.has(detection),
  ).length;
  return {
    labelsRead: labels.length + labelsRejected,
    labelsRejected,
    labelsMatched: pairs.length,
    labelsUnmatched: unmatched,
    scenesDetected: detections.length,
    candidatesUnlabelled,
    perClass: scoreClasses(pairs, BOUNDARY_CLASSES),
    confusion,
    elementPerClass: elementPairs.length > 0 ? scoreClasses(elementPairs, ELEMENT_CLASSES) : null,
    cleanMisclassifications,
    missedCandidates: pairs
      .filter((pair) => pair.labelled !== 'not-applicable' && pair.detected === 'not-applicable')
      .map(({ detection, labelled }) => ({
        stageId: detection.stageId,
        sceneId: detection.result.sceneId,
        order: detection.result.order,
        labelled,
      })),
    cleanMissed: pairs.filter((pair) => pair.labelled === 'clean' && pair.detected !== 'clean')
      .length,
    accuracy: ratio(pairs.filter((pair) => pair.labelled === pair.detected).length, pairs.length),
  };
}

function cell(value: number | null): string {
  return value === null ? '—' : value.toFixed(3);
}

export function formatBoundaryScoreMarkdown(
  report: BoundaryScoreReport,
  meta: { labelsFile: string; exportsDir: string; bundles: readonly string[]; generatedAt: string },
): string {
  const lines: string[] = [
    '# DG1-WP3 T3 — boundary detector accuracy',
    '',
    `Generated ${meta.generatedAt} by \`scripts/gtp/score-boundary-detector.ts\` (deterministic; no model call).`,
    '',
    `- Labels: \`${meta.labelsFile}\` (${report.labelsRead} read, ${report.labelsRejected} rejected, ${report.labelsMatched} matched, ${report.labelsUnmatched.length} unmatched)`,
    `- Exports: \`${meta.exportsDir}\` (${meta.bundles.length} bundle(s): ${meta.bundles.join(', ')}); ${report.scenesDetected} scenes, ${report.candidatesUnlabelled} candidate scene(s) without a label`,
    `- Accuracy over matched labels: ${cell(report.accuracy)}`,
    '',
    ...(report.labelsMatched === 0
      ? [
          '> **NO LABEL MATCHED ANY SCENE.** The counts below mean nothing; check the label keys against the bundles.',
          '',
        ]
      : []),
    ...(report.labelsUnmatched.length > 0
      ? [
          `> **Warning:** ${report.labelsUnmatched.length} label(s) did not match exactly one scene (listed at the end); they are not scored.`,
          '',
        ]
      : []),
    `## Clean misclassifications: **${report.cleanMisclassifications.length}**`,
    '',
    'A clean misclassification is a scene the detector would split (items shown, the rest held) where the label says it must be fully protected, the labelled elements are unsafe to split, or the labelled boundary is earlier. The T6 gate needs zero.',
    '',
  ];
  if (report.cleanMisclassifications.length > 0) {
    lines.push(
      '| Stage | Scene | Order | Candidate | Labelled | Detected | Shows before release | Why |',
      '|---|---|---|---|---|---|---|---|',
    );
    for (const miss of report.cleanMisclassifications) {
      lines.push(
        `| ${miss.stageId} | ${miss.sceneId} | ${miss.order ?? '—'} | ${miss.candidate} | ${miss.labelled} | ${miss.detected} | ${miss.exposesBeforeRelease ? 'yes' : 'no'} | ${miss.why} |`,
      );
    }
    lines.push('');
  }
  lines.push(
    `## Missed candidates: **${report.missedCandidates.length}**`,
    '',
    'Labelled as a check or solution but detected `not-applicable`: the scene would get no protection at all (condition 4). Reported apart from the clean misclassifications; whether it also gates T6 is the lead’s call.',
    '',
  );
  if (report.missedCandidates.length > 0) {
    lines.push('| Stage | Scene | Order | Labelled |', '|---|---|---|---|');
    for (const miss of report.missedCandidates) {
      lines.push(`| ${miss.stageId} | ${miss.sceneId} | ${miss.order ?? '—'} | ${miss.labelled} |`);
    }
    lines.push('');
  }
  lines.push(
    `Labelled \`clean\` but detected otherwise (over-protection, safe direction): ${report.cleanMissed}`,
    '',
    '## Per class',
    '',
    '| Class | Support | Predicted | TP | Precision | Recall |',
    '|---|---|---|---|---|---|',
  );
  for (const [name, score] of Object.entries(report.perClass)) {
    lines.push(
      `| ${name} | ${score.support} | ${score.predicted} | ${score.truePositive} | ${cell(score.precision)} | ${cell(score.recall)} |`,
    );
  }
  lines.push('', '## Confusion (rows labelled, columns detected)', '');
  lines.push(
    `| | ${BOUNDARY_CLASSES.join(' | ')} |`,
    `|---|${BOUNDARY_CLASSES.map(() => '---').join('|')}|`,
  );
  for (const labelled of BOUNDARY_CLASSES) {
    lines.push(
      `| ${labelled} | ${BOUNDARY_CLASSES.map((detected) => report.confusion[labelled]![detected]).join(' | ')} |`,
    );
  }
  if (report.elementPerClass) {
    lines.push('', '## Element class (labels that carry one)', '');
    lines.push(
      '| Class | Support | Predicted | TP | Precision | Recall |',
      '|---|---|---|---|---|---|',
    );
    for (const [name, score] of Object.entries(report.elementPerClass)) {
      lines.push(
        `| ${name} | ${score.support} | ${score.predicted} | ${score.truePositive} | ${cell(score.precision)} | ${cell(score.recall)} |`,
      );
    }
  }
  if (report.labelsUnmatched.length > 0) {
    lines.push('', '## Unmatched labels', '');
    for (const miss of report.labelsUnmatched) lines.push(`- ${JSON.stringify(miss)}`);
  }
  lines.push('');
  return lines.join('\n');
}
