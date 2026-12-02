/**
 * Experiment C5.10 (owner, 2 Dec 2026): three narration rejections handled by code, not
 * by a paid re-roll. The cases are C5.3's (attempt tpa-usMidYG9e2_y), read back from the
 * stored OpenAI answers.
 */
import { describe, expect, it, vi } from 'vitest';

import {
  generateRegisterCompliantActions,
  learnerFirstNarrationCheck,
} from '@/lib/server/classroom-generation';
import {
  repairLatinLetterNames,
  validateLearnerFirstNarration,
  type NarrationCanvasElement,
} from '@/lib/server/speech/learner-first-narration';
import {
  resolveSpeechRegisterPolicy,
  validateSpeechRegister,
} from '@/lib/server/speech/register-policy';

const speech = (text: string) => ({ type: 'speech', text });
const spot = (elementId: string) => ({ type: 'spotlight', elementId });
const el = (id: string, type: string, text: string): NarrationCanvasElement => ({ id, type, text });
const codes = (issues: readonly { code: string }[]) => issues.map((issue) => issue.code);
const saudi = resolveSpeechRegisterPolicy({ language: 'ar', subjectCode: 'MATH' })!;

// C5.3 slide 12's rejected narration, its item lines as the model wrote them.
const SLIDE_12_LINES = [
  'في الفقرة ألف، النقطتان هما سالب اثنين وأربعة، وثمانية وعشرة.',
  'وفي الفقرة باء، النقطتان هما صفر وصفر، واثنين وستة. وقف الفيديو الحين وجرّب تحل الفقرتين بنفسك قبل ما نشوف الحل.',
  'في ألف، نبدأ بالميل: نقسم التغير في واي على التغير في إكس.',
  'في باء، من النقطة الأولى للثانية تزيد إكس اثنين وتزيد واي ستة.',
];

describe('Fix A: SYMBOL_READING_ARABIC_NAME repaired in code', () => {
  // A canvas whose items are Latin only («3A», «3B»): the narration must say «إيه», «بي».
  const latinItems = [
    el('t1', 'text', '(3A)'),
    el('l1', 'latex', '(-2,4),\\quad (8,10)'),
    el('t2', 'text', '(3B)'),
    el('l2', 'latex', 'y=mx+b'),
  ];

  // The rejected answer pointed at each item before reading it.
  const slide12Actions = () => [
    spot('t1'),
    speech(SLIDE_12_LINES[0]!),
    spot('t2'),
    speech(SLIDE_12_LINES[1]!),
    speech(SLIDE_12_LINES[2]!),
    speech(SLIDE_12_LINES[3]!),
  ];

  it('the C5.3 lines on a Latin-item canvas: every «ألف» / «باء» becomes «إيه» / «بي», no issue left', () => {
    const actions = slide12Actions();
    expect(codes(validateLearnerFirstNarration(actions, latinItems))).toEqual([
      'SYMBOL_READING_ARABIC_NAME',
    ]);
    const repaired = repairLatinLetterNames(actions, latinItems)!;
    expect(
      repaired
        .filter((action) => action.type === 'speech')
        .map((action) => ('text' in action ? action.text : '')),
    ).toEqual([
      'في الفقرة إيه، النقطتان هما سالب اثنين وأربعة، وثمانية وعشرة.',
      'وفي الفقرة بي، النقطتان هما صفر وصفر، واثنين وستة. وقف الفيديو الحين وجرّب تحل الفقرتين بنفسك قبل ما نشوف الحل.',
      'في إيه، نبدأ بالميل: نقسم التغير في واي على التغير في إكس.',
      'في بي، من النقطة الأولى للثانية تزيد إكس اثنين وتزيد واي ستة.',
    ]);
    expect(validateLearnerFirstNarration(repaired, latinItems)).toEqual([]);
  });

  it('only the spoken text changes: order, element ids and every other action stay', () => {
    const actions = [spot('t1'), speech(SLIDE_12_LINES[2]!), spot('l2')];
    const repaired = repairLatinLetterNames(actions, latinItems)!;
    expect(repaired).toHaveLength(3);
    expect(repaired[0]).toBe(actions[0]);
    expect(repaired[2]).toBe(actions[2]);
    expect(repaired[1]).toEqual({ type: 'speech', text: SLIDE_12_LINES[2]!.replace('ألف', 'إيه') });
  });

  it('the real slide 12 canvas «أ (3A)», «ب (3B)»: «ألف» reads the Arabic item letter, no issue, nothing repaired', () => {
    const realSlide12 = [
      el('text_RioRfEBM', 'text', 'أ (3A)'),
      el('latex_-8f3WSeb', 'latex', '(-2,4),\\quad (8,10)'),
      el('text_uWmZcAkE', 'text', 'ب (3B)'),
      el('latex_Q9rWJfOk', 'latex', 'y=mx+b'),
    ];
    const actions = SLIDE_12_LINES.map(speech);
    expect(validateLearnerFirstNarration(actions, realSlide12)).toEqual([]);
    expect(repairLatinLetterNames(actions, realSlide12)).toBeNull();
  });

  it('the loop accepts the repaired answer with no second model call, and logs the code', async () => {
    const generate = vi.fn().mockResolvedValue(slide12Actions());
    const logged: string[][] = [];
    const actions = await generateRegisterCompliantActions(
      generate,
      saudi,
      { title: 'تحقق: معادلة من نقطتين', outlineId: 'scene_12' },
      undefined,
      undefined,
      learnerFirstNarrationCheck(true, {
        elements: [
          { id: 't1', type: 'text', content: '<p>(3A)</p>' },
          { id: 'l1', type: 'latex', latex: '(-2,4),\\quad (8,10)' },
          { id: 't2', type: 'text', content: '<p>(3B)</p>' },
        ],
      }),
      (attemptCodes) => {
        logged.push(attemptCodes);
      },
    );
    expect(generate).toHaveBeenCalledTimes(1);
    expect(logged).toEqual([['SYMBOL_READING_ARABIC_NAME']]);
    expect(String((actions[1] as { text: string }).text)).toContain('الفقرة إيه');
  });

  it('an ambiguous name is never repaired: S and X on the canvas with «سين» → the re-roll still runs', async () => {
    const canvas = [el('a', 'text', 'S = x + 1')];
    const actions = [speech('نعوض قيمة سين في المعادلة الحين.')];
    expect(codes(validateLearnerFirstNarration(actions, canvas))).toEqual([
      'SYMBOL_READING_ARABIC_NAME',
    ]);
    expect(repairLatinLetterNames(actions, canvas)).toBeNull();

    const generate = vi
      .fn()
      .mockResolvedValueOnce(actions)
      .mockResolvedValueOnce([speech('نعوض قيمة إكس في المعادلة الحين.')]);
    await generateRegisterCompliantActions(
      generate,
      null,
      { title: 's', outlineId: 'o' },
      undefined,
      undefined,
      learnerFirstNarrationCheck(true, {
        elements: [{ id: 'a', type: 'text', content: '<p>S = x + 1</p>' }],
      }),
    );
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it('the guards hold: an Arabic item «أ)» keeps «ألف», and «ألف» as a thousand is untouched', () => {
    const arabicItem = [el('a', 'text', 'أ) A = 5'), el('b', 'text', 'B = 3')];
    expect(
      repairLatinLetterNames([speech('في الفقرة ألف، النقطة باء.')], arabicItem)!.map(
        (action) => action.text,
      ),
    ).toEqual(['في الفقرة ألف، النقطة بي.']);

    const thousand = [el('a', 'text', 'A = 1500')];
    expect(repairLatinLetterNames([speech('العدد ألف وخمسمئة كبير.')], thousand)).toBeNull();
  });
});

describe('Fix B: NARRATION_ITEM_MISSING counts the whole item block', () => {
  // C5.3 slide 26: three «تمرين N» labels, each followed by its working; the narration
  // spotlighted the LaTeX of each item, never a label.
  const slide26 = [
    el('text_L9NG10T3', 'text', 'تمارين: حل التمارين 1–3'),
    el('text_1yFjixVM', 'text', 'تمرين 1 (س1 في كتابك)'),
    el('text_-X_Ci5Ma', 'text', 'اكتب بصيغة الميل والمقطع ومثّل:'),
    el('latex__bYu8hWP', 'latex', 'm=4,\\quad b=-3'),
    el('latex_J-MitJ0K', 'latex', 'y=mx+b=4x+(-3)=4x-3'),
    el('text_PVoJmrGH', 'text', 'تمرين 2 (س2 في كتابك)'),
    el('text_jeBz-qrn', 'text', 'اكتب بصيغة الميل والمقطع ومثّل:'),
    el('latex_Z38bXSsf', 'latex', 'm=\\frac12,\\quad b=-1'),
    el('text_FmjFsMP5', 'text', 'تمرين 3 (س4 في كتابك)'),
    el('latex_jaatS9YZ', 'latex', 'm=5,\\quad (3,-2)'),
    el('latex_AdUviA0V', 'latex', 'y-(-2)=5(x-3)'),
  ];
  // The rejected answer's spotlights, in its order.
  const spotlighted = [
    'latex__bYu8hWP',
    'latex_J-MitJ0K',
    'latex_Z38bXSsf',
    'latex_jaatS9YZ',
    'latex_AdUviA0V',
  ];

  it('the real slide 26 shape: spotlights on each item’s equations only → no issue', () => {
    const actions = spotlighted.flatMap((id) => [spot(id), speech('نشرح الخطوة.')]);
    expect(codes(validateLearnerFirstNarration(actions, slide26))).not.toContain(
      'NARRATION_ITEM_MISSING',
    );
  });

  it('an item whose whole block gets no pointer still fires, with the same evidence format', () => {
    const actions = ['latex__bYu8hWP', 'latex_Z38bXSsf'].flatMap((id) => [
      spot(id),
      speech('نشرح الخطوة.'),
    ]);
    const issue = validateLearnerFirstNarration(actions, slide26).find(
      (candidate) => candidate.code === 'NARRATION_ITEM_MISSING',
    );
    expect(issue?.evidence).toBe(
      'never explained: "تمرين 3 (س4 في كتابك)" (element text_FmjFsMP5)',
    );
  });
});

describe('Fix C: the MSA check judges 40 Arabic words and up', () => {
  it('C5.3 quiz 27’s neutral 20-word intro is too short to judge: no MSA_ONLY_NARRATION', () => {
    const intro =
      'جاء دورك تتدرّب بنفسك. خذ وقتك وحاول تحل كل سؤال بشكل مستقل، وبعد ما ترسل إجاباتك نناقش النتائج مع بعض.';
    expect(codes(validateSpeechRegister([intro], saudi))).not.toContain('MSA_ONLY_NARRATION');
  });

  it('a 60-word formal narration with no Saudi marker is still MSA_ONLY_NARRATION', () => {
    const formal = Array.from(
      { length: 6 },
      () => 'في هذا الجزء نتعلم طريقة كتابة معادلة المستقيم باستخدام الميل والمقطع بصورة دقيقة',
    ).join('، ');
    expect(formal.split(/\s+/).length).toBeGreaterThanOrEqual(60);
    expect(codes(validateSpeechRegister([formal], saudi))).toContain('MSA_ONLY_NARRATION');
  });
});
