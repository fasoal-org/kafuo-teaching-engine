import { whiteboardInstructionFeatures } from '@openmaic/generation';
import {
  whiteboardBoardViewError,
  whiteboardLayoutWhole,
  whiteboardProgramAt,
  type WhiteboardEpisodeContent,
  type WhiteboardProgram,
} from '@openmaic/dsl';
import type { SceneOutline } from '@/lib/types/generation';
import type { SourceVisualManifestEntry } from '@/lib/types/teaching-package';
import type { ConceptDiagram } from '../math-source-resolution';
import { westernDigits } from '../math-planner-items';
import { isFigure } from '../math-planner-board';
import { layoutBox } from './checker';
import { moveBoardTables, movePlace } from './board-view';
import { checkMeasuredEpisode } from './measured-layout';
import { CONCEPT_DIAGRAM_REVIEW } from './review-issues';

type Site = { step: number; op: number };

// Only a complete, explicit label list or closed range may recall a drawing.
// Do not confuse theorem numbers, measures, or an isolated label with a panel.
const digitNames = [
  'صفر',
  'واحد',
  'اثنين',
  'ثلاثة',
  'أربعة',
  'خمسة',
  'ستة',
  'سبعة',
  'ثمانية',
  'تسعة',
];
function spokenReference(p: WhiteboardProgram, d: ConceptDiagram) {
  if (d.purpose !== 'angles' || d.labels.length < 2) return;
  const names = d.labels.map((x) => '(?:' + x + '|' + digitNames[Number(x)] + ')');
  const sequence = names.join(String.raw`\s+و\s*`);
  const range = d.labels.every((x, i) => Number(x) === Number(d.labels[0]) + i)
    ? String.raw`|من\s+${names[0]}\s+إلى\s+${names.at(-1)}`
    : '';
  const re = new RegExp(
    String.raw`(?:الزوايا|الزاويتين|الزاويتان)\s+(?:${sequence}${range})(?![\p{L}\d]|\s+و\s*(?:${digitNames.join('|')}|\d))`,
    'u',
  );
  for (const [i, step] of p.steps.entries()) {
    for (const s of step.sentences) {
      const match = re.exec(westernDigits(s.text.replace(/[\u064b-\u065f\u0670ـ]/gu, '')));
      if (!match) continue;
      const word = match[0].split(' ')[0]!;
      if (s.text.split(word).length !== 2) continue;
      return { step: i, cue: { sentenceId: s.id, text: word, occurrence: 1 } };
    }
  }
}

function recall(
  p: WhiteboardProgram,
  prior: readonly WhiteboardEpisodeContent[],
  asset: SourceVisualManifestEntry,
  ref: NonNullable<ReturnType<typeof spokenReference>>,
) {
  const all = prior.flatMap((c) => c.program.steps.flatMap((s) => s.ops));
  const hits = all.filter((o) => o.op === 'image' && !o.crop && o.src === asset.servingPath);
  const picture = hits[0];
  if (hits.length !== 1 || picture?.op !== 'image') return false;
  const step = p.steps[ref.step]!;
  const position = step.sentences.findIndex((s) => s.id === ref.cue.sentenceId);
  const cueAt = step.sentences[position]!;
  const next = step.ops.findIndex((o) => {
    const cue = o.cue;
    if (!cue) return false;
    const n = step.sentences.findIndex((s) => s.id === cue.sentenceId);
    return (
      n > position ||
      (n === position && cueAt.text.indexOf(cue.text) > cueAt.text.indexOf(ref.cue.text))
    );
  });
  const index = next < 0 ? step.ops.length : next;
  const following = [
    ...all.slice(all.indexOf(picture) + 1),
    ...p.steps.slice(0, ref.step).flatMap((s) => s.ops),
    ...step.ops.slice(0, index),
  ];
  if (
    following.some(
      (o) =>
        o.op === 'erase' ||
        ('id' in o && o.id === picture.id) ||
        ('target' in o && o.target === picture.id && o.op === 'transform'),
    )
  )
    return false;
  if (
    step.ops.some(
      (o) =>
        o.op === 'refer' && o.ids.includes(picture.id) && o.cue?.sentenceId === ref.cue.sentenceId,
    )
  )
    return true;
  for (const layout of p.boardLayouts ?? []) {
    if (!whiteboardLayoutWhole(layout, p.steps)) return false;
    layout.steps[step.id]!.splice(index, 0, null);
  }
  step.ops.splice(index, 0, { op: 'refer', ids: [picture.id], cue: ref.cue });
  return !whiteboardBoardViewError(p);
}
// A printed prompt can name the complete set in plain Arabic ("الزوايا
// ١ و٢ و٣ و٤"). Require the whole list, not a theorem number or a subset.
function printedAngleList(text: string) {
  const list =
    /(?:الزوايا|للزوايا|الزاويتين|الزاويتان)\s+([0-9](?:(?:\s*[,،]\s*و?|\s+و)\s*[0-9])+)(?!\d|\s*[,،و]\s*\d)/u.exec(
      text,
    );
  return list?.[1]?.match(/\d/gu) ?? [];
}

export function allowConceptMedia(
  profile: string | undefined,
  initial: unknown,
  checks?: ReadonlyMap<
    string,
    { type: string; resume?: string; purpose?: string; durationMs?: number }
  >,
) {
  if (initial) return false;
  if (!checks?.size) return true;
  return (
    whiteboardInstructionFeatures(profile)?.scopedMathTeaching === true &&
    [...checks.values()].every(
      (hold) =>
        hold.type === 'pause' &&
        hold.purpose === 'thinking' &&
        hold.resume === 'auto' &&
        [5000, 10000, 15000].includes(hold.durationMs ?? 0),
    )
  );
}

// A protractor and its single angle can occupy adjacent rows. Do not
// take an angle from an unrelated example or guess between two names.
function splitProtractorReference(
  p: WhiteboardProgram,
  name: string,
  before = p.steps.length,
): Site | undefined {
  const candidates: Site[] = [];
  for (const [step, row] of p.steps.entries()) {
    if (step >= before) break;
    const text = row.ops.map((o) =>
      o.op === 'write' ? o.text : o.op === 'equation' ? o.latex : '',
    );
    if (!text.some((line) => /المنقلة/u.test(line))) continue;
    const names = new Set<string>();
    let first: number | undefined;
    text.forEach((line, i) => {
      for (const m of line.matchAll(/(?:\\angle|∠)\s*([A-Z]{3})(?![A-Za-z])/gu)) {
        names.add(m[1]!);
        first ??= i;
      }
    });
    if (first !== undefined && names.size === 1 && names.has(name)) {
      candidates.push({ step, op: first });
    }
  }
  return candidates.length === 1 ? candidates[0] : undefined;
}

function firstReference(p: WhiteboardProgram, d: ConceptDiagram): Site | undefined {
  for (const [step, s] of p.steps.entries()) {
    for (const [op, o] of s.ops.entries()) {
      if (o.op !== 'write' && o.op !== 'equation') continue;
      const text = westernDigits(o.op === 'write' ? o.text : o.latex);
      if (d.purpose === 'protractor') {
        if (
          d.angleName &&
          /المنقلة/u.test(text) &&
          /(?:\\angle|∠)\s*([A-Z]{3})(?![A-Za-z])/u.exec(text)?.[1] === d.angleName
        )
          return { step, op };
      } else {
        const labels = new Set(
          [...text.matchAll(/(?:\\angle\s*|∠\s*|\\\()(\d)(?!\d)/gu)].map((m) => m[1]),
        );
        if (!labels.size) for (const n of printedAngleList(text)) labels.add(n);
        if (
          labels.size === d.labels.length &&
          d.labels.every((l) => labels.has(l)) &&
          /زاوي|زوايا|\\angle|∠/u.test(text)
        )
          return { step, op };
      }
    }
  }
  if (d.purpose === 'protractor' && d.angleName) return splitProtractorReference(p, d.angleName);
}

// Only use an earlier, unambiguous reference to this same approved concept.
// No additional media is authorized here. A printed answer can follow the initial
// angle and instrument, or a spoken panel named with the given in one sentence.
function earlierReference(p: WhiteboardProgram, d: ConceptDiagram, printed: Site | undefined) {
  if (!printed) return;
  if (d.purpose === 'protractor' && d.angleName)
    return splitProtractorReference(p, d.angleName, printed.step);
  const spoken = spokenReference(p, d);
  if (spoken && spoken.step < printed.step) {
    const row = p.steps[spoken.step]!;
    const op = row.ops.findIndex(
      (o) =>
        (o.op === 'write' || o.op === 'equation') && o.cue?.sentenceId === spoken.cue.sentenceId,
    );
    if (op >= 0 && !row.ops.some((o) => o.op === 'image')) return { step: spoken.step, op };
  }
}

/** Reserve a band at the exact teaching cue. Translate only ink which has
 * not appeared yet. A board with an ambiguous split, partial placements,
 * or a time-dependent absolute transform stays untouched for staff review. */
function insert(p: WhiteboardProgram, site: Site, asset: SourceVisualManifestEntry, early = false) {
  const step = p.steps[site.step]!;
  const cue = step.ops[site.op]!.cue;
  const id = 'book-' + asset.id + '-' + p.episodeId;
  if (
    !cue ||
    !p.boardView ||
    !asset.width ||
    !asset.height ||
    p.steps.some((s) =>
      s.ops.some(
        (o) =>
          ('id' in o && o.id === id) ||
          (o.op === 'transform' &&
            !(
              o.kind === 'representation' &&
              'latex' in o &&
              typeof o.latex === 'string' &&
              Object.keys(o).every((k) => ['op', 'kind', 'target', 'latex', 'cue'].includes(k)) &&
              p.steps.some((row) =>
                row.ops.some((eq) => eq.op === 'equation' && eq.id === o.target),
              )
            )) ||
          ['erase', 'widget', 'connector', 'move'].includes(o.op),
      ),
    ) ||
    p.boardLayouts?.some((l) => !whiteboardLayoutWhole(l, p.steps))
  )
    return false;
  const suffix = (i: number, j: number) => i > site.step || (i === site.step && j >= site.op);
  const later = new Set(
    p.steps.flatMap((s, i) => s.ops.flatMap((o, j) => (suffix(i, j) && 'id' in o ? [o.id] : []))),
  );
  const ratio = asset.width / asset.height;
  let main;
  // Read every width before changing the main operation list.
  for (const view of [...(p.boardLayouts ?? []), p.boardView]) {
    if (!view.opens || !view.bottom) return false;
    const at = whiteboardProgramAt(p, view.width);
    let previous = -Infinity,
      next = Infinity;
    at.steps.forEach((s, i) =>
      s.ops.forEach((o, j) => {
        const b = 'id' in o && layoutBox(o);
        if (!b) return;
        if (suffix(i, j)) next = Math.min(next, b.y);
        else previous = Math.max(previous, b.y + b.height);
      }),
    );
    if (!Number.isFinite(next)) return false;
    // A new spoken step may begin in the other column beside earlier prose.
    // Move just the incoming step below that prose before reserving its image.
    const gap = previous > next + 3 ? Math.ceil(previous - next + 24) : 0;
    if (
      gap &&
      (!early ||
        site.op !== 0 ||
        view.tables?.length ||
        view.windows?.length ||
        at.steps.some((s) =>
          s.ops.some((o) => 'id' in o && !['mark', 'image', 'write', 'equation'].includes(o.op)),
        ))
    )
      return false;
    // Keep the instrument and its reading table in one viewport when
    // possible. Never shrink a diagram to fit a long tail of later steps.
    const room = view.height - (view.bottom - next) - 120;
    const limit = ratio > 1.8 && room >= 260 ? Math.min(room, 460) : 460;
    const w = Math.min(view.width - 88, 900, ratio * limit, asset.width * 1.18);
    const h = w / ratio;
    if (w < 180 || h < 100) return false;
    const dy = Math.ceil(h + 74) + gap;
    const y = Math.ceil(next + gap + 10);
    const placement = { x: (view.width - w) / 2, y, w, h };
    if ('steps' in view) {
      for (const [i, s] of p.steps.entries()) {
        const places = view.steps[s.id]!;
        view.steps[s.id] = places.map((v, j) => (v && suffix(i, j) ? movePlace(v, 1, 0, dy) : v));
      }
      view.steps[step.id]!.splice(site.op, 0, placement);
    } else {
      main = placement;
      p.steps.forEach((s, i) =>
        s.ops.forEach((o, j) => {
          if (suffix(i, j)) Object.assign(o, movePlace({ ...o }, 1, 0, dy));
        }),
      );
    }
    if (view.tables)
      for (const table of view.tables) {
        if (table.cells.some((c) => later.has(c.id) !== later.has(table.id))) return false;
        if (later.has(table.id)) table.columns = moveBoardTables([table], dy)[0]!.columns;
      }
    view.bottom += dy;
    const order = p.steps.flatMap((s) => s.sentences.map((t) => t.id));
    const target = order.indexOf(cue.sentenceId);
    if (target < 0) return false;
    const entries = view.opens.map((opening, i) => {
      const at = order.indexOf(
        opening.sentence ?? p.steps.find((s) => s.id === opening.step)?.sentences[0]?.id ?? '',
      );
      return { at, opening, top: view.tops[i]! + (at > target ? dy : 0) };
    });
    if (entries.some((e) => e.at < 0)) return false;
    const existing = entries.find((e) => e.at === target);
    const top = Math.max(view.tops[0]!, y - 44);
    if (existing && existing.at !== 0) existing.top = top;
    if (!existing && entries.every((e) => Math.abs(e.top - top) > 32))
      entries.push({
        at: target,
        top,
        opening: { step: step.id, sentence: cue.sentenceId },
      });
    entries.sort((a, b) => a.at - b.at);
    view.tops = entries.map((e) => e.top);
    view.opens = entries.map((e) => e.opening);
  }
  if (!main) return false;
  step.ops.splice(site.op, 0, {
    op: 'image',
    id,
    ...main,
    src: asset.servingPath,
    cue: { ...cue },
    alt: 'رسم الكتاب الأصلي',
  });
  return !whiteboardBoardViewError(p);
}

function matchingAssets(d: ConceptDiagram, assets: readonly SourceVisualManifestEntry[]) {
  return assets.filter(
    (a) =>
      a.id === d.imageId &&
      a.sha256 === d.sha256 &&
      a.pageNumber === d.page &&
      a.sourceContentUnitIds?.includes(d.unitId) &&
      a.sourceBlockIds?.includes(d.blockId) &&
      isFigure(a.servingPath, a),
  );
}

// Only engine-inserted, fully bound figures may extend an explanation's
// saved manifest. The planner and writer never receive these extra assets.
export function linkRestoredConcepts(
  outline: SceneOutline,
  content: WhiteboardEpisodeContent,
  diagrams: readonly ConceptDiagram[],
  assets: readonly SourceVisualManifestEntry[],
): SceneOutline {
  if (outline.type !== 'whiteboard-episode' || outline.teachingRole !== 'explanation')
    return outline;
  const program = content.program;
  const ids = new Set(outline.sourceFigureIds);
  for (const d of diagrams) {
    if (!d.imageId || !outline.sourceContentUnitIds?.includes(d.unitId)) continue;
    const matches = matchingAssets(d, assets);
    const asset = matches[0];
    if (!asset || matches.length !== 1 || assets.filter((a) => a.id === asset.id).length !== 1)
      continue;
    if (
      program.steps.some((step) =>
        step.ops.some(
          (o) =>
            o.op === 'image' &&
            !o.crop &&
            o.id === 'book-' + asset.id + '-' + program.episodeId &&
            o.src === asset.servingPath,
        ),
      )
    )
      ids.add(asset.id);
  }
  return ids.size === (outline.sourceFigureIds?.length ?? 0)
    ? outline
    : { ...outline, sourceFigureIds: [...ids] };
}

export async function restoreConceptDiagrams(
  content: WhiteboardEpisodeContent,
  diagrams: readonly ConceptDiagram[],
  assets: readonly SourceVisualManifestEntry[],
  prior: readonly WhiteboardEpisodeContent[],
) {
  const pending = new Set<string>();
  let current = content;
  for (const [index, d] of diagrams.entries()) {
    const matches = matchingAssets(d, assets);
    const site = firstReference(current.program, d);
    const asset = matches[0];
    if (
      !asset ||
      matches.length !== 1 ||
      diagrams.some(
        (other, i) =>
          i !== index &&
          (other.imageId === d.imageId ||
            (d.purpose === other.purpose &&
              [...d.labels].sort().join() === [...other.labels].sort().join())),
      )
    ) {
      pending.add(d.blockId);
      continue;
    }
    const earlier = earlierReference(current.program, d, site);
    if (
      earlier &&
      !current.program.steps.some((s) =>
        s.ops.some((o) => o.op === 'image' && o.src === asset.servingPath),
      )
    ) {
      try {
        const candidate = structuredClone(current);
        if (
          insert(candidate.program, earlier, asset, true) &&
          (await checkMeasuredEpisode(candidate, prior)).verdict === 'pass'
        ) {
          current = candidate;
          continue;
        }
      } catch {
        // Keep the original printed or recall path when the early layout is unsafe.
      }
    }
    if (!site) {
      const ref = spokenReference(current.program, d);
      if (ref) {
        try {
          const candidate = structuredClone(current);
          if (
            recall(candidate.program, prior, asset, ref) &&
            (await checkMeasuredEpisode(candidate, prior)).verdict === 'pass'
          ) {
            current = candidate;
            continue;
          }
        } catch {
          /* Unverified references stay with the teacher. */
        }
      }
      pending.add(d.blockId);
      continue;
    }
    if (
      current.program.steps
        .slice(0, site.step + 1)
        .some((s, i) =>
          s.ops.some(
            (o, j) =>
              o.op === 'image' &&
              o.src === asset.servingPath &&
              !o.crop &&
              (i < site.step || j <= site.op),
          ),
        )
    )
      continue;
    try {
      let candidate = structuredClone(current);
      let placed = insert(candidate.program, site, asset);
      // A split through the body of a frame is unsafe. Reserve the band
      // before that same frame, while its ink is still entirely in the future.
      // Keep the original example cue, not the earlier title cue.
      if (!placed) {
        const row = current.program.steps[site.step]!;
        const frame = row.ops.slice(0, site.op).findLastIndex((o) => o.op === 'rect');
        const reference = row.ops[site.op]!.cue;
        if (
          frame >= 0 &&
          reference &&
          !row.ops.slice(frame, site.op).some((o) => o.op === 'image')
        ) {
          candidate = structuredClone(current);
          placed = insert(candidate.program, { step: site.step, op: frame }, asset);
          if (placed) {
            const ops = candidate.program.steps[site.step]!.ops;
            const added = ops.splice(frame, 1)[0]!;
            added.cue = { ...reference };
            ops.splice(site.op, 0, added);
            for (const layout of candidate.program.boardLayouts ?? []) {
              const places = layout.steps[row.id]!;
              places.splice(site.op, 0, places.splice(frame, 1)[0]!);
            }
            placed = !whiteboardBoardViewError(candidate.program);
          }
        }
      }
      if (placed && (await checkMeasuredEpisode(candidate, prior)).verdict === 'pass') {
        current = candidate;
        continue;
      }
    } catch {
      /* Keep the validated original and request review of this block. */
    }
    pending.add(d.blockId);
  }
  return {
    content: current,
    issue: pending.size
      ? {
          code: CONCEPT_DIAGRAM_REVIEW,
          message:
            'راجع ظهور الرسم الأصلي وترقيمه مع الشرح. بلوكات المصدر ' + [...pending].join('، '),
        }
      : undefined,
  };
}
