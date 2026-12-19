// Mathematics teaching experience plan (20 Dec 2026): the instruction profile
// table and the prompts a profile must never reach.
import { describe, expect, test } from 'vitest';
import {
  buildOutlinePrompt,
  whiteboardInstructionFeatures,
  whiteboardInstructionProfiles,
} from '@openmaic/generation';
import {
  mathFigures,
  mathPlannerOptions,
  mathRequirements,
  mathSource,
} from './fixtures/whiteboard-math-plan.js';

const board = { ...mathPlannerOptions, pdfText: mathSource, pdfImages: mathFigures };
const { teachingMode: _whiteboard, oneEpisodeMathChecks: _board, ...slide } = board;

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
