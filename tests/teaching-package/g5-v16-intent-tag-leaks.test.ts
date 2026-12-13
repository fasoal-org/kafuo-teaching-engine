/**
 * GTP review fix m2 (g5.v16 only): teaching-intent tags are plan text. They never reach
 * the learner-visible placeholder slide, the visual re-plan prompt, or the title-only
 * transition check. Pinned versions keep today's behaviour exactly.
 */
import { describe, expect, it } from 'vitest';
import type { AICallFn, PdfImage, SceneOutline } from '@openmaic/generation';

import {
  teacherParityBook,
  titleOnlyTransitions,
} from '@/lib/server/teaching-package/book-coverage';
import { placeholderSlideContent } from '@/lib/server/teaching-package/placeholder-slide';
import { replanSlideVisuals } from '@/lib/server/teaching-package/replan-slide-visuals';
import type { KafuoBookStructure } from '@/lib/types/teaching-package';

const TAGGED = 'شرح الميل [open Q1: لماذا يتغير الميل؟] [thread T1: الدرج] [beat: humor]';
const TAG = /\[(open|thread|resolve|beat|visual)\b/;

describe('placeholder slide (review m2)', () => {
  const outline = { title: 'الميل', description: TAGGED };
  const text = (content: ReturnType<typeof placeholderSlideContent>) =>
    JSON.stringify(content.elements);

  it('g5.v16 shows the description without tags', () => {
    const v16 = text(placeholderSlideContent(outline, 'rtl', { developmentModel: true }));
    expect(v16).not.toMatch(TAG);
    expect(v16).toContain('شرح الميل');
  });

  it('a pinned run keeps today’s text (the same as no option)', () => {
    expect(placeholderSlideContent(outline, 'rtl')).toEqual(
      placeholderSlideContent(outline, 'rtl', {}),
    );
    expect(text(placeholderSlideContent(outline, 'rtl'))).toContain('[open Q1');
  });
});

describe('visual re-plan prompt (review m2)', () => {
  const outline = {
    id: 'o-6',
    type: 'slide',
    order: 6,
    title: 'الميل',
    description: TAGGED,
    keyPoints: ['الميل'],
  } as SceneOutline;
  async function prompt(developmentModel: boolean): Promise<string> {
    let user = '';
    const aiCall: AICallFn = async (_system, userPrompt) => {
      user = userPrompt;
      return '{}';
    };
    await replanSlideVisuals({
      outline,
      ...(developmentModel ? { developmentModel } : {}),
      linkedImages: [] as PdfImage[],
      imageSrc: () => '',
      sourceText: '',
      languageDirective: '',
      reasons: [],
      check: () => [],
      aiCall,
    });
    return user;
  }

  it('g5.v16 sends the planner note without tags; a pinned run sends it unchanged', async () => {
    const v16 = await prompt(true);
    expect(v16).toContain('Slide purpose (planner note): شرح الميل\n');
    expect(v16).not.toMatch(TAG);
    expect(await prompt(false)).toContain(`Slide purpose (planner note): ${TAGGED}`);
  });
});

describe('title-only transition check (review m2)', () => {
  const book = { templateVersionId: 't', rules: [], units: [] } as unknown as KafuoBookStructure;
  const transition = {
    id: 't1',
    type: 'slide',
    order: 2,
    slideType: 'transition',
    title: 'الجزء الثاني',
    keyPoints: [],
    // Over the 160-character title-only limit only because of the tag's label.
    description: `ننتقل [thread T1: ${'مثال الدرج الطويل '.repeat(9)}]`,
  } as unknown as SceneOutline;

  it('on g5.v16 tags do not make a title-only transition look full', () => {
    const v16 = teacherParityBook(book, { key: 'g5', version: 'g5.v16' }, null, null, 'MATH')!;
    expect(titleOnlyTransitions([transition], v16)).toEqual([0]);
  });

  it('a pinned version counts the description as today', () => {
    const v15 = teacherParityBook(book, { key: 'g5', version: 'g5.v15' }, null, null, 'MATH')!;
    expect(titleOnlyTransitions([transition], v15)).toEqual([]);
  });
});
