import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { noopGenerationLogger } from '../src/logger.js';
import * as loader from '../src/prompts/loader.js';
import { whiteboardTeaching } from '../src/whiteboard-teaching.js';

const primary = { skillId: 'mathematics-academic-teaching', version: 'v6' };
const definition = readFileSync(
  new URL(
    '../../../../skills/agent-runtime/mathematics-academic-teaching/versions/v6/SKILL.md',
    import.meta.url,
  ),
  'utf8',
);

afterEach(() => vi.restoreAllMocks());

it.each(['missing', 'damaged'])('keeps v6 available when the board asset is %s', (problem) => {
  const warn = vi.fn();
  vi.spyOn(loader, 'loadPromptAsset').mockImplementationOnce(() => {
    if (problem === 'missing') throw new Error('ENOENT');
    return 'incomplete board method';
  });
  const result = whiteboardTeaching(
    {
      id: 'outline',
      title: 'Slope',
      order: 1,
      description: 'Slope of a line',
      keyPoints: [],
      type: 'whiteboard-episode',
      teachingRole: 'explanation',
      teachingSkills: { classification: 'instructional', primary },
    },
    {
      episodeId: 'episode',
      language: 'ar-SA',
      logger: { ...noopGenerationLogger, warn },
      resolvedSkills: [{ ...primary, definition }],
      flowContext: {
        teachingModelKey: 'g5',
        teachingModelVersion: 'g5.v16',
        stageKey: 'outcome_visual_explanations',
        flowIndex: 1,
        instructions: 'Teach the concept.',
      },
    },
  );
  expect(warn).toHaveBeenCalledOnce();
  expect(warn).toHaveBeenCalledWith('WB_MATH_METHOD_UNAVAILABLE', {
    reason: problem === 'missing' ? 'missing' : 'digest_mismatch',
  });
  expect(result.boardMathMethod).toBe('');
  expect(result.hasSkillContext).toBe(true);
  expect(result.skillContextText).toContain('## 8. By scene role');
});
