import { describe, it, expect } from 'vitest';
import { whiteboardEpisodeScene } from '../fixtures/whiteboard-episode/episode-scene';
import { boardIssueWarnings } from '@/lib/server/teaching-package/whiteboard-episode/warning-source';
import {
  classifyBoardOpener,
  DERIVED_KEY_REVIEW,
  SYMBOL_REVIEW,
  isBoardReviewIssue,
} from '@/lib/server/teaching-package/whiteboard-episode/review-issues';
import type { AppScene } from '@/lib/types/stage';
import type { SceneOutline } from '@openmaic/generation';

describe('board review decisions', () => {
  it('classifies only an explicitly assigned opener and respects existing classifications', () => {
    const opener = {
      type: 'whiteboard-episode',
      teachingRole: 'orientation',
      teachingStage: { key: 'lesson_opener', flowIndex: 0 },
      teachingSkills: { primary: { skillId: 'explain' } },
    } as unknown as SceneOutline;
    expect(classifyBoardOpener(opener).teachingSkills?.classification).toBe('instructional');
    for (const item of [
      { ...opener, teachingSkills: undefined },
      { ...opener, teachingRole: undefined },
      classifyBoardOpener(opener),
    ]) {
      expect(classifyBoardOpener(item)).toBe(item);
    }
  });
  it('requires separate decisions and invalidates them when narration audio changes', async () => {
    const scene = whiteboardEpisodeScene('b', 'st', 1);
    scene.generationIssues = [
      { code: SYMBOL_REVIEW, message: 'listen' },
      { code: 'NARRATION_MISSING', message: 'missing' },
    ];
    const warnings = (gate: string, teachingMode = 'whiteboard') =>
      boardIssueWarnings({
        gate,
        version: { teachingMode, teachingModel: { key: 'g5', version: 'g5.v16' } },
        scenes: async () => [scene],
      } as never);
    expect(await warnings('submit', 'slides')).toEqual([]);
    const submit = await warnings('submit');
    expect(submit).toMatchObject([
      { code: SYMBOL_REVIEW, accepterRole: 'teacher', reasonRequired: true },
    ]);
    expect(await warnings('approve')).toMatchObject([
      { code: SYMBOL_REVIEW, accepterRole: 'reviewer', reasonRequired: true },
    ]);
    Object.assign(scene.actions![0]!, { audioId: 'new.mp3' });
    expect((await warnings('submit'))[0]!.scope.digest).not.toBe(submit[0]!.scope.digest);
  });
  it('never routes an invalid derived key or other question type to acceptance', () => {
    const q = {
      type: 'single',
      question: 'التالي؟',
      answer: ['a'],
      analysis: 'الفرق ثابت',
      options: ['a', 'b', 'c'].map((value) => ({ value, label: value })),
    };
    const quiz = {
      type: 'quiz',
      teachingStage: { key: 'outcome_check_understanding' },
      content: { type: 'quiz', questions: [q] },
    } as unknown as AppScene;
    expect(isBoardReviewIssue(quiz, DERIVED_KEY_REVIEW)).toBe(true);
    expect(isBoardReviewIssue(quiz, SYMBOL_REVIEW)).toBe(false);
    q.answer = ['missing'];
    expect(isBoardReviewIssue(quiz, DERIVED_KEY_REVIEW)).toBe(false);
  });
});
