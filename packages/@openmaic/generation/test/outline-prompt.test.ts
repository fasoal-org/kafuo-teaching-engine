// Behavior-parity golden guard for prompt construction in lib/generation/outline-generator.ts.
import { describe, expect, test } from 'vitest';
import { buildOutlinePrompt } from '@openmaic/generation';

describe('buildOutlinePrompt golden output', () => {
  test('pins every conditional off', () => {
    expect(
      buildOutlinePrompt(
        { requirement: 'Teach recursion to beginners' },
        { researchContext: '', teacherContext: '' },
      ),
    ).toMatchSnapshot();
  });

  test('pins every conditional on', () => {
    expect(
      buildOutlinePrompt(
        {
          requirement: '用中文讲解光合作用',
          userNickname: 'Lin',
          userBio: 'Middle-school learner',
        },
        {
          pdfText: 'Source notes about chlorophyll.',
          pdfImages: [
            {
              id: 'img_2',
              src: '',
              pageNumber: 2,
              width: 800,
              height: 600,
              description: 'Leaf cross-section',
              sourceDocumentName: 'biology.pdf',
              visionPriority: 3,
            },
          ],
          visionEnabled: true,
          imageMapping: { img_2: 'data:image/png;base64,AAAA' },
          imageGenerationEnabled: true,
          videoGenerationEnabled: true,
          researchContext: 'A current source summary.',
          teacherContext: 'Teacher Persona:\nUse a Socratic style.',
        },
      ),
    ).toMatchSnapshot();
  });

  test('pins image and media conditionals on with video off', () => {
    expect(
      buildOutlinePrompt(
        { requirement: 'Explain the water cycle with generated diagrams' },
        {
          imageGenerationEnabled: true,
          videoGenerationEnabled: false,
        },
      ),
    ).toMatchSnapshot();
  });

  test('pins source-image conditionals on with generated media off', () => {
    expect(
      buildOutlinePrompt(
        { requirement: 'Explain the labeled anatomy diagram' },
        {
          pdfImages: [
            {
              id: 'source_1',
              src: '',
              pageNumber: 4,
              width: 1200,
              height: 900,
              description: 'Labeled cross-section of a plant cell',
              sourceDocumentName: 'cell-biology.pdf',
            },
          ],
          imageGenerationEnabled: false,
          videoGenerationEnabled: false,
        },
      ),
    ).toMatchSnapshot();
  });

  // Owner, 7 Dec 2026: on the checked lecture board (g5.v16 board subjects) the PLANNER
  // decides which slides are taught on the whiteboard, as a `[board: …]` tag.
  test('the whiteboard decision line: only a development run on the checked board carries it', () => {
    const requirements = { requirement: 'Teach displacement' };
    const base = { researchContext: '', teacherContext: '' };
    const development = buildOutlinePrompt(requirements, { ...base, developmentModel: true });
    const planned = buildOutlinePrompt(requirements, {
      ...base,
      developmentModel: true,
      boardPlan: true,
    });
    const LINE = '   - LECTURE WHITEBOARD (in `description`, never on the slide). You decide';
    expect(planned.system).toContain(LINE);
    expect(planned.system).toContain(
      'add `[board: <what is worked on the board, in a few words>]`',
    );
    expect(planned.system).not.toContain('{{');
    expect(development.system).not.toContain('LECTURE WHITEBOARD');
    // The line is the only difference, right before rule 5.
    const [before, after] = development.system.split('5. `quiz` scenes must include');
    expect(planned.system.startsWith(before!)).toBe(true);
    expect(planned.system.endsWith(`5. \`quiz\` scenes must include${after}`)).toBe(true);
    expect(planned.user).toBe(development.user);
    // Without the development model the switch does nothing: today's bytes.
    expect(buildOutlinePrompt(requirements, { ...base, boardPlan: true })).toEqual(
      buildOutlinePrompt(requirements, base),
    );
  });
});
