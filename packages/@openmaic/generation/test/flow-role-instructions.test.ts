import { describe, expect, it } from 'vitest';

import {
  buildOutlinePrompt,
  flowInstructionsForRole,
  generateSceneActions,
  generateSceneContent,
  type AICallFn,
  type SceneFlowContext,
  type SceneOutline,
} from '../src/index.js';

/**
 * Verbatim g5.v12 subject-neutral core objective instructions (copied from
 * `zakrly-backend/app/modules/teaching_engine/domain/teaching_model_flows/g5_v12.py`),
 * with a realistic objective ref and statement filled in.
 */
const G5_V12_CORE_INSTRUCTIONS = [
  "For Learning Objective 260: 'يفسر تكون الأوزون في طبقة الستراتوسفير ويحسب تركيزه'.",
  "This objective is one part of the lesson. Teach the content units listed for it, every one, in the book's own order, following each unit's book kind and the lesson template; exercise units are not taught one by one (see below). Open the part with its first teaching slide, whose title names the part.",
  "For each key concept, explain it the way a teacher explains it to a weak student, one idea per slide (role explanation). Explain for an average student in everyday words, say why each step is done, give extra support exactly where a sign, symbol, direction or step is likely to trip the learner, and use short questions inside the explanation when they move it forward rather than as a fixed closing question. When the book prints a figure for the concept or for its first example, use the book's own figure and point to its parts while explaining; draw a new one only when the book has none. A listed unit with several paragraphs, or with headed sub-sections, gets one teaching slide per paragraph group, in book order. Each slide's keyPoints name that group's printed facts: numbers with their units, names, methods, lists and definitions. When the box holds two rules or ideas, each gets its own slide. The narration explains, in this order: WHAT it is (in everyday words, what the idea or rule does for us), its PARTS one by one while pointing at each (what each part is and what it tells us), and HOW TO USE it (every use the lesson needs, each shown on the book's own example or case). Open by saying in one or two sentences what the learner is about to learn. Then on each slide: (1) bridge from what the learner already knows, in one sentence: the previous lesson's idea, and the same idea from an earlier grade only when the book says the learner met it there, never an earlier-grade claim the book does not make; (2) state the idea, rule or law as the book does within the first minute of narration, then what every term or symbol in it stands for; (3) the graph or picture is required and is never replaced by a story: the book's own figure, or one drawn on the slide from the book's own example or data, pointed at while explaining; (4) show how to use it, step by step, on the book's own example or case. Short questions may carry the working forward inside the explanation; do not end every slide with a question; after a worked example the narration may invite the learner to pause and try the next item. An everyday story is optional and only closes the slide as an application or the check question, and only when it fits the book's own example unchanged; when the example would have to change or the story would make no sense, tell no story. Never add a step or case the slide does not teach. When the box teaches more than one rule, one short slide after them says when to use which, in at most two steps; it cites only the last of those rules' unit (a slide citing two ideas is split by the engine). Leave special cases to where the book teaches them. The example printed inside the box itself is shown on the concept's own slides and is not taught again; every worked example the book prints as its own still gets its own slide.",
  'For each worked example: its own slide (role worked_example), solved as the book solves it; never merge two examples.',
  "CHECKS: plan the book's checks (its try_it units) exactly as the CHECKS rule of the book-structured lesson sets them. A check's try-it slide states every item of the check verbatim, exactly as the book prints it, with no answer, no hint of the answer and no solving; the check's one solution slide solves and explains every item, in the book's order, each to a final answer from the given data, for a weak learner, saying why each step is done. For an item that asks to guess or predict («خمّن», «توقع») the solution gives a reasoned answer and says it is a prediction.",
  'VISIBLE WORKING: every solution writes each step a learner cannot see as its own visible line; a figure the reasoning uses is drawn or labelled. A solution that relies on a recalled fact restates it in one line where it is used.',
  "LESSON CONTENT RULES: use only the methods the cited book units use, and never bring in a method the book does not use. No two consecutive slides teach the same idea. Do not restate the previous slide; repeat an idea only by showing it in a new form (a diagram, the reverse process, a new case), never by saying the same sentence again. Each new term gets a definition box on the first slide that uses it: the term and the book's definition sentence, verbatim; a term the lesson relies on but the book never defines gets a one-line gloss the first time, and only then. Every supporting unit listed for this objective (something the book prints beside the lesson, for example a caution, a study tip, a real-life link, a main idea, a lab, an experiment, a critical-thinking question or a challenge problem) is taught where the book prints it; never skip one. Put a side note or definition on the slide of the element it explains, just before it is needed. A printed sidebar (a history note, a word's origin, a career link or a Vision 2030 link) is one short side note on the slide of the idea it is printed beside, said in a sentence or two from its printed text only, unless it prints its own questions; a supporting unit with its own task, questions or problem gets its own slide at its place in the book, next to the element it is attached to (an experiment printed before the idea it opens comes before that idea). That slide states the task, the questions or the problem as the book prints them, then answers or solves each one for a weak learner, step by step; for something the learner does (an experiment, a survey, a report) it explains what to do and what to look for, and it never invents a measurement, a result or a value the book does not print. The slide that carries a side note or a supporting unit cites that unit's id in its sources, next to the element's own id. A second key concept inside this part opens with its own teaching slide, whose title names it. A slide that holds only a title and one line teaches nothing: plan no such slide to open a part or a key concept.",
  "EXERCISES: only in the lesson's last objective, and only when the book map has exercise units: just before the closing slide, plan the exercises block exactly as the EXERCISES rule and the EXERCISES BLOCK of the book-structured lesson set it (its «تمارين» slide, which exercises go on which slide, their labels and their order). Each exercise slide states each of its items, then solves and explains every one for a weak learner, with compact visible working; the narration never reads an exercise's book number.",
  "Only in the lesson's last objective, end with one closing slide (role summary): the lesson's main ideas in two short lines. Pair valid and invalid cases where the book does. The book decides the slide count: no padding.",
  'Every teaching slide needs a meaningful visual that explains a relationship, process, comparison, structure or concrete idea from the textbook; never omit it and never use decorative filler. A structural slide that teaches nothing (the «تمارين» slide) needs none.',
].join(' ');

/** Verbatim g5.v12 MATH addendum (copied from `g5_v12.py`). */
const G5_V12_MATH_ADDENDUM = [
  "MATHEMATICS (this lesson's subject; these rules add to the ones above).",
  "KEY CONCEPT: WHAT it is says what the formula or rule does for us, and its PARTS say which parts change and which are fixed numbers, and what each tells us; HOW TO USE it shows every use the lesson needs on the box's own example, for example reading the slope and the intercept from an equation, and writing the equation from them. The opening sentence says, for example: a line's equation can be written in more than one form, each form is called a «صيغة», and which forms this lesson teaches. The bridge names, for example, the slope from the previous lesson, and an earlier-grade form only when the book says the learner met it there (for example «ص = م س + ب» from the third intermediate grade: «نفس الصيغة اللي أخذناها، بس بالحروف الإنجليزية: ص هي واي، س هي إكس، م هي إم، ب هي بي», with that earlier form also written on the slide). A formula is stated as the book does, then what every letter stands for. For a line, the graph shows the point where it crosses the y-axis, and how far it rises for each step to the right, and using it means: put the first point, move up or down by the rise and right by the run, then join the two points. An everyday story fits only when the box's own numbers, unchanged, are a real starting amount and a real change per step (for y = 3x + 8: a taxi meter that starts at 8 riyals and adds 3 riyals every kilometre); when the numbers would have to change or would make no sense (a negative fare), tell no story. When the box teaches more than one form of one formula, the short slide after them says when to use which form. Leave special cases (for example a vertical line, whose slope is undefined) to where the book teaches them.",
  "WORKED EXAMPLES: A part with no key concept states its decision rule on its first example slide, and every worked example and every check's solution applies the decision rule to a final answer. An example printed «من واقع الحياة» is still a worked example with its own slide.",
  'CHECKS: for an item that asks to guess or predict («خمّن», «توقع») give a reasoned number, say it is an estimate, then say whether the pattern can be expected to continue.',
  "VISIBLE WORKING: terms from an ordered named set (Hijri or Gregorian months, weekdays, letters) are numbered in full first (محرم = 1 … ذو الحجة = 12), the step is worked on the numbers, wrapping round the cycle, and the result is mapped back to its name; clock times are worked step by step in minutes, crossing noon (صباحًا → مساءً) explicitly; a recalled property (odd/even, whole or prime number, vertical or complementary angles, transitive equality) is stated in one line before it is used; a number pattern shows the difference or ratio between every pair of terms, then the rule, then the next term; an estimate from data shows the calculation the cited unit itself uses, then the estimate, then whether it can be relied on; an exercise slide's working stays compact (for example the months numbered in one line).",
  "LESSON CONTENT RULES: Before any counterexample, the slide states the claim (the conjecture) in full, verbatim from the book, then tests it. A conjecture made from data states what is expected next, then why the data support it. Say that examples do not prove a conjecture («الأمثلة لا تثبت») at most once in each lesson part, where it matters. A term the lesson relies on but the book never defines (for example «برهان») gets a one-line gloss the first time, and only then. The book's «قراءة الرياضيات» (MATH_READING) and «ربط المفردات» (VOCABULARY_LINK) units are taught where the book prints them, on the slide of the element they explain, and so is every «تنبيه!» or «إرشادات للدراسة» (STUDY_GUIDANCE) note: a rule or caution it states is taught there, never skipped. «تاريخ الرياضيات» (HISTORY_NOTE) is such a printed sidebar: one short side note on the slide of the idea it sits beside. The book's «لماذا؟» box (LESSON_OPENER) is never an opening story: it gets its own slide right after the first idea of the lesson that answers it, as that idea's application, on the case's own numbers and figure as the book prints them.",
  "CLOSING: the closing slide's two lines are the lesson's decision rules.",
].join(' ');

const G5_V12_MATH_INSTRUCTIONS = `${G5_V12_CORE_INSTRUCTIONS} ${G5_V12_MATH_ADDENDUM}`;

function makeSlideOutline(role: SceneOutline['contentRole'], title = 'طبقة الأوزون'): SceneOutline {
  return {
    id: `slide-${role ?? 'none'}`,
    type: 'slide',
    slideType: 'content',
    contentRole: role,
    title,
    description: `Teach ${title}`,
    keyPoints: [title],
    order: 2,
  };
}

describe('flowInstructionsForRole (Waves 3–4)', () => {
  it('explanation keeps opening, key concept, lesson content rules, visual rule; drops objective opener and other roles', () => {
    const out = flowInstructionsForRole(G5_V12_CORE_INSTRUCTIONS, 'explanation');
    expect(out).not.toContain('For Learning Objective 260');
    expect(out).toContain('This objective is one part of the lesson.');
    expect(out).toContain('For each key concept, explain it');
    expect(out).toContain('LESSON CONTENT RULES:');
    expect(out).toContain('Every teaching slide needs a meaningful visual');

    expect(out).not.toContain('For each worked example:');
    expect(out).not.toContain('CHECKS:');
    expect(out).not.toContain('VISIBLE WORKING:');
    expect(out).not.toContain('EXERCISES:');
    expect(out).not.toContain('end with one closing slide (role summary)');
  });

  it('worked_example keeps worked examples, checks, visible working, lesson content rules, exercises, visual rule; drops key concept & closing', () => {
    const out = flowInstructionsForRole(G5_V12_MATH_INSTRUCTIONS, 'worked_example');
    expect(out).not.toContain('For Learning Objective 260');
    expect(out).toContain('This objective is one part of the lesson.');
    expect(out).toContain('For each worked example:');
    expect(out).toContain('CHECKS:');
    expect(out).toContain('VISIBLE WORKING:');
    expect(out).toContain('EXERCISES:');
    expect(out).toContain('WORKED EXAMPLES:');
    expect(out).toContain('محرم = 1');
    expect(out).toContain('Every teaching slide needs a meaningful visual');

    expect(out).not.toContain('For each key concept, explain it');
    expect(out).not.toContain('KEY CONCEPT:');
    expect(out).not.toContain('taxi meter');
    expect(out).not.toContain('CLOSING:');
  });

  it('check_understanding keeps opening, checks, lesson content rules, visual rule; drops key concept, worked examples, visible working, exercises, closing', () => {
    const out = flowInstructionsForRole(G5_V12_CORE_INSTRUCTIONS, 'check_understanding');
    expect(out).not.toContain('For Learning Objective 260');
    expect(out).toContain('This objective is one part of the lesson.');
    expect(out).toContain('CHECKS:');
    expect(out).toContain('LESSON CONTENT RULES:');
    expect(out).toContain('Every teaching slide needs a meaningful visual');

    expect(out).not.toContain('For each key concept, explain it');
    expect(out).not.toContain('For each worked example:');
    expect(out).not.toContain('VISIBLE WORKING:');
    expect(out).not.toContain('EXERCISES:');
    expect(out).not.toContain('end with one closing slide (role summary)');
  });

  it('summary keeps opening, closing/summary, and visual rule; drops all teaching/example/exercise rules', () => {
    const out = flowInstructionsForRole(G5_V12_MATH_INSTRUCTIONS, 'summary');
    expect(out).not.toContain('For Learning Objective 260');
    expect(out).toContain('This objective is one part of the lesson.');
    expect(out).toContain('end with one closing slide (role summary)');
    expect(out).toContain(
      "CLOSING: the closing slide's two lines are the lesson's decision rules.",
    );
    expect(out).toContain('Every teaching slide needs a meaningful visual');

    expect(out).not.toContain('For each key concept');
    expect(out).not.toContain('For each worked example:');
    expect(out).not.toContain('VISIBLE WORKING:');
    expect(out).not.toContain('EXERCISES:');
    expect(out).not.toContain('taxi meter');
    expect(out).not.toContain('محرم = 1');
  });

  it('experiment 1 Dec 2026: the g5.v13 closing «(role summary) that gathers …» reaches the summary slide', () => {
    const v13Closing =
      "Only in the lesson's last objective, end with one closing slide (role summary) that gathers the whole lesson: each formal definition the lesson taught, in the book's wording and briefly, the lesson's laws or rules, and how these ideas connect; it re-solves no example and adds no new content.";
    const v13 = G5_V12_MATH_INSTRUCTIONS.replace(
      "Only in the lesson's last objective, end with one closing slide (role summary): the lesson's main ideas in two short lines.",
      v13Closing,
    );
    expect(v13).toContain('(role summary) that gathers');
    const summary = flowInstructionsForRole(v13, 'summary');
    expect(summary).toContain('how these ideas connect');
    expect(summary).not.toContain('EXERCISES:');
    // Other roles still drop it, and v12's colon form still works (above).
    expect(flowInstructionsForRole(v13, 'worked_example')).not.toContain('how these ideas connect');
    expect(flowInstructionsForRole(v13, 'explanation')).not.toContain('how these ideas connect');
  });

  it('fails safe: returns full text unchanged when role is undefined/unmapped or no known markers exist', () => {
    expect(flowInstructionsForRole(G5_V12_CORE_INSTRUCTIONS, undefined)).toBe(
      G5_V12_CORE_INSTRUCTIONS,
    );
    expect(flowInstructionsForRole(G5_V12_CORE_INSTRUCTIONS, 'orientation')).toBe(
      G5_V12_CORE_INSTRUCTIONS,
    );
    expect(flowInstructionsForRole(G5_V12_CORE_INSTRUCTIONS, 'activity')).toBe(
      G5_V12_CORE_INSTRUCTIONS,
    );
    const custom = 'Create exactly one short intro slide, the way a teacher opens the lesson.';
    expect(flowInstructionsForRole(custom, 'explanation')).toBe(custom);
  });
});

describe('rendered prompts: narration (Wave 3), slide writer (Wave 4), and planner', () => {
  const chemFlow: SceneFlowContext = {
    teachingModelKey: 'g5',
    teachingModelVersion: 'g5.v12',
    stageKey: 'outcome_visual_explanations',
    flowIndex: 1,
    instructions: G5_V12_CORE_INSTRUCTIONS,
  };
  const mathFlow: SceneFlowContext = {
    ...chemFlow,
    instructions: G5_V12_MATH_INSTRUCTIONS,
  };

  it('chemistry explanation narration has no math-only rules, drops objective opener, and preserves Flow header + authority rule', async () => {
    let capturedSystem = '';
    const aiCall: AICallFn = async (system) => {
      capturedSystem = system;
      return JSON.stringify([{ type: 'text', content: 'طيب خلونا نبدأ.' }]);
    };

    await generateSceneActions(makeSlideOutline('explanation'), { elements: [] } as never, aiCall, {
      flowContext: chemFlow,
      languageDirective: 'Teach in Arabic.',
    });

    expect(capturedSystem).toContain('Teaching Model: g5@g5.v12');
    expect(capturedSystem).toContain('Flow position:  outcome_visual_explanations (position 2)');
    expect(capturedSystem).toContain(
      'These instructions decide what this position teaches and when; they outrank',
    );
    expect(capturedSystem).toContain('For each key concept, explain it');
    expect(capturedSystem).not.toContain('For Learning Objective 260');
    expect(capturedSystem).not.toContain('taxi meter');
    expect(capturedSystem).not.toContain('محرم = 1');
    expect(capturedSystem).not.toContain('VISIBLE WORKING:');
    expect(capturedSystem).not.toContain('EXERCISES:');
  });

  it('slide writer (Wave 4) gets only its role paragraphs while planner keeps the full Flow text', async () => {
    let slideWriterUser = '';
    const aiCall: AICallFn = async (_system, user) => {
      slideWriterUser = user;
      return JSON.stringify({ elements: [], background: { type: 'solid', color: '#fff' } });
    };

    await generateSceneContent(makeSlideOutline('explanation'), aiCall, {
      flowContext: mathFlow,
      languageDirective: 'Teach in Arabic.',
    });

    expect(slideWriterUser).toContain('Teaching Model: g5@g5.v12');
    expect(slideWriterUser).toContain(
      'These instructions decide what this position teaches and when; they outrank',
    );
    expect(slideWriterUser).toContain('For each key concept, explain it');
    expect(slideWriterUser).not.toContain('For Learning Objective 260');
    expect(slideWriterUser).not.toContain('VISIBLE WORKING:');
    expect(slideWriterUser).not.toContain('محرم = 1');
    expect(slideWriterUser).not.toContain('EXERCISES:');

    // Planner (scene-outlines) keeps the FULL Flow instruction text unchanged.
    const plannerPrompt = buildOutlinePrompt(
      { requirement: 'درس معادلة المستقيم' },
      {
        teachingFlow: [
          {
            stage: 'outcome_visual_explanations',
            instructions: G5_V12_MATH_INSTRUCTIONS,
          },
        ],
      },
    );
    const plannerCombined = `${plannerPrompt.system}\n${plannerPrompt.user}`;
    expect(plannerCombined).toContain('For Learning Objective 260');
    expect(plannerCombined).toContain('taxi meter');
    expect(plannerCombined).toContain('محرم = 1');
    expect(plannerCombined).toContain('EXERCISES:');
    expect(plannerCombined).toContain('VISIBLE WORKING:');
  });
});
