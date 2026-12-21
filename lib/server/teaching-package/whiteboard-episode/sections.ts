import type { TimingReview } from './timing-repair';
import type { SceneOutline } from '@/lib/types/generation';
import type { WhiteboardEpisodeContent } from '@openmaic/dsl';
import { flowWhiteboardEpisode } from './checker';
import { GUIDED_PAGE_HEIGHT } from './guided-page-layout';

// Never cut by character count. Require independent task introductions in
// both streams, one point and camera plan per task, and unique figure ownership.
export function exerciseSections(o: SceneOutline) {
  const {
    keyPoints: points = [],
    cameraNeeds: camera = [],
    boardNeeds: board = [],
    narrationBeats: beats = [],
  } = o;
  const count = points.length;
  if (
    o.type !== 'whiteboard-episode' ||
    o.teachingRole !== 'explanation' ||
    count < 3 ||
    camera.length !== count ||
    o.predecessorEpisodeIds?.length ||
    o.narrationPoints?.length ||
    o.sourceContentUnitIds?.length !== 1 ||
    /السابق|نفس الرسم|بناءً على|previous|same diagram|reuse/i.test(
      [...beats, ...board, ...camera].join(' '),
    )
  )
    return [];
  const starts = (rows: string[]) =>
    rows.flatMap((row, i) => (/^(?:اعرض|قدّم|present|show)\s/i.test(row.trim()) ? [i] : []));
  const a = starts(beats),
    b = starts(board);
  if (
    a.length !== count ||
    b.length !== count ||
    !a.every((i) => /محاول|تجربة|attempt|try it/i.test(beats[i]!))
  )
    return [];
  const result = points.map((point, i) => {
    const narrationBeats = beats.slice(i ? a[i] : 0, a[i + 1]);
    const boardNeeds = board.slice(i ? b[i] : 0, b[i + 1]);
    const text = [...narrationBeats, ...boardNeeds, point, camera[i]].join(' ');
    const sourceFigureIds = o.sourceFigureIds?.filter((id) => text.split(/[^\w-]+/).includes(id));
    return {
      ...o,
      keyPoints: [point],
      cameraNeeds: [camera[i]!],
      narrationBeats,
      boardNeeds,
      sourceFigureIds,
    };
  });
  return o.sourceFigureIds?.some(
    (id) => result.filter((s) => s.sourceFigureIds?.includes(id)).length !== 1,
  )
    ? []
    : result;
}

export interface SectionResult {
  timingReview?: TimingReview[];
  content: WhiteboardEpisodeContent;
  reports: unknown[];
  disputedCheck?: Record<string, unknown>;
}

// Merge in textbook order regardless of completion order. The ordinary
// episode parser, learner checks and measured layout run again after this.
export function mergeSections(parts: SectionResult[], title: string) {
  const placed: WhiteboardEpisodeContent[] = [];
  const earlier = new Map<string, string>();
  const checks: Record<string, unknown>[] = [];
  for (const [i, { content, disputedCheck }] of parts.entries()) {
    const item = flowWhiteboardEpisode(content, placed, true);
    const name = (id: string) => item.program.episodeId + '-section' + i + '-' + id;
    const local = new Map<string, string>();
    const target = (id: string) => local.get(id) ?? earlier.get(id) ?? name(id);
    for (const step of item.program.steps) {
      step.id = name(step.id);
      for (const sentence of step.sentences) sentence.id = name(sentence.id);
      for (const op of step.ops) {
        if ('id' in op) {
          local.set(op.id, name(op.id));
          op.id = name(op.id);
        }
        if ('cue' in op && op.cue) op.cue.sentenceId = name(op.cue.sentenceId);
        if (op.op === 'connector') {
          op.from = target(op.from);
          op.to = target(op.to);
        }
        const selectors =
          op.op === 'mark' ? [op.target, op.to] : op.op === 'laser' ? [op.part] : [];
        for (const part of selectors)
          if (part) {
            part.id = target(part.id);
            if (part.members) part.members = part.members.map(target);
          }
        if (op.op === 'spotlight' || op.op === 'laser' || op.op === 'transform')
          op.target = target(op.target);
        if (op.op === 'erase' && 'ids' in op) op.ids = op.ids.map(target);
        if (op.op === 'refer') op.ids = op.ids.map(target);
      }
    }
    // Revalidate the private check on assembly and replay so the teacher sees
    // the correct step number. The learner still receives only the pause.
    checks.push({ ...(disputedCheck ?? { think: true }), afterStepId: item.program.steps[0]!.id });
    for (const [id, qualified] of local) earlier.set(id, qualified);
    placed.push(item);
  }
  const first = placed[0]!;
  const program = { ...first.program, title, steps: placed.flatMap((p) => p.program.steps) };
  if (program.guidedViewTops && placed.length > 1) {
    const tops = placed.flatMap((p) => p.program.guidedViewTops ?? []);
    if (
      placed.every((p) => p.program.guidedViewTops) &&
      tops.every((top, i) => Math.abs(top - tops[0]! - i * GUIDED_PAGE_HEIGHT) < 1e-6)
    )
      program.guidedViewTops = tops;
    else delete program.guidedViewTops;
  }
  const reports = parts.flatMap((p) => p.reports);
  return JSON.stringify({
    ...first,
    program,
    checks,
    ...(reports.length ? { scientificIssueReports: reports } : {}),
  });
}
