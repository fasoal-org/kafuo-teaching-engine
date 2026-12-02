/**
 * Experiment C5.6 (owner, 1 Dec 2026, N1 narration), step 1: on a g5.v13 MATH slide no
 * narration reads another narration. The page context carries the previous page from its
 * outline, and the opening-variety line suggests one fixed opener chosen by page number.
 * Every prompt that is not given `previousPage` / `pageOpeners` is byte-identical.
 */
import { describe, expect, test } from 'vitest';
import {
  buildCourseContext,
  buildSpokenScriptContext,
  classifySceneTransition,
  generateSceneActions,
  type AICallFn,
  type SceneGenerationContext,
  type SceneOutline,
  type SpokenScriptOptions,
} from '@openmaic/generation';
import { SUGGESTED_PAGE_OPENERS, suggestedPageOpener } from '../src/narration-script.js';

const SAUDI: SpokenScriptOptions = { language: 'arabic', register: 'saudi-white-spoken' };
const TITLES = [
  'صيغ معادلة المستقيم',
  'صيغة الميل والمقطع',
  'معادلة من الميل ونقطة',
  'تحقق: الميل ونقطة',
  'اختيار الصيغة',
  'معادلة من نقطتين',
  'مثال: معادلة مستقيم من نقطتين',
  'خلاصة صيغ معادلة المستقيم',
];
const PREVIOUS_PAGE_LABEL = 'Previous page (title and what it showed), for the transition:';
const SPEECH_LABEL = 'Previous page speech (for transition reference):';
const todayVariety = (opening: string) =>
  `For variety, the previous scene's narration included «${opening}»; open this scene with different wording.`;
const openerLine = (opener: string) =>
  `For variety, open this scene with «${opener}»; the pages before and after it open with other words.`;

function page(
  pageIndex: number,
  extra: Partial<SceneGenerationContext> = {},
): SceneGenerationContext {
  return {
    pageIndex,
    totalPages: TITLES.length,
    allTitles: TITLES,
    previousSpeeches: [],
    ...extra,
  };
}
const outline: SceneOutline = {
  id: 's3',
  type: 'slide',
  slideType: 'content',
  contentRole: 'explanation',
  title: TITLES[2]!,
  description: 'd',
  keyPoints: ['k'],
  order: 3,
};
const varietyLine = (text: string) =>
  text.split('\n').find((line) => line.startsWith('For variety,'));

describe('C5.6 step 1: a fixed opener per page', () => {
  test('the opener follows the page number: neighbours differ, the same page always gets the same one', () => {
    const openers = Array.from({ length: 40 }, (_unused, index) => suggestedPageOpener(index + 1));
    for (let index = 0; index < openers.length; index += 1) {
      expect(openers[index]).toBe(SUGGESTED_PAGE_OPENERS[index % SUGGESTED_PAGE_OPENERS.length]);
      if (index > 0) expect(openers[index]).not.toBe(openers[index - 1]);
    }
    expect(suggestedPageOpener(7)).toBe(suggestedPageOpener(7));
    expect(new Set(openers.slice(0, SUGGESTED_PAGE_OPENERS.length)).size).toBe(
      SUGGESTED_PAGE_OPENERS.length,
    );
  });

  test('no suggested opener is one the narration style meter counts as a fixed lead-in', () => {
    // `FIXED_LEAD_IN_SPECS` of lib/server/speech/narration-style-meter.ts (never edited here).
    const countedByMeter = ['خلونا', 'ننتقل', 'ونكمل الحين', 'للتأكد', 'طيب،'];
    for (const opener of SUGGESTED_PAGE_OPENERS) {
      for (const leadIn of countedByMeter) expect(opener).not.toContain(leadIn.replace('،', ''));
    }
  });
});

describe('C5.6 step 1: the previous page from its outline, in the page context', () => {
  test('shows the label, the title and the key points, and no narration', () => {
    const text = buildCourseContext(
      page(3, {
        previousPage: { title: TITLES[1]!, keyPoints: ['الميل م', 'المقطع ب'] },
        taughtSoFar: [{ page: 1, title: TITLES[0]!, terms: ['معادلة المستقيم'] }],
      }),
    );
    expect(text).toContain(`${PREVIOUS_PAGE_LABEL}\n  ${TITLES[1]}\n  - الميل م\n  - المقطع ب`);
    expect(text).not.toContain(SPEECH_LABEL);
    // taughtSoFar is not touched: the shown list comes first, as before.
    expect(text.indexOf('Already shown on earlier pages')).toBeLessThan(
      text.indexOf(PREVIOUS_PAGE_LABEL),
    );
    expect(text).toContain(`1. ${TITLES[0]} — shown: معادلة المستقيم`);
  });

  test('without a previous page the context has no such block (byte-identical to before)', () => {
    const text = buildCourseContext(page(1));
    expect(text).not.toContain(PREVIOUS_PAGE_LABEL);
    expect(text).not.toContain(SPEECH_LABEL);
    expect(text).toContain('Position: This is the FIRST page.');
  });

  test('a previous speech keeps today’s block and the outline page is left out', () => {
    const speech = `طيب، خلونا الحين نكتب معادلة المستقيم ${'كلمة'.repeat(40)}`;
    const today = buildCourseContext(page(3, { previousSpeeches: [speech] }));
    const withBoth = buildCourseContext(
      page(3, {
        previousSpeeches: [speech],
        previousPage: { title: TITLES[1]!, keyPoints: ['k'] },
      }),
    );
    expect(withBoth).toBe(today);
    expect(today).toContain(`${SPEECH_LABEL}\n  "...${speech.slice(-150)}"`);
    expect(today).not.toContain(PREVIOUS_PAGE_LABEL);
  });
});

describe('C5.6 step 1: the opening-variety line', () => {
  const transitionOf = (pageIndex: number) => classifySceneTransition(outline, page(pageIndex))!;

  test('with fixed openers the line names this page’s opener and quotes no narration', () => {
    const third = buildSpokenScriptContext(
      { ...SAUDI, pageOpeners: true },
      transitionOf(3),
      'طيب، خلونا الحين نشوف هذي المعادلة.',
    );
    expect(varietyLine(third.sceneTransitionText)).toBe(openerLine(suggestedPageOpener(3)));
    expect(third.sceneTransitionText).not.toContain("the previous scene's narration included");
    // The policy itself is untouched.
    expect(third.spokenScriptPolicy).toBe(
      buildSpokenScriptContext(SAUDI, transitionOf(3)).spokenScriptPolicy,
    );
  });

  test('page 1 has no variety line, and neighbouring pages get different openers', () => {
    expect(
      varietyLine(
        buildSpokenScriptContext({ ...SAUDI, pageOpeners: true }, transitionOf(1))
          .sceneTransitionText,
      ),
    ).toBeUndefined();
    const lines = [2, 3, 4, 5].map((pageIndex) =>
      varietyLine(
        buildSpokenScriptContext({ ...SAUDI, pageOpeners: true }, transitionOf(pageIndex))
          .sceneTransitionText,
      ),
    );
    for (let index = 1; index < lines.length; index += 1) {
      expect(lines[index]).toBeDefined();
      expect(lines[index]).not.toBe(lines[index - 1]);
    }
    // The same lesson always gets the same openers.
    expect(
      buildSpokenScriptContext({ ...SAUDI, pageOpeners: true }, transitionOf(4))
        .sceneTransitionText,
    ).toBe(
      buildSpokenScriptContext({ ...SAUDI, pageOpeners: true }, transitionOf(4))
        .sceneTransitionText,
    );
  });

  test('a lesson in another language gets no Arabic opener', () => {
    const english = buildSpokenScriptContext(
      { language: 'other', pageOpeners: true },
      transitionOf(3),
    );
    expect(varietyLine(english.sceneTransitionText)).toBeUndefined();
  });

  test('without fixed openers the line is today’s, word for word', () => {
    const opening = 'طيب، خلونا الحين نشوف هذي المعادلة كذا.';
    const withOpening = buildSpokenScriptContext(SAUDI, transitionOf(3), opening);
    expect(varietyLine(withOpening.sceneTransitionText)).toBe(todayVariety(opening));
    const withoutOpening = buildSpokenScriptContext(SAUDI, transitionOf(3));
    expect(varietyLine(withoutOpening.sceneTransitionText)).toBeUndefined();
  });
});

describe('C5.6 step 1: through the real slide narration prompt', () => {
  const userPromptOf = (ctx: SceneGenerationContext, spokenScript: SpokenScriptOptions) => {
    let user = '';
    const aiCall: AICallFn = async (_system, userPrompt) => {
      user = userPrompt;
      return '[]';
    };
    return generateSceneActions(outline, { elements: [] }, aiCall, {
      ctx,
      spokenScript,
      languageDirective: 'Arabic.',
    }).then(() => user);
  };

  test('a g5.v13 MATH slide: the outline page and its opener, no narration anywhere', async () => {
    const user = await userPromptOf(
      page(3, { previousPage: { title: TITLES[1]!, keyPoints: ['الميل م', 'المقطع ب'] } }),
      { ...SAUDI, pageOpeners: true },
    );
    expect(user).toContain(`${PREVIOUS_PAGE_LABEL}\n  ${TITLES[1]}\n  - الميل م\n  - المقطع ب`);
    expect(user).toContain(openerLine(suggestedPageOpener(3)));
    expect(user).not.toContain('Previous page speech');
    expect(user).not.toContain("the previous scene's narration included");
  });

  test('any other slide: the prompt carries today’s previous-speech blocks only', async () => {
    const speech = `طيب، خلونا الحين نشوف هذي المعادلة ${'كلمة'.repeat(40)}`;
    const user = await userPromptOf(page(3, { previousSpeeches: [speech] }), SAUDI);
    expect(user).toContain(`${SPEECH_LABEL}\n  "...${speech.slice(-150)}"`);
    expect(user).toContain(todayVariety(speech.slice(0, 120)));
    expect(user).not.toContain(PREVIOUS_PAGE_LABEL);
    expect(user).not.toContain('For variety, open this scene with');
  });
});
