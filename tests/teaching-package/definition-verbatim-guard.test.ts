/**
 * Experiment C5.11 (owner, 2 Dec 2026): a formal definition stays word for word on its
 * slide, guaranteed by code. The slides and plans are C5's and C5.3's own (math 214,
 * `fixtures/definition-guard-c5-c53.json`, copied from the exported Stage and outline).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  definitionPresent,
  definitionTokens,
  guardDefinitions,
  guardedDefinitionSentences,
  type GuardedElement,
} from '@/lib/server/teaching-package/definition-verbatim-guard';
import type { SceneOutline } from '@/lib/types/generation';

interface Fixture {
  units: Array<{ id: string; text: string }>;
  c5: {
    outlines: SceneOutline[];
    slide2: { outlineId: string; elements: GuardedElement[] };
    slide17: { outlineId: string; elements: GuardedElement[] };
  };
  c53: {
    outlines: SceneOutline[];
    slide3: { outlineId: string; elements: GuardedElement[] };
    slide4: { outlineId: string; elements: GuardedElement[] };
  };
}
const fixture = JSON.parse(
  readFileSync(join(__dirname, 'fixtures', 'definition-guard-c5-c53.json'), 'utf8'),
) as Fixture;
const keyConcepts = new Map(fixture.units.map((unit) => [unit.id, unit.text]));
const outlineOf = (outlines: SceneOutline[], id: string) =>
  outlines.find((outline) => outline.id === id)!;
const POINT_SLOPE =
  'صيغة الميل ونقطة لمعادلة المستقيم هي y - y_1 = m(x - x_1)، حيث (x_1, y_1) إحداثيًا أي نقطة على المستقيم، m ميل المستقيم.';

describe('which sentences are guarded', () => {
  it('C5 slide 2: both 6826 sentences, word for word from the book, label stripped', () => {
    const sentences = guardedDefinitionSentences(
      outlineOf(fixture.c5.outlines, 'scene_2'),
      fixture.c5.outlines,
      keyConcepts,
    );
    expect(sentences).toHaveLength(2);
    expect(sentences).toContain(POINT_SLOPE);
    expect(sentences.every((sentence) => !sentence.startsWith('**'))).toBe(true);
  });

  it('C5.3: the plan split unit 6826 over slides 3 and 4: each guards its own sentence', () => {
    const three = guardedDefinitionSentences(
      outlineOf(fixture.c53.outlines, 'scene_3'),
      fixture.c53.outlines,
      keyConcepts,
    );
    const four = guardedDefinitionSentences(
      outlineOf(fixture.c53.outlines, 'scene_4'),
      fixture.c53.outlines,
      keyConcepts,
    );
    expect(three).toHaveLength(1);
    expect(three[0]).toContain('صيغة الميل والمقطع لمعادلة المستقيم هي');
    expect(four).toEqual([POINT_SLOPE]);
  });

  it('a unit with no cue sentence guards nothing (never an invented sentence)', () => {
    const outline: SceneOutline = {
      ...outlineOf(fixture.c5.outlines, 'scene_2'),
      keyPoints: ['ارسم المستقيم من نقطة المقطع ثم تحرك بالميل.'],
    };
    expect(guardedDefinitionSentences(outline, [outline], keyConcepts)).toEqual([]);
  });

  it('a later slide repeating a sentence an earlier slide carries guards nothing', () => {
    const later = { ...outlineOf(fixture.c5.outlines, 'scene_2'), id: 'later' };
    expect(guardedDefinitionSentences(later, [...fixture.c5.outlines, later], keyConcepts)).toEqual(
      [],
    );
  });
});

describe('the check: forgiving in form, strict in words', () => {
  it('C5.3 slides 3 and 4: the sentence split over heading + LaTeX + text is present', () => {
    for (const [id, slide] of [
      ['scene_3', fixture.c53.slide3],
      ['scene_4', fixture.c53.slide4],
    ] as const) {
      const sentences = guardedDefinitionSentences(
        outlineOf(fixture.c53.outlines, id),
        fixture.c53.outlines,
        keyConcepts,
      );
      for (const sentence of sentences) {
        expect(definitionPresent(sentence, slide.elements)).toBe(true);
      }
      expect(guardDefinitions(slide.elements, sentences)).toEqual({
        elements: slide.elements,
        written: [],
        unresolved: [],
      });
    }
  });

  it('normalisation: «إحداثيًا»/«إحداثيا», y_1/y₁, −/- read the same', () => {
    expect(definitionTokens('إحداثيًا y₁ − x_{1}')).toEqual(definitionTokens('إحداثيا y_1 - x1'));
    expect(definitionTokens('y = mx + b')).toEqual(definitionTokens('y=mx+b'));
  });

  it('a missing «أي» is not present', () => {
    const shortened: GuardedElement[] = [
      { id: 'a', type: 'text', content: `<p>${POINT_SLOPE.replace(' أي', '')}</p>` },
    ];
    expect(definitionPresent(POINT_SLOPE, shortened)).toBe(false);
  });
});

describe('the repair: code writes the book sentence, no model call', () => {
  it('the real C5 slide 2 shortening (heading, formula, gloss), with room below: the gloss gets the sentence', () => {
    // The real four elements, moved up by 200 px: at their real place (the gloss at
    // top 377) the sentence's 7 lines by the slide prompt's width rule would pass the
    // bottom margin, so the real slide is refused (next test).
    const minimal = fixture.c5.slide2.elements
      .filter((element) =>
        ['text_B07otYoc', 'latex_1beBd-vq', 'latex_99kOc5LQ', 'text_DG2LQSHD'].includes(element.id),
      )
      .map((element) => ({ ...element, top: (element.top ?? 0) - 200 }));
    expect(definitionPresent(POINT_SLOPE, minimal)).toBe(false);
    const result = guardDefinitions(minimal, [POINT_SLOPE]);
    expect(result.written).toEqual([POINT_SLOPE]);
    expect(result.unresolved).toEqual([]);
    expect(definitionPresent(POINT_SLOPE, result.elements)).toBe(true);
    const gloss = result.elements.find((element) => element.id === 'text_DG2LQSHD')!;
    expect(gloss.content).toContain('إحداثيًا أي نقطة على المستقيم');
    expect(gloss.content).toContain('y - y₁ = m(x - x₁)');
    expect(gloss.content).toMatch(/^<p style="font-size:18px; text-align:right;">/);
    // Every other element: the heading and both formulas are untouched.
    for (const element of result.elements.filter((element) => element.id !== 'text_DG2LQSHD')) {
      expect(element).toEqual(minimal.find((before) => before.id === element.id));
    }
  });

  it('the full real C5 slide 2 is full to its bottom margin: nothing changes, both reported unresolved', () => {
    const sentences = guardedDefinitionSentences(
      outlineOf(fixture.c5.outlines, 'scene_2'),
      fixture.c5.outlines,
      keyConcepts,
    );
    const result = guardDefinitions(fixture.c5.slide2.elements, sentences);
    expect(result.written).toEqual([]);
    expect(result.unresolved).toHaveLength(2);
    expect(result.elements).toEqual(fixture.c5.slide2.elements);
  });

  it('the real C5 slide 17: a short text carrying its own meaning («قيمة y ثابتة») and a heading are never overwritten', () => {
    const sentences = guardedDefinitionSentences(
      outlineOf(fixture.c5.outlines, 'scene_17'),
      fixture.c5.outlines,
      keyConcepts,
    );
    expect(sentences).toHaveLength(2);
    const result = guardDefinitions(fixture.c5.slide17.elements, sentences);
    expect(result.written).toEqual([]);
    expect(result.unresolved).toHaveLength(2);
    expect(result.elements).toEqual(fixture.c5.slide17.elements);
  });

  it('a heading (24 px or wholly bold) is never the element a definition is written into', () => {
    const headingsOnly: GuardedElement[] = [
      {
        id: 'h1',
        type: 'text',
        left: 60,
        top: 60,
        width: 880,
        height: 70,
        content: '<p style="font-size: 24px;">صيغة الميل ونقطة</p>',
      },
      {
        id: 'h2',
        type: 'text',
        left: 60,
        top: 140,
        width: 880,
        height: 49,
        content: '<p style="font-size:18px;"><strong>صيغة الميل ونقطة</strong></p>',
      },
    ];
    const result = guardDefinitions(headingsOnly, [POINT_SLOPE]);
    expect(result.written).toEqual([]);
    expect(result.unresolved).toEqual([POINT_SLOPE]);
    expect(result.elements).toEqual(headingsOnly);
  });

  it('overflow: a long sentence in a narrow box grows the box and moves its column down, never the other column', () => {
    const elements: GuardedElement[] = [
      {
        id: 'h',
        type: 'text',
        left: 500,
        top: 60,
        width: 440,
        height: 58,
        content: '<p style="font-size: 24px;"><strong>صيغة الميل ونقطة</strong></p>',
      },
      {
        id: 'g',
        type: 'text',
        left: 640,
        top: 130,
        width: 300,
        height: 49,
        content:
          '<p style="font-size:18px; text-align:right;">إحداثيا نقطة على المستقيم، و m ميله</p>',
      },
      {
        id: 'below',
        type: 'latex',
        left: 600,
        top: 190,
        width: 300,
        height: 30,
        latex: 'y-5=-2(x-3)',
      },
      {
        id: 'other',
        type: 'text',
        left: 60,
        top: 190,
        width: 380,
        height: 49,
        content: '<p style="font-size:18px;">عمود آخر</p>',
      },
    ];
    const result = guardDefinitions(elements, [POINT_SLOPE]);
    expect(result.written).toEqual([POINT_SLOPE]);
    const gloss = result.elements.find((element) => element.id === 'g')!;
    expect(gloss.height!).toBeGreaterThan(49);
    const delta = gloss.height! - 49;
    expect(result.elements.find((element) => element.id === 'below')!.top).toBe(190 + delta);
    expect(result.elements.find((element) => element.id === 'other')!.top).toBe(190);
    expect(result.elements.find((element) => element.id === 'h')).toEqual(elements[0]);
  });
});
