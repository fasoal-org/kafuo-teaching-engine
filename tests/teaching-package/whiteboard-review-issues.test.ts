import { describe, it, expect } from 'vitest';
import { whiteboardEpisodeScene } from '../fixtures/whiteboard-episode/episode-scene';
import { boardIssueWarnings } from '@/lib/server/teaching-package/whiteboard-episode/warning-source';
import {
  BOARD_OUT_OF_BOUNDS,
  classifyBoardOpener,
  DERIVED_KEY_REVIEW,
  QUIZ_MATH_REVIEW,
  SYMBOL_REVIEW,
  isBoardReviewIssue,
  refreshEditedSpeechIssues,
} from '@/lib/server/teaching-package/whiteboard-episode/review-issues';
import type { AppScene } from '@/lib/types/stage';
import type { SceneOutline } from '@openmaic/generation';

describe('board review decisions', () => {
  const plan: SceneOutline = {
    id: 'episode-wb-1',
    type: 'whiteboard-episode',
    title: 'تكوين غاز الأوزون',
    description: '',
    order: 2,
    keyPoints: [],
  };
  const topic = { code: 'WHITEBOARD_TOPIC_REVIEW', message: 'راجع الموضوع' };
  function episode(text: string) {
    const scene = whiteboardEpisodeScene('b', 'st', 2);
    if (scene.type !== 'whiteboard-episode') throw new Error('fixture');
    scene.outlineId = plan.id;
    scene.title = plan.title;
    scene.generationIssues = [topic];
    const step = scene.content.program.steps[0]!;
    step.say = step.sentences[0]!.text = text;
    step.ops = [];
    const next = 'راجعوا الشكل.';
    scene.content.program.steps.push({
      id: 'step-wb-2',
      title: 'مراجعة',
      say: next,
      sentences: [{ id: 's2', text: next }],
      ops: [],
    });
    scene.actions = [{ id: 'speech', type: 'speech', text: text + ' ' + next }];
    return scene;
  }

  it('clears a corrected topic after a speech edit and keeps register review without stale excerpts', async () => {
    const saved = episode('شوفوا الشكل اللي قدامكم.');
    const symbol = { code: SYMBOL_REVIEW, message: 'راجع النطق' };
    saved.generationIssues = [
      topic,
      { code: 'WHITEBOARD_REGISTER_REVIEW', message: 'قديم' },
      {
        code: 'WHITEBOARD_DIALECT_NOTE',
        message: 'قديم',
        boardTargets: [
          { stepId: 'step-wb-1', message: 'قديم' },
          { stepId: 'step-wb-2', message: 'مستمر' },
        ],
      },
      symbol,
    ];
    const edited = episode('كيف يتكوّن الأوزون في طبقات الجو العليا؟');
    edited.generationIssues = saved.generationIssues;
    refreshEditedSpeechIssues(saved, edited, [plan]);
    expect(saved.generationIssues).toHaveLength(4);
    expect(saved.generationIssues[1]?.message).toBe('قديم');
    expect(edited.generationIssues).toContainEqual({
      code: SYMBOL_REVIEW,
      message: expect.stringContaining('نطق الرموز'),
    });
    expect(JSON.stringify(edited.generationIssues)).not.toContain('قديم');
    expect(edited.generationIssues[1]?.boardTargets?.[1]?.message).toBe('مستمر');
    const warnings = await boardIssueWarnings({
      gate: 'approve',
      version: { teachingMode: 'whiteboard', teachingModel: { key: 'g5', version: 'g5.v16' } },
      scenes: async () => [edited],
    } as never);
    expect(warnings.map(({ code }) => code)).toEqual([
      'WHITEBOARD_REGISTER_REVIEW',
      'WHITEBOARD_DIALECT_NOTE',
      SYMBOL_REVIEW,
    ]);
    expect(warnings[1]?.params?.steps).toBe('1, 2');
    const onlyTopic = episode('كيف يتكوّن الأوزون؟');
    refreshEditedSpeechIssues(saved, onlyTopic, [plan]);
    expect(onlyTopic.generationIssues).toBeUndefined();
  });

  it('hides legacy symbol debug notes and drops stale excerpts only from edited steps', async () => {
    const { boardReviewDetails } = await import('@/lib/whiteboard/review-details');
    const previous = episode('فيصبح سين يساوي أربعة.');
    const updated = episode('فيصبح إكس يساوي أربعة.');
    const message = 'learner-first narration check: سين';
    previous.generationIssues = [{ code: SYMBOL_REVIEW, message }];
    expect(boardReviewDetails(previous)).toEqual([
      { code: SYMBOL_REVIEW, message: expect.stringContaining('نطق الرموز') },
    ]);
    updated.generationIssues = previous.generationIssues;
    refreshEditedSpeechIssues(previous, updated);
    expect(JSON.stringify(updated.generationIssues)).not.toMatch(/learner-first|سين/);
    expect(updated.generationIssues).toMatchObject([{ code: SYMBOL_REVIEW }]);
    expect(previous.generationIssues[0]!.message).toBe(message);

    const current = { stepId: 'step-wb-2', message: 'راجع صاد' };
    updated.generationIssues = [
      {
        code: SYMBOL_REVIEW,
        message,
        boardTargets: [{ stepId: 'step-wb-1', message: 'راجع سين' }, current],
      },
    ];
    refreshEditedSpeechIssues(previous, updated);
    expect(boardReviewDetails(updated)).toEqual([
      { code: SYMBOL_REVIEW, step: 1, message: expect.stringContaining('نطق الرموز') },
      { code: SYMBOL_REVIEW, step: 2, message: current.message },
    ]);
    expect(JSON.stringify(updated.generationIssues)).not.toMatch(/learner-first|سين/);
  });

  it('falls back to a scene note for malformed register targets and keeps unaffected evidence', async () => {
    const saved = episode('شوفوا الشكل اللي قدامكم.');
    const edited = episode('كيف يتكوّن الأوزون؟');
    const invalid = [
      null,
      {},
      { stepId: 'removed', message: 'قديم' },
      { stepId: 'step-wb-2', opIndex: 5, message: 'قديم' },
    ];
    const valid = { stepId: 'step-wb-2', message: 'مستمر' };
    edited.generationIssues = [
      { code: 'WHITEBOARD_REGISTER_REVIEW', message: 'قديم', boardTargets: invalid as never },
      {
        code: 'WHITEBOARD_DIALECT_NOTE',
        message: 'قديم',
        boardTargets: [...invalid, valid] as never,
      },
    ];
    refreshEditedSpeechIssues(saved, edited, [plan]);
    expect(edited.generationIssues[0]?.boardTargets).toBeUndefined();
    expect(edited.generationIssues[1]?.boardTargets).toEqual([valid]);
    expect(JSON.stringify(edited.generationIssues)).not.toContain('قديم');
    const { boardReviewDetails } = await import('@/lib/whiteboard/review-details');
    expect(boardReviewDetails(edited)).toEqual([
      { code: 'WHITEBOARD_REGISTER_REVIEW', message: expect.stringContaining('بعد التعديل') },
      { code: 'WHITEBOARD_DIALECT_NOTE', step: 2, message: 'مستمر' },
    ]);
  });

  it('keeps existing marks without a verifiable correction in the final opening', () => {
    const saved = episode('شوفوا الشكل اللي قدامكم.');
    for (const text of ['لاحظوا الرسم.', 'Ozone', 'شوفوا '.repeat(30) + 'الأوزون']) {
      const edited = episode(text);
      refreshEditedSpeechIssues(saved, edited, [plan]);
      expect(edited.generationIssues).toEqual([topic]);
    }
    const edited = episode('كيف يتكوّن الأوزون؟');
    for (const plans of [
      undefined,
      [{ ...plan, id: 'other' }],
      [plan, plan],
      [{ ...plan, title: '' }],
    ]) {
      refreshEditedSpeechIssues(saved, edited, plans);
      expect(edited.generationIssues).toEqual([topic]);
    }
    const unchanged = structuredClone(saved);
    unchanged.generationIssues!.push({ code: 'WHITEBOARD_DIALECT_NOTE', message: 'unchanged' });
    const issues = unchanged.generationIssues;
    refreshEditedSpeechIssues(saved, unchanged, [plan]);
    expect(unchanged.generationIssues).toBe(issues);
  });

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
  it('preserves distinct findings under one scene decision and renews it when evidence changes', async () => {
    const { slidesNeedingRegeneration } = await import('@/lib/server/teaching-package/lifecycle');
    const { timingWarning } =
      await import('@/lib/server/teaching-package/whiteboard-episode/timing-repair');
    const scene = whiteboardEpisodeScene('b', 'st', 1);
    if (scene.content.type !== 'whiteboard-episode') throw new Error('fixture');
    const timing = timingWarning([{ step: 1, operations: [1, 2, 2] }], scene.content.program.steps);
    const version = {
      teachingMode: 'whiteboard',
      teachingModel: { key: 'g5', version: 'g5.v16' },
    } as const;
    scene.generationIssues = [
      timing,
      { code: 'WHITEBOARD_REGISTER_REVIEW', message: 'tone' },
      { code: 'WHITEBOARD_TOPIC_REVIEW', message: 'topic' },
    ];
    expect(slidesNeedingRegeneration([scene], [], version)).toEqual([]);
    const read = () =>
      boardIssueWarnings({ gate: 'submit', version, scenes: async () => [scene] } as never);
    const warnings = await read();
    expect(warnings).toHaveLength(3);
    expect(warnings[0]?.params).toMatchObject({ step: 1, count: 2 });
    timing.boardTargets!.splice(1);
    const changed = await read();
    expect(changed[0]?.scope.digest).not.toBe(warnings[0]?.scope.digest);
    expect(changed[1]?.scope.digest).toBe(warnings[1]?.scope.digest);
    expect(changed[0]?.params?.count).toBe(1);
    expect(JSON.stringify(changed)).not.toContain('src_wb_1');
    const { boardReviewDetails } = await import('@/lib/whiteboard/review-details');
    scene.content.program.steps[0]!.ops.reverse();
    expect(boardReviewDetails(scene)[0]).toMatchObject({ step: 1, opIndex: 1 });
    scene.content.program.steps[0]!.ops.pop();
    expect(boardReviewDetails(scene)[0]?.opIndex).toBeUndefined();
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
  it('routes a drawing past the board edge and an audited math quiz to decisions instead of regeneration', async () => {
    const { slidesNeedingRegeneration } = await import('@/lib/server/teaching-package/lifecycle');
    const board = whiteboardEpisodeScene('b', 'st', 1);
    board.generationIssues = [{ code: BOARD_OUT_OF_BOUNDS, message: 'past the edge' }];
    const quiz = {
      id: 'q',
      order: 2,
      type: 'quiz',
      title: 'تقويم',
      content: { type: 'quiz', questions: [] },
      generationIssues: [{ code: QUIZ_MATH_REVIEW, message: 'Q2 terminology' }],
    } as unknown as AppScene;
    const version = {
      teachingMode: 'whiteboard',
      teachingModel: { key: 'g5', version: 'g5.v16' },
    } as const;
    expect(slidesNeedingRegeneration([board, quiz], [], version)).toEqual([]);
    const warnings = (gate: string, mode: string = version.teachingMode) =>
      boardIssueWarnings({
        gate,
        version: { ...version, teachingMode: mode },
        scenes: async () => [board, quiz],
      } as never);
    expect(await warnings('submit')).toMatchObject([
      {
        code: BOARD_OUT_OF_BOUNDS,
        messageKey: 'teachingPackage.warnings.boardOutOfBounds',
        accepterRole: 'teacher',
        reasonRequired: true,
        scope: { sceneIds: ['b'] },
      },
      {
        code: QUIZ_MATH_REVIEW,
        messageKey: 'teachingPackage.warnings.boardQuizMathReview',
        accepterRole: 'teacher',
        reasonRequired: true,
        scope: { sceneIds: ['q'] },
      },
    ]);
    expect(await warnings('approve')).toMatchObject([
      { code: BOARD_OUT_OF_BOUNDS, accepterRole: 'reviewer' },
      { code: QUIZ_MATH_REVIEW, accepterRole: 'reviewer' },
    ]);
    // Slide packages keep both marks as regeneration blockers.
    expect(await warnings('submit', 'slide')).toEqual([]);
    expect(
      slidesNeedingRegeneration([board, quiz], [], { ...version, teachingMode: 'slide' }),
    ).toMatchObject([{ codes: [BOARD_OUT_OF_BOUNDS] }, { codes: [QUIZ_MATH_REVIEW] }]);
    // Each mark belongs to its own scene type.
    expect(isBoardReviewIssue(quiz, BOARD_OUT_OF_BOUNDS)).toBe(false);
    expect(isBoardReviewIssue(board, QUIZ_MATH_REVIEW)).toBe(false);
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

it('routes an unverified concept diagram to review of just its own board', async () => {
  const board = whiteboardEpisodeScene('b', 'st', 1);
  const code = 'WB_CONCEPT_DIAGRAM_REVIEW';
  board.generationIssues = [{ code, message: 'verify' }];
  const result = await boardIssueWarnings({
    gate: 'submit',
    version: { teachingMode: 'whiteboard', teachingModel: { key: 'g5', version: 'g5.v16' } },
    scenes: async () => [board, whiteboardEpisodeScene('other', 'st', 2)],
  } as never);
  expect(result).toMatchObject([
    {
      code,
      scope: { sceneIds: ['b'] },
      messageKey: 'teachingPackage.warnings.boardDiagramReview',
    },
  ]);
});
