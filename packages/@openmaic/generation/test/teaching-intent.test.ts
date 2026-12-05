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

const PLAN = [
  { description: 'افتتاح الدرس. [open Q1: لماذا يتغير الميل؟] [thread T1: الدرج]' },
  { description: 'تعريف الميل. [thread T1: الدرج] [beat: participation]' },
  { description: 'مثال محلول.' },
  { description: 'الميل بالقانون. [resolve Q1] [thread T1: الدرج] [visual: لاحظ الارتفاع]' },
  { description: 'الخلاصة. [resolve T1]' },
];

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
    });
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
