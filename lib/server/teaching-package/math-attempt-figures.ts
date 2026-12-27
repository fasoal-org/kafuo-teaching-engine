import type { SceneOutline } from '@/lib/types/generation';
import type { SourceVisualManifestEntry } from '@/lib/types/teaching-package';
import { isAttemptOutline } from './attempt-quizzes';
import { printedAttempt, type BookAttemptItem } from './math-attempt-questions';
import type { AssessmentEvidence } from './math-planner-evidence';
import { flat } from './math-planner-evidence';
import { determinantAttempt } from './math-planner-values';
import { needsFigure, type TaskFigureEntry } from './math-planner-figures';
import { stageFigurePath } from './stage-figure-path';

type Asset = Pick<SourceVisualManifestEntry, 'id' | 'sha256' | 'servingPath'>;
export type AttemptMedia = {
  tasks: readonly TaskFigureEntry[];
  evidence: Pick<AssessmentEvidence, 'unitTexts' | 'guide'>;
  isEngineAttempt: (id: string) => boolean;
};

/** Direct textbook attempts already carry a private source identity. Older
 * callers must independently prove it from an exact, unique stem. A shared
 * page or position alone never determines the picture. */
export function attemptMediaFor(
  outline: Pick<SceneOutline, 'id' | 'type' | 'sourceContentUnitIds' | 'keyPoints'>,
  questions: readonly { question: string; id?: string }[],
  input: AttemptMedia,
  manifest: readonly Asset[],
  stageId: string,
  items?: readonly BookAttemptItem[],
): string[][] | null {
  const empty = questions.map(() => [] as string[]);
  if (!isAttemptOutline(outline) || !input.isEngineAttempt(outline.id)) return items ? null : empty;
  const cited = (outline.sourceContentUnitIds ?? []).map(String);
  const tasks = input.tasks.filter(
    (t) => !t.attempt && t.groupTitles?.length && cited.includes(t.unitId),
  );
  if (!tasks.length && !items) return empty;
  if (items && items.length !== questions.length) return null;
  const { printed, texts } = printedAttempt(cited, input.evidence, !!items);
  const lines = outline.keyPoints.map(flat);
  const result: string[][] = [];
  const legacyEntry = (question: { question: string }) => {
    const stem = flat(question.question);
    if (
      !stem ||
      /\\quad\s+\(\d+\)/u.test(stem) ||
      stem.endsWith('…') ||
      lines.filter((line) => line === stem).length !== 1
    )
      return null;
    // Whole-unit determinant exercises already have a complete standalone
    // task. A later map on the same page belongs only to its own item.
    const numeric = [...texts.values()].filter((text) => {
      const first = determinantAttempt(text.trim().replace(/^(?:تأكّ?د|تدرب|تمارين)\s*\n/u, ''));
      return first !== undefined && flat(first) === stem;
    });
    if (numeric.length === 1) {
      return undefined;
    }
    const matches = printed.filter((item) => flat(item.statement) === stem);
    if (matches.length !== 1) return null;
    return matches[0]!;
  };
  for (const [i, question] of questions.entries()) {
    const item = items?.[i];
    if (
      item &&
      (item.attemptId !== outline.id || !cited.includes(item.unitId) || question.id !== item.id)
    )
      return null;
    const entry = item ?? legacyEntry(question);
    if (entry === null) return null;
    if (!entry) {
      result.push([]);
      continue;
    }
    const { unitId, number } = entry;
    if (item?.inferredNumber) {
      if (
        needsFigure(item.statement) ||
        tasks.some((t) => t.unitId === unitId && (!t.taskId || t.taskId === unitId + '/' + number))
      )
        return null;
      result.push([]);
      continue;
    }
    const records = tasks.filter(
      (t) =>
        t.unitId === unitId &&
        (t.taskId === unitId + '/' + number ||
          (!t.taskId &&
            (number === null ||
              new Set(printed.filter((p) => p.unitId === unitId).map((p) => p.number)).size ===
                1))),
    );
    if (!records.length) {
      if (tasks.some((t) => t.unitId === unitId && !t.taskId)) return null;
      if (item && needsFigure(item.statement)) return null;
      result.push([]);
      continue;
    }
    const sets = records.map((r) => JSON.stringify(r.figures));
    if (new Set(sets).size !== 1 || !records[0]!.figures.length) return null;
    const paths: string[] = [];
    for (const f of records[0]!.figures) {
      const found = manifest.filter((m) => m.id === f.id);
      const asset = found[0];
      if (
        found.length !== 1 ||
        !asset ||
        !f.sha256 ||
        !/^src-[1-9]\d*$/u.test(f.id) ||
        asset.sha256 !== f.sha256 ||
        !stageFigurePath(asset.servingPath, stageId) ||
        !asset.servingPath.startsWith(
          '/api/classroom-media/' +
            stageId +
            '/media/src_' +
            f.id.slice(4) +
            '_' +
            f.sha256.slice(0, 8) +
            '.',
        )
      )
        return null;
      paths.push(asset.servingPath);
    }
    if (paths.length > 8 || new Set(paths).size !== paths.length) return null;
    result.push(paths);
  }
  return result;
}
