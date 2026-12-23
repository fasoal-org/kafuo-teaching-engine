// @vitest-environment jsdom
// The Save button of a measured board, pressed. The control, the edit session, the editor store,
// the browser's own persistence, the route, its guards and the database are the real ones.
import { existsSync } from 'node:fs';
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { WhiteboardProgram } from '@openmaic/dsl';
import { chromium } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { WhiteboardEditScene } from '@/components/edit/surfaces/whiteboard/whiteboard-edit-properties';
import { useWhiteboardEditSession } from '@/components/edit/surfaces/whiteboard/whiteboard-edit-session';
import { WhiteboardVisualSaveControls } from '@/components/edit/surfaces/whiteboard/WhiteboardVisualSaveControls';
import en from '@/lib/i18n/locales/en-US.json';
import { sceneRev } from '@/lib/persistence/scene-revision-registry';
import { useStageStore } from '@/lib/store/stage';
import {
  boardEditStore,
  type BoardEditStore,
} from '../../fixtures/whiteboard-episode/board-edit-lesson';
import partC from '../../fixtures/whiteboard-episode/proof-part-c.json';

vi.hoisted(() => {
  // Read once, when the browser's persistence is loaded.
  process.env.NEXT_PUBLIC_PERSISTENCE = '1';
});
vi.mock('@/lib/hooks/use-i18n', () => ({
  useI18n: () => ({
    t: (key: string) =>
      key
        .split('.')
        .reduce<unknown>(
          (value, part) =>
            value && typeof value === 'object'
              ? (value as Record<string, unknown>)[part]
              : undefined,
          en,
        ) ?? key,
  }),
}));

const words = en.edit.whiteboard.saveVisual;
const LINE = 'work_c_square';
const proof = () => structuredClone(partC) as unknown as WhiteboardProgram;

/** A later scene that names the last result of the proof board, whole or by one of its terms. */
function laterScene(math?: string): WhiteboardProgram {
  const { steps, ...board } = proof();
  const [step] = steps;
  const [sentence] = step!.sentences;
  delete board.boardLayouts;
  return {
    ...board,
    episodeId: 'after',
    boardLinks: {
      v: 1,
      links: [
        {
          id: 'next',
          version: 1,
          sources: [{ target: { id: 'result_c', ...(math && { math }) }, versions: [0] }],
        },
      ],
    },
    boardView: { v: 1, width: 1600, height: 900, tops: [4000], tones: [], bottom: 4160 },
    steps: [
      {
        ...step!,
        id: 'next_step',
        sentences: [{ ...sentence!, id: 'next_sentence' }],
        ops: [
          {
            op: 'equation',
            id: 'next',
            latex: 'c=1',
            x: 570,
            y: 4100,
            size: 40,
            anchor: 'start',
            cue: { sentenceId: 'next_sentence', text: sentence!.text.split(' ')[0]! },
          },
        ],
      },
    ],
  } as WhiteboardProgram;
}

describe.runIf(existsSync(chromium.executablePath()))('the Save button of a measured board', () => {
  let store: BoardEditStore;
  let root: Root;
  let container: HTMLDivElement;
  beforeAll(async () => {
    store = await boardEditStore();
  }, 60_000);
  afterAll(() => store.close());
  afterEach(() => {
    root.unmount();
    container.remove();
  });

  /** As the editor mounts it: with the scene that is live now. */
  function Controls() {
    const scene = useStageStore((state) => state.getCurrentScene());
    return createElement(WhiteboardVisualSaveControls, {
      scene: scene as WhiteboardEditScene,
      locked: false,
    });
  }
  async function open(programs: WhiteboardProgram[]) {
    const lesson = await store.open(programs);
    document.cookie = `teaching_package_learner_key=${encodeURIComponent(lesson.learnerKey)}; Path=/`;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    root.render(createElement(Controls));
    await vi.waitFor(() => expect(button().disabled).toBe(true));
    return lesson;
  }
  const button = () =>
    [...container.querySelectorAll('button')].find(
      ({ textContent }) => textContent === words.action,
    )!;
  const message = () => container.querySelector('p[role]')?.textContent;
  async function press(answer: string) {
    await vi.waitFor(() => expect(button().disabled).toBe(false));
    store.calls = [];
    // A refusal can come at once, so what the control shows is written down as it changes.
    const shown: [string | undefined, boolean][] = [];
    const watch = new MutationObserver(() => shown.push([message(), button().disabled]));
    watch.observe(container, { childList: true, subtree: true, characterData: true });
    button().click();
    try {
      await vi.waitFor(
        () => {
          expect(shown.length).toBeGreaterThan(0);
          expect(message()).not.toBe(words.saving);
        },
        { timeout: 100_000, interval: 100 },
      );
    } finally {
      watch.disconnect();
    }
    expect(shown[0]).toEqual([words.saving, true]);
    expect(message()).toContain(answer);
  }
  /** Everything the browser sent that is not a read. */
  const sent = () => store.calls.filter(({ method }) => method !== 'GET');
  const session = () => useWhiteboardEditSession.getState();
  const revisions = async (stageId: string) => {
    const response = await store.serve(`/api/stages/${stageId}/scene-revisions`);
    const { rev, scenes } = (await response.json()) as { rev: number; scenes: { rev: number }[] };
    return { stageRevision: rev, sceneRevision: scenes[0]!.rev };
  };

  it('sends one change, shows what was saved, and saves the next one on top of it', async () => {
    const { stageId, scene } = await open([proof()]);
    const path = `/api/stages/${stageId}/scenes/${scene.id}/board-edit`;
    const edits = [
      { opIndex: 6, fields: { latex: String.raw`(5c)(4)=4(5c)=20c` } },
      { opIndex: 5, fields: { x: 71, size: 41 } },
    ];
    let before = await revisions(stageId);
    for (const { opIndex, fields } of edits) {
      expect(store.change(LINE, opIndex, fields)).toBeNull();
      await press(words.saved);
      expect(sent()).toEqual([
        { method: 'POST', path, body: { ...before, changes: [{ stepId: LINE, opIndex, fields }] } },
      ]);

      // The editor holds exactly what a fresh read gives, and goes on from its revision.
      const saved = await store.stored(stageId, scene.id);
      const now = await revisions(stageId);
      expect(now.sceneRevision).toBe(before.sceneRevision + 1);
      expect(sceneRev(stageId, scene.id)).toBe(now.sceneRevision);
      expect(session().saveAnchor!.revision).toBe(now.sceneRevision);
      expect(session().source!.content).toEqual(saved.content);
      expect(session().history!.present).toEqual(saved.content);
      expect(useStageStore.getState().getCurrentScene()!.content).toEqual(saved.content);
      expect(button().disabled).toBe(true);
      before = now;
    }
    const { content } = await store.stored(stageId, scene.id);
    const line = content.program.steps.find(({ id }) => id === LINE)!.ops;
    expect(line[6]).toMatchObject(edits[0]!.fields);
    expect(line[5]).toMatchObject(edits[1]!.fields);
  }, 240_000);

  it('shows where a later scene would lose its reference, and stores nothing', async () => {
    const { stageId } = await open([proof(), laterScene()]);
    // Someone else has the later scene name one term meanwhile. This tab does not know it.
    const later = await store.stored(stageId, 'scene-2');
    later.content.program.boardLinks = laterScene('24').boardLinks;
    await store.pool.query('UPDATE document_scenes SET data = $3 WHERE stage_id = $1 AND id = $2', [
      stageId,
      'scene-2',
      JSON.stringify(later),
    ]);
    const before = await store.rows(stageId);

    const steps = session().source!.content.program.steps;
    const step = steps.at(-1)!;
    const last = step.ops.findLastIndex((op) => op.op === 'transform' && op.target === 'result_c');
    expect(step.ops[last]).toMatchObject({ latex: '=25c^2+80c+24' });
    expect(store.change(step.id, last, { latex: '=25c^2+80c+25' })).toBeNull();
    const draft = session().history!.present;

    await press(words.refused);
    expect(container.querySelector('p[role=alert] bdi')?.textContent).toBe(
      'WB_EDIT_LATER_REFERENCE_P2_S1_O1',
    );
    expect(sent()).toHaveLength(1);
    expect(await store.rows(stageId)).toEqual(before);
    // The draft is still there, and can be changed and tried again.
    expect(session().history!.present).toBe(draft);
    expect(button().disabled).toBe(false);
  }, 240_000);
});
