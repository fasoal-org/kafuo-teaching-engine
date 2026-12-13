import { it, expect } from 'vitest';
import { activityReward, lessonReward } from '@/lib/interaction/lesson-reward';

it('accepts only confirmed, consistent lesson points', () => {
  const reward = { earned: 10, bonus: 5, total: 35, retry: false };
  expect(activityReward(reward, true, 'correct')).toEqual({ reward });
  expect(activityReward(reward, false, 'correct')).toEqual({});
  expect(activityReward(reward, true, 'incorrect')).toEqual({});
  expect(activityReward({ ...reward, retry: true }, true, 'correct')).toEqual({});
  expect(lessonReward({ total: 10, completion: 20 })).toBeNull();
  expect(lessonReward({ total: 55, completion: 20 })).toEqual({ total: 55, completion: 20 });
});
