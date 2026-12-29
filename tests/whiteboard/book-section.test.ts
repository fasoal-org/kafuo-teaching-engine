import { expect, it } from 'vitest';
import { sanitizeLearnerDelivery } from '@/lib/server/teaching-package/learner-quiz-delivery';
import { bookSectionOf, outlineGroups } from '@/lib/whiteboard/book-section';

const at = (order?: number, title?: string) => ({
  teachingStage: { key: 'k', flowIndex: 1, ...(order && { bookSection: { order, title } }) },
});

it('groups neighbours by the section each part names, and guesses none', () => {
  const scenes = [at(), at(1), at(1, ' Angles '), at(2), at(), at(2)];
  expect(outlineGroups(scenes).map((g) => [g.section, g.items.map((i) => i.index)])).toEqual([
    [undefined, [0]],
    [{ order: 1, title: 'Angles' }, [1, 2]],
    [{ order: 2 }, [3]],
    [undefined, [4]],
    [{ order: 2 }, [5]],
  ]);
  expect(bookSectionOf({ bookSection: { order: 0 } })).toBeUndefined();

  // A board that has not started tells a learner nothing, its section included.
  const held = {
    id: 's',
    stageId: 'stage',
    type: 'whiteboard-episode',
    title: 'Hidden',
    order: 1,
    actions: [],
    ...at(3, 'Hidden'),
  };
  expect(JSON.stringify(sanitizeLearnerDelivery(held))).not.toMatch(/bookSection|Hidden/u);
});

it('releases only section order and still sanitizes nested activities', () => {
  const scene = {
    ...at(2, 'hidden section'),
    bookSection: { order: 6, title: 'hidden alias' },
    type: 'quiz',
    id: 'quiz',
    stageId: 'stage',
    title: 'hidden answer',
    content: { type: 'quiz', questions: [] },
  };
  const activity = {
    type: 'activity',
    inputType: 'choice',
    prompt: 'Choose',
    key: 'private key',
  };
  const quiz = sanitizeLearnerDelivery({
    ...scene,
    teachingStage: { ...scene.teachingStage, activity },
  });
  expect(quiz).toMatchObject({
    bookSection: { order: 2 },
    teachingStage: { activity: { prompt: 'Choose' } },
  });
  expect(JSON.stringify(quiz)).not.toMatch(/hidden|private/u);
  const step = { title: 'Introduction', sentences: [{}] };
  const board = sanitizeLearnerDelivery(
    {
      ...scene,
      type: 'whiteboard-episode',
      title: step.title,
      content: { type: 'whiteboard-episode', program: { steps: [step, step] } },
    },
    new Map([['quiz', { steps: [step] } as never]]),
    'quiz',
  );
  expect(board).toMatchObject({ bookSection: { order: 2 }, title: step.title });
  expect(JSON.stringify(board)).not.toContain('hidden');
});
