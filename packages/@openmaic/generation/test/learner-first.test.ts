import { describe, expect, it } from 'vitest';

import type { PPTElement } from '@openmaic/dsl';
import type { AICallFn } from '@openmaic/generation';
import {
  LATIN_LETTER_READINGS,
  canvasKeyPoints,
  generateSceneActions,
  learnerFirstNarrationRules,
  learnerFirstSlideRules,
} from '@openmaic/generation';
import { learnerFirstSlideVars } from '../src/learner-first.js';
import { buildPrompt, PROMPT_IDS } from '../src/prompts/index.js';
import {
  AVERAGE_CHANGE_STEP,
  buildSlideNarrationRoleContext,
  buildSlideRoleContext,
  hiddenStepCatalogue,
  learnerFirstHiddenStepCatalogue,
} from '../src/slide-role-guidance.js';

describe('g5.v10 learner-first role guidance (W3)', () => {
  const solution = { contentRole: 'worked_example' } as never;

  it('drops the invented average-change method from the canvas guidance only on g5.v10', () => {
    const v8 = buildSlideRoleContext(solution, { visibleWorkingSteps: true }).roleGuidance ?? '';
    const v10 =
      buildSlideRoleContext(solution, { visibleWorkingSteps: true, learnerFirst: true })
        .roleGuidance ?? '';
    expect(v8).toContain('an average change');
    expect(v8).toContain(AVERAGE_CHANGE_STEP);
    expect(v10).not.toContain('an average change');
    expect(v10).not.toContain(AVERAGE_CHANGE_STEP);
    expect(v10).toContain('Use only the methods the textbook source uses.');
    expect(hiddenStepCatalogue()).toContain(AVERAGE_CHANGE_STEP);
    expect(learnerFirstHiddenStepCatalogue()).not.toContain(AVERAGE_CHANGE_STEP);
  });

  it("makes a solution slide's narration work every item only on g5.v10", () => {
    const v8 = buildSlideNarrationRoleContext(solution).roleGuidance ?? '';
    const v10 = buildSlideNarrationRoleContext(solution, { learnerFirst: true }).roleGuidance ?? '';
    expect(v8).toContain('Work the problem step by step');
    expect(v10).toContain('Work EVERY item this slide shows');
    expect(v10).not.toContain('Work the problem step by step');
  });
});
import { slideOutline } from './scene-fixtures.js';

/**
 * g5.v10 (learner-first plan W2/W3, owner decisions of 15 Nov 2026): the narration and
 * canvas rules reach a prompt only when `learnerFirst` is set; every other run renders
 * byte-identically (D-9 B).
 */

const ELEMENTS = [
  { id: 'title', type: 'text', content: '<p><strong>حل تحقق ٢</strong></p>' },
  { id: 'a', type: 'text', content: '<p>٢أ: ٢ + ٤ = ٦ عدد زوجي</p>' },
  { id: 'b', type: 'text', content: '<p>٢ب: AB = CD و CD = EF إذن AB = EF</p>' },
  {
    id: 'f',
    type: 'latex',
    latex: '1^2+2^2=1+4=5,\\quad 2^2+3^2=4+9=13 \\text{ (odd in both examples)}',
  },
] as unknown as PPTElement[];

const CONTENT = { elements: ELEMENTS, background: { type: 'solid' as const, color: '#fff' } };

function capture(): { call: AICallFn; prompts: Array<{ system: string; user: string }> } {
  const prompts: Array<{ system: string; user: string }> = [];
  const call: AICallFn = async (system, user) => {
    prompts.push({ system, user });
    return JSON.stringify([{ type: 'text', content: 'نشرح البنود.' }]);
  };
  return { call, prompts };
}

describe('g5.v10 learner-first prompts', () => {
  it('leaves the slide-actions and slide-content templates byte-identical without the flag', () => {
    const vars = { title: 'T', keyPoints: '1. K', description: 'D', elements: 'E' };
    const plain = buildPrompt(PROMPT_IDS.SLIDE_ACTIONS, vars)!;
    const off = buildPrompt(PROMPT_IDS.SLIDE_ACTIONS, {
      ...vars,
      hasLearnerFirstNarration: false,
    })!;
    expect(off.user).toBe(plain.user);
    expect(plain.user).not.toContain('Narration rules for this lesson');
    const content = buildPrompt(PROMPT_IDS.SLIDE_CONTENT, vars)!;
    expect(content.user).not.toContain('Slide rules for this lesson');
  });

  it('renders the rules under their own headings when set', () => {
    const vars = { title: 'T', keyPoints: '1. K', description: 'D', elements: 'E' };
    const actions = buildPrompt(PROMPT_IDS.SLIDE_ACTIONS, {
      ...vars,
      hasLearnerFirstNarration: true,
      learnerFirstNarrationRules: learnerFirstNarrationRules(),
    })!;
    expect(actions.user).toContain('Narration rules for this lesson');
    expect(actions.user).toContain('Explain EVERY item the slide shows');
    const content = buildPrompt(PROMPT_IDS.SLIDE_CONTENT, {
      ...vars,
      hasLearnerFirstSlide: true,
      learnerFirstSlideRules: learnerFirstSlideRules(),
    })!;
    expect(content.user).toContain('Slide rules for this lesson');
    expect(content.user).toContain('«التخمين:»');
  });

  it('states every owner rule in the narration and slide rules', () => {
    const narration = learnerFirstNarrationRules();
    expect(narration).toContain('spotlighting its element id');
    expect(narration).toContain('Never say "right" where the slide says "left"');
    expect(narration).toContain('A/a = «إيه»');
    expect(narration).toContain('«المتغير إن»');
    // Narration V3 IC-02/IC-04 (owner-agreed 29 Nov 2026, ported 2 Dec 2026): one image rule
    // for every subject; meaningful colours and line styles are explained, page placement is not.
    expect(narration).toContain(
      'For any image or diagram, spotlight it and explain its instructional meaning',
    );
    expect(narration).toContain(
      'Explain meaningful colours, arrows, directions, positions, line styles',
    );
    expect(narration).toContain(
      'ignore decoration and irrelevant page placement («في الزاوية السفلية»)',
    );
    expect(narration).not.toContain('In mathematics, explain an image or diagram');
    expect(narration).not.toContain('explained as mathematics');
    expect(narration).not.toContain('follow the element');
    expect(narration).toContain('Neither overrides the approved source on scientific content');
    expect(narration).toContain('س «سين»، ص «صاد»');
    expect(narration).not.toContain('«جزيء الأكسجين، أو اثنين»');
    expect(narration).toContain('say the claim itself in full');
    // Quality plan W4: a structural slide gets its own two rules, no definition box.
    const structural = learnerFirstSlideVars(true, true).learnerFirstSlideRules as string;
    expect(structural).toContain('Teach nothing here: no definition box');
    expect(structural).not.toContain('show a definition box');
    expect(learnerFirstSlideVars(false, true)).toEqual({});
    // Quality plan W3 (item 208, 15 Nov 2026).
    expect(narration).toContain('8:30 «الثامنة والنصف»');
    expect(narration).toContain('Never «ثمانية وثلاثين»');
    expect(narration).toContain('Never say «التخمين صحيح» because one or a few cases work');
    expect(narration).toContain('«صَفَر» with its vowels');
    expect(narration).toContain('«صاد» for y');
    const slide = learnerFirstSlideRules();
    expect(slide).toContain('«(س٣٥ في كتابك)»');
    expect(slide).toContain('definition box');
    expect(slide).toContain('average rate of change');
    expect(slide).toContain('states what is expected next');
    // Quality plans W4/W6 (item 208, 15 Nov 2026).
    expect(slide).toContain('add the last difference again');
    expect(slide).toContain('shows the whole cycle, numbered in order');
    expect(slide).toContain('segments or angles the item gives as equal are drawn equal');
    expect(slide).toContain('same book term on the try-it slide and on its solution slide');
    expect(slide).toContain('names every answer its item accepts');
    expect(slide).toContain('quotes a whole sentence of the book');
    expect(slide).toContain('a check item («تحقق من فهمك») keeps its own label');
    // Owner, 23 Nov 2026 (lessons 1-2 / 1-3): the book's logic notation and real tables.
    expect(slide).toContain('truth values as T and F and negation with a tilde');
    expect(slide).toContain('`\\sim p`');
    expect(slide).toContain('never «ص/خ», «صواب/خطأ», ¬ or `\\neg`');
    expect(slide).toContain('ONE table element with one cell per value');
    expect(slide).toContain(
      'plain text with the symbols themselves (∼p, p ∧ q, p → q), never LaTeX',
    );
    expect(structural).not.toContain('truth table');
    // Follow-up (item 208 slide 28 labelled Q11 «تمرين 1»): no local numbering.
    expect(slide).toContain('never restart at «تمرين ١» on a new slide');
    expect(slide).not.toContain('number it locally');
  });

  it('makes a try-it slide read its items and never solve them (review HIGH-2)', () => {
    const task = learnerFirstNarrationRules('check_understanding');
    expect(task).toContain('Read EVERY item the slide shows aloud');
    expect(task).toContain('never solve an item');
    expect(task).toContain('never steer the learner towards it');
    expect(task).not.toContain('to its final answer');
    expect(learnerFirstNarrationRules('worked_example')).toContain('to its final answer');
    expect(learnerFirstNarrationRules('practice')).toContain('never solve an item');
  });

  it('reads Latin letters by their English names (D-3 A)', () => {
    expect(LATIN_LETTER_READINGS.A).toBe('إيه');
    expect(LATIN_LETTER_READINGS.J).toBe('جيه');
    expect(LATIN_LETTER_READINGS.N).toBe('إن');
    expect(LATIN_LETTER_READINGS.X).toBe('إكس');
    expect(Object.keys(LATIN_LETTER_READINGS)).toHaveLength(26);
  });
});

describe('g5.v10 learner-first narration call', () => {
  it('keeps the planner key points, the 30-character formula cut and no rules without the flag', async () => {
    const { call, prompts } = capture();
    await generateSceneActions(slideOutline(), CONTENT, call, {});
    const user = prompts[0]!.user;
    expect(user).toContain('Caller owns dependencies');
    expect(user).toContain('Formula: 1^2+2^2=1+4=5,\\quad 2^2+3');
    expect(user).not.toContain('(odd in both examples)');
    expect(user).not.toContain('Narration rules for this lesson');
  });

  it('reads the canvas as key points, sees every formula whole and gets the rules', async () => {
    const { call, prompts } = capture();
    await generateSceneActions(slideOutline(), CONTENT, call, { learnerFirst: true });
    const user = prompts[0]!.user;
    expect(user).not.toContain('Caller owns dependencies');
    expect(user).toContain('٢ب: AB = CD و CD = EF إذن AB = EF');
    expect(user).toContain('(odd in both examples)');
    expect(user).toContain('Narration rules for this lesson');
  });

  it('turns the canvas into ordered key points (text, shape, table and LaTeX)', () => {
    expect(canvasKeyPoints(ELEMENTS)).toEqual([
      'حل تحقق ٢',
      '٢أ: ٢ + ٤ = ٦ عدد زوجي',
      '٢ب: AB = CD و CD = EF إذن AB = EF',
      '1^2+2^2=1+4=5,\\quad 2^2+3^2=4+9=13 \\text{ (odd in both examples)}',
    ]);
  });
});
