// A staff correction of a measured board, all the way: the editor's own session and Save, the real
// route, the real guards, a real database and the board read back. Only the browser's cookie jar
// and its network are stood in for.
import { existsSync } from 'node:fs';

import {
  whiteboardBoardWidths,
  whiteboardProgramAt,
  type WhiteboardEpisodeContent,
  type WhiteboardProgram,
} from '@openmaic/dsl';
import { chromium } from 'playwright-core';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { useWhiteboardEditSession } from '@/components/edit/surfaces/whiteboard/whiteboard-edit-session';
import { commitWhiteboardDraft } from '@/lib/edit/whiteboard-visual-save';
import {
  EXPECTED_SCENE_REVS_HEADER,
  fetchSceneRevisions,
} from '@/lib/persistence/scene-revision-registry';
import { checkMeasuredEpisode } from '@/lib/server/teaching-package/whiteboard-episode/measured-layout';
import { useStageStore } from '@/lib/store/stage';
import {
  boardEditStore,
  PINNED_QUOTE,
  type BoardEditStore,
} from '../fixtures/whiteboard-episode/board-edit-lesson';
import { linkedBoardContent } from '../fixtures/whiteboard-episode/linked-board';
import partC from '../fixtures/whiteboard-episode/proof-part-c.json';

vi.mock('@/lib/persistence/bootstrap', () => ({
  isBrowserPersistenceEnabled: () => true,
  getPersistenceRequestHeaders: async () => ({}),
}));

type Row = Record<string, unknown>;

/** Two episodes: the second one names "air" of the first, and nothing on its own board shows it. */
function airLesson(): WhiteboardProgram[] {
  const first = linkedBoardContent().program;
  Object.assign(first.steps[0]!.ops[0]!, { text: 'dry air' });
  const next = linkedBoardContent().program;
  delete next.boardLayouts;
  Object.assign(next, {
    episodeId: 'after',
    boardLinks: {
      v: 1,
      links: [
        {
          id: 'next',
          version: 1,
          sources: [{ target: { id: 'topic', text: 'air' }, versions: [0] }],
        },
      ],
    },
    boardView: { v: 1, width: 1600, height: 900, tops: [2000], tones: [], bottom: 2160 },
    steps: [
      {
        ...next.steps[0]!,
        ops: [{ ...next.steps[0]!.ops[0]!, id: 'next', y: 2100, text: 'air moves' }],
      },
    ],
  });
  return [first, next];
}

describe.runIf(existsSync(chromium.executablePath()))('Save of a measured board', () => {
  let store: BoardEditStore;
  beforeAll(async () => {
    store = await boardEditStore();
    vi.stubGlobal('document', { cookie: 'teaching_package_learner_key=tp%3Aboard-edit' });
  }, 60_000);
  afterAll(() => store.close());
  beforeEach(() => {
    store.calls = [];
  });

  const session = () => useWhiteboardEditSession.getState();
  const open = (programs: WhiteboardProgram[]) => store.open(programs);
  const stored = (stageId: string, sceneId: string) => store.stored(stageId, sceneId);
  const rows = (stageId: string) => store.rows(stageId);
  const change = (stepId: string, opIndex: number, fields: Row) =>
    store.change(stepId, opIndex, fields);
  /** What the Save button does. */
  async function save() {
    const { source, saveAnchor, history } = session();
    const outcome = await commitWhiteboardDraft(
      source!,
      saveAnchor!,
      { kind: 'save', draft: history!.present },
      () => session().source === source,
    );
    if (outcome.kind === 'saved') session().seed(outcome.scene, true);
    return outcome;
  }
  async function post(stageId: string, body: Row, own: Row = {}) {
    const manifest = await fetchSceneRevisions(stageId);
    const response = await store.serve(`/api/stages/${stageId}/scenes/scene-1/board-edit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        stageRevision: manifest?.rev,
        sceneRevision: manifest?.scenes.find(({ id }) => id === 'scene-1')?.rev,
        ...body,
        ...own,
      }),
    });
    const text = await response.text();
    return { status: response.status, body: text.startsWith('{') ? JSON.parse(text) : text };
  }
  const opAt = (content: WhiteboardEpisodeContent, stepId: string, i: number, width = 1600) =>
    whiteboardProgramAt(content.program, width).steps.find(({ id }) => id === stepId)!.ops[
      i
    ] as unknown as Row;

  it('saves the three corrections of the proof lesson, and the editor goes on from what was saved', async () => {
    const { stageId, scene } = await open([partC as unknown as WhiteboardProgram]);
    const latex = String.raw`(5c)(4)=4(5c)=20c`;
    expect(change('work_c_square', 6, { latex })).toBeNull();
    expect(await save()).toMatchObject({ kind: 'saved' });

    const first = await stored(stageId, scene.id);
    expect(opAt(first.content, 'work_c_square', 6)).toMatchObject({ latex });
    expect(session().source!.content).toEqual(first.content);
    // The colour and the sum that use this product still name its result.
    const cited = first.content.program.boardLinks!.links.flatMap(({ sources }) =>
      sources.filter(({ target }) => target.id === 'c_prod_2' && target.math === '20c'),
    );
    expect(cited.length).toBeGreaterThan(0);
    expect(whiteboardBoardWidths(first.content.program)).toEqual([1600, 1100, 760]);
    // Neither the lesson nor its correction has anything to forgive.
    const errors = async (content: WhiteboardEpisodeContent) =>
      (await checkMeasuredEpisode(content, [])).findings.filter(
        ({ severity }) => severity === 'error',
      );
    expect(await errors(structuredClone(scene.content))).toEqual([]);
    expect(await errors(structuredClone(first.content))).toEqual([]);

    // Two corrections of one line in one Save, on top of the board that came back.
    expect(change('work_c_square', 5, { x: 71 })).toBeNull();
    expect(change('work_c_square', 5, { size: 41 })).toBeNull();
    store.calls = [];
    expect(await save()).toMatchObject({ kind: 'saved' });
    expect(store.calls.filter(({ method }) => method !== 'GET')).toMatchObject([
      { method: 'POST', path: `/api/stages/${stageId}/scenes/${scene.id}/board-edit` },
    ]);

    const second = await stored(stageId, scene.id);
    expect(opAt(second.content, 'work_c_square', 5)).toMatchObject({ x: 71, size: 41 });
    expect(opAt(second.content, 'work_c_square', 6)).toMatchObject({ latex });
    for (const width of [1100, 760])
      expect(opAt(second.content, 'work_c_square', 5, width).size).toBeGreaterThan(
        opAt(scene.content, 'work_c_square', 5, width).size as number,
      );
    expect(second.actions).toEqual(scene.actions);
    expect(useStageStore.getState().scenes[0]!.content).toEqual(second.content);
    expect(session().source!.content).toEqual(second.content);
  }, 180_000);

  it('asks the later scene before it changes what that scene names', async () => {
    const { stageId } = await open(airLesson());
    const before = await rows(stageId);
    for (const text of ['dry gas', 'new air or dry air']) {
      expect(change('ask', 0, { text })).toBe('invalid');
      // The server does not take the editor's word for it.
      expect(
        await post(stageId, { changes: [{ stepId: 'ask', opIndex: 0, fields: { text } }] }),
      ).toEqual({
        status: 422,
        body: {
          error: {
            code: 'WHITEBOARD_EDIT_REFUSED',
            message: expect.any(String),
            details: { at: 'WB_EDIT_LATER_REFERENCE_P2_S1_O1', sceneId: 'scene-2' },
          },
        },
      });
    }
    expect(await rows(stageId)).toEqual(before);

    expect(change('ask', 0, { text: 'very dry air' })).toBeNull();
    expect(await save()).toMatchObject({ kind: 'saved' });
    const saved = await stored(stageId, 'scene-1');
    for (const width of [1600, 760])
      expect(String(opAt(saved.content, 'ask', 0, width).text).replace(/\s+/g, ' ')).toBe(
        'very dry air',
      );
    // One Save changes one scene.
    expect((await rows(stageId))[1]).toEqual(before[1]);
  }, 180_000);

  it('shows the server’s place for a refusal, and keeps the draft', async () => {
    const { stageId, scene } = await open([linkedBoardContent().program]);
    const before = await rows(stageId);
    const last = scene.content.program.steps.at(-1)!;
    expect(change(last.id, 0, { size: 14 })).toBeNull();
    expect(await save()).toEqual({
      kind: 'refused',
      at: expect.stringMatching(/^WB_EDIT_READABLE_P1_S\d+_O1_W1600$/),
    });
    expect(session().history!.present).not.toEqual(scene.content);
    expect(await rows(stageId)).toEqual(before);
    // Back to the original there is nothing to save, and nothing is sent.
    session().undo();
    store.calls = [];
    expect(await save()).toEqual({ kind: 'unsupported' });
    expect(store.calls).toEqual([]);
  }, 120_000);

  it('takes no source, colour, place or other field from the browser', async () => {
    const { stageId, scene } = await open([linkedBoardContent().program]);
    const before = await rows(stageId);
    const edit = (fields: Row, own: Row = {}) => ({
      changes: [{ stepId: 'ask', opIndex: 0, fields, ...own }],
    });
    for (const own of [
      { boardLinks: { v: 1, links: [] } },
      { boardLayouts: [] },
      { scene: scene.content },
    ])
      expect(await post(stageId, edit({ x: 60 }), own)).toMatchObject({ status: 400 });
    expect(await post(stageId, edit({ x: 60 }, { links: [] }))).toMatchObject({ status: 400 });
    for (const fields of [{ id: 'other' }, { cue: null }, { op: 'equation' }, { tone: 'result' }])
      expect(await post(stageId, edit(fields))).toMatchObject({
        status: 422,
        body: { error: { details: { at: 'WB_EDIT_TARGET_P1_S1_O1' } } },
      });

    // The ordinary scene write goes on refusing everything that follows from a change.
    const put = async (alter: (program: WhiteboardProgram) => void) => {
      const manifest = await fetchSceneRevisions(stageId);
      const next = structuredClone(scene);
      alter(next.content.program);
      const response = await store.serve(
        `/api/persistence/documents/${stageId}/scenes/${scene.id}`,
        {
          method: 'PUT',
          headers: {
            'content-type': 'application/json',
            [EXPECTED_SCENE_REVS_HEADER]: encodeURIComponent(
              JSON.stringify({ [scene.id]: manifest!.scenes[0]!.rev }),
            ),
          },
          body: JSON.stringify(next),
        },
      );
      return [response.status, (await response.json()).error.code];
    };
    // Each of them is a well-formed board. Only the guard can tell.
    const forged: Record<string, (program: WhiteboardProgram) => void> = {
      link: (p) => void p.boardLinks!.links[1]!.sources.pop(),
      tone: (p) => void (p.boardView!.tones[0]!.tone = 'c'),
      place: (p) => void (p.boardLayouts![0]!.steps.ask![0]!.x = 90),
      'only the wide board': (p) => void Object.assign(p.steps[0]!.ops[0]!, { x: 90 }),
    };
    for (const [name, alter] of Object.entries(forged))
      expect([name, ...(await put(alter))]).toEqual([name, 422, 'WHITEBOARD_EDIT_REFUSED']);
    expect(await rows(stageId)).toEqual(before);
  }, 120_000);

  it('answers with its own revision when the next edit commits before the response', async () => {
    const { stageId } = await open([linkedBoardContent().program]);
    const before = Number((await rows(stageId))[0]!.rev);
    const edit = (color: string) => ({
      changes: [{ stepId: 'ask', opIndex: 0, fields: { color } }],
    });
    const connect = store.pool.connect.bind(store.pool);
    let interleaved = false;
    let second: Awaited<ReturnType<typeof post>> | undefined;
    const hook = vi.spyOn(store.pool, 'connect').mockImplementation(async () => {
      const client = await connect();
      return {
        ...client,
        async query(sql, values) {
          const result = await client.query(sql, values);
          if (
            !interleaved &&
            /^COMMIT/i.test(sql.trim()) &&
            Number((await rows(stageId))[0]!.rev) > before
          ) {
            interleaved = true;
            second = await post(stageId, edit('red'));
          }
          return result;
        },
      };
    });
    try {
      const first = await post(stageId, edit('blue'));
      expect(second).toMatchObject({ status: 200, body: { rev: before + 2 } });
      expect(first).toMatchObject({ status: 200, body: { rev: before + 1 } });
      expect(opAt(first.body.scene.content, 'ask', 0).color).toBe('blue');
      expect(opAt(second!.body.scene.content, 'ask', 0).color).toBe('red');
    } finally {
      hook.mockRestore();
    }
  });

  it('needs the current revisions and a write grant for this lesson', async () => {
    const { stageId } = await open([linkedBoardContent().program]);
    const before = await rows(stageId);
    const body = { changes: [{ stepId: 'ask', opIndex: 0, fields: { color: 'blue' } }] };
    const { rev } = (await fetchSceneRevisions(stageId))!;
    expect(await post(stageId, body, { sceneRevision: 0 })).toMatchObject({
      status: 409,
      body: { error: { code: 'SCENE_REVISION_CONFLICT' } },
    });
    expect(await post(stageId, body, { stageRevision: rev + 1 })).toMatchObject({ status: 409 });
    store.cookie = store.grant(stageId, 'read').cookie;
    expect(await post(stageId, body)).toMatchObject({
      status: 403,
      body: { error: { code: 'READ_ONLY_GRANT' } },
    });
    const revisions = { stageRevision: rev, sceneRevision: 1 };
    store.cookie = '';
    expect((await post(stageId, body, revisions)).status).toBe(404);
    store.cookie = store.grant('stage-of-others', 'write').cookie;
    expect((await post(stageId, body, revisions)).status).toBe(404);
    expect(await rows(stageId)).toEqual(before);

    // Someone else saved in between: the tab keeps its draft and is told.
    store.cookie = store.grant(stageId, 'write').cookie;
    expect(change('ask', 0, { color: 'blue' })).toBeNull();
    expect((await post(stageId, body)).status).toBe(200);
    expect(await save()).toEqual({ kind: 'stale' });
  }, 120_000);

  it('never changes a protected quote', async () => {
    const program = linkedBoardContent().program;
    Object.assign(program.steps[0]!.ops[0]!, { text: PINNED_QUOTE });
    const { stageId } = await open([program]);
    const before = await rows(stageId);
    for (const fields of [{ text: 'other words' }, { x: 60 }, { color: 'blue' }])
      expect(
        await post(stageId, { changes: [{ stepId: 'ask', opIndex: 0, fields }] }),
      ).toMatchObject({ status: 422, body: { error: { code: 'WHITEBOARD_EDIT_REFUSED' } } });
    expect(await rows(stageId)).toEqual(before);
  }, 120_000);

  it('moves a protected quote only as a whole, with every word it had', async () => {
    const program = linkedBoardContent().program;
    const last = program.steps.at(-1)!;
    Object.assign(last.ops[0]!, { text: PINNED_QUOTE });
    const { stageId, scene } = await open([program]);
    const text = Array.from({ length: 60 }, () => 'warm dry air').join(' ');
    expect(change('ask', 0, { text })).toBeNull();
    expect(await save()).toMatchObject({ kind: 'saved' });
    const saved = await stored(stageId, scene.id);
    for (const width of [1600, 760]) {
      const [now, was] = [saved, scene].map(({ content }) => opAt(content, last.id, 0, width));
      expect(now!.y).toBeGreaterThan(was!.y as number);
      expect({ ...now, y: was!.y }).toEqual(was);
    }
  }, 120_000);

  it('keeps the ordinary Save of a board that was never measured', async () => {
    const program = linkedBoardContent().program;
    delete program.boardView;
    delete program.boardLayouts;
    const { stageId, scene } = await open([program]);
    expect(change('ask', 0, { x: 60 })).toBeNull();
    const draft = session().history!.present;
    store.calls = [];
    expect(await save()).toMatchObject({ kind: 'saved' });
    expect(store.calls.filter(({ method }) => method !== 'GET')).toMatchObject([
      { method: 'PUT', path: `/api/persistence/documents/${stageId}/scenes/${scene.id}` },
    ]);
    expect((await stored(stageId, scene.id)).content).toEqual(draft);
    const edit = { changes: [{ stepId: 'ask', opIndex: 0, fields: { x: 70 } }] };
    expect(await post(stageId, edit)).toMatchObject({
      status: 422,
      body: { error: { code: 'SCENE_TYPE_NOT_EDITABLE' } },
    });
  }, 120_000);
});
