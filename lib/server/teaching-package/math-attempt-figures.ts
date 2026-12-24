import type { SceneOutline } from '@/lib/types/generation';
import type { SourceVisualManifestEntry } from '@/lib/types/teaching-package';
import {
  exerciseStatementEntries,
  keyedExercisePartsOf,
  isAttemptOutline,
} from './attempt-quizzes';
import type { AssessmentEvidence } from './math-planner-evidence';
import { flat } from './math-planner-evidence';
import { attemptBookTexts, attemptText, determinantAttempt } from './math-planner-values';
import type { TaskFigureEntry } from './math-planner-figures';
import { stageFigurePath } from './stage-figure-path';

type Asset = Pick<SourceVisualManifestEntry, 'id' | 'sha256' | 'servingPath'>;
export type AttemptMedia = {
  tasks: readonly TaskFigureEntry[];
  evidence: Pick<AssessmentEvidence, 'unitTexts' | 'guide'>;
  isEngineAttempt: (id: string) => boolean;
};

/** Only the final, pruned question can receive a picture. A group may
 * cover several pages. Neither its order nor its list of images proves
 * which one a particular stem needs. null keeps an ambiguous pair in review. */
export function attemptMediaFor(
  outline: Pick<SceneOutline, 'id' | 'type' | 'sourceContentUnitIds' | 'keyPoints'>,
  questions: readonly { question: string }[],
  input: AttemptMedia,
  manifest: readonly Asset[],
  stageId: string,
): string[][] | null {
  const empty = questions.map(() => [] as string[]);
  if (!isAttemptOutline(outline) || !input.isEngineAttempt(outline.id)) return empty;
  const cited = (outline.sourceContentUnitIds ?? []).map(String);
  const tasks = input.tasks.filter(
    (t) => !t.attempt && t.groupTitles?.length && cited.includes(t.unitId),
  );
  if (!tasks.length) return empty;
  const book = attemptBookTexts(input.evidence.unitTexts);
  const texts = new Map(cited.map((id) => [id, attemptText(book.get(id) ?? '')]));
  const printed = exerciseStatementEntries(
    cited,
    {
      unitTexts: texts,
      inlineQuestions: true,
      separateAppliedProblems: true,
      keyedParts: keyedExercisePartsOf(input.evidence.guide?.keyed ?? []),
    },
    undefined,
  );
  const lines = outline.keyPoints.map(flat);
  const result: string[][] = [];
  for (const question of questions) {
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
      result.push([]);
      continue;
    }
    const matches = printed.filter((item) => flat(item.statement) === stem);
    if (matches.length !== 1) return null;
    const { unitId, number } = matches[0]!;
    const records = tasks.filter(
      (t) =>
        t.unitId === unitId &&
        (t.taskId === unitId + '/' + number ||
          (!t.taskId &&
            new Set(printed.filter((p) => p.unitId === unitId).map((p) => p.number)).size === 1)),
    );
    if (!records.length) {
      if (tasks.some((t) => t.unitId === unitId && !t.taskId)) return null;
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
