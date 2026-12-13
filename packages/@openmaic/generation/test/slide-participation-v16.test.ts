/**
 * GTP DG5 W1: the g5.v16 generation prompts. The slide narration carries the participation
 * snippet (the WP4 pattern table, ack never judged, the key and pause shapes, MATH v6)
 * right before "Design Requirements", and the quiz writer carries the typed-answer block
 * (numeric, math_expression, true_false keys; D-2). Every other version, and a call without
 * a Flow, renders neither.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import type { PPTElement } from '@openmaic/dsl';
import type { AICallFn, SceneOutline } from '../src/index.js';
import { generateSceneActions, generateSceneContent } from '../src/index.js';

const SNIPPET = readFileSync(
  fileURLToPath(new URL('../snippets/slide-participation-v16.md', import.meta.url)),
  'utf8',
).trim();
const TYPED_HEADING = '### Typed answers (numeric, math_expression, true_false)';

const flow = (version: string) => ({
  teachingModelKey: 'g5',
  teachingModelVersion: version,
  stageKey: 'outcome_visual_explanations',
  flowIndex: 1,
  instructions: 'Teach O1.',
});

const slide = {
  id: 'o2',
  type: 'slide',
  contentRole: 'explanation',
  title: 'الميل',
  description: 'شرح الميل.',
  keyPoints: ['الميل'],
  order: 2,
} as unknown as SceneOutline;

const quiz = {
  id: 'o3',
  type: 'quiz',
  title: 'تحقق',
  description: 'تحقق من الميل.',
  keyPoints: ['الميل'],
  order: 3,
  quizConfig: { questionCount: 1, difficulty: 'easy', questionTypes: ['numeric'] },
} as unknown as SceneOutline;

const CONTENT = {
  elements: [{ id: 'title', type: 'text', content: '<p>الميل</p>' }] as unknown as PPTElement[],
  background: { type: 'solid' as const, color: '#fff' },
};

function capture(answer: string) {
  const systems: string[] = [];
  const call: AICallFn = async (system) => {
    systems.push(system);
    return answer;
  };
  return { call, systems };
}

async function narrationSystem(version?: string): Promise<string> {
  const { call, systems } = capture(JSON.stringify([{ type: 'text', content: 'سطر.' }]));
  await generateSceneActions(slide, CONTENT, call, version ? { flowContext: flow(version) } : {});
  return systems[0]!;
}

async function quizSystem(version?: string): Promise<string> {
  const { call, systems } = capture(
    JSON.stringify([{ id: 'q1', type: 'numeric', question: 'كم؟', answer: ['2'], points: 1 }]),
  );
  await generateSceneContent(quiz, call, version ? { flowContext: flow(version) } : {});
  return systems[0]!;
}

describe('DG5 W1 — participation snippet (slide narration)', () => {
  it('g5.v16: the snippet once, right before the visual-actions block and Design Requirements', async () => {
    const system = await narrationSystem('g5.v16');
    expect(system.split(SNIPPET).length - 1).toBe(1);
    // Challenge 2 (WB03–WB06): the g5.v16 visual-actions block now follows it, then
    // Design Requirements, as before.
    const VISUAL = readFileSync(
      fileURLToPath(new URL('../snippets/slide-visual-actions-v16.md', import.meta.url)),
      'utf8',
    ).trim();
    expect(system).toContain(`${SNIPPET}\n\n---\n\n${VISUAL}\n\n---\n\n## Design Requirements`);
    expect(system).toContain('`prediction`, `self_explanation` and `reflection` are acknowledged');
    expect(system).toContain('Mathematics: at most one pause per slide');
  });

  it('g5.v15 and an ungoverned call: no participation snippet', async () => {
    for (const system of [await narrationSystem('g5.v15'), await narrationSystem()]) {
      expect(system).not.toContain('### In-slide participation');
      expect(system).not.toContain('"name": "activity"');
    }
  });
});

describe('DG5 W1 — typed answers (quiz writer, D-2)', () => {
  it('g5.v16: the typed-answer block before Design Principles', async () => {
    const system = await quizSystem('g5.v16');
    expect(system).toContain(TYPED_HEADING);
    expect(system.indexOf(TYPED_HEADING)).toBeLessThan(system.indexOf('## Design Principles'));
    expect(system).not.toContain('{{');
  });

  it('g5.v15 and an ungoverned call: no typed-answer block', async () => {
    for (const system of [await quizSystem('g5.v15'), await quizSystem()]) {
      expect(system).not.toContain(TYPED_HEADING);
      expect(system).not.toContain('{{');
    }
  });
});
