/**
 * Experiment C5.5 (owner, 1 Dec 2026): on g5.v13 the planner's answer may leave out what the
 * code fills — `languageDirective`, `id`, `order`, `teachingSkills` and, on a book-part run,
 * `teachingStage` — and the result carries them all the same. Without the g5.v13 switch (and,
 * for the stage, without the hook) every result is exactly as before.
 */
import { describe, expect, it } from 'vitest';

import { generateSceneOutlinesFromRequirements } from '../src/index.js';
import {
  stampableSkillRefs,
  unstampedSkillPositions,
  type OutlinePromptContext,
} from '../src/outline-generator.js';
import type { SceneOutline, TeachingFlowEntry } from '../src/outline-types.js';
import { G5_V13_PLANNER_FLOW, SERVER_REGISTER_DIRECTIVE } from './fixtures/g5-v13-planner-flow.js';

const FLOW: TeachingFlowEntry[] = [...G5_V13_PLANNER_FLOW];

/** The answer the g5.v13 prompt asks for: no languageDirective, id, order, stage or Skill. */
const opener = {
  type: 'slide',
  slideType: 'cover',
  contentRole: 'orientation',
  visualPlan: { mode: 'native' },
  title: 'مقدمة',
  description: 'افتح الدرس.',
  keyPoints: ['عنوان الدرس'],
};
const teach = (unit: string) => ({
  type: 'slide',
  slideType: 'content',
  contentRole: 'explanation',
  contentKind: 'concept',
  title: `شريحة ${unit}`,
  description: 'اشرح الفكرة.',
  keyPoints: ['فكرة'],
  visualPlan: { mode: 'native', diagram: { shows: 'رسم', teachingPoint: 'فكرة' } },
  sourceContentUnitIds: [unit],
});
const check = (unit: string) => ({
  type: 'quiz',
  title: 'تحقق',
  description: 'افحص الفهم.',
  keyPoints: ['نقطة'],
  sourceContentUnitIds: [unit],
  quizConfig: { questionCount: 2, difficulty: 'easy', questionTypes: ['single'] },
});
const OUTLINES = [
  opener,
  teach('2900'),
  teach('2901'),
  check('2901'),
  teach('2900'),
  check('2900'),
];
/** The flow position of each outline above, as the book-part map would assign it. */
const STAGES = [0, 1, 1, 2, 3, 4];

/** The hook a book-part run passes: the stage of each outline, from its position. */
const stageHook =
  (seen: Array<readonly SceneOutline[]> = []) =>
  (outlines: readonly SceneOutline[]): SceneOutline[] => {
    seen.push(outlines);
    return outlines.map(
      (outline, index): SceneOutline => ({
        ...outline,
        teachingStage: { key: FLOW[STAGES[index]!]!.stage, flowIndex: STAGES[index]! },
      }),
    );
  };

type Answer = Awaited<ReturnType<typeof generateSceneOutlinesFromRequirements>>;

const run = (
  outlines: Array<Record<string, unknown>>,
  context: OutlinePromptContext,
  top: Record<string, unknown> = {},
): Promise<Answer> =>
  generateSceneOutlinesFromRequirements(
    { requirement: 'Teach photosynthesis' },
    undefined,
    undefined,
    async () => JSON.stringify({ courseTitle: 'الضوء', outlines, ...top }),
    context,
  );

/** The data of a successful answer; a refusal fails the test with its message. */
const dataOf = (result: Answer) => {
  if (!result.success || !result.data) throw new Error(result.success ? 'no data' : result.error);
  return result.data;
};

const V13: OutlinePromptContext = {
  teachingFlow: FLOW,
  skillPolicy: true,
  lessonBudget: true,
  authoritativeLanguageDirective: SERVER_REGISTER_DIRECTIVE,
  assignPlanFields: stageHook(),
};

describe('the Skill the code stamps, per flow position', () => {
  it('is the required primary Skill where there is one, else the first preferred one', () => {
    expect([...stampableSkillRefs(FLOW)]).toEqual([
      [0, { skillId: 'understanding-by-design', version: 'v1' }],
      [1, { skillId: 'mathematics-academic-teaching', version: 'v4' }],
      [2, { skillId: 'feynman-learning', version: 'v2' }],
      [3, { skillId: 'mathematics-academic-teaching', version: 'v4' }],
      [4, { skillId: 'feynman-learning', version: 'v2' }],
    ]);
    expect(unstampedSkillPositions(FLOW)).toEqual([]);
  });

  it('leaves a position with neither one, one with no policy, or one with a required supporting rule, to the planner', () => {
    const flow: TeachingFlowEntry[] = FLOW.map((entry, index) => {
      if (index === 0) {
        return { ...entry, skillPolicy: { ...entry.skillPolicy!, preferred: [] } };
      }
      if (index === 2) {
        const { skillPolicy: _policy, ...rest } = entry;
        return rest;
      }
      if (index === 4) {
        return {
          ...entry,
          skillPolicy: {
            ...entry.skillPolicy!,
            required: [
              {
                role: 'supporting',
                scope: 'flow_position',
                skill: { skillId: 'learning-to-learn', version: 'v1' },
              },
            ],
          },
        };
      }
      return entry;
    });
    expect([...stampableSkillRefs(flow).keys()]).toEqual([1, 3]);
    expect(unstampedSkillPositions(flow)).toEqual([0, 2, 4]);
  });
});

describe('a g5.v13 answer without languageDirective, id, order, teachingSkills and teachingStage', () => {
  it('parses, and the result carries every one of them', async () => {
    const seen: Array<readonly SceneOutline[]> = [];
    const data = dataOf(await run(OUTLINES, { ...V13, assignPlanFields: stageHook(seen) }));
    // The server's directive stands in for the one not sent.
    expect(data.languageDirective).toBe(SERVER_REGISTER_DIRECTIVE);
    expect(data.courseTitle).toBe('الضوء');
    expect(data.outlines.map((outline) => outline.id)).toEqual([
      'scene_1',
      'scene_2',
      'scene_3',
      'scene_4',
      'scene_5',
      'scene_6',
    ]);
    expect(data.outlines.map((outline) => outline.order)).toEqual([1, 2, 3, 4, 5, 6]);
    // Every stage carrier is valid: the one outline check saw what the hook assigned.
    expect(data.diagnostics).toEqual([]);
    // The hook ran once, on the outlines after their id and order were set.
    expect(seen).toHaveLength(1);
    expect(seen[0]!.map((outline) => [outline.id, outline.order])).toEqual([
      ['scene_1', 1],
      ['scene_2', 2],
      ['scene_3', 3],
      ['scene_4', 4],
      ['scene_5', 5],
      ['scene_6', 6],
    ]);
  });

  it('keeps an id the model still sends', async () => {
    const data = dataOf(
      await run(
        OUTLINES.map((outline, index) => ({
          ...outline,
          ...(index === 2 ? { id: 'my_scene' } : {}),
        })),
        V13,
      ),
    );
    expect(data.outlines.map((outline) => outline.id)).toEqual([
      'scene_1',
      'scene_2',
      'my_scene',
      'scene_4',
      'scene_5',
      'scene_6',
    ]);
  });

  it("has each outline stamped with its position's Skill, instructional, with no supporting refs", async () => {
    const data = dataOf(await run(OUTLINES, V13));
    expect(data.outlines.map((outline) => outline.teachingSkills)).toEqual([
      {
        classification: 'instructional',
        primary: { skillId: 'understanding-by-design', version: 'v1' },
      },
      {
        classification: 'instructional',
        primary: { skillId: 'mathematics-academic-teaching', version: 'v4' },
      },
      {
        classification: 'instructional',
        primary: { skillId: 'mathematics-academic-teaching', version: 'v4' },
      },
      { classification: 'instructional', primary: { skillId: 'feynman-learning', version: 'v2' } },
      {
        classification: 'instructional',
        primary: { skillId: 'mathematics-academic-teaching', version: 'v4' },
      },
      { classification: 'instructional', primary: { skillId: 'feynman-learning', version: 'v2' } },
    ]);
  });

  it('replaces whatever the planner sent: another Skill, supporting refs, a non-instructional label', async () => {
    const sent = OUTLINES.map((outline, index) => {
      if (index === 1) {
        return {
          ...outline,
          teachingSkills: {
            classification: 'instructional',
            primary: { skillId: 'understanding-by-design', version: 'v1' },
            supporting: [{ skillId: 'social-emotional-learning', version: 'v1' }],
          },
        };
      }
      if (index === 3)
        return { ...outline, teachingSkills: { classification: 'non-instructional' } };
      return outline;
    });
    const data = dataOf(await run(sent, V13));
    expect(data.outlines[1]!.teachingSkills).toEqual({
      classification: 'instructional',
      primary: { skillId: 'mathematics-academic-teaching', version: 'v4' },
    });
    expect(data.outlines[3]!.teachingSkills).toEqual({
      classification: 'instructional',
      primary: { skillId: 'feynman-learning', version: 'v2' },
    });
  });

  it('reads the stage the hook assigned, so the hook runs before the one outline check', async () => {
    // The answer carries a wrong stage on one outline: the outline takes the Skill of the
    // stage the HOOK wrote, not of the one in the answer.
    const sent = OUTLINES.map((outline, index) => ({
      ...outline,
      ...(index === 1
        ? { teachingStage: { key: 'outcome_check_understanding', flowIndex: 4 } }
        : {}),
    }));
    const data = dataOf(await run(sent, V13));
    expect(data.outlines[1]!.teachingStage).toEqual({
      key: 'outcome_visual_explanations',
      flowIndex: 1,
    });
    expect(data.outlines[1]!.teachingSkills?.primary).toEqual({
      skillId: 'mathematics-academic-teaching',
      version: 'v4',
    });
  });
});

describe('without the g5.v13 switch, or without the hook, nothing changes', () => {
  it('g5.v12: the same answer is refused as today (no stage), and no Skill is stamped', async () => {
    const result = await run(OUTLINES, {
      teachingFlow: FLOW,
      skillPolicy: true,
      authoritativeLanguageDirective: SERVER_REGISTER_DIRECTIVE,
    });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(
      /^OUTLINE_TEACHING_FLOW_INVALID: outline #1 .*must carry teachingStage/,
    );
  });

  it("g5.v13 without the hook: the stage is still the planner's, and a missing one is refused as today", async () => {
    const { assignPlanFields: _hook, ...rest } = V13;
    const result = await run(OUTLINES, rest);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(
      /^OUTLINE_TEACHING_FLOW_INVALID: outline #1 .*must carry teachingStage/,
    );
  });

  it('a hook without the switch is never called, and the plan is exactly as before', async () => {
    // The planner sends everything, as the g5.v12 prompt asks.
    const withStage = OUTLINES.map((outline, index) => ({
      ...outline,
      id: `sent_${index + 1}`,
      order: index + 10,
      teachingStage: { key: FLOW[STAGES[index]!]!.stage, flowIndex: STAGES[index]! },
      teachingSkills: {
        classification: 'instructional',
        primary: { skillId: 'spiral-curriculum', version: 'v1' },
      },
    }));
    const base: OutlinePromptContext = { teachingFlow: FLOW, skillPolicy: true };
    let calls = 0;
    const hooked = await run(withStage, {
      ...base,
      assignPlanFields: (outlines) => {
        calls += 1;
        return stageHook()(outlines);
      },
    });
    expect(calls).toBe(0);
    expect(hooked).toEqual(await run(withStage, base));
    // order is the array position, an id sent is kept, and the Skill is the planner's own.
    expect(dataOf(hooked).outlines[0]!).toMatchObject({
      id: 'sent_1',
      order: 1,
      teachingSkills: { primary: { skillId: 'spiral-curriculum', version: 'v1' } },
    });
  });

  it('g5.v12 keeps a missing id random and a missing Skill missing', async () => {
    const withStage = OUTLINES.map((outline, index) => ({
      ...outline,
      teachingStage: { key: FLOW[STAGES[index]!]!.stage, flowIndex: STAGES[index]! },
    }));
    const data = dataOf(await run(withStage, { teachingFlow: FLOW }));
    expect(
      data.outlines.every(
        (outline) => !/^scene_\d+$/.test(outline.id) && outline.teachingSkills === undefined,
      ),
    ).toBe(true);
  });

  it("g5.v13 without a server directive still takes the planner's languageDirective", async () => {
    const { authoritativeLanguageDirective: _directive, ...rest } = V13;
    const data = dataOf(await run(OUTLINES, rest, { languageDirective: 'Teach in Arabic.' }));
    expect(data.languageDirective).toBe('Teach in Arabic.');
  });
});
