/**
 * Source pin for two slide-content rules (owner, 29 Nov 2026), restored after
 * an unapproved rewrite removed them for every lesson:
 * - the scope rule: a slide never adds parts of its source that its title and
 *   key points do not cover (lesson item 208 showed one definition twice);
 * - the image rule: each image sits beside the content its planner note says
 *   it teaches.
 * Also pins that learning objectives never reach a slide or narration prompt:
 * slides follow the book parts, objectives are metadata only (owner, 25 Nov 2026).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { analyzeOutlines, buildPrompt, PROMPT_IDS } from '../src/index.js';
import type { SceneOutline } from '../src/outline-types.js';

const PKG_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts: string[]) => readFileSync(join(PKG_ROOT, ...parts), 'utf-8');

describe('slide-content scope and image rules', () => {
  it('keeps the slide-scope rule in the source block', () => {
    expect(read('templates', 'slide-content', 'user.md')).toContain(
      "do not paste it as one block, and do not add parts of it that this slide's title and key points do not cover.",
    );
  });

  it('W3: v12 keeps the old slide-scope sentence, while v13 gets the approved narration-split sentence', () => {
    const baseVars = {
      title: 'طبقة الأوزون',
      keyPoints: '1. 300 دوبسون',
      description: 'شرح',
      hasSourceContext: true,
      sourceContextText: 'كمية الأوزون الطبيعية 300 دوبسون.',
      assignedImages: 'none',
      canvas_width: 1000,
      canvas_height: 562.5,
      teacherContext: '',
      languageDirective: 'Arabic',
    };

    const v12 = buildPrompt(PROMPT_IDS.SLIDE_CONTENT, {
      ...baseVars,
      hasLessonBudgetSourceScope: false,
      hasLegacySourceScope: true,
    });
    expect(v12?.user).toContain(
      "This is the authority for what this slide's key points cover. Keep its definitions, explanations, reasoning and worked-example steps accurate and complete on the slide, in concise slide wording; do not paste it as one block, and do not add parts of it that this slide's title and key points do not cover.",
    );
    expect(v12?.user).not.toContain('across this slide and its narration');

    const v13 = buildPrompt(PROMPT_IDS.SLIDE_CONTENT, {
      ...baseVars,
      hasLessonBudgetSourceScope: true,
      hasLegacySourceScope: false,
    });
    expect(v13?.user).toContain(
      "This is the authority for what this slide's key points cover. Keep its definitions, explanations, reasoning and worked-example steps accurate and complete across this slide and its narration: the key points stay on the slide, in concise slide wording; do not paste it as one block, and do not add parts of it that this slide's title and key points do not cover.",
    );
    expect(v13?.user).not.toContain('narrationPoints');
  });

  it('W3: narrationPoints is rejected on v12 and accepted on v13 slide outlines only', () => {
    const outline: SceneOutline = {
      id: 's1',
      type: 'slide',
      order: 1,
      title: 'الأوزون',
      description: 'شرح',
      keyPoints: ['300 دوبسون'],
      narrationPoints: ['يتكون الأوزون في طبقة الستراتوسفير'],
      slideType: 'content',
      contentRole: 'explanation',
    };

    const v12Analysis = analyzeOutlines([outline], { allowNarrationPoints: false });
    expect(v12Analysis.semantics.some((d) => d.code === 'NARRATION_POINTS_NOT_ALLOWED')).toBe(true);

    const v13Analysis = analyzeOutlines([outline], { allowNarrationPoints: true });
    expect(v13Analysis.semantics.some((d) => d.code === 'NARRATION_POINTS_NOT_ALLOWED')).toBe(
      false,
    );
    expect(v13Analysis.semantics.some((d) => d.code === 'NARRATION_POINTS_INVALID')).toBe(false);
  });

  it('W3: slide-actions renders the Must say list on v13 when narrationPoints are provided', () => {
    const rendered = buildPrompt(PROMPT_IDS.SLIDE_ACTIONS, {
      elements: '[]',
      title: 'الأوزون',
      keyPoints: '1. 300 دوبسون',
      description: 'شرح',
      hasSourceContext: true,
      sourceContextText: 'مصدر الكتاب',
      hasNarrationPoints: true,
      narrationPointsText: '1. يتكون الأوزون في الستراتوسفير',
      courseContext: '',
      agents: '',
      userProfile: '',
      languageDirective: 'Arabic',
    });
    expect(rendered?.user).toContain('### Must say');
    expect(rendered?.user).toContain('يتكون الأوزون في الستراتوسفير');
  });

  it('keeps the image-placement rule for planner image notes', () => {
    expect(read('src', 'scene-generator.ts')).toContain(
      'place each image beside the content its note says it teaches',
    );
  });

  it('sends no learning objectives to the slide or narration templates', () => {
    for (const template of ['slide-content', 'slide-actions']) {
      const user = read('templates', template, 'user.md');
      expect(user).not.toContain('hasSceneObjectives');
      expect(user).not.toContain('Learning objectives for this scene');
    }
  });
});
