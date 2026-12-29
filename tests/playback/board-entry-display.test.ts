import { expect, it } from 'vitest';
import { learnerActivityAction } from '@/lib/delivery/interactive-compatibility';
import { boardTaskDisplay, entryRequest } from '@/lib/interaction/board-task-display';

it('keeps unchecked entry text out of learner and staff displays', () => {
  const action = {
    type: 'activity',
    pattern: 'independent_application',
    evaluation: 'deterministic',
    id: 'wb-check-' + 'a'.repeat(24) + '-2',
    inputType: 'numeric',
    prompt: 'احسب 12+4',
    authority: { source: 'calculation' },
    entryPrompt: 'استخدم علاقة الزاويتين المتتامتين ثم أدخل القياس.',
    key: { kind: 'numeric', value: 16 },
  };
  const before = structuredClone(action);
  const delivered = learnerActivityAction(action);
  expect(delivered.prompt).toBe(entryRequest('', true));
  expect(entryRequest('The answer is B', false)).toBe(entryRequest('', false));
  expect(boardTaskDisplay(action)).toBe(delivered.prompt);
  expect(boardTaskDisplay(delivered)).toBe(delivered.prompt);
  expect(delivered).not.toHaveProperty('key');
  expect(delivered).not.toHaveProperty('authority');
  expect(action).toEqual(before);
  for (const changes of [{ inputType: 'choice' }, { id: 'other' }, { pattern: 'other' }]) {
    const choice = { ...action, ...changes, entryPrompt: 'The answer is B' };
    expect(learnerActivityAction(choice).prompt).toBe(action.prompt);
  }
});
