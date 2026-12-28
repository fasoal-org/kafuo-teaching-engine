import type { TimingReview } from './timing-repair';
import type { SceneOutline } from '@/lib/types/generation';
import {
  walkWhiteboardContent,
  whiteboardMarkSelectors,
  whiteboardTargetIds,
  type WhiteboardBoardLink,
  type WhiteboardBoardView,
  type WhiteboardEpisodeContent,
  type WhiteboardMarkTarget,
} from '@openmaic/dsl';
import { flowWhiteboardEpisode } from './checker';
import { GUIDED_PAGE_HEIGHT } from './guided-page-layout';

/** The views of consecutive sections on one board width. */
function joinedViews(
  views: readonly Pick<WhiteboardBoardView, 'tops' | 'opens' | 'windows' | 'bottom'>[],
) {
  const windows = views.flatMap((view) => view.windows ?? []);
  return {
    tops: views.flatMap(({ tops }) => tops),
    ...(views.every(({ opens }) => opens) && { opens: views.flatMap(({ opens }) => opens!) }),
    ...(windows.length && { windows }),
    bottom: views.at(-1)!.bottom,
  };
}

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
    (o.pacing && o.pacing.examples.length !== count) ||
    !!o.pacing?.thinkingPauses?.length ||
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
      ...(o.pacing && {
        pacing: {
          ...(o.pacing.thinkingPauses && { thinkingPauses: [] }),
          targetDurationSeconds: o.pacing.examples[i]!.targetDurationSeconds,
          explanationDepth: o.pacing.examples[i]!.explanationDepth,
          focusOn: o.pacing.examples[i]!.focusOn,
          highlight: o.pacing.examples[i]!.highlight,
          examples: [o.pacing.examples[i]!],
        },
      }),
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
  const links: WhiteboardBoardLink[] = [];
  const versions = new Map<string, number>();
  for (const [i, { content, disputedCheck }] of parts.entries()) {
    const item = flowWhiteboardEpisode(content, placed, true);
    const name = (id: string) => item.program.episodeId + '-section' + i + '-' + id;
    const local = new Map<string, string>();
    const target = (id: string) => local.get(id) ?? earlier.get(id) ?? name(id);
    const rename = (part: WhiteboardMarkTarget) => {
      part.id = target(part.id);
      if (part.members) part.members = part.members.map(target);
    };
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
          op.op === 'mark'
            ? whiteboardMarkSelectors(op)
            : op.op === 'laser' && op.part
              ? [op.part]
              : [];
        for (const part of selectors) rename(part);
        if (op.op === 'spotlight' || op.op === 'laser' || op.op === 'transform')
          op.target = target(op.target);
        if (op.op === 'erase' && 'ids' in op) op.ids = op.ids.map(target);
        if (op.op === 'refer') op.ids = op.ids.map(target);
      }
    }
    for (const link of item.program.boardLinks?.links ?? []) {
      link.id = target(link.id);
      for (const source of link.sources) {
        rename(source.target);
        // Version 0 is ink of an earlier section. In one merged program that ink has the
        // version its own section left it at.
        source.versions = source.versions.map((version, k) =>
          version ? version : (versions.get(whiteboardTargetIds(source.target)[k]!) ?? 0),
        );
      }
      links.push(link);
    }
    for (const tone of item.program.boardView?.tones ?? []) {
      tone.id = target(tone.id);
      if (tone.part) rename(tone.part);
      for (const link of tone.links ?? []) link.id = target(link.id);
    }
    for (const layout of item.program.boardLayouts ?? [])
      layout.steps = Object.fromEntries(
        Object.entries(layout.steps).map(([id, places]) => [name(id), places]),
      );
    for (const view of [item.program.boardView, ...(item.program.boardLayouts ?? [])]) {
      for (const opener of view?.opens ?? []) {
        opener.step = name(opener.step);
        if (opener.sentence !== undefined) opener.sentence = name(opener.sentence);
      }
      for (const window of view?.windows ?? []) window.id = target(window.id);
    }
    walkWhiteboardContent(item.program.steps, ({ id, version }) => versions.set(id, version));
    // Revalidate the private check on assembly and replay so the teacher sees
    // the correct step number. The learner still receives only the pause.
    checks.push({ ...(disputedCheck ?? { think: true }), afterStepId: item.program.steps[0]!.id });
    for (const [id, qualified] of local) earlier.set(id, qualified);
    placed.push(item);
  }
  const first = placed[0]!;
  const program = {
    ...first.program,
    title,
    steps: placed.flatMap((p) => p.program.steps),
    ...(first.program.boardLinks && { boardLinks: { v: 1 as const, links } }),
  };
  if (program.guidedViewTops && placed.length > 1) {
    const tops = placed.flatMap((p) => p.program.guidedViewTops ?? []);
    if (
      placed.every((p) => p.program.guidedViewTops) &&
      tops.every((top, i) => Math.abs(top - tops[0]! - i * GUIDED_PAGE_HEIGHT) < 1e-6)
    )
      program.guidedViewTops = tops;
    else delete program.guidedViewTops;
  }
  // Every section already stands below the ones before it, at each width it is placed for.
  if (placed.length > 1 && program.boardView) {
    const views = placed.flatMap(({ program: { boardView } }) => boardView ?? []);
    const { boardLayouts } = program;
    delete program.boardLayouts;
    if (views.length !== placed.length) delete program.boardView;
    else {
      program.boardView = {
        ...views[0]!,
        tones: views.flatMap(({ tones }) => tones),
        ...joinedViews(views),
      };
      const layouts = (boardLayouts ?? []).flatMap((layout) => {
        const all = placed.flatMap(
          (part) => part.program.boardLayouts?.find(({ width }) => width === layout.width) ?? [],
        );
        if (all.length !== placed.length) return [];
        return {
          ...layout,
          ...joinedViews(all),
          steps: Object.assign({}, ...all.map(({ steps }) => steps)) as typeof layout.steps,
        };
      });
      if (layouts.length) program.boardLayouts = layouts;
    }
  }
  const reports = parts.flatMap((p) => p.reports);
  return JSON.stringify({
    ...first,
    program,
    checks,
    ...(reports.length ? { scientificIssueReports: reports } : {}),
  });
}
