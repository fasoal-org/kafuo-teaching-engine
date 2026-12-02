/**
 * Owner, 2 Dec 2026 (chemistry lesson 350, unit 6798): the book prints lettered parts as
 * «a.» «b.», and the first part on its question's own line. Each keyed part must become
 * its own attempt statement, so a guide answer is never checked (or written as a key)
 * against another part's question.
 */
import { describe, expect, it } from 'vitest';

import {
  exerciseAttemptQuestions,
  keyedExercisePartsOf,
} from '@/lib/server/teaching-package/attempt-quizzes';

const U6798 = `10. الفكرة الرئيسة صنف الأمثلة الآتية إلى تغيرات فيزيائية أو كيميائية. a. سحق علبة ألومنيوم.

b. تدوير علب الألومنيوم المستعملة لإنتاج علب جديدة.

c. اتحاد الألومنيوم مع الأكسجين لإنتاج أكسيد الألومنيوم.

11. صف نتائج التغير الفيزيائي، وأعط ثلاثة أمثلة عليه.

12. صف نتائج التغير الكيميائي، واذكر أربعة أدلة على حدوثه.

13. احسب. حل المسائل الآتية: a. إذا تفاعل 22.99 g من الصوديوم تمامًا مع 35.45 g من الكلور فما كتلة كلوريد الصوديوم الناتج؟

b. إذا تفاعل 12.2 g من مادة X مع عينة من Y ونتج 78.9 g من XY فما كتلة Y المتفاعلة؟

14. قوّم إذا قال لك صديق: "إذا كان تركيب المادة لا يتغير خلال التغير الفيزيائي فإن مظهرها لا يتغير". فهل هو على صواب؟ فسر إجابتك.`;

const KEYED = [
  { contentUnitId: '6798', number: 10, letter: 'a' },
  { contentUnitId: '6798', number: 10, letter: 'b' },
  { contentUnitId: '6798', number: 10, letter: 'c' },
  { contentUnitId: '6798', number: 13, letter: 'a' },
  { contentUnitId: '6798', number: 13, letter: 'b' },
];

const statementsOf = (keyed: typeof KEYED, questions?: Record<string, number[]>) =>
  exerciseAttemptQuestions(
    ['6798'],
    {
      unitTexts: new Map([['6798', U6798]]),
      facts: null,
      inlineQuestions: true,
      keyedParts: keyedExercisePartsOf(keyed),
    } as never,
    questions,
  );

describe('lesson 350: «a.» parts, the first on the question line', () => {
  it('splits Q10 into a, b, c (the first part printed on the question line)', () => {
    expect(statementsOf(KEYED, { '6798': [10, 11, 12] }).slice(0, 3)).toEqual([
      { unitId: '6798', number: 10, letter: 'a' },
      { unitId: '6798', number: 10, letter: 'b' },
      { unitId: '6798', number: 10, letter: 'c' },
    ]);
  });

  it('splits Q13 into a and b', () => {
    expect(statementsOf(KEYED, { '6798': [13, 14] })).toEqual([
      { unitId: '6798', number: 13, letter: 'a' },
      { unitId: '6798', number: 13, letter: 'b' },
      { unitId: '6798', number: 14 },
    ]);
  });

  it('without keyed parts the questions stay whole (unchanged behaviour)', () => {
    expect(statementsOf([], { '6798': [13, 14] })).toEqual([
      { unitId: '6798', number: 13 },
      { unitId: '6798', number: 14 },
    ]);
  });
});
