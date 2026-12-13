/**
 * The operation token, the owner and the failure transition of the lecture board
 * (`lib/action/lecture-board.ts`, whiteboard plan §4.11 A), at the module's own functions.
 *
 * - A board record of the expandable runtime is owned by the token it was created under.
 * - A token is current for a record when its epoch is the owner's and the epoch now, its
 *   scene is the owner's, and its generation is not lower than the owner's.
 * - Every write a board operation makes carries a token, and a stale one is dropped.
 * - A record of the legacy runtime has no owner and no failed state, and takes every write.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PPTElement } from '@openmaic/dsl';

const mocks = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn() }));

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ warn: mocks.warn, info: vi.fn(), error: mocks.error, debug: vi.fn() }),
}));

import {
  addLectureBoardElement,
  closeLectureBoard,
  createLectureBoardDraft,
  deleteLectureBoardElement,
  emptyLectureBoard,
  endLectureBoard,
  failLectureBoard,
  fenceLectureBoard,
  lectureBoardEpoch,
  lectureBoardFailed,
  lectureBoardOwnedBy,
  lectureBoardRereadRefused,
  lectureBoardTakes,
  openLectureBoard,
  publishLectureBoard,
  raiseLectureBoardEpoch,
  registerExpandableLectureBoard,
  reownLectureBoard,
  setLectureBoardClearing,
  setLectureBoardExtent,
  setLectureBoardMinimized,
  setLectureBoardNavigable,
  setLectureBoardView,
  settleLectureBoard,
  updateLectureBoardElement,
  type LectureBoardToken,
} from '@/lib/action/lecture-board';
import { useCanvasStore } from '@/lib/store/canvas';
import { resolveShownBoard } from '@/lib/whiteboard/shown-board';

const SCENE = 'scene-1';
const record = () => useCanvasStore.getState().lectureBoard;
const ids = (): string[] => (record()?.whiteboard.elements ?? []).map((element) => element.id);

/** A token read now: the epoch now, the scene, and a generation. */
const tokenNow = (generation = 5, sceneId: string | null = SCENE): LectureBoardToken => ({
  generation,
  epoch: lectureBoardEpoch(),
  sceneId,
});

const text = (id: string, top = 40): PPTElement =>
  ({
    id,
    type: 'text',
    left: 60,
    top,
    width: 400,
    height: 60,
    rotate: 0,
    content: `<p>${id}</p>`,
    defaultFontName: '',
    defaultColor: '#333333',
  }) as unknown as PPTElement;

/** An expandable board opened under `token`, holding the drawing `a`. */
function openOwned(token = tokenNow()): LectureBoardToken {
  openLectureBoard(SCENE, 'expandable', { token });
  addLectureBoardElement(text('a'), { token });
  return token;
}

const shown = () =>
  resolveShownBoard({
    whiteboardOpen: false,
    whiteboardClearing: false,
    runtimeWhiteboardProjection: null,
    lectureBoard: record(),
    stage: null,
    currentSceneId: SCENE,
  });

beforeEach(() => {
  endLectureBoard();
  useCanvasStore.setState({ whiteboardOpen: false, whiteboardClearing: false });
  mocks.warn.mockClear();
  mocks.error.mockClear();
});
afterEach(() => {
  endLectureBoard();
});

describe('the owner', () => {
  it('a board the expandable runtime opens is owned by the token that opened it', () => {
    const token = tokenNow(7);
    openLectureBoard(SCENE, 'expandable', { token });
    expect(record()).toMatchObject({ runtime: 'expandable', open: true, owner: token });
    expect(record()!.failed).toBeUndefined();
    expect(lectureBoardOwnedBy(token)).toBe(true);
  });

  it('a reconstruction’s publication sets the owner it is given', () => {
    const draft = createLectureBoardDraft();
    openLectureBoard(SCENE, 'expandable', { draft });
    addLectureBoardElement(text('a'), { draft });
    // A draft has no owner: nothing of it is in the store.
    expect(draft.board!.owner).toBeUndefined();
    expect(record()).toBeNull();
    const token = tokenNow(9);
    publishLectureBoard(draft, { lifecycle: 'open', extent: 562.5, view: 0 }, true, token);
    expect(record()).toMatchObject({ runtime: 'expandable', open: true, owner: token });
    expect(ids()).toEqual(['a']);
  });

  it('a board of the legacy runtime has no owner and no failed state', () => {
    openLectureBoard(SCENE);
    addLectureBoardElement(text('a'));
    expect(record()).not.toHaveProperty('owner');
    expect(record()).not.toHaveProperty('failed');
    expect(record()).not.toHaveProperty('runtime');
    expect(lectureBoardOwnedBy(tokenNow())).toBe(false);
    expect(lectureBoardFailed()).toBe(false);
  });
});

describe('which token is current', () => {
  it('the same epoch and scene, and a generation not lower than the owner’s', () => {
    const owner = openOwned(tokenNow(5));
    expect(lectureBoardOwnedBy({ ...owner })).toBe(true);
    // A pause advances the generation only: a later operation is current, and so is one
    // that started with the owner's own generation.
    expect(lectureBoardOwnedBy({ ...owner, generation: 6 })).toBe(true);
    expect(lectureBoardOwnedBy({ ...owner, generation: 4 })).toBe(false);
    expect(lectureBoardOwnedBy({ ...owner, sceneId: 'scene-2' })).toBe(false);
    expect(lectureBoardOwnedBy({ ...owner, epoch: owner.epoch - 1 })).toBe(false);
    expect(lectureBoardOwnedBy({ ...owner, epoch: owner.epoch + 1 })).toBe(false);
  });

  it('after a raise that keeps the record no token is current, old or new', () => {
    const owner = openOwned();
    fenceLectureBoard(); // an interrupt: the record stays
    expect(record()).not.toBeNull();
    expect(lectureBoardOwnedBy(owner)).toBe(false);
    expect(lectureBoardOwnedBy(tokenNow(owner.generation + 1))).toBe(false);
  });
});

describe('a write carries a token', () => {
  /** Every write function a board operation calls, with what it changes when it lands. */
  const writes: [string, (token?: LectureBoardToken) => void, () => unknown, unknown, unknown][] = [
    ['add', (token) => addLectureBoardElement(text('b', 140), { token }), ids, ['a'], ['a', 'b']],
    [
      'update',
      (token) => updateLectureBoardElement(text('a', 300), { token }),
      () => record()!.whiteboard.elements[0]!.top,
      40,
      300,
    ],
    ['remove', (token) => deleteLectureBoardElement('a', { token }), ids, ['a'], []],
    ['empty', (token) => emptyLectureBoard({ token }), ids, ['a'], []],
    [
      'clearing',
      (token) => setLectureBoardClearing(true, { token }),
      () => record()!.clearing,
      false,
      true,
    ],
    ['extent', (token) => setLectureBoardExtent(900, token), () => record()!.extent, 562.5, 900],
    ['view', (token) => setLectureBoardView(200, 120, token), () => record()!.view, 0, 200],
    ['close', (token) => closeLectureBoard({ token }), () => record()!.open, true, false],
  ];

  it.each(writes)('%s: a current token writes', (_name, write, read, before, after) => {
    const owner = openOwned();
    expect(read()).toEqual(before);
    write({ ...owner, generation: owner.generation + 1 });
    expect(read()).toEqual(after);
  });

  it.each(writes)(
    '%s: a stale token, and no token at all, change nothing and log nothing',
    (_name, write, read, before) => {
      const owner = openOwned();
      const kept = record();
      write({ ...owner, generation: owner.generation - 1 });
      write({ ...owner, sceneId: 'scene-2' });
      write({ ...owner, epoch: owner.epoch - 1 });
      write(undefined);
      raiseLectureBoardEpoch();
      write(owner);
      write(tokenNow(owner.generation));
      expect(read()).toEqual(before);
      // Not one store write was made.
      expect(record()).toBe(kept);
      expect(mocks.warn).not.toHaveBeenCalled();
    },
  );

  it.each(writes)(
    '%s: a board of the legacy runtime takes the write with no token, as before',
    (name, write, read, before, after) => {
      openLectureBoard(SCENE);
      addLectureBoardElement(text('a'));
      // The height and the view exist on the expandable runtime only.
      if (name === 'extent' || name === 'view') {
        const kept = record();
        write(undefined);
        expect(record()).toBe(kept);
        return;
      }
      expect(read()).toEqual(before);
      write(undefined);
      expect(read()).toEqual(after);
      expect(record()).not.toHaveProperty('owner');
    },
  );

  it('what ends or changes a lifetime, and the viewer’s own controls, write directly', () => {
    openOwned();
    raiseLectureBoardEpoch(); // no token is current any more
    setLectureBoardMinimized(true);
    expect(record()!.minimized).toBe(true);
    setLectureBoardNavigable(true);
    expect(record()!.navigable).toBe(true);
    settleLectureBoard();
    expect(record()!.settle).toBe(1);
    setLectureBoardClearing(true, { token: tokenNow() }); // stale: dropped
    expect(record()!.clearing).toBe(false);
    fenceLectureBoard();
    expect(record()).not.toBeNull();
    endLectureBoard();
    expect(record()).toBeNull();
  });
});

describe('open and reopen', () => {
  it('a new board needs a token of the epoch now: a late operation creates nothing', () => {
    const old = tokenNow();
    raiseLectureBoardEpoch();
    openLectureBoard(SCENE, 'expandable', { token: old });
    expect(record()).toBeNull();
    openLectureBoard(SCENE, 'expandable', { token: tokenNow() });
    expect(record()).toMatchObject({ runtime: 'expandable', open: true });
  });

  it('a reopen needs a token that is current for the record: otherwise the board stays closed', () => {
    const owner = openOwned();
    closeLectureBoard({ token: owner });
    expect(record()!.open).toBe(false);
    const kept = record();
    openLectureBoard(SCENE, 'expandable', {
      token: { ...owner, generation: owner.generation - 1 },
    });
    openLectureBoard(SCENE, 'expandable', { token: { ...owner, epoch: owner.epoch - 1 } });
    openLectureBoard(SCENE, 'expandable', {});
    expect(record()).toBe(kept);
    openLectureBoard(SCENE, 'expandable', { token: owner });
    expect(record()).toMatchObject({ open: true, owner });
    expect(ids()).toEqual(['a']);
  });

  it('a failed board is never reopened, by any token', () => {
    const owner = openOwned();
    expect(failLectureBoard(owner, { code: 'WB_PLAYBACK_ACTION_FAILED' })).toBe(true);
    const kept = record();
    openLectureBoard(SCENE, 'expandable', { token: owner });
    openLectureBoard(SCENE, 'expandable', { token: tokenNow(owner.generation + 1) });
    expect(record()).toBe(kept);
  });

  it('an open into a draft touches nothing in the store and needs no token', () => {
    openOwned();
    const kept = record();
    const draft = createLectureBoardDraft();
    openLectureBoard(SCENE, 'expandable', { draft });
    addLectureBoardElement(text('z'), { draft });
    expect(draft.board!.whiteboard.elements.map((element) => element.id)).toEqual(['z']);
    expect(record()).toBe(kept);
  });
});

describe('the failure transition', () => {
  it('raises the epoch, marks the record failed, and logs one line with codes and ids only', () => {
    const owner = openOwned();
    setLectureBoardClearing(true, { token: owner });
    const epoch = lectureBoardEpoch();
    expect(
      failLectureBoard(owner, { code: 'WB_PLAYBACK_ACTION_FAILED', index: 4, type: 'wb_clear' }),
    ).toBe(true);
    expect(lectureBoardEpoch()).toBe(epoch + 1);
    expect(record()).toMatchObject({ failed: true, clearing: false, owner, open: true });
    expect(lectureBoardFailed()).toBe(true);
    // The drawings stay in the record: it is simply not a shown board any more.
    expect(ids()).toEqual(['a']);
    expect(shown()).toMatchObject({ source: 'tutor', visible: false });
    expect(mocks.warn.mock.calls).toEqual([
      ['WB_PLAYBACK_ACTION_FAILED', { sceneId: SCENE, index: 4, type: 'wb_clear' }],
    ]);
  });

  it('while the mark stands nothing writes to the board, and it does not fail twice', () => {
    const owner = openOwned();
    failLectureBoard(owner, { code: 'WB_PLAYBACK_ACTION_TIMEOUT' });
    const kept = record();
    addLectureBoardElement(text('b'), { token: owner });
    addLectureBoardElement(text('b'), { token: tokenNow(owner.generation) });
    setLectureBoardView(300, 0, tokenNow(owner.generation));
    closeLectureBoard({ token: owner });
    expect(record()).toBe(kept);
    mocks.warn.mockClear();
    expect(failLectureBoard(owner, { code: 'WB_PLAYBACK_ACTION_FAILED' })).toBe(false);
    expect(failLectureBoard(tokenNow(), { code: 'WB_PLAYBACK_ACTION_FAILED' })).toBe(false);
    expect(mocks.warn).not.toHaveBeenCalled();
  });

  it('a stale token changes nothing: a late rejection or timeout cannot fail the board that replaced its own', () => {
    const old = openOwned();
    endLectureBoard(); // a seek: the old board is dropped
    const replacement = openOwned(tokenNow(old.generation + 1));
    const kept = record();
    const epoch = lectureBoardEpoch();
    expect(failLectureBoard(old, { code: 'WB_PLAYBACK_ACTION_FAILED' })).toBe(false);
    expect(failLectureBoard(old, { code: 'WB_PLAYBACK_ACTION_TIMEOUT' })).toBe(false);
    expect(failLectureBoard(old, { code: 'WB_PLAYBACK_REPLAY_FAILED' })).toBe(false);
    expect(failLectureBoard(old, { code: 'WB_BOARD_RENDER_FAILED' })).toBe(false);
    expect(failLectureBoard(undefined, { code: 'WB_PLAYBACK_ACTION_FAILED' })).toBe(false);
    expect(record()).toBe(kept);
    expect(lectureBoardEpoch()).toBe(epoch);
    expect(lectureBoardOwnedBy(replacement)).toBe(true);
    expect(shown()).toMatchObject({ source: 'lecture', visible: true });
    expect(mocks.warn).not.toHaveBeenCalled();
  });

  it('with no record yet (a reconstruction that fails) an empty, closed, failed board is written', () => {
    const token = tokenNow(3);
    const epoch = lectureBoardEpoch();
    expect(failLectureBoard(token, { code: 'WB_PLAYBACK_REPLAY_FAILED' })).toBe(true);
    expect(lectureBoardEpoch()).toBe(epoch + 1);
    expect(record()).toMatchObject({
      sceneId: SCENE,
      runtime: 'expandable',
      open: false,
      failed: true,
      owner: token,
    });
    expect(ids()).toEqual([]);
    expect(shown().visible).toBe(false);
    expect(mocks.warn.mock.calls).toEqual([['WB_PLAYBACK_REPLAY_FAILED', { sceneId: SCENE }]]);
    // Nothing of that lifetime can open a board now.
    openLectureBoard(SCENE, 'expandable', { token });
    openLectureBoard(SCENE, 'expandable', { token: tokenNow(3) });
    expect(record()).toMatchObject({ open: false, failed: true });
  });

  it('with no record, a token of an earlier epoch or of a scene that is not shown writes nothing', () => {
    const old = tokenNow();
    raiseLectureBoardEpoch();
    expect(failLectureBoard(old, { code: 'WB_PLAYBACK_REPLAY_FAILED' })).toBe(false);
    expect(failLectureBoard(tokenNow(), { code: 'WB_PLAYBACK_REPLAY_FAILED' }, false)).toBe(false);
    expect(failLectureBoard(undefined, { code: 'WB_PLAYBACK_REPLAY_FAILED' })).toBe(false);
    expect(record()).toBeNull();
    expect(mocks.warn).not.toHaveBeenCalled();
  });

  it('never acts on a board of the legacy runtime', () => {
    openLectureBoard(SCENE);
    addLectureBoardElement(text('a'));
    const kept = record();
    const epoch = lectureBoardEpoch();
    expect(failLectureBoard(tokenNow(), { code: 'WB_PLAYBACK_ACTION_FAILED' })).toBe(false);
    expect(failLectureBoard(undefined, { code: 'WB_BOARD_RENDER_FAILED' })).toBe(false);
    expect(record()).toBe(kept);
    expect(lectureBoardEpoch()).toBe(epoch);
    expect(mocks.warn).not.toHaveBeenCalled();
  });
});

describe('a render error after a raise that keeps the record', () => {
  // An interrupt, and a release the engine refused, raise the epoch and keep the record on
  // screen. The error boundary holds the owner of the record it drew.
  it('fails the record it was drawn from, though no token is current for it any more', () => {
    const owner = openOwned();
    fenceLectureBoard();
    expect(shown()).toMatchObject({ source: 'lecture', visible: true });
    // An operation's failure is stale here, as every write is.
    expect(failLectureBoard(owner, { code: 'WB_PLAYBACK_ACTION_FAILED' })).toBe(false);
    expect(shown().visible).toBe(true);
    // The render error is not: the board that cannot be drawn leaves the screen.
    expect(failLectureBoard(owner, { code: 'WB_BOARD_RENDER_FAILED' })).toBe(true);
    expect(record()).toMatchObject({ failed: true });
    expect(shown()).toMatchObject({ source: 'tutor', visible: false });
    expect(mocks.warn.mock.calls).toEqual([['WB_BOARD_RENDER_FAILED', { sceneId: SCENE }]]);
  });

  it('an old boundary, holding the owner of a board that was replaced, fails nothing', () => {
    const old = openOwned();
    fenceLectureBoard();
    endLectureBoard();
    openOwned(tokenNow(old.generation));
    const kept = record();
    expect(failLectureBoard(old, { code: 'WB_BOARD_RENDER_FAILED' })).toBe(false);
    expect(record()).toBe(kept);
    expect(shown().visible).toBe(true);
  });

  it('after a board was taken again under a new owner, the earlier owner fails nothing', () => {
    const old = openOwned();
    raiseLectureBoardEpoch();
    const next = tokenNow(old.generation);
    reownLectureBoard(next);
    expect(record()).toMatchObject({ owner: next });
    expect(failLectureBoard(old, { code: 'WB_BOARD_RENDER_FAILED' })).toBe(false);
    expect(failLectureBoard(next, { code: 'WB_BOARD_RENDER_FAILED' })).toBe(true);
  });
});

describe('taking a board again after an adoption in place', () => {
  it('the new owner is current, and every token of the list before is stale', () => {
    const old = openOwned();
    raiseLectureBoardEpoch();
    expect(lectureBoardOwnedBy(old)).toBe(false);
    const next = tokenNow(old.generation);
    reownLectureBoard(next);
    expect(lectureBoardOwnedBy(next)).toBe(true);
    addLectureBoardElement(text('late'), { token: old });
    expect(ids()).toEqual(['a']);
    addLectureBoardElement(text('b', 140), { token: next });
    expect(ids()).toEqual(['a', 'b']);
  });

  it('a failed board stays failed, and a legacy board is never given an owner', () => {
    const owner = openOwned();
    failLectureBoard(owner, { code: 'WB_PLAYBACK_ACTION_FAILED' });
    const failed = record();
    reownLectureBoard(tokenNow());
    expect(record()).toBe(failed);
    endLectureBoard();
    openLectureBoard(SCENE);
    const legacy = record();
    reownLectureBoard(tokenNow());
    expect(record()).toBe(legacy);
  });
});

describe('a refused re-read', () => {
  it('raises the epoch only while an engine drives a board lifetime of the expandable runtime for that scene', () => {
    const before = lectureBoardEpoch();
    lectureBoardRereadRefused(SCENE);
    expect(lectureBoardEpoch()).toBe(before);
    const first = registerExpandableLectureBoard(() => SCENE);
    const second = registerExpandableLectureBoard(() => SCENE);
    lectureBoardRereadRefused(SCENE);
    // Once, however many engines drive that scene.
    expect(lectureBoardEpoch()).toBe(before + 1);
    first();
    first(); // taken back once only
    lectureBoardRereadRefused(SCENE);
    expect(lectureBoardEpoch()).toBe(before + 2);
    second();
    lectureBoardRereadRefused(SCENE);
    expect(lectureBoardEpoch()).toBe(before + 2);
  });

  it('acts for its own scene only: a refusal for another scene changes nothing', () => {
    const release = registerExpandableLectureBoard(() => 'scene-y');
    const before = lectureBoardEpoch();
    lectureBoardRereadRefused('scene-x');
    lectureBoardRereadRefused(SCENE);
    expect(lectureBoardEpoch()).toBe(before);
    lectureBoardRereadRefused('scene-y');
    expect(lectureBoardEpoch()).toBe(before + 1);
    release();
  });

  it('asks the engine for its scene each time: an engine that went on to another scene is found there', () => {
    let playing = 'scene-1';
    const release = registerExpandableLectureBoard(() => playing);
    const before = lectureBoardEpoch();
    playing = 'scene-2';
    lectureBoardRereadRefused('scene-1');
    expect(lectureBoardEpoch()).toBe(before);
    lectureBoardRereadRefused('scene-2');
    expect(lectureBoardEpoch()).toBe(before + 1);
    release();
  });

  it('a registration that was never taken back raises nothing for any scene but its own', () => {
    // An engine of scene X was dropped without a stop. Scene Y plays, on either runtime.
    const leaked = registerExpandableLectureBoard(() => 'scene-x');
    const before = lectureBoardEpoch();
    lectureBoardRereadRefused('scene-y');
    expect(lectureBoardEpoch()).toBe(before);
    leaked();
  });

  it('an engine that cannot say its scene is passed over', () => {
    const broken = registerExpandableLectureBoard(() => {
      throw new Error('no scene');
    });
    const nowhere = registerExpandableLectureBoard(() => null);
    const before = lectureBoardEpoch();
    expect(() => lectureBoardRereadRefused(SCENE)).not.toThrow();
    expect(lectureBoardEpoch()).toBe(before);
    broken();
    nowhere();
  });

  it('makes every token of the lifetime stale, and keeps the record', () => {
    const release = registerExpandableLectureBoard(() => SCENE);
    const owner = openOwned();
    const kept = record();
    lectureBoardRereadRefused(SCENE);
    addLectureBoardElement(text('late'), { token: owner });
    setLectureBoardView(400, 0, owner);
    expect(record()).toBe(kept);
    release();
  });
});

describe('whether an operation still has a lifetime to act for', () => {
  it('its lifetime owns the store’s board, or no board exists yet under its epoch', () => {
    const fresh = tokenNow();
    // No board yet: an operation of the epoch now has one to open.
    expect(lectureBoardTakes(fresh)).toBe(true);
    const owner = openOwned(fresh);
    expect(lectureBoardTakes(owner)).toBe(true);
    expect(lectureBoardTakes({ ...owner, generation: owner.generation + 1 })).toBe(true);
    // Another lifetime's token, with a board in the store or without one.
    expect(lectureBoardTakes({ ...owner, epoch: owner.epoch - 1 })).toBe(false);
    raiseLectureBoardEpoch(); // a refused release: the record stays
    expect(lectureBoardTakes(owner)).toBe(false);
    endLectureBoard();
    expect(lectureBoardTakes(owner)).toBe(false);
    expect(lectureBoardTakes(tokenNow())).toBe(true);
  });

  it('a board that failed, and a board of the legacy runtime, take nothing', () => {
    const owner = openOwned();
    failLectureBoard(owner, { code: 'WB_PLAYBACK_ACTION_FAILED' });
    expect(lectureBoardTakes(owner)).toBe(false);
    expect(lectureBoardTakes(tokenNow())).toBe(false);
    endLectureBoard();
    openLectureBoard(SCENE);
    expect(lectureBoardTakes(tokenNow())).toBe(false);
  });
});

describe('the failure transition when a subscriber of the store throws', () => {
  it('the board is failed, the epoch is raised and the line is written all the same', () => {
    const owner = openOwned();
    const epoch = lectureBoardEpoch();
    const unsubscribe = useCanvasStore.subscribe((state, before) => {
      if (state.lectureBoard?.failed && !before.lectureBoard?.failed) {
        throw new Error('a subscriber threw');
      }
    });
    expect(() => failLectureBoard(owner, { code: 'WB_PLAYBACK_ACTION_FAILED', index: 2 })).toThrow(
      'a subscriber threw',
    );
    unsubscribe();
    // The store held the failed record before it told the subscriber.
    expect(record()).toMatchObject({ failed: true });
    expect(lectureBoardEpoch()).toBe(epoch + 1);
    expect(mocks.warn.mock.calls).toEqual([
      ['WB_PLAYBACK_ACTION_FAILED', { sceneId: SCENE, index: 2 }],
    ]);
  });
});
