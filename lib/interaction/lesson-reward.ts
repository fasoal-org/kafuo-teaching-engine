export interface ActivityReward {
  total: number;
  earned: number;
  bonus: number;
  retry: boolean;
}

export function activityReward(value: unknown, recorded: unknown, status: unknown) {
  if (!value || typeof value !== 'object' || recorded !== true) return {};
  const { total, earned, bonus, retry } = value as ActivityReward;
  if (
    !Number.isSafeInteger(total) ||
    ![0, 5, 10].includes(earned) ||
    ![0, 5].includes(bonus) ||
    total < earned + bonus ||
    typeof retry !== 'boolean' ||
    (status !== 'correct' && status !== 'incorrect') ||
    (status === 'incorrect' && (earned || bonus)) ||
    (bonus && !earned) ||
    (retry && status !== 'incorrect')
  )
    return {};
  return { reward: { total, earned, bonus, retry } };
}

export function lessonReward(value: unknown) {
  if (!value || typeof value !== 'object') return null;
  const { total, completion } = value as { total: number; completion: number };
  return Number.isSafeInteger(total) &&
    (completion === 0 || completion === 20) &&
    total >= completion
    ? { total, completion }
    : null;
}
