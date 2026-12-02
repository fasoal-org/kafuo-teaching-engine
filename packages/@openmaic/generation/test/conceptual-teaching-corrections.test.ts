/**
 * Experiment (owner, 1 Dec 2026): conceptual-teaching-quality corrections C1 (explanation
 * narration role rules) and C2 (continuity from actually generated pages), read off the
 * real prompt builders.
 */
import { describe, expect, it } from 'vitest';

import { buildCourseContext, taughtPageNote, TAUGHT_SO_FAR_MAX_PAGES } from '../src/index.js';
import { buildSlideNarrationRoleContext } from '../src/slide-role-guidance.js';

describe('C1: explanation narration gets a role rule', () => {
  const rule = (contentKind?: string) =>
    buildSlideNarrationRoleContext({
      slideType: 'content',
      contentRole: 'explanation',
      ...(contentKind ? { contentKind } : {}),
    } as never).roleGuidance;

  it('every explanation variant carries the shared meaning rule, not only a purpose line', () => {
    for (const kind of [undefined, 'definition', 'rule', 'concept', 'observation', 'comparison']) {
      const text = rule(kind);
      expect(text).toContain('**For this slide:**');
      expect(text).toContain('Choose what this idea needs, not a fixed routine');
      expect(text).toContain('never invent a fact, a cause, a definition or a method');
    }
  });

  it('a rule slide asks for meaning beyond naming symbols and substituting', () => {
    expect(rule('rule')).toContain(
      'Naming the symbols and substituting numbers is not yet an explanation',
    );
  });

  it('a definition slide keeps the exact wording and explains it', () => {
    expect(rule('definition')).toContain('State the definition exactly as the book words it');
    expect(rule('definition')).toContain('Never paraphrase the definition itself');
  });

  it('worked examples keep their procedural rule unchanged', () => {
    const worked = buildSlideNarrationRoleContext({
      slideType: 'content',
      contentRole: 'worked_example',
    } as never).roleGuidance;
    expect(worked).toContain('Work the problem step by step to its final answer');
    expect(worked).not.toContain('Choose what this idea needs');
  });
});

describe('C2: continuity from the pages actually generated', () => {
  const slide = (html: string[]) => ({
    elements: html.map((content, index) => ({ id: `t${index}`, type: 'text', content })),
  });

  it('reads bold terms from a generated teaching slide only, never a quiz or a worked example', () => {
    expect(
      taughtPageNote({
        page: 3,
        title: 'صيغة الميل والمقطع',
        type: 'slide',
        contentRole: 'explanation',
        content: slide(['<p><strong>صيغة الميل والمقطع</strong> هي y = mx + b</p>']),
      }).terms,
    ).toEqual(['صيغة الميل والمقطع']);
    expect(
      taughtPageNote({
        page: 5,
        title: 'مثال 1',
        type: 'slide',
        contentRole: 'worked_example',
        content: slide(['<p><strong>الإجابة:</strong> y = 3x - 2</p>']),
      }).terms,
    ).toEqual([]);
    expect(
      taughtPageNote({ page: 6, title: 'جرّب بنفسك', type: 'quiz', content: { questions: [] } })
        .terms,
    ).toEqual([]);
  });

  it('labels the outline as planned, lists what was shown, and claims no understanding', () => {
    const text = buildCourseContext({
      pageIndex: 4,
      totalPages: 6,
      allTitles: ['a', 'b', 'c', 'd', 'e', 'f'],
      previousSpeeches: ['x'.repeat(400)],
      taughtSoFar: [{ page: 3, title: 'c', terms: ['صيغة الميل والمقطع'] }],
    });
    expect(text).toContain('Course Outline (planned pages):');
    expect(text).toContain('3. c — shown: صيغة الميل والمقطع');
    expect(text).toContain('never that the learner understood or answered anything');
    // The previous speech tail is longer when the shown list is there, and bounded.
    expect(text).toContain(`"...${'x'.repeat(300)}"`);
    expect(text).not.toContain('x'.repeat(301));
  });

  it('keeps only the latest pages', () => {
    const notes = Array.from({ length: TAUGHT_SO_FAR_MAX_PAGES + 5 }, (_, index) => ({
      page: index + 1,
      title: `p${index + 1}`,
      terms: [],
    }));
    const text = buildCourseContext({
      pageIndex: notes.length + 1,
      totalPages: notes.length + 2,
      allTitles: [],
      previousSpeeches: [],
      taughtSoFar: notes,
    });
    expect(text).not.toContain('  1. p1\n');
    expect(text).toContain(`  ${notes.length}. p${notes.length}`);
  });

  it('without the shown list the old context is byte-for-byte unchanged', () => {
    const text = buildCourseContext({
      pageIndex: 2,
      totalPages: 3,
      allTitles: ['a', 'b', 'c'],
      previousSpeeches: ['y'.repeat(200)],
    });
    expect(text).toContain('Course Outline:');
    expect(text).not.toContain('Already shown on earlier pages');
    expect(text).toContain(`"...${'y'.repeat(150)}"`);
  });
});
