import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildCompleteScene, type OutlineDiagnostic } from '@openmaic/generation';
import type { AppScene } from '@/lib/types/stage';
import type { AppDocumentOutline } from '@/lib/document-store/persistence-types';
import { isQuizDefect, questionSourceWarnings, reviewQuizContent, sceneTypeFinding, unsupportedScenes, omitUnsupportedImages, planAdvice, reviewableSequence, teacherIssue, teacherPlannerFindings, type TeacherCode } from '@/lib/server/teaching-package/whiteboard-episode/teacher-review';
import { prepareTeacherBoard } from '@/lib/server/teaching-package/whiteboard-episode/prepare-teacher-board';
import { checkedQuestions } from '@/lib/server/teaching-package/whiteboard-episode/questions';
import { checkWhiteboardEpisode } from '@/lib/server/teaching-package/whiteboard-episode/checker';
import { boardSourceWarnings } from '@/lib/server/teaching-package/whiteboard-episode/board-source-warnings';
import { boardIssueWarnings } from '@/lib/server/teaching-package/whiteboard-episode/warning-source';
import { buildEpisodeDependencyGraph } from '@/lib/server/teaching-package/whiteboard-episode/dependencies';
import { pendingMathDependents } from '@/lib/server/teaching-package/math-source-resolution';
import { resolveGateWarnings } from '@/lib/server/teaching-package/gate-warnings';
import { validateExactTeachingFlow } from '@/lib/server/teaching-package/exact-flow';

const diagnostic = (code: string): OutlineDiagnostic =>
  ({ code, disposition: 'admin_correctable', message: code });
const sample = {
  type: 'whiteboard-episode' as const, formatVersion: 1 as const,
  program: {
    episodeId: 'a', lang: 'ar', title: 'عنوان',
    steps: ['فكّر في الإجابة.', 'خلينا نشوف الحل.'].map((say, i) => ({
      id: 's' + i, title: 'عنوان', say, sentences: [{ id: 'n' + i, text: say }], ops: [],
    })),
  },
};
describe('teacher decision per scene', () => {
  it('keeps structural and unknown errors closed', () => {
    for (const code of ['BOOK_COVERAGE_INCOMPLETE', 'AI_IMAGE_NOT_ALLOWED', 'CHECKS_MERGED',
      'SKILL_REQUIREMENT_UNSATISFIED', 'VISUAL_TEACHING_NOTE_MISSING'])
      expect(planAdvice(diagnostic(code), [])).toBeTruthy();
    for (const code of ['GROUNDING_UNKNOWN', 'SKILL_NOT_FOUND', 'POSITION_CARDINALITY',
      'SCENE_CONFIG_INVALID', 'ASSESSMENT_BINDING_INVALID', 'unknown'])
      expect(planAdvice(diagnostic(code), [])).toBeUndefined();
  });
  it('does not dispatch unsupported image requests or excuse mixed media errors', () => {
    const row = { id: 'a', type: 'whiteboard-episode', mediaGenerations: [{type:'image'}] } as never;
    expect(omitUnsupportedImages(row).mediaGenerations).toBeUndefined();
    expect(omitUnsupportedImages({type:'whiteboard-episode',mediaGenerations:[{type:'video'}]} as never)
      .mediaGenerations).toHaveLength(1);
    expect(isQuizDefect(diagnostic('GROUNDING_UNKNOWN'), {type:'quiz'} as never)).toBe(true);
    expect(isQuizDefect(diagnostic('GROUNDING_UNKNOWN'), row)).toBe(false);
  });
  it('provides an ungraded usable slot instead of an invalid quiz or invented answer', () => {
    for (const rtl of [true, false]) {
      const { questions } = reviewQuizContent(rtl);
      expect(questions).toMatchObject([{type:'short_answer',hasAnswer:false}]);
      expect(questions[0]).not.toHaveProperty('answer');
    }
    expect(questionSourceWarnings({
      unboundHoldUnitIds:['task','drawing'],
      embeddedHolds:[{unitId:'drawing',needsFigure:true,figureProven:false} as never],
    })).toEqual(['task']);
  });
  it('isolates an unsupported type and its dependents without rejecting the rest of the plan', () => {
    const plan = [{id:'intro',type:'whiteboard-episode'}, {id:'bad',type:'slide'},
      {id:'other',type:'quiz'}, {id:'after',type:'whiteboard-episode'}];
    const issues = [{...diagnostic('SCENE_TYPE_NOT_ALLOWED'),outlineId:'other'}];
    const ids = unsupportedScenes(plan as never, issues);
    expect([...ids]).toEqual(['bad','other']);
    expect(sceneTypeFinding(issues[0]!, plan[2] as never)).toBe(true);
    expect(sceneTypeFinding(diagnostic('OUTLINE_EPISODE_SEMANTICS_INVALID'))).toBe(false);
    expect(pendingMathDependents(ids, plan, new Map([['after',['bad']]])))
      .toEqual(new Set(['bad','other','after']));
  });
  it('keeps an essential board drawing, lesson integrity and missing dependencies hard', () => {
    const findings = [
      {code:'TASK_FIGURE_NOT_SHOWN',example:true}, {code:'LESSON_RECORD_CHANGED'},
      {code:'PRIVATE_REFERENCE_SHOWN'}, {code:'QUIZ_GATE_NOT_DELIVERED'},
      {code:'TASK_FIGURE_NOT_SHOWN'}, {code:'QUIZ_UNBOUND'},
    ].map(d => ({...d,blocking:true,outlineId:'s'}) as never);
    expect(teacherPlannerFindings(findings).map(d => d.blocking))
      .toEqual([true,true,true,true,false,false]);
  });
  it('leaves each question issue to the teacher on its own scene', () => {
    const problems = ['missing_pause','revealed_early','wrong_host','duplicate',
      'figure_not_shown','solution_missing','wrong_task'];
    const defects = problems.map(problem => ({
      code: 'EMBEDDED_CHECK_NOT_HELD', problem, blocking:true, sceneId:'s',
    } as never));
    const result = teacherPlannerFindings(defects);
    expect(result.map(r=>r.blocking)).toEqual(problems.map(() => false));
    expect(result.every(r=>r.sceneId==='s')).toBe(true);
  });
  it('only allows reordered stages when all required positions are present', () => {
    const flow = ['a', 'b'].map(stage => ({ stage, instructions: 'teach' }));
    const scenes = [1, 0].map((flowIndex, order) => ({
      id: 's' + order, order, teachingStage: { flowIndex, key: flow[flowIndex]!.stage },
    })) as AppScene[];
    expect(reviewableSequence(validateExactTeachingFlow(scenes, flow))).toBe(true);
    expect(reviewableSequence(validateExactTeachingFlow(scenes.slice(1), flow))).toBe(false);
  });
  it('removes internal tokens and unavailable images without touching approved images or ids', () => {
    const warnings = new Set<TeacherCode>();
    const step = { ...sample.program.steps[0], say: 'teachingSkills {{role}} راجع الزاوية',
      sentences: [{ id: 'contentRole', text: 'teachingSkills {{role}} راجع الزاوية' }],
      ops: [{ op: 'write', text: 'teachingStage مثال' }, { op: 'image', src: 'approved' },
        { op: 'image', src: 'https://invalid.example/image' }] };
    const body = JSON.stringify({ program: { steps: [step] } });
    const cooked = prepareTeacherBoard(body, new Set(['approved']), warnings);
    const clean = JSON.parse(cooked).program.steps[0];
    expect(clean.say).toBe('راجع الزاوية');
    expect(clean.sentences[0]).toEqual({ id: 'contentRole', text: clean.say });
    expect(clean.ops).toEqual([{ op: 'write', text: 'مثال' }, { op: 'image', src: 'approved' }]);
    expect(warnings).toEqual(new Set(['WB_REVIEW_DIRECTIONS', 'WB_REVIEW_IMAGE']));
    expect(prepareTeacherBoard('bad json', new Set(), warnings)).toBe('bad json');
  });
  it('flags missing ungraded thinking turns without manufacturing a graded answer', () => {
    const result = checkedQuestions(sample.program, [], {
      subject: 'MATH', required: false, items: [],
    }, false, 'math-board-36', true, undefined, true);
    expect(result.questionWarning?.code).toBe('WB_REVIEW_TURN');
    expect([...result.checks.values()].every(item => item.type === 'pause')).toBe(true);
  });
  it('holds only a broken assessment and its dependency chain', () => {
    const scenes = [{id:'q'}, {id:'work', prerequisiteQuizOutlineIds:['q']}, {id:'follow'}, {id:'next'}];
    expect(pendingMathDependents(new Set(['q']), scenes, new Map([['follow', ['work']]])))
      .toEqual(new Set(['q','work','follow']));
  });
  it('separates board clipping from invalid geometry', () => {
    function check(w: number) {
      const step = { ...sample.program.steps[0], ops: [{ op: 'rect', id: 'r', x: 2000, y: 55, w, h: 12 }] };
      return checkWhiteboardEpisode({ ...sample, program: { ...sample.program, steps: [step] } });
    }
    expect(check(15)).toMatchObject({ verdict:'pass', findings:[{code:'WHITEBOARD_OUT_OF_BOUNDS', severity:'warning'}] });
    expect(check(-1).verdict).toBe('fail');
  });
});
const file = process.env.TEACHER_REVIEW_212;
it.skipIf(!file)('checks the saved lesson 212 locally without invoking any writer or saving anything', async () => {
  const { scenes, outline } = JSON.parse(readFileSync(file!, 'utf8')) as { scenes: AppScene[], outline: AppDocumentOutline };
  const boards = scenes.filter(s => s.type === 'whiteboard-episode');
  const quizzes = scenes.filter(s => s.type === 'quiz');
  expect(boards.length).toBe(22);
  expect(quizzes.filter(s => !s.outlineId?.endsWith('-attempt'))).toHaveLength(2);
  const graph = buildEpisodeDependencyGraph(outline.outlines);
  const errors: string[] = [];
  for (const board of boards) {
    // The runtime composes every earlier board in play order, including independent ink.
    const predecessors = boards.flatMap(s => s.order < board.order && s.content.type === 'whiteboard-episode' ? [s.content] : []);
    const check = checkWhiteboardEpisode(board.content, { predecessors });
    errors.push(...check.findings.filter(f => f.severity === 'error').map(f => board.order + ':' + f.code));
  }
  console.log('lesson 212 saved board checks', {boards: boards.length, quizzes: quizzes.length, errors});
  for (const quiz of quizzes) {
    expect(quiz.content.questions.length).toBeGreaterThan(0);
    const entry = outline.outlines.find(o => o.id === quiz.outlineId)!;
    const ungraded = buildCompleteScene(entry, reviewQuizContent(true), [], quiz.stageId);
    expect(ungraded).toMatchObject({
      outlineId: quiz.outlineId, type:'quiz', teachingStage: quiz.teachingStage,
      content:{questions:[{hasAnswer:false,type:'short_answer'}]},
    });
    const finding = teacherPlannerFindings([{
      code:'QUIZ_ITEM_MISKEYED', blocking:true, outlineId:entry.id, sceneId:quiz.id, message:'key',
    }, {
      code:'QUIZ_GATE_NOT_DELIVERED', blocking:true, outlineId:'dependent',
      incompleteQuizId: entry.id, message:'dependency',
    }]);
    expect(finding).toMatchObject([{blocking:false,sceneId:quiz.id}]);
    const held = pendingMathDependents(new Set([quiz.outlineId!]), outline.outlines, graph.predecessorsByEpisodeId);
    expect(held.has(quiz.outlineId!)).toBe(true);
    expect(held.size).toBeLessThan(scenes.length);
  }
  const target = boards[6]!;
  const row = outline.outlines.find(o => o.id === target.outlineId)!;
  row.sourceFigureIds = [...(row.sourceFigureIds ?? []), 'missing-test-image'];
  const warnings = boardSourceWarnings('submit', scenes, outline, []).filter(w => w.scope.key === 'missing-test-image');
  expect(warnings).toHaveLength(1);
  expect(warnings[0]!.scope.sceneIds).toEqual([target.id]);
  target.generationIssues = [teacherIssue('WB_REVIEW_TURN')];
  const live = await boardIssueWarnings({
    gate:'submit', version:{ teachingMode:'whiteboard', teachingModel:{key:'g5', version:'g5.v16'} } as never,
    queryable: {} as never, scenes: async () => scenes,
  });
  const turn = live.find(w => w.code === 'WB_REVIEW_TURN')!;
  expect(turn.accepterRole).toBe('teacher');
  expect(turn.scope.sceneIds).toEqual([target.id]);
  expect(resolveGateWarnings([turn], [])[0]?.accepted).toBe(false);
  expect(resolveGateWarnings([turn], [{ ...turn, acceptanceId:'teacher' }])[0]?.accepted).toBe(true);
  expect(errors).toEqual([]);
});
