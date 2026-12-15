import { createContext } from 'react';
import type { LoadedQuizAttemptState, QuizAttemptRecordInput } from './runtime';

// A grant-only editor can rehearse a quiz, but has no access to learner
// sessions. Keep the attempts only for the lifetime of this classroom page.
export function createEditorQuizPreview(stageId: string) {
  const attempts = new Map<string, LoadedQuizAttemptState>();
  let sequence = 0;
  const nextId = () => `preview:${stageId}:${++sequence}`;
  return {
    stageId,
    async load(sceneId: string): Promise<LoadedQuizAttemptState> {
      const attempt = attempts.get(sceneId) ?? { attemptId: nextId() };
      attempts.set(sceneId, attempt);
      return attempt;
    },
    async write(input: QuizAttemptRecordInput) {
      if (input.stageId !== stageId || attempts.get(input.sceneId)?.attemptId !== input.attemptId)
        return;
      if (input.startNewAttempt) {
        attempts.set(input.sceneId, { attemptId: nextId() });
        return;
      }
      attempts.set(input.sceneId, {
        attemptId: input.attemptId,
        state: {
          sessionId: input.attemptId,
          status: input.phase === 'reviewed' ? 'completed' : 'active',
          phase: input.phase,
          answers: input.answers,
          results: input.results,
        },
      });
    },
  };
}

export type EditorQuizPreview = ReturnType<typeof createEditorQuizPreview>;
// undefined while the classroom's access check is pending, null for normal sessions.
export const EditorQuizContext = createContext<EditorQuizPreview | null | undefined>(null);
