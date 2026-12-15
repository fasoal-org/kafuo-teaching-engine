import { expect, it } from 'vitest';
import { teacherSpeech, citedReadings } from '@/lib/server/speech/book-readings';
import {
  resolveSpeechRegisterPolicy,
  validateSpeechRegister,
} from '@/lib/server/speech/register-policy';
const text = 'قارن بين الظاهرتين من حيث أوجه التشابه والاختلاف ثم وضح إجابتك';
const readingSources = [{ id: 'u', text }];
it.each(['MATH', 'PHYSICS', 'CHEMISTRY', 'BIOLOGY', 'SOCIAL_STUDIES'])(
  'keeps %s explanation under Saudi policy',
  (subjectCode) => {
    const policy = resolveSpeechRegisterPolicy({ subjectCode, language: 'ar' })!;
    const rows = Array(5).fill(text);
    expect(validateSpeechRegister(rows, policy)).toContainEqual(
      expect.objectContaining({ code: 'MSA_ONLY_NARRATION' }),
    );
    expect(validateSpeechRegister(rows, policy, { readingSources })).toEqual([]);
    expect(
      validateSpeechRegister(
        [...rows, ...Array(5).fill('لذلك نستنتج أن الظاهرتين مختلفتان حيث لكل منهما خصائص مميزة')],
        policy,
        { readingSources },
      ),
    ).toContainEqual(expect.objectContaining({ code: 'MSA_ONLY_NARRATION' }));
  },
);
it('requires the cited question, label, negation and full wording', () => {
  const sources = [{ id: 'u', text: '(c) لفظياً: اكتب - إنْ أمكن - عبارتين غير متطابقتين.' }];
  const q = 'جيم، لفظيًا: اكتب، إن أمكن، عبارتين غير متطابقتين.';
  const variants = [
    q.replace('جيم', 'باء'),
    q.replace('غير ', ''),
    q + ' لذلك نستنتج أن الحل صحيح.',
  ];
  expect(teacherSpeech([q, ...variants], sources)).toEqual(['', ...variants]);
  expect(teacherSpeech([q], citedReadings({ sourceContentUnitIds: ['v'] }, sources))).toEqual([q]);
});
it('keeps non-question prose unless explicitly a definition or theorem', () => {
  const row = 'الجملة الاسمية هي التي تبدأ باسم';
  const source = { id: 'u', text: row };
  expect(teacherSpeech([row], [source])).toEqual([row]);
  for (const subtype of ['DEFINITION', 'THEOREM'])
    expect(teacherSpeech([row], [{ ...source, subtype }])).toEqual(['']);
});
it('still rejects foreign text and raw notation in matched questions', () => {
  const row = text + ' independently x² + 5 = 14';
  const issues = validateSpeechRegister(
    [row],
    resolveSpeechRegisterPolicy({ language: 'ar', subjectCode: 'MATH' })!,
    { readingSources: [{ id: 'u', text: row }] },
  );
  expect(issues.map((i) => i.code)).toEqual(
    expect.arrayContaining(['LATIN_SCRIPT', 'RAW_SPOKEN_NOTATION']),
  );
});

it('preserves operators and numeric separators when comparing a reading', () => {
  const original = 'احسب قيمة س - ص عند التعويض بالعدد 1,5';
  const changed = [original.replace(' - ', ' '), original.replace('1,5', '1 5')];
  expect(teacherSpeech(changed, [{ id: 'u', text: original }])).toEqual(changed);
});

it('recognizes printed subitems and spoken geometry without changing units, order or values', () => {
  const text =
    'd) إذا كان AB = 2\\text{ in}، فكم يكون CD؟ وضح إجابتك.\ne) ما قياس \\angle ABC؟ وضح إجابتك.';
  const q =
    'دال: إذا كان طول القطعة إيه بي يساوي اثنين إنش، فكم يكون طول القطعة سي دي؟ وضّح إجابتك.';
  const angle = 'هاء: ما قياس الزاوية إيه بي سي؟ وضّح إجابتك.';
  const bad = [
    q.replace('اثنين', 'خمسة'),
    q.replace('إنش', 'متر'),
    angle.replace('إيه بي', 'بي إيه'),
  ];
  expect(teacherSpeech([q, angle, ...bad], [{ id: 'u', text }])).toEqual(['', '', ...bad]);
});

it('preserves magnitude and decimal precision across digit styles', () => {
  const source = { id: 'u', text: 'b) إذا كان AB = ١٢٫٥ cm، فما طول الضلع الآخر؟' };
  const text =
    'باء: إذا كان طول القطعة إيه بي يساوي اثني عشر فاصلة خمسة سنتيمتر، فما طول الضلع الآخر؟';
  const altered = text.replace('فاصلة خمسة', 'فاصلة ستة');
  expect(teacherSpeech([text, altered], [source])).toEqual(['', altered]);
});
