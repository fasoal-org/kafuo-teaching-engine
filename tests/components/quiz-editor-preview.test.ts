// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isClassroomPreview } from '@/lib/access-code/classroom-preview';
import { AccessCodeGuard } from '@/components/access-code-guard';
import { AttemptFigures, QuizView } from '@/components/scene-renderers/quiz-view';
import { createEditorQuizPreview } from '@/lib/quiz/editor-preview';
import { loadQuizAttemptState } from '@/lib/quiz/runtime';

const covers = vi.hoisted(() => vi.fn());
const route = vi.hoisted(() => ({ path: '/classroom/stage-a' }));
// jsdom has no animation clock for AnimatePresence's exit-before-enter transition.
vi.mock('motion/react', async (original) => ({
  ...(await original<typeof import('motion/react')>()),
  AnimatePresence: ({ children }: { children: React.ReactNode }) => {
    if (Array.isArray(children) && children.some((child) => child?.key === 'cover')) covers();
    return children;
  },
}));
vi.mock('next/navigation', () => ({ usePathname: () => route.path }));
vi.mock('@/components/access-code-modal', () => ({
  AccessCodeModal: () => 'Login required',
}));
vi.mock('@/lib/hooks/use-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key, locale: 'en-US' }),
}));
vi.mock('@/lib/quiz/runtime', async (original) => ({
  ...(await original<typeof import('@/lib/quiz/runtime')>()),
  loadQuizAttemptState: vi.fn(async () => ({ attemptId: 'normal' })),
}));

it('rejects foreign, malformed or excessive attempt figures', () => {
  const src = '/api/classroom-media/stage-a/media/src_4_123abcde.png';
  for (const attemptFigures of [
    [{ src: 'https://example.org' }],
    [{ src: src + '?x' }],
    [{ src: src.replace('stage-a', 'stage-b') }],
    Array(9).fill({ src }),
  ]) {
    expect(
      AttemptFigures({
        question: { question: 'x', attemptFigures } as never,
        stageId: 'stage-a',
        number: 1,
      }),
    ).toBeNull();
  }
});

describe('editor quiz preview', () => {
  let root: Root;
  let host: HTMLElement;
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    route.path = '/classroom/stage-a';
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    expect(isClassroomPreview('stage-a')).toBe(false);
    host.remove();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  const render = (stageId = 'stage-a') =>
    act(async () => {
      root.render(
        createElement(
          AccessCodeGuard,
          null,
          createElement(QuizView, {
            stageId,
            sceneId: 'scene-1',
            inlinePractice: true,
            questions: [
              {
                id: 'q',
                type: 'single',
                ...{
                  attemptFigures: [
                    {
                      src: '/api/classroom-media/stage-a/media/src_4_123abcde.png',
                    },
                  ],
                },
                question: 'Choose four',
                options: [{ label: 'Four', value: 'A' }],
                answer: ['A'],
              },
            ],
          }),
        ),
      );
    });

  it('waits for the scoped grant and renders a working quiz without learner reads or writes', async () => {
    let resolve!: (r: Response) => void;
    const request = vi.fn(
      () =>
        new Promise<Response>((done) => {
          resolve = done;
        }),
    );
    vi.stubGlobal('fetch', request);
    await render();
    expect(loadQuizAttemptState).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledWith('/api/access-code/status?stageId=stage-a');
    await act(async () =>
      resolve(
        Response.json({
          enabled: true,
          authenticated: false,
          editorGrantCovered: true,
        }),
      ),
    );
    expect(isClassroomPreview('stage-a')).toBe(true);
    expect(isClassroomPreview('stage-b')).toBe(false);
    expect(host.textContent).toContain('Choose four');
    expect(host.querySelector('img')?.getAttribute('src')).toBe(
      '/api/classroom-media/stage-a/media/src_4_123abcde.png',
    );
    const click = async (text: string) => {
      const button = Array.from(host.querySelectorAll('button')).find((b) =>
        b.textContent?.includes(text),
      );
      expect(button).toBeDefined();
      await act(async () => button!.click());
    };
    await click('Four');
    expect(Object.keys(localStorage).filter((k) => k.startsWith('quizRecovery.v2:'))).toEqual([]);
    await click('quiz.submitAnswers');
    expect(host.textContent).toContain('quiz.retry');
    await click('quiz.retry');
    expect(covers).not.toHaveBeenCalled();
    expect(host.textContent).toContain('quiz.submitAnswers');
    expect(loadQuizAttemptState).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('drops coverage on navigation to a different classroom', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          Response.json({
            enabled: true,
            authenticated: false,
            editorGrantCovered: true,
          }),
        )
        .mockResolvedValueOnce(
          Response.json({
            enabled: true,
            authenticated: false,
            editorGrantCovered: false,
          }),
        ),
    );
    await render();
    expect(host.textContent).toContain('Choose four');
    route.path = '/classroom/stage-b';
    await render('stage-b');
    expect(host.textContent).toContain('Login required');
    expect(host.textContent).not.toContain('Choose four');
    expect(loadQuizAttemptState).not.toHaveBeenCalled();
  });

  it('keeps the normal runtime for authenticated users', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          enabled: true,
          authenticated: true,
          editorGrantCovered: false,
        }),
      ),
    );
    await render();
    expect(loadQuizAttemptState).toHaveBeenCalledOnce();
    expect(host.textContent).toContain('Choose four');
  });

  it('isolates scenes and pages and ignores stale writes after retry', async () => {
    const preview = createEditorQuizPreview('stage-a');
    const { attemptId } = await preview.load('scene');
    const draft = {
      stageId: 'stage-a',
      sceneId: 'scene',
      attemptId,
      phase: 'draft' as const,
      answers: { q: ['A'] },
    };
    await preview.write({ ...draft, stageId: 'stage-b' });
    expect((await preview.load('scene')).state).toBeUndefined();
    await preview.write(draft);
    expect((await preview.load('scene')).state?.answers).toEqual(draft.answers);
    expect((await preview.load('other')).state).toBeUndefined();
    expect((await createEditorQuizPreview('stage-a').load('scene')).state).toBeUndefined();
    await preview.write({ ...draft, startNewAttempt: true });
    await preview.write(draft);
    const next = await preview.load('scene');
    expect(next.attemptId).not.toBe(attemptId);
    expect(next.state).toBeUndefined();
  });
});
