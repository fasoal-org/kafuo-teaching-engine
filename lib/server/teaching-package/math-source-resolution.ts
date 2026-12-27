import { z } from 'zod';
import type { NormalizedLessonManifest } from './normalized-content-resource';
import type { NormalizedSourceImage } from './source-images';
import { checkHeadingsOf, taskSpanOf, westernDigits, continuesTask } from './math-planner-items';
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
  tasks: z.array(z.unknown()).max(2000),
});
const conceptSchema = z.object({
  unitId: id,
  blockId: id,
  page: z.number().int().positive(),
  kind: z.literal('concept'),
  purpose: z.enum(['angles', 'protractor']),
  labels: z.array(z.string().regex(/^\d$/)).max(8),
  status: z.enum(['linked', 'review']),
  visualIds: z.array(id).max(1),
  crop: z.object({ sha256: digest }),
});
export type ConceptDiagram = Pick<
  z.infer<typeof conceptSchema>,
  'unitId' | 'blockId' | 'purpose' | 'labels' | 'page'
> & { imageId?: string; sha256: string; angleName?: string };
const taskSchema = z.object({
  unitId: id,
  blockId: id,
  page: z.number().int().positive(),
  kind: z.enum(['question', 'example', 'check']),
  key: z.string().regex(/^\d{0,4}$/),
  status: z.enum(['linked', 'review']),
  visualIds: z.array(id).max(32),
  badges: z.array(id).max(16).optional(),
  marginArt: z.array(id).max(1).optional(),
  pairedBlocks: z.tuple([id, id]).optional(),
  partBlocks: z.tuple([id, id, id, id]).optional(),
  triangles: z.tuple([z.string().regex(/^[A-Z]{3}$/), z.string().regex(/^[A-Z]{3}$/)]).optional(),
  supersedes: z.array(id).max(16).optional(),
  crop: z.object({ sha256: digest }).optional(),
  reviewedChoice: z.boolean().optional(),
});
export type LayoutTask = {
  unitId: string;
  blockId: string;
  kind: 'question' | 'example' | 'check';
  key: string;
  status: 'linked' | 'review';
  figureIds: string[];
  triangles?: readonly [string, string];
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
  const seen = new Map<string, LayoutTask>();
  const excluded = new Set<string>();
  const invalidUnitIds = new Set<string>();
  const tasks: LayoutTask[] = [];
  const concepts: ConceptDiagram[] = [];
  function quarantine(task: LayoutTask) {
    task.status = 'review';
    invalidUnitIds.add(task.unitId);
    for (const ref of task.figureIds) excluded.add(ref);
  }
  for (const raw of evidence.tasks) {
    // These belong to the board only. They are neither task anchors nor
    // candidates for the planner or the writer. Keep the screening boundary.
    if ((raw as { kind?: unknown } | null)?.kind === 'concept') {
      const parsed = conceptSchema.safeParse(raw);
      if (!parsed.success) continue;
      const { unitId, blockId, page, purpose, labels, crop, status, visualIds } = parsed.data;
      const unit = units.get(unitId);
      const block = unit?.blocks?.find(
        (b) => b.id === blockId && b.page === page && b.disposition === 'included',
      );
      if (
        !block ||
        !unit ||
        !['CONCEPT_EXPLANATION', 'REFERENCE', 'DEFINITION', 'THEOREM', 'POSTULATE'].includes(
          unit.role,
        )
      )
        continue;
      const expected = new Set(
        [...westernDigits(block.text ?? '').matchAll(/(?:\\angle|∠)\s*(\d)(?!\d)/gu)].map(
          (m) => m[1],
        ),
      );
      if (
        purpose === 'angles'
          ? labels.length < 2 ||
            new Set(labels).size !== labels.length ||
            labels.some((n) => !expected.has(n))
          : labels.length || !/المنقلة/u.test(block.text ?? '')
      )
        continue;
      const item: ConceptDiagram = { unitId, blockId, page, purpose, labels, sha256: crop.sha256 };
      if (purpose === 'protractor') {
        const names = new Set(
          [...(block.text ?? '').matchAll(/(?:\\angle|∠)\s*([A-Z]{3})(?![A-Za-z])/gu)].map(
            (m) => m[1],
          ),
        );
        if (names.size === 1) item.angleName = [...names][0];
      }
      const ref = visualIds[0],
        pair = ref && visuals.get(ref);
      if (
        status === 'linked' &&
        ref &&
        pair &&
        pair.image?.recoveredMathCrop &&
        pair.v.pageNumber === page &&
        pair.v.checksumSha256 === crop.sha256 &&
        pair.image.sha256 === crop.sha256 &&
        pair.image.providerImageId === ref &&
        ['math-crop-' + crop.sha256, 'math-crop-' + crop.sha256 + '-p' + page].includes(ref) &&
        pair.v.contentUnitIds?.includes(unitId) &&
        (pair.v.sourceBlockId === blockId || pair.v.blockIds?.includes(blockId))
      )
        item.imageId = pair.image.id;
      concepts.push(item);
      continue;
    }
    const parsedRow = taskSchema.safeParse(raw);
    if (!parsedRow.success) {
      const row = raw as Partial<z.infer<typeof taskSchema>> | null;
      if (typeof row?.unitId === 'string' && units.has(row.unitId)) invalidUnitIds.add(row.unitId);
      // A malformed row never releases other rows or the images it names.
      for (const refs of [row?.visualIds, row?.supersedes, row?.badges, row?.marginArt]) {
        if (Array.isArray(refs))
          for (const ref of refs) {
            const pair = visuals.get(ref);
            if (pair?.image) excluded.add(pair.image.id);
          }
      }
      if (!row?.unitId || !units.has(row.unitId)) {
        for (const im of images) excluded.add(im.id);
      }
      continue;
    }
    const row = parsedRow.data;
    const { unitId, blockId, page, kind, key, status, visualIds, supersedes = [] } = row;
    const block = units.get(unitId)?.blocks?.find((b) => b.id === blockId);
    const identity = JSON.stringify([unitId, kind, key]);
    const previous = seen.get(identity);
    const task: LayoutTask = { unitId, blockId, kind, key, status, figureIds: [] };
    const paired = row.pairedBlocks ?? row.partBlocks;
    // Require two distinct original blocks for the comparison, never two
    // arbitrary assets, reviewed crops, or a figure borrowed from another unit.
    const pairProven =
      paired &&
      !row.reviewedChoice &&
      (kind === 'check'
        ? checkHeadingsOf(block?.text ?? '').length === 1
        : units
            .get(unitId)
            ?.blocks?.some(
              (b) =>
                b.page === page &&
                b.disposition === 'included' &&
                /مثال\s*\d/u.test(westernDigits(b.text ?? '')),
            )) &&
      ((kind === 'example' && !row.partBlocks && paired.length === 2) ||
        (kind === 'check' && !row.pairedBlocks && paired.length === 4)) &&
      visualIds.length === paired.length &&
      new Set(paired).size === paired.length &&
      !row.crop &&
      !supersedes.length &&
      visualIds.every((ref, i) => {
        const found = visuals.get(ref);
        return (
          found &&
          !found.image?.recoveredMathCrop &&
          found.image?.sourceBlockIds?.includes(paired[i]!) &&
          found.v.sourceBlockId === paired[i] &&
          found.v.contentUnitIds?.length === 1 &&
          found.v.contentUnitIds[0] === unitId &&
          units
            .get(unitId)
            ?.blocks.some(
              (b) => b.id === paired[i] && b.disposition === 'included' && b.page === page,
            )
        );
      }) &&
      new Set(visualIds.map((ref) => visuals.get(ref)?.v.checksumSha256)).size === paired.length;
    if (
      kind === 'question' &&
      row.triangles &&
      new Set(row.triangles.join('')).size === 6 &&
      visualIds.length === 1 &&
      status === 'linked' &&
      (!row.crop || visuals.get(visualIds[0]!)?.image?.recoveredMathCrop)
    )
      task.triangles = row.triangles;
    let invalid =
      !!previous ||
      !block ||
      block.page !== page ||
      block.disposition !== 'included' ||
      (kind === 'example' ? key !== '' : Number(key) < 1) ||
      (status === 'linked' &&
        (!visualIds.length ||
          (visualIds.length !== 1 && !row.reviewedChoice && !pairProven) ||
          new Set(visualIds).size !== visualIds.length));
    if (previous) quarantine(previous);
    seen.set(identity, task);
    for (const ref of [...(row.badges ?? []), ...(row.marginArt ?? [])]) {
      const pair = visuals.get(ref);
      if (pair?.image) excluded.add(pair.image.id);
      if (
        !pair?.image ||
        pair.v.pageNumber !== page ||
        pair.image.sha256 !== pair.v.checksumSha256 ||
        !pair.v.contentUnitIds?.includes(unitId)
      )
        invalid = true;
    }
    for (const ref of [...visualIds, ...supersedes]) {
      const pair = visuals.get(ref);
      if (!pair?.image) {
        invalid = true;
        continue;
      }
      const { image, v } = pair;
      if (
        v.pageNumber !== page ||
        image.sha256 !== v.checksumSha256 ||
        image.providerImageId !== (v.providerVisualId ?? ref)
      )
        invalid = true;
      if (
        image.recoveredMathCrop &&
        (status !== 'linked' ||
          v.checksumSha256 !== row.crop?.sha256 ||
          ![
            'math-crop-' + v.checksumSha256,
            'math-crop-' + v.checksumSha256 + '-p' + page,
          ].includes(ref) ||
          !(v.sourceBlockId === blockId || v.blockIds?.includes(blockId)) ||
          !v.contentUnitIds?.includes(unitId))
      )
        invalid = true;
      if (supersedes.includes(ref)) {
        if (
          status !== 'linked' ||
          (!row.reviewedChoice &&
            (!row.crop || !visuals.get(visualIds[0]!)?.image?.recoveredMathCrop))
        )
          invalid = true;
        excluded.add(image.id);
      } else {
        if (status === 'review') excluded.add(image.id);
        task.figureIds.push(image.id);
      }
    }
    if (invalid) quarantine(task);
    if (units.has(unitId)) tasks.push(task);
  }
  const owners = new Map<string, LayoutTask[]>();
  for (const task of tasks) {
    if (task.status !== 'linked') continue;
    if (task.figureIds.some((ref) => excluded.has(ref))) {
      quarantine(task);
      continue;
    }
    for (const ref of task.figureIds) owners.set(ref, [...(owners.get(ref) ?? []), task]);
  }
  return { tasks, concepts, excluded, owners, invalidUnitIds, inputDigest: evidence.inputDigest };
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

/** The book sometimes places the item markers to the right of a formula.
 * Do not infer a boundary from a digit alone. The body must match whole
 * consecutive source blocks after the check heading, with no missing parts.
 * Normalisation below is for recognition only. Offsets use the original text. */
function expressionSpan(passage: string, blocks: readonly TextBlock[]) {
  const headings = blocks.filter((b) => b.text && checkHeadingsOf(b.text).length > 0);
  if (headings.length !== 1) return;
  const heading = blocks.indexOf(headings[0]!);
  if (blocks.slice(0, heading).some((b) => b.text?.trim())) return;
  const after = blocks.slice(heading + 1).filter((b) => b.text?.trim());
  let end = 0;
  const chunks: string[] = [];
  for (const block of after) {
    const raw = block.text!.trim();
    const line = westernDigits(raw).replace(/[\u064b-\u065f]/gu, '');
    const angle = /^\d{1,3}[A-H]\)\s+قياساتها (?:أقل|أكبر) من m\\angle \d+\.?$/u.test(line);
    const coords = /^\(-?\d+,\s*-?\d+\),\s*\(-?\d+,\s*-?\d+\)\s+\(\d{1,3}[A-H]\)?$/u.test(line);
    if (!angle && !coords && block.blockType?.toLowerCase() !== 'formula') break;
    if (!angle && !coords && (/\p{Script=Arabic}|[?؟…]/u.test(line) || !/[=^+(),&-]/u.test(line)))
      return;
    const at = end + (passage.slice(end).length - passage.slice(end).trimStart().length);
    if (!passage.startsWith(raw, at) || passage.lastIndexOf(raw) !== at) return;
    chunks.push(line);
    end = at + raw.length;
  }
  if (!chunks.length) return;
  const rest = passage.slice(end).trimStart();
  if (rest && !/^(?:يمكنك\s|تُ?سمى\s|تستعمل\s|إذا كانت المعادلة تمثل\s|العلاقات بين\s)/u.test(rest))
    return;
  if (rest && /(?:^|\n)\s*(?:\(?\d{1,3}[A-H]\b|[A-H]\)|أوجد|احسب|قارن|اكتب)/u.test(rest)) return;
  const labels: string[] = [];
  const body = chunks
    .join('\n')
    .replace(
      /\\(?:textbf|text)\{\((\d+[A-H])\)\}|\(\\mathbf\{(\d+[A-H])\}\)|(?:^|\s)\((\d+[A-H])\)?(?=\s|$)|(?:^|\n)(\d+[A-H])\)(?=\s)/gu,
      (_, a, b, c, d) => {
        labels.push(a ?? b ?? c ?? d);
        return ' ';
      },
    );
  if (!labels.length) {
    // A single numbered equation, never a factor or a function argument.
    if (chunks.length !== 1 || !/^[a-zA-Z]\s*=\s*[^=]+[0-9a-zA-Z]\s+\([1-9]\d{0,2}$/u.test(body))
      return;
  } else {
    const part = labels[0]!.slice(0, -1);
    if (
      !Number(part) ||
      labels.length < 2 ||
      labels
        .slice()
        .sort()
        .some((label, i) => label !== part + String.fromCharCode(65 + i))
    )
      return;
  }
  const plain = body
    .replace(/\s+\(\d+$/u, '')
    .replace(/\\(?:begin|end)\{(?:vmatrix|aligned)\}|\\(?:quad|qquad|frac|angle)\b/gu, '');
  if (
    /[a-zA-Z]{3,}|[=+\-^&\\]\s*$/mu.test(plain) ||
    plain.split('\n').some((line) => !/[a-zA-Z0-9]/u.test(line))
  )
    return;
  const stack: string[] = [];
  for (const c of plain) {
    if (c === '(' || c === '{') stack.push(c);
    if ((c === ')' && stack.pop() !== '(') || (c === '}' && stack.pop() !== '{')) return;
  }
  if (stack.length) return;
  const envs = body.match(/\\begin\{/gu)?.length ?? 0;
  const matrices = [...body.matchAll(/\\begin\{(vmatrix|aligned)\}([\s\S]*?)\\end\{\1\}/gu)];
  if (envs !== matrices.length || envs !== (body.match(/\\end\{/gu)?.length ?? 0)) return;
  for (const [, env, cells] of matrices) {
    const rows = cells!.split('\\\\');
    if (
      rows.length < 2 ||
      rows.some((row) =>
        env === 'vmatrix'
          ? row.split('&').length !== rows.length || row.split('&').some((v) => !v.trim())
          : !/=.+\d/u.test(row),
      )
    )
      return;
  }
  return { end, exact: true, ...(rest ? { after: passage.length - rest.length } : {}) };
}
/** Keep the standard item parser as the single authority for task wording.
 * A separate, uniquely located teaching heading can close an ambiguous span. */
export function resolveQuestions(text: string, blocks: readonly TextBlock[] = []) {
  const headings = checkHeadingsOf(text);
  return headings.map(({ from, to }, index) => {
    const until = headings[index + 1]?.from ?? text.length;
    const passage = text.slice(to, until);
    let span = taskSpanOf(passage);
    const proven =
      !span?.exact && headings.length === 1 && !text.slice(0, from).trim()
        ? expressionSpan(passage, blocks)
        : undefined;
    if (proven) span = proven;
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
    return {
      from,
      to,
      until,
      passage,
      span,
      end,
      references,
      ...(proven ? { blockEnd: end } : {}),
    };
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
  return pendingMathDependents(pending, outlines, predecessors);
}

/** A known assignment failure affects its paired solution and actual dependents,
 * not every exercise from a shared page or Content Unit. */
export function pendingMathDependents(
  affected: ReadonlySet<string>,
  outlines: readonly { id: string; prerequisiteQuizOutlineIds?: readonly string[] }[],
  predecessors: ReadonlyMap<string, readonly string[]>,
) {
  const pending = new Set(affected);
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
