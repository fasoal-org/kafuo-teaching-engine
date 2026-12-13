/**
 * GTP DG2-WP3 Option A (A1, checkpoint C3a): the teaching-intent tag grammar and its pure
 * readers. Diagnostics are warnings only; no quota.
 */
import { describe, expect, it } from 'vitest';

import {
  hasIntentTags,
  intentDiagnostics,
  intentTagsOf,
  liveIntentsFor,
  parseIntentTags,
  stripIntentTags,
  withCarriedIntentTags,
} from '../src/teaching-intent.js';
import type { AICallFn, SceneOutline } from '../src/index.js';
import { generateSceneActions, generateSceneContent } from '../src/index.js';
import {
  buildCourseContext,
  LIVE_INTENTS_MAX_ENTRIES,
  liveIntentLines,
} from '../src/prompt-formatters.js';

const PLAN = [
  { description: 'افتتاح الدرس. [open Q1: لماذا يتغير الميل؟] [thread T1: الدرج]' },
  { description: 'تعريف الميل. [thread T1: الدرج] [beat: participation]' },
  { description: 'مثال محلول.' },
  { description: 'الميل بالقانون. [resolve Q1] [thread T1: الدرج] [visual: لاحظ الارتفاع]' },
  { description: 'الخلاصة. [resolve T1]' },
];

describe('A5: the tags never reach the canvas or the quiz writers (g5.v16)', () => {
  const flow = (version: string) => ({
    teachingModelKey: 'g5',
    teachingModelVersion: version,
    stageKey: 'outcome_visual_explanations',
    flowIndex: 1,
    instructions: 'Teach O1.',
  });
  const TAGGED = 'شرح الميل. [open Q1: لماذا يتغير الميل؟] [thread T1: الدرج]';
  const slide = {
    id: 'o2',
    type: 'slide',
    contentRole: 'explanation',
    title: 'الميل',
    description: TAGGED,
    keyPoints: ['الميل'],
    order: 2,
  } as unknown as SceneOutline;
  const quiz = {
    id: 'o3',
    type: 'quiz',
    title: 'تحقق',
    description: `${TAGGED} [resolve Q1]`,
    keyPoints: ['الميل'],
    order: 3,
    quizConfig: { questionCount: 1, difficulty: 'easy', questionTypes: ['single'] },
  } as unknown as SceneOutline;
  const captured = () => {
    const prompts: string[] = [];
    const call: AICallFn = async (system, user) => {
      prompts.push(`${system}\n${user}`);
      return JSON.stringify({ elements: [] });
    };
    return { call, prompts };
  };

  it('g5.v16: the slide canvas prompt has no tag; the narration prompt keeps them', async () => {
    const content = captured();
    await generateSceneContent(slide, content.call, { flowContext: flow('g5.v16') });
    expect(content.prompts.length).toBeGreaterThan(0);
    expect(content.prompts.join('\n')).not.toMatch(/\[(open|thread|resolve|beat|visual)\b/);
    expect(content.prompts.join('\n')).toContain('شرح الميل.');
    const actions = captured();
    await generateSceneActions(slide, { elements: [] } as never, actions.call, {
      flowContext: flow('g5.v16'),
    });
    expect(actions.prompts.join('\n')).toContain('[open Q1: لماذا يتغير الميل؟]');
  });

  it('g5.v16: the quiz writer and the quiz narration get no tag', async () => {
    const content = captured();
    await generateSceneContent(quiz, content.call, { flowContext: flow('g5.v16') });
    expect(content.prompts.length).toBeGreaterThan(0);
    expect(content.prompts.join('\n')).not.toMatch(/\[(open|thread|resolve)\b/);
    const actions = captured();
    await generateSceneActions(
      quiz,
      {
        questions: [{ id: 'q1', type: 'single', question: 'س', options: [], answer: [] }],
      } as never,
      actions.call,
      { flowContext: flow('g5.v16') },
    );
    expect(actions.prompts.length).toBeGreaterThan(0);
    expect(actions.prompts.join('\n')).not.toMatch(/\[(open|thread|resolve)\b/);
  });

  it('a pinned version keeps the description exactly as given (today’s behaviour)', async () => {
    const content = captured();
    await generateSceneContent(slide, content.call, { flowContext: flow('g5.v15') });
    expect(content.prompts.join('\n')).toContain(TAGGED);
  });
});

describe('course context live-intent block (DG2-WP4 W2)', () => {
  const ctx = {
    pageIndex: 4,
    totalPages: 5,
    allTitles: ['أ', 'ب', 'ج', 'د', 'هـ'],
    previousSpeeches: [],
  };

  it('absent or empty live intents give today’s bytes', () => {
    const today = buildCourseContext(ctx);
    expect(buildCourseContext({ ...ctx, liveIntents: undefined })).toBe(today);
    expect(
      buildCourseContext({ ...ctx, liveIntents: { open: [], resolvesHere: [], threadsHere: [] } }),
    ).toBe(today);
    expect(liveIntentLines(undefined)).toEqual([]);
  });

  it('present live intents append the plan block after the position lines', () => {
    const text = buildCourseContext({ ...ctx, liveIntents: liveIntentsFor(PLAN, 4) });
    expect(
      text.endsWith(
        [
          '',
          'Open questions and threads (from the lesson plan; ids and short labels only):',
          '- Q1 (opened on page 1): لماذا يتغير الميل؟',
          'This page resolves: Q1. Answer it explicitly and link back to it.',
          'This page continues: T1 الدرج.',
        ].join('\n'),
      ),
    ).toBe(true);
  });

  it('caps the entries at 6 and labels at 80 characters', () => {
    const open = Array.from({ length: 9 }, (_, i) => ({
      id: `Q${i + 1}`,
      label: 'ل'.repeat(100),
      openedOnPage: 1,
    }));
    const lines = liveIntentLines({ open, resolvesHere: [], threadsHere: [] });
    expect(lines).toHaveLength(1 + LIVE_INTENTS_MAX_ENTRIES);
    expect(lines[1]).toBe(`- Q1 (opened on page 1): ${'ل'.repeat(80)}`);
  });
});

describe('teaching-intent tags (A1)', () => {
  it('parses every tag kind, labels capped at 80 characters', () => {
    const long = 'س'.repeat(120);
    const tags = parseIntentTags(
      `x [open Q2: ${long}] [resolve Q1] [thread T3: مثال] [resolve T3] [beat: humor] [beat: nonsense] [visual: الشكل]`,
    );
    expect(tags.opens).toEqual([{ id: 'Q2', label: 'س'.repeat(80) }]);
    expect(tags.resolves).toEqual(['Q1', 'T3']);
    expect(tags.threads).toEqual([{ id: 'T3', label: 'مثال' }]);
    expect(tags.beats).toEqual(['humor']);
    expect(tags.visual).toBe('الشكل');
    expect(parseIntentTags(undefined)).toEqual({
      opens: [],
      resolves: [],
      threads: [],
      beats: [],
      visual: null,
      board: null,
    });
  });

  it("parses the planner's whiteboard decision and strips it like every other tag", () => {
    // Owner, 7 Dec 2026: the planner decides which slides are taught on the whiteboard.
    const planned = 'حل المثال خطوة خطوة. [resolve Q1] [board: حساب الإزاحة من الموقعين]';
    expect(parseIntentTags(planned).board).toBe('حساب الإزاحة من الموقعين');
    expect(parseIntentTags('حل المثال خطوة خطوة. [resolve Q1]').board).toBeNull();
    expect(stripIntentTags(planned)).toBe('حل المثال خطوة خطوة.');
    expect(intentTagsOf(planned)).toEqual(['[resolve Q1]', '[board: حساب الإزاحة من الموقعين]']);
  });

  it('strips every tag and leaves a tag-free description unchanged', () => {
    expect(stripIntentTags(PLAN[3]!.description)).toBe('الميل بالقانون.');
    expect(hasIntentTags(PLAN[2]!.description)).toBe(false);
    expect(hasIntentTags(PLAN[0]!.description)).toBe(true);
    expect(intentTagsOf(PLAN[0]!.description)).toEqual([
      '[open Q1: لماذا يتغير الميل؟]',
      '[thread T1: الدرج]',
    ]);
  });

  it('live intents come from the plan: open questions, what resolves here, threads here', () => {
    expect(liveIntentsFor(PLAN, 1)).toEqual({
      open: [],
      resolvesHere: [],
      threadsHere: [{ id: 'T1', label: 'الدرج' }],
    });
    expect(liveIntentsFor(PLAN, 3)).toEqual({
      open: [{ id: 'Q1', label: 'لماذا يتغير الميل؟', openedOnPage: 1 }],
      resolvesHere: [],
      threadsHere: [],
    });
    expect(liveIntentsFor(PLAN, 4).resolvesHere).toEqual(['Q1']);
    expect(liveIntentsFor(PLAN, 5).open).toEqual([]);
  });

  it('diagnostics are warnings: unknown resolve, duplicate open, unresolved', () => {
    expect(intentDiagnostics(PLAN)).toEqual([]);
    const broken = [
      { description: '[open Q1: أ]' },
      { description: '[open Q1: ب] [resolve Q9]' },
      { description: '[thread T2: مثال]' },
    ];
    expect(intentDiagnostics(broken)).toEqual([
      { code: 'INTENT_DUPLICATE_OPEN', severity: 'warning', id: 'Q1', page: 2 },
      { code: 'INTENT_RESOLVE_UNKNOWN', severity: 'warning', id: 'Q9', page: 2 },
      { code: 'INTENT_UNRESOLVED', severity: 'warning', id: 'Q1', page: 1 },
      { code: 'INTENT_UNRESOLVED', severity: 'warning', id: 'T2', page: 3 },
    ]);
  });

  it('a re-planned slide keeps its old tags; a plan without tags is returned unchanged', () => {
    expect(withCarriedIntentTags('خطة جديدة.', PLAN[3]!.description)).toBe(
      'خطة جديدة. [resolve Q1] [thread T1: الدرج] [visual: لاحظ الارتفاع]',
    );
    expect(withCarriedIntentTags('خطة [resolve Q1].', PLAN[3]!.description)).toBe(
      'خطة [resolve Q1]. [thread T1: الدرج] [visual: لاحظ الارتفاع]',
    );
    const same = 'خطة جديدة.';
    expect(withCarriedIntentTags(same, 'خطة قديمة بلا وسوم.')).toBe(same);
    expect(withCarriedIntentTags(same, null)).toBe(same);
  });
});
