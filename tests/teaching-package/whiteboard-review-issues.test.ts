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
  it('routes the ungraded pause to teacher and reviewer decisions tied to the edited solution', async () => {
    const { slidesNeedingRegeneration } = await import('@/lib/server/teaching-package/lifecycle');
    const scene = whiteboardEpisodeScene('b', 'st', 1);
    const code = 'WHITEBOARD_UNGRADED_CHECK';
    scene.generationIssues = [{ code, message: 'Review the calculation' }];
    expect(isBoardReviewIssue(scene, code)).toBe(false);
    scene.actions!.push({ type: 'pause', id: 'hold', resume: 'learner', purpose: 'thinking' });
    const version = {
      teachingMode: 'whiteboard',
      teachingModel: { key: 'g5', version: 'g5.v16' },
    } as const;
    const warnings = (gate: string) =>
      boardIssueWarnings({
        gate,
        version,
        scenes: async () => [scene],
      } as never);
    expect(slidesNeedingRegeneration([scene], [], version)).toEqual([]);
    const submit = await warnings('submit');
    expect(submit).toMatchObject([{ code, accepterRole: 'teacher', reasonRequired: true }]);
    expect(await warnings('approve')).toMatchObject([
      { code, accepterRole: 'reviewer', reasonRequired: true },
    ]);
    if (scene.content.type !== 'whiteboard-episode') throw new Error('fixture');
    Object.assign(scene.content.program.steps[0]!.ops[0]!, { latex: '2+3=5' });
    expect((await warnings('submit'))[0]!.scope.digest).not.toBe(submit[0]!.scope.digest);
    scene.generationIssues.push({ code: 'WHITEBOARD_LAYOUT_OVERLAP', message: 'overlap' });
    expect(slidesNeedingRegeneration([scene], [], version)).toMatchObject([
      { codes: ['WHITEBOARD_LAYOUT_OVERLAP'] },
    ]);
  });
  it('requires a teacher decision on provisional timing without demanding regeneration', async () => {
    const { slidesNeedingRegeneration } = await import('@/lib/server/teaching-package/lifecycle');
    const scene = whiteboardEpisodeScene('b', 'st', 1);
    const code = 'WHITEBOARD_TIMING_REVIEW';
    scene.generationIssues = [{ code, message: 'Check timing' }];
    const version = {
      teachingMode: 'whiteboard',
      teachingModel: { key: 'g5', version: 'g5.v16' },
    } as const;
    expect(slidesNeedingRegeneration([scene], [], version)).toEqual([]);
    const warnings = (gate: string) =>
      boardIssueWarnings({ gate, version, scenes: async () => [scene] } as never);
    expect(await warnings('submit')).toMatchObject([
      { code, accepterRole: 'teacher', reasonRequired: true },
    ]);
    expect(await warnings('approve')).toMatchObject([{ code, accepterRole: 'reviewer' }]);
    expect(isBoardReviewIssue({ ...scene, type: 'slide' } as AppScene, code)).toBe(false);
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
