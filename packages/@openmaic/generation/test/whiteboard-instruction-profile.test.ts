// Mathematics teaching experience plan (20 Dec 2026): the instruction profile
// table, the Planner text a profile changes, and the prompts it must never reach.
import { readFileSync } from 'node:fs';
import { describe, expect, test, vi } from 'vitest';
import {
  buildOutlinePrompt,
  generateSceneOutlinesFromRequirements,
  whiteboardInstructionFeatures,
  whiteboardInstructionProfiles,
  type AICallFn,
} from '@openmaic/generation';
import { plannerFlowView } from '../src/outline-generator.js';
import {
  mathFigures,
  mathPlannerOptions,
  mathPlanOutlines,
  mathRequirements,
  mathSource,
} from './fixtures/whiteboard-math-plan.js';

const board = { ...mathPlannerOptions, pdfText: mathSource, pdfImages: mathFigures };
const { teachingMode: _whiteboard, oneEpisodeMathChecks: _board, ...slide } = board;
const teachingProfiles = whiteboardInstructionProfiles().filter(
  (profile) => whiteboardInstructionFeatures(profile)!.teaching,
);
// The real g5.v16 mathematics objective Flow, as the Backend dispatches it.
const dispatchedFlow = (subject: string) =>
  readFileSync(
    new URL(`../../../../tests/fixtures/whiteboard-writer/g5-v16-${subject}.txt`, import.meta.url),
    'utf8',
  ).trimEnd();

describe('whiteboard instruction profiles', () => {
  test('reads no label and an unknown label as the baseline', () => {
    for (const label of [undefined, null, '', 'baseline', 'math-board-999', 'toString'])
      expect(whiteboardInstructionFeatures(label)).toBeUndefined();
  });

  test('keeps the mechanism rehearsal profile free of any feature', () => {
    expect(whiteboardInstructionFeatures('math-board-0')).toEqual({
      teaching: false,
      drawing: false,
      thinkingStops: false,
    });
    expect(whiteboardInstructionProfiles()[0]).toBe('math-board-0');
  });

  test('only ever adds features from one profile to the next', () => {
    const order = whiteboardInstructionProfiles().map(
      (profile) => whiteboardInstructionFeatures(profile)!,
    );
    for (const [index, features] of order.entries()) {
      const earlier = order[index - 1];
      if (!earlier) continue;
      for (const key of ['teaching', 'drawing', 'thinkingStops'] as const)
        expect(features[key] || !earlier[key], key).toBe(true);
    }
  });

  test('renders the baseline whiteboard Planner prompt without a label or with one that has no feature', () => {
    const baseline = buildOutlinePrompt(mathRequirements, board);
    for (const whiteboardInstructionProfile of ['math-board-0', 'math-board-999'])
      expect(
        buildOutlinePrompt(mathRequirements, { ...board, whiteboardInstructionProfile }),
      ).toEqual(baseline);
  });

  // Negative test N6: no profile, present or future, reaches the slide Planner.
  test('never changes the slide Planner prompt', () => {
    const baseline = buildOutlinePrompt(mathRequirements, slide);
    for (const whiteboardInstructionProfile of whiteboardInstructionProfiles())
      expect(
        buildOutlinePrompt(mathRequirements, { ...slide, whiteboardInstructionProfile }),
      ).toEqual(baseline);
  });
});

describe.each(teachingProfiles)('the whiteboard Planner under %s', (profile) => {
  const baseline = buildOutlinePrompt(mathRequirements, board);
  const prompt = buildOutlinePrompt(mathRequirements, {
    ...board,
    whiteboardInstructionProfile: profile,
  });

  test('opens on the book’s own question instead of an agenda', () => {
    expect(baseline.system).toContain(
      'The first teaching episode opens with the lesson title and a brief topic framing.',
    );
    expect(prompt.system).not.toContain('a brief topic framing');
    expect(prompt.system).toContain(
      "The first teaching episode opens with the lesson title, then the book's printed opening situation posed as a question, then what will be learned and why it is useful, without disclosing a result. Invent no story.",
    );
    // The printed hook keeps its priority and its later resolution (rule L33).
    expect(prompt.system).toContain(
      "Preserve the book's own opening question when the Flow calls for it, and resolve it at the appropriate later episode.",
    );
  });

  test('asks for beats as content and purpose, with the statement before its example', () => {
    expect(prompt.system).toContain(
      'Write each narration beat as the content to establish and its purpose, never as a finished sentence to recite.',
    );
    expect(prompt.system).toContain(
      'The statement comes before any example or plain-language meaning that depends on it.',
    );
  });

  // Phase 4 (P4-T01): an optional move is a plain note in `description`. It is never a
  // beat, so nothing downstream is obliged to perform it, and never a tag.
  test('lets an optional teaching move be noted in the description only', () => {
    expect(prompt.system).toContain(
      'An optional teaching move (a reassurance, a playful observation, a callback) may be noted in `description` in one plain sentence, never in a beat and never as a tag; a callback names the earlier line it relies on. A lesson may note none.',
    );
    expect(baseline.system).not.toContain('An optional teaching move');
  });

  // Phase 5 (P5-T01): board needs say the build order in the existing field. Only a
  // drawing profile is asked, and no board need can require a drawing.
  test('asks for the build order in board needs only when the profile draws', () => {
    const sentence =
      "Write each board need as what is built, in what order, and what the learner should notice. Ask for a figure to be drawn only when the source text states every relationship, label and marking in it; otherwise name the book's figure. A board need never requires a drawing.";
    expect(baseline.system).not.toContain(sentence);
    if (whiteboardInstructionFeatures(profile)!.drawing)
      expect(prompt.system.split(sentence)).toHaveLength(2);
    else expect(prompt.system).not.toContain(sentence);
  });

  // Code review fix CR-02 (owner decision): optional prediction stops are planned apart
  // from assigned learner tasks. Only a profile with thinking stops is told, in one
  // added paragraph; the dispatched prediction line of every Planner stays as it is.
  test('plans an optional prediction apart from an assigned task only when the profile has stops', () => {
    const sentence =
      "An optional prediction stop belongs only to an explanation episode that sets no learner task, and no episode needs one. An episode that sets or solves an assigned task plans that task's own attempt and no prediction beside it: the complete question, its givens and its figure come before the attempt, and every hint, method and solution after it.";
    const dispatched =
      'At the first meaningful choice or change of idea, consider a prediction within an allowed check before revealing the result.';
    expect(baseline.system).not.toContain(sentence);
    expect(baseline.system.split(dispatched)).toHaveLength(2);
    expect(prompt.system.split(dispatched)).toHaveLength(2);
    if (whiteboardInstructionFeatures(profile)!.thinkingStops)
      expect(prompt.system.split(sentence)).toHaveLength(2);
    else expect(prompt.system).not.toContain(sentence);
    expect(prompt.system).not.toMatch(/at least (?:one|two|\d+) (?:stop|prediction)/i);
  });

  // Rule L40: a beat that starts «اعرض …» or «قدّم … محاولة» would change how an
  // exercise outline is split into sections, and with it the saved section keys.
  test('never asks for beats that begin with a section-split marker', () => {
    const added = prompt.system
      .split('\n')
      .filter((line) => !baseline.system.split('\n').includes(line))
      .join('\n');
    expect(added).not.toMatch(/اعرض|قدّم|قدم|محاولة/u);
    expect(added).not.toMatch(/teaching-intent|\[open Q|\[beat:/);
  });

  test('adds no field, no self-check and no quota', () => {
    const fields = (text: string) => [...text.matchAll(/^\| `([^|]+)` \|/gm)].map((m) => m[1]);
    expect(fields(prompt.system)).toEqual(fields(baseline.system));
    expect(prompt.system).not.toMatch(/at least (one|two|three|\d+) (joke|prediction|drawing)/i);
    expect(prompt.user).toBe(baseline.user);
  });

  // Historical failures H01 and H08: a plan without `description`, and a quiz that
  // repeats an episode's figures, still finalise exactly as they do without a profile.
  test('finalises a plan with a missing description and cleans figures off a quiz', async () => {
    const outcome = async (whiteboardInstructionProfile?: string) => {
      const outlines = mathPlanOutlines().map((outline, index) => {
        const { description: _dropped, ...rest } = outline;
        return {
          ...rest,
          ...(index === 1 ? { description: null } : {}),
          ...(index === 2 ? { description: 7 } : {}),
          ...(outline.type === 'quiz' ? { sourceFigureIds: ['approved-slope-diagram'] } : {}),
        };
      });
      const model = vi.fn<AICallFn>(async () =>
        JSON.stringify({ courseTitle: 'ميل المستقيم', outlines }),
      );
      const result = await generateSceneOutlinesFromRequirements(
        mathRequirements,
        mathSource,
        mathFigures,
        model,
        {
          ...mathPlannerOptions,
          collectCorrectableIssues: true,
          ...(whiteboardInstructionProfile ? { whiteboardInstructionProfile } : {}),
        },
      );
      return {
        success: result.success,
        error: result.error,
        diagnostics: result.data?.diagnostics?.map(({ code, message }) => [code, message]),
        outlines: result.data?.outlines,
      };
    };
    const plain = await outcome();
    expect(await outcome(profile)).toEqual(plain);
  });
});

describe('the Planner’s view of the mathematics Flow', () => {
  const flow = dispatchedFlow('math');
  const view = plannerFlowView(flow);

  test('narrows the four clauses of the dispatched text, each found exactly once', () => {
    const warn = vi.fn();
    expect(plannerFlowView(flow, { warn } as never)).toBe(view);
    expect(warn).not.toHaveBeenCalled();
    expect(view).not.toContain('within the first minute of narration');
    expect(view).toContain(
      'state the idea, rule or law as the book does at its assigned point, right after the brief preparation,',
    );
    expect(view).toContain(
      'more than one rule that is new in this lesson and choosing between them is a real decision',
    );
    expect(view).toContain('plan no separate slide.');
    expect(view).not.toContain('a study tip, a real-life link, a main idea');
    // Code review fix CR-04: only the units the parts list marks may be left out. A link
    // that sets a task or prints teaching content stays in the never-skip list.
    expect(view).toContain(
      'for example a caution, a study tip, a real-life link unless the lesson parts list marks it "optional side note", a main idea,',
    );
    expect(view).not.toContain('is an optional side note:');
    // The dispatched rule of the link stays whole; the exception follows it.
    expect(view).toContain(
      '«الربط مع الحياة» (REAL_WORLD_LINK) is such a printed sidebar too: one or two lines, with the book\'s own numbers, on the slide of the exercise or idea it sits beside (cite its unit there); it never gets a slide of its own. Only a unit the lesson parts list marks "optional side note" may be left out, when it does not support that mathematics. A real-life link that sets a task, or that prints a definition, a summary, a caution or a study tip, is never left out.',
    );
  });

  test('keeps every other duty of the supporting-unit clause', () => {
    for (const duty of [
      'a caution, a study tip, a real-life link unless the lesson parts list marks it "optional side note", a main idea, a lab, an experiment, a critical-thinking question or a challenge problem) is taught where the book prints it; never skip one.',
      'a supporting unit with its own task, questions or problem gets its own slide',
      'a rule or caution it states is taught there, never skipped.',
      'every worked example the book prints as its own still gets its own slide',
      'MATH CHECKS (g5.v13): each book check (try_it unit) is ONE slide',
    ])
      expect(view, duty).toContain(duty);
  });

  test('leaves a clause as dispatched, with a note, when its literal is not there once', () => {
    const warn = vi.fn();
    const custom = 'Teach the concept. Teach the concept.';
    expect(plannerFlowView(custom, { warn } as never)).toBe(custom);
    expect(warn.mock.calls.map((call) => call[1].rule)).toEqual([
      'statement_after_preparation',
      'map_for_real_choices',
      'real_life_link_not_mandatory',
      'real_life_link_when_relevant',
    ]);
    // A clause that appears twice is ambiguous: it is left alone too.
    const doubled = flow + ' ' + flow;
    const noted = vi.fn();
    expect(plannerFlowView(doubled, { warn: noted } as never)).toBe(doubled);
    expect(noted).toHaveBeenCalledTimes(4);
  });

  test('reaches the whiteboard Planner of a profile only, and never changes the Flow itself', () => {
    const teachingFlow = mathPlannerOptions.teachingFlow!.map((entry) =>
      entry.stage === 'outcome_visual_explanations' ? { ...entry, instructions: flow } : entry,
    );
    const frozen = JSON.stringify(teachingFlow);
    const context = { ...board, teachingFlow };
    const baseline = buildOutlinePrompt(mathRequirements, context);
    expect(baseline.system).toContain('within the first minute of narration');
    for (const profile of teachingProfiles) {
      const prompt = buildOutlinePrompt(mathRequirements, {
        ...context,
        whiteboardInstructionProfile: profile,
      });
      expect(prompt.system).not.toContain('within the first minute of narration');
      expect(prompt.system).toContain('right after the brief preparation,');
      // The slide Planner of the same lesson reads the dispatched text.
      const { teachingMode: _mode, oneEpisodeMathChecks: _checks, ...slides } = context;
      expect(
        buildOutlinePrompt(mathRequirements, { ...slides, whiteboardInstructionProfile: profile })
          .system,
      ).toContain('within the first minute of narration');
    }
    expect(JSON.stringify(teachingFlow)).toBe(frozen);
  });

  // Negative test N6: the other subjects' Flows carry none of the mathematics literals
  // twice, and nothing here is ever called for them.
  test.each(['physics', 'chemistry', 'biology', 'arabic'])(
    'would only narrow clauses the %s Flow shares word for word',
    (subject) => {
      const other = dispatchedFlow(subject);
      const narrowed = plannerFlowView(other);
      expect(narrowed).not.toContain('Only a unit the lesson parts list marks');
    },
  );
});
