// Repair at the action boundary, before narration, timings and the saved scene are made.
// Only a turn that the delivery judge can prove from the untouched episode is usable.
import { WHITEBOARD_UNGRADED_CHECK } from '@/lib/types/stage';
import type { SceneOutline } from '@/lib/types/generation';
import { checkEpisodes } from './math-planner-board';
import { embeddedHoldHost, embeddedHoldRecords, type EmbeddedHold } from './math-planner-holds';
import { episodeActions, type InteractiveEpisode } from './whiteboard-episode/questions';

export function restoreLearnerTurn(
  episode: InteractiveEpisode,
  sceneId: string,
  outlineId: string,
  outlines: readonly SceneOutline[],
  holds: readonly EmbeddedHold[],
  unitTextOf: Parameters<typeof embeddedHoldRecords>[3],
  guide: Parameters<typeof embeddedHoldRecords>[5],
): InteractiveEpisode {
  const steps = episode.content.program.steps;
  if (steps.length < 2 || steps.some((s) => !s.sentences.length)) return episode;
  const tasks = holds.filter((h) =>
    h.own
      ? checkEpisodes(outlines, h.unitId)[0]?.id === outlineId
      : embeddedHoldHost(outlines, h.unitId)?.id === outlineId,
  );
  if (tasks.length !== 1) return episode;
  const [task] = tasks;
  if (task!.own && checkEpisodes(outlines, task!.unitId).length !== 1) return episode;
  const judge = (candidate: InteractiveEpisode) =>
    embeddedHoldRecords(
      outlines,
      [{ outlineId, content: candidate.content, actions: episodeActions(sceneId, candidate) }],
      tasks,
      unitTextOf,
      undefined,
      guide,
    )[0];
  const original = judge(episode);
  if (original?.status !== 'not_held' || original.problem !== 'missing_pause') return episode;
  // Keep every existing activity. A timer may become learner-controlled at the
  // same boundary. Never change a different purpose or move ink across steps.
  let resolved: InteractiveEpisode | undefined;
  for (const step of steps.slice(0, -1)) {
    const at = episode.checks?.get(step.id);
    if (at && (at.type !== 'pause' || at.purpose !== 'thinking' || at.resume !== 'auto')) continue;
    const checks = new Map(episode.checks);
    checks.set(step.id, {
      type: 'pause',
      id: at?.id ?? 'wb-hold-' + sceneId,
      purpose: 'thinking',
      resume: 'learner',
    });
    const candidate = { ...episode, checks };
    const read = judge(candidate);
    if (read?.status !== 'stopped' || read.unproved || !read.solution) continue;
    if (resolved) return episode;
    resolved = candidate;
  }
  if (!resolved) return episode;
  return {
    ...resolved,
    questionWarning: episode.questionWarning ?? {
      code: WHITEBOARD_UNGRADED_CHECK,
      message: 'أُضيفت وقفة ليحاول الطالب بعد عرض السؤال وقبل الحل. راجعها قبل الإرسال.',
    },
  };
}
