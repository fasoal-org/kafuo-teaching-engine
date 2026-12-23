import { z } from 'zod';
import type { NormalizedLessonManifest } from './normalized-content-resource';
import type { NormalizedSourceImage } from './source-images';
import { checkHeadingsOf, taskSpanOf, continuesTask } from './math-planner-items';
import { ATTEMPT_OUTLINE_SUFFIX } from './attempt-quizzes';
import { hasTaskMarker } from './whiteboard-profile-coverage';

const id = z.string().min(1).max(160);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const layoutSchema = z.object({
  version: z.literal('math-layout-1'),
  inputDigest: digest,
  sourceSha256: digest,
  contentRevisionId: id,
  parseRunId: id,
  tasks: z
    .array(
      z.object({
        unitId: id,
        blockId: id,
        page: z.number().int().positive(),
        kind: z.enum(['question', 'example', 'check']),
        key: z.string().regex(/^\d{0,4}$/),
        status: z.enum(['linked', 'review']),
        visualIds: z.array(id).max(32),
        badges: z.array(id).max(16).optional(),
        supersedes: z.array(id).max(16).optional(),
        crop: z.object({ sha256: digest }).optional(),
      }),
    )
    .max(2000),
});
export type LayoutTask = {
  unitId: string;
  blockId: string;
  kind: 'question' | 'example' | 'check';
  key: string;
  status: 'linked' | 'review';
  figureIds: string[];
};

/** Bind private evidence to the already integrity-checked archive. Never trust a
 * provider's number as a runtime id. A crop needs staff review AND screening. */
export function readMathResolution(
  manifest: NormalizedLessonManifest,
  images: readonly NormalizedSourceImage[],
) {
  const parsed = layoutSchema.safeParse(manifest.mathResolution);
  if (!parsed.success) return;
  const evidence = parsed.data;
  if (
    evidence.sourceSha256 !== manifest.contentSource?.checksumSha256 ||
    evidence.contentRevisionId !== manifest.contentRevisionId ||
    evidence.parseRunId !== manifest.parseRunId
  )
    return;
  const visuals = new Map(manifest.visuals.map((v, i) => [v.id, { v, image: images[i] }]));
  const units = new Map(manifest.contentUnits.map((u) => [u.id, u]));
  const seen = new Set<string>();
  const excluded = new Set<string>();
  const tasks: LayoutTask[] = [];
  for (const row of evidence.tasks) {
    const { unitId, blockId, page, kind, key, status, visualIds, supersedes = [] } = row;
    const block = units.get(unitId)?.blocks?.find((b) => b.id === blockId);
    const identity = [unitId, kind, key].join('/');
    if (
      !block ||
      block.page !== page ||
      block.disposition !== 'included' ||
      seen.has(identity) ||
      (kind === 'example' ? key !== '' : Number(key) < 1) ||
      (status === 'linked' && visualIds.length !== 1)
    )
      return;
    seen.add(identity);
    for (const badge of row.badges ?? []) {
      const item = visuals.get(badge);
      if (
        !item?.image ||
        item.v.pageNumber !== page ||
        item.image.sha256 !== item.v.checksumSha256 ||
        !item.v.contentUnitIds?.includes(unitId)
      )
        return;
      excluded.add(item.image.id);
    }
    const figureIds: string[] = [];
    for (const ref of [...visualIds, ...supersedes]) {
      const pair = visuals.get(ref);
      if (
        !pair?.image ||
        pair.v.pageNumber !== page ||
        pair.image.sha256 !== pair.v.checksumSha256 ||
        pair.image.providerImageId !== (pair.v.providerVisualId ?? ref)
      )
        return;
      const { image, v } = pair;
      if (
        image.recoveredMathCrop &&
        (status !== 'linked' ||
          v.checksumSha256 !== row.crop?.sha256 ||
          ref !== 'math-crop-' + v.checksumSha256 ||
          v.sourceBlockId !== blockId ||
          !v.contentUnitIds?.includes(unitId))
      )
        return;
      if (supersedes.includes(ref)) {
        if (
          !row.crop ||
          status !== 'linked' ||
          !visuals.get(visualIds[0]!)?.image?.recoveredMathCrop
        )
          return;
        excluded.add(image.id);
      } else {
        if (status === 'review') excluded.add(image.id);
        figureIds.push(image.id);
      }
    }
    tasks.push({ unitId, blockId, kind, key, status, figureIds });
  }
  const owners = new Map<string, LayoutTask[]>();
  for (const task of tasks)
    if (task.status === 'linked')
      for (const ref of task.figureIds) {
        if (excluded.has(ref)) return;
        owners.set(ref, [...(owners.get(ref) ?? []), task]);
      }
  return { tasks, excluded, owners, inputDigest: evidence.inputDigest };
}

export function bindMathImage<T extends { id: string; sourceBlockIds?: readonly string[] }>(
  image: T,
  layout: ReturnType<typeof readMathResolution>,
): T {
  const links = layout?.owners.get(image.id);
  if (!links) return image;
  return {
    ...image,
    sourceContentUnitIds: [...new Set(links.map((t) => t.unitId))],
    sourceBlockIds: [...new Set([...(image.sourceBlockIds ?? []), ...links.map((t) => t.blockId)])],
  };
}

type TextBlock = { id: string; text?: string; blockType?: string; page?: number };
/** Keep the standard item parser as the single authority for task wording.
 * A separate, uniquely located teaching heading can close an ambiguous span. */
export function resolveQuestions(text: string, blocks: readonly TextBlock[] = []) {
  const headings = checkHeadingsOf(text);
  return headings.map(({ from, to }, index) => {
    const until = headings[index + 1]?.from ?? text.length;
    const passage = text.slice(to, until);
    let span = taskSpanOf(passage);
    if (!span?.exact) {
      for (const b of blocks) {
        const title = b.text?.trim();
        if (
          !title ||
          !/^(?:section_?header|heading|title)$/i.test(b.blockType ?? '') ||
          hasTaskMarker(title) ||
          continuesTask(title) ||
          !/^(?:تعريف|نظرية|مفهوم|مسلمة|ملاحظة|خاصية|تذكّر|Definition|Theorem)/iu.test(title)
        )
          continue;
        const at = text.indexOf(title);
        if (
          at <= to ||
          at >= until ||
          text.lastIndexOf(title) !== at ||
          text.slice(to, at).split('\n').at(-1)?.trim()
        )
          continue;
        const before = taskSpanOf(text.slice(to, at));
        if (
          !before?.exact ||
          text.slice(to + before.end, at).trim() ||
          hasTaskMarker(text.slice(at + title.length, until))
        )
          continue;
        span = { ...before, after: at - to };
        break;
      }
    }
    const end = span ? to + span.end : until;
    const references = blocks.flatMap((b) => {
      const words = b.text?.trim();
      if (!words) return [];
      const start = text.indexOf(words);
      return start >= 0 &&
        start === text.lastIndexOf(words) &&
        start < end &&
        start + words.length > from
        ? [{ blockId: b.id, page: b.page }]
        : [];
    });
    return { from, to, until, passage, span, end, references };
  });
}

/** An unverified question, its solution, and all board/quiz dependants stay
 * outside the draft. Missing attribution must not silently clear a debt. */
export function pendingMathScenes(
  units: readonly string[],
  outlines: readonly {
    id: string;
    sourceContentUnitIds?: readonly string[];
    prerequisiteQuizOutlineIds?: readonly string[];
  }[],
  predecessors: ReadonlyMap<string, readonly string[]>,
) {
  const pending = new Set<string>();
  if (!units.length) return pending;
  const missing = new Set(units);
  const affected = new Set(units);
  for (const outline of outlines) {
    for (const id of outline.sourceContentUnitIds ?? [])
      if (affected.has(String(id))) {
        pending.add(outline.id);
        missing.delete(String(id));
      }
  }
  if (missing.size) return new Set(outlines.map((o) => o.id));
  let size = -1;
  while (size !== pending.size) {
    size = pending.size;
    for (const { id, prerequisiteQuizOutlineIds = [] } of outlines) {
      if (
        pending.has(id + ATTEMPT_OUTLINE_SUFFIX) ||
        (id.endsWith(ATTEMPT_OUTLINE_SUFFIX) &&
          pending.has(id.slice(0, -ATTEMPT_OUTLINE_SUFFIX.length))) ||
        prerequisiteQuizOutlineIds.some((k) => pending.has(k)) ||
        predecessors.get(id)?.some((k) => pending.has(k))
      )
        pending.add(id);
    }
  }
  return pending;
}

/** Missing interior labels cannot be reconstructed from neighbouring values.
 * A standalone B is not sufficient proof of a missing A. */
export function hasMissingCheckParts(text: string) {
  const groups = new Map<string, Set<number>>();
  for (const m of text.matchAll(
    /(?:^|\s)(?:\(\s*(\d{1,3})\s*([A-H])\b|(\d{1,3})\s*([A-H])\s*\))/gu,
  )) {
    const n = m[1] ?? m[3]!;
    const letters = groups.get(n) ?? new Set<number>();
    letters.add((m[2] ?? m[4]!).charCodeAt(0));
    groups.set(n, letters);
  }
  return [...groups.values()].some(
    (g) => g.size > 1 && Math.max(...g) - Math.min(...g) + 1 > g.size,
  );
}
