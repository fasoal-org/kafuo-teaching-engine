import type { OutlineDiagnostic } from '@openmaic/generation';
import type { SceneOutline } from '@/lib/types/generation';
import { ATTEMPT_OUTLINE_SUFFIX, isAttemptOutline } from './attempt-quizzes';

type Row = Pick<SceneOutline, 'id' | 'type' | 'teachingStage'>;
export type AttemptOwner = (id: string) => boolean;

// V3 records who inserted each outline. Never trust the suffix alone or let an
// unrelated quiz inherit the position of a missing or moved solution.
export function isPracticePair(quiz: Row, solution: Row | undefined, owns: AttemptOwner) {
  if (!solution || !isAttemptOutline(quiz) || !owns(quiz.id)) return false;
  return (
    solution.type === 'whiteboard-episode' &&
    quiz.id === solution.id + ATTEMPT_OUTLINE_SUFFIX &&
    quiz.teachingStage?.key === solution.teachingStage?.key &&
    quiz.teachingStage?.flowIndex === solution.teachingStage?.flowIndex
  );
}

// Both the correction screen and the worker must validate the plan as it was
// BEFORE practice insertion. Keep the original indices for diagnostics and
// restore the untouched quizzes before graph, question, media and delivery checks.
export function planForValidation(
  outlines: readonly SceneOutline[],
  owner?: AttemptOwner | 'legacy',
) {
  const indices: number[] = [];
  const practice = new Set<number>();
  const ids = new Set<string>();
  const repeated = new Set<string>();
  for (const { id } of outlines) {
    if (ids.has(id)) repeated.add(id);
    ids.add(id);
  }
  for (const [index, entry] of outlines.entries()) {
    const next = outlines[index + 1];
    const injected =
      owner === 'legacy'
        ? isAttemptOutline(entry)
        : owner &&
          next &&
          !repeated.has(entry.id) &&
          !repeated.has(next.id) &&
          isPracticePair(entry, next, owner);
    if (injected) practice.add(index);
    else indices.push(index);
  }
  return {
    planned: indices.map((i) => outlines[i]!),
    practice,
    restore(normalized: readonly SceneOutline[]): SceneOutline[] {
      if (!practice.size) return [...normalized];
      const result = [...outlines];
      indices.forEach((index, i) => {
        result[index] = normalized[i]!;
      });
      return result.map((entry, i) => ({ ...entry, order: i + 1 }));
    },
    remap(diagnostics: OutlineDiagnostic[]): OutlineDiagnostic[] {
      if (!practice.size) return diagnostics;
      return diagnostics.map((d) => {
        const index = d.outlineIndex === undefined ? undefined : indices[d.outlineIndex];
        return index === undefined ? d : { ...d, outlineIndex: index };
      });
    },
  };
}
