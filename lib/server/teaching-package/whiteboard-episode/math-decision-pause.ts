import { isWhiteboardEpisodeContent, whiteboardCueSpans } from '@openmaic/dsl';
import type { InteractiveEpisode } from './questions';
import { thinkingTimeMs } from './thinking-time';

// Repair a missing decision boundary before narration is assembled. Use an ordinary
// participation hold so replay, learner delivery and previews share the same clock.
export function separateMathDecision(
  episode: InteractiveEpisode,
  sceneId: string,
): InteractiveEpisode {
  if (
    episode.initialPause ||
    episode.checks?.size ||
    episode.questionWarning ||
    episode.timingReview?.length
  )
    return episode;
  const p = episode.content.program;
  if (!p.boardView) return episode;
  for (const [i, step] of p.steps.entries()) {
    for (const [j, sentence] of step.sentences.entries()) {
      const match = /^([^؟?]+[؟?]) ((?:لا|نعم|أيوه|ايوه|yes|no)(?=[\s،,؛;.!]).*)$/iu.exec(
        sentence.text,
      );
      if (!match) continue;
      const question = match[1]!.normalize('NFD').replace(/\p{M}/gu, '');
      if (
        !/^(?:(?:ف|و)?هل (?:نساوي|نجمع|نطرح|نضرب|نقسم|نستخدم|نطبق|نعوض|نقارن|نختار)|(?:do|should|can) we (?:add|subtract|divide|multiply|use|equate|substitute))\s/iu.test(
          question,
        )
      )
        continue;
      const content = structuredClone(episode.content);
      const program = content.program;
      const row = program.steps[i]!;
      const nextId = row.id + '-answer';
      const answerId = sentence.id + '-answer';
      const later = new Set(row.sentences.slice(j + 1).map((s) => s.id));
      const answer = match[2]!;
      const cut = match[1]!.length + 1;
      let split = row.ops.length;
      for (const [k, o] of row.ops.entries()) {
        const cue = o.cue;
        if (!cue) return episode;
        if (cue.sentenceId === sentence.id) {
          const spans = whiteboardCueSpans(sentence.text, cue.text);
          const span = spans[(cue.occurrence ?? 1) - 1];
          // Never reveal an equation or a mark from an ambiguous question cue.
          if (!span || span.start < cut) return episode;
          const index = whiteboardCueSpans(answer, cue.text).findIndex(
            (a) => a.start === span.start - cut,
          );
          if (index < 0) return episode;
          o.cue = { ...cue, sentenceId: answerId, occurrence: index + 1 };
        }
        if (later.has(o.cue!.sentenceId) || o.cue!.sentenceId === answerId)
          split = Math.min(split, k);
        else if (k >= split) return episode;
      }
      if (!split || split === row.ops.length) return episode;
      const tail = [{ ...sentence, id: answerId, text: answer }, ...row.sentences.slice(j + 1)];
      row.sentences = row.sentences.slice(0, j + 1);
      row.sentences[j]!.text = match[1]!;
      row.say = row.sentences.map((s) => s.text).join(' ');
      const next = {
        ...row,
        id: nextId,
        sentences: tail,
        say: tail.map((s) => s.text).join(' '),
        ops: row.ops.splice(split),
      };
      if (row.say + ' ' + next.say !== step.say) return episode;
      program.steps.splice(i + 1, 0, next);
      for (const view of [program.boardView!, ...(program.boardLayouts ?? [])]) {
        if ('steps' in view) {
          const places = view.steps[row.id];
          if (!places || view.steps[nextId]) return episode;
          view.steps[nextId] = places.splice(split);
        }
        for (const open of view.opens ?? []) {
          if (open.step !== row.id || !open.sentence) continue;
          if (open.sentence === sentence.id) open.sentence = answerId;
          if (open.sentence === answerId || later.has(open.sentence)) open.step = nextId;
        }
      }
      if (!isWhiteboardEpisodeContent(content)) return episode;
      return {
        ...episode,
        content,
        checks: new Map([
          [
            row.id,
            {
              type: 'pause',
              id: 'wb-decision-' + sceneId,
              purpose: 'thinking',
              resume: 'auto',
              allowContinue: true,
              durationMs: thinkingTimeMs.relationship,
            },
          ],
        ]),
      };
    }
  }
  return episode;
}
