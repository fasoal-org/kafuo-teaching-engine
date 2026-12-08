// @vitest-environment jsdom
/**
 * Vertical expandable whiteboard, plan §4.10 and §4.14: the browser half of the Staff
 * Preview runtime selection.
 *
 * A learner read that may carry the lecture board answers with the response header
 * `x-kafuo-lecture-board-runtime: expandable`. The browser reads it in ONE place, the
 * `fetch` the document store is given (`lectureBoardRuntimeAwareFetch`), and records it per
 * Stage beside the stage-meta selection (`lib/classroom/stage-ownership-signal.ts`):
 *
 * - only a whole-document read counts, and only its header: never its body;
 * - every read that ends states the selection again: the exact value on a 2xx records it;
 *   no header, a refusal and a failed request clear it;
 * - a stale response (a read that is no longer the Stage's latest) installs nothing;
 * - a document read made in ANOTHER grant session than the stage-meta answer decides alone;
 * - a learner change clears it for every Stage;
 * - a refused read and a scope change are announced at once (the player invalidates the
 *   board that is shown); every other answer applies from the next board lifetime;
 * - a released scene's own read is adopted with its scene, if nothing overtook it;
 * - after another handoff was redeemed in the browser, an authoring Stage's stage-meta
 *   selection is asked again: once per Stage and per change, with no retry.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpDocumentStore } from '@openmaic/storage';

vi.mock('@/lib/utils/model-config', () => ({
  getCurrentModelConfig: () => ({ modelString: 'test:model', apiKey: 'test-key' }),
}));

import {
  noteLearnerChanged,
  refreshRuntimeSelection,
  retireLearnerIdentity,
  watchLearnerIdentity,
} from '@/lib/classroom/learner-binding';
import {
  adoptReleasedRuntimeRead,
  clearDocumentRuntimeRead,
  getStageAccessSignal,
  isStageOwnershipUnknown,
  lectureBoardRuntimeFor,
  markReleasedRuntimeRead,
  noteStageOwnership,
  resetStageOwnershipSignals,
  restateStageMetaRuntime,
  stageMetaRuntimeStages,
  watchLectureBoardRuntimeRevoked,
} from '@/lib/classroom/stage-ownership-signal';
import {
  documentReadStageId,
  isAccessRefusal,
  lectureBoardRuntimeAwareFetch,
  lectureBoardRuntimeOf,
} from '@/lib/persistence/lecture-board-runtime-fetch';

const HEADER = 'x-kafuo-lecture-board-runtime';
const STAGE = 'stage-1';
const OTHER = 'stage-2';
const DOCUMENT_URL = `/api/persistence/documents/${STAGE}`;

const SESSION_A = 'tp:session-a';
const SESSION_B = 'tp:session-b';

/** The readable companion cookie of a handoff: all a page can see of its grant session. */
function session(key: string | null): void {
  document.cookie = key
    ? `teaching_package_learner_key=${encodeURIComponent(key)}; path=/`
    : 'teaching_package_learner_key=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
}

const DOCUMENT_BODY = {
  stage: { id: STAGE, name: 'Lesson', createdAt: 1, updatedAt: 1 },
  scenes: [],
};
const answer = (runtime: string | null, status = 200, body: unknown = DOCUMENT_BODY): Response =>
  Response.json(body, {
    status,
    headers: runtime === null ? {} : { [HEADER]: runtime },
  });

/** A document read whose response the test hands over when it chooses to. */
function pendingRead() {
  const notStarted = (): never => {
    throw new Error('the read was not started');
  };
  const read = {
    resolve: notStarted as (response: Response) => void,
    reject: notStarted as (error: unknown) => void,
    base: (() =>
      new Promise<Response>((resolve, reject) => {
        read.resolve = resolve;
        read.reject = reject;
      })) as unknown as typeof fetch,
  };
  return read;
}

/** One whole-document read of `stageId` through the adapter, answered with `response`. */
async function documentRead(response: Response, stageId = STAGE): Promise<Response> {
  const fetchImpl = lectureBoardRuntimeAwareFetch((async () => response) as typeof fetch);
  return fetchImpl(`/api/persistence/documents/${stageId}`, { method: 'GET' });
}

const AUTHORING_SELECTED = {
  isOwner: true,
  learnerDelivery: false,
  learnerKey: null,
  lectureBoardRuntime: 'expandable',
} as const;

beforeEach(() => {
  localStorage.clear();
  resetStageOwnershipSignals();
  session(SESSION_A);
});
afterEach(() => {
  session(null);
  resetStageOwnershipSignals();
});

describe('which request is the document read', () => {
  it('only a GET of exactly …/documents/<stageId>', () => {
    expect(documentReadStageId('GET', DOCUMENT_URL)).toBe(STAGE);
    expect(documentReadStageId('get', `http://localhost${DOCUMENT_URL}?x=1`)).toBe(STAGE);
    expect(documentReadStageId('GET', '/api/persistence/documents/a%20b')).toBe('a b');
    // Not a whole-document read: a scene, the stage part, the list, a write, another path.
    expect(documentReadStageId('GET', `${DOCUMENT_URL}/scenes/scene-1`)).toBeNull();
    expect(documentReadStageId('GET', `${DOCUMENT_URL}/stage`)).toBeNull();
    expect(documentReadStageId('GET', '/api/persistence/documents')).toBeNull();
    expect(documentReadStageId('PUT', DOCUMENT_URL)).toBeNull();
    expect(documentReadStageId('HEAD', DOCUMENT_URL)).toBeNull();
    expect(documentReadStageId('DELETE', DOCUMENT_URL)).toBeNull();
    expect(documentReadStageId('GET', `/api/stage-meta/${STAGE}`)).toBeNull();
    expect(documentReadStageId('GET', '/api/persistence/documents/%E0%A4%A')).toBeNull();
  });

  it('a response selects only as a 2xx with the exact header value', () => {
    expect(lectureBoardRuntimeOf(answer('expandable'))).toBe('expandable');
    for (const value of [
      'EXPANDABLE',
      'Expandable',
      'expandable, expandable',
      'legacy',
      'true',
      '',
    ]) {
      expect(lectureBoardRuntimeOf(answer(value)), value).toBeNull();
    }
    expect(lectureBoardRuntimeOf(answer(null))).toBeNull();
    for (const status of [401, 403, 404, 500, 503]) {
      expect(lectureBoardRuntimeOf(answer('expandable', status)), String(status)).toBeNull();
    }
  });
});

describe('the document read sets the selection, and every later read sets it again', () => {
  it('the header on the document read selects the expandable runtime, for that Stage only', async () => {
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    const response = answer('expandable');
    // The adapter hands back the very response it was given, unread.
    expect(await documentRead(response)).toBe(response);
    expect(response.bodyUsed).toBe(false);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
    expect(lectureBoardRuntimeFor(OTHER)).toBe('legacy');
    // It is not written into the stage-meta record.
    expect(getStageAccessSignal(STAGE)).toBeNull();
  });

  it('a later read without the header clears it', async () => {
    await documentRead(answer('expandable'));
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
    await documentRead(answer(null));
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    // And a later read with it selects again.
    await documentRead(answer('expandable'));
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
  });

  it.each([
    ['access revoked', 403],
    ['not admitted', 404],
    ['the check is unavailable', 503],
  ])('a refusal (%s) clears it, even if it carried the header', async (_name, status) => {
    await documentRead(answer('expandable'));
    await documentRead(answer('expandable', status, { error: { code: 'REFUSED' } }));
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });

  it('a read that fails clears it, and the failure reaches the caller', async () => {
    await documentRead(answer('expandable'));
    const failing = lectureBoardRuntimeAwareFetch((async () => {
      throw new TypeError('network down');
    }) as typeof fetch);
    await expect(failing(DOCUMENT_URL)).rejects.toThrow('network down');
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });

  it('a value that is not the exact string selects nothing', async () => {
    for (const value of ['EXPANDABLE', 'expandable, expandable', 'legacy', '1']) {
      await documentRead(answer(value));
      expect(lectureBoardRuntimeFor(STAGE), value).toBe('legacy');
    }
  });

  it('a stored body that carries a field of that name selects nothing', async () => {
    const body = {
      'x-kafuo-lecture-board-runtime': 'expandable',
      lectureBoardRuntime: 'expandable',
      stage: { ...DOCUMENT_BODY.stage, lectureBoardRuntime: 'expandable' },
      scenes: [
        {
          id: 'scene-1',
          lectureBoardRuntime: 'expandable',
          'x-kafuo-lecture-board-runtime': 'expandable',
        },
      ],
    };
    const response = answer(null, 200, body);
    await documentRead(response);
    expect(response.bodyUsed).toBe(false);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });

  it('every other request passes through and records nothing', async () => {
    const seen: Array<[unknown, unknown]> = [];
    const base = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push([input, init]);
      return answer('expandable');
    }) as typeof fetch;
    const fetchImpl = lectureBoardRuntimeAwareFetch(base);
    const put = { method: 'PUT', body: '{}' };
    await fetchImpl(`${DOCUMENT_URL}/scenes/scene-1`); // the per-scene read
    await fetchImpl(DOCUMENT_URL, put); // a write, whose response carries the header
    await fetchImpl('/api/persistence/documents'); // the list
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    // The request is handed on exactly as given.
    expect(seen[1]).toEqual([DOCUMENT_URL, put]);
    expect(seen[1]![1]).toBe(put);
  });

  it('through the real document store: `loadDocument` is the read that selects', async () => {
    const calls: string[] = [];
    const base = (async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return answer('expandable');
    }) as typeof fetch;
    const store = new HttpDocumentStore({
      baseUrl: '/api/persistence',
      fetch: lectureBoardRuntimeAwareFetch(base),
    });
    const loaded = await store.loadDocument(STAGE);
    expect(calls).toEqual([DOCUMENT_URL]);
    expect(loaded?.stage.id).toBe(STAGE);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
  });
});

describe('the record is bookkeeping: it never fails the document load, and never costs a response', () => {
  /** The browser's cookie cannot be read (the record reads it when a read starts). */
  function cookieUnreadable(): () => void {
    Object.defineProperty(document, 'cookie', {
      configurable: true,
      get() {
        throw new Error('the cookie cannot be read');
      },
      set() {},
    });
    return () => {
      delete (document as unknown as { cookie?: string }).cookie;
    };
  }

  it('the read cannot be recorded when it starts: it is made all the same, unrecorded, and its response is the caller’s', async () => {
    await documentRead(answer('expandable'));
    const base = vi.fn(async () => answer(null));
    const restore = cookieUnreadable();
    let response: Response;
    try {
      response = await lectureBoardRuntimeAwareFetch(base as unknown as typeof fetch)(
        DOCUMENT_URL,
        { method: 'GET' },
      );
    } finally {
      restore();
    }
    expect(base).toHaveBeenCalledTimes(1);
    expect(base).toHaveBeenCalledWith(DOCUMENT_URL, { method: 'GET' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(DOCUMENT_BODY);
    // Unrecorded: the Stage keeps what its last recorded read selected, and the next read
    // that can be recorded states the selection again.
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
    await documentRead(answer(null));
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });

  it('an unrecorded read that fails still fails with its own error', async () => {
    const restore = cookieUnreadable();
    try {
      const failing = lectureBoardRuntimeAwareFetch((async () => {
        throw new TypeError('offline');
      }) as typeof fetch);
      await expect(failing(DOCUMENT_URL)).rejects.toThrow('offline');
    } finally {
      restore();
    }
  });

  it('the cookie becomes unreadable while the read is in flight: the response still reaches the caller, and counts', async () => {
    const read = pendingRead();
    const reading = lectureBoardRuntimeAwareFetch(read.base)(DOCUMENT_URL); // started in A
    const restore = cookieUnreadable();
    try {
      read.resolve(answer('expandable'));
      const response = await reading;
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(DOCUMENT_BODY);
    } finally {
      restore();
    }
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
  });

  it('a response that cannot be inspected is handed to the caller as it is, and selects nothing', async () => {
    await documentRead(answer('expandable'));
    const opaque = {
      get ok(): boolean {
        throw new Error('this response cannot be inspected');
      },
      status: 200,
    } as unknown as Response;
    const response = await lectureBoardRuntimeAwareFetch((async () => opaque) as typeof fetch)(
      DOCUMENT_URL,
    );
    expect(response).toBe(opaque);
    // The read was started, so it is the Stage's latest, and it ended unsettled: the Stage
    // keeps what its last counted read selected until a read that can be read ends.
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
    await documentRead(answer(null));
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });

  it('a revocation listener that fails cannot cost a refused read its response', async () => {
    const stop = watchLectureBoardRuntimeRevoked(() => {
      throw new Error('a listener failed');
    });
    const refused = answer(null, 403, { error: { code: 'refused' } });
    const response = await documentRead(refused);
    stop();
    expect(response).toBe(refused);
    expect(response.status).toBe(403);
  });
});

describe('a stale response cannot install a selection', () => {
  it('two reads of one Stage overlap: only the one that started last counts (the older ends last)', async () => {
    const older = pendingRead();
    const newer = pendingRead();
    const first = lectureBoardRuntimeAwareFetch(older.base)(DOCUMENT_URL);
    const second = lectureBoardRuntimeAwareFetch(newer.base)(DOCUMENT_URL);
    newer.resolve(answer(null)); // the current read: no header
    await second;
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    older.resolve(answer('expandable')); // the stale read ends afterwards, with the header
    await first;
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });

  it('two reads overlap: the older ends first, and still does not count', async () => {
    const older = pendingRead();
    const newer = pendingRead();
    const first = lectureBoardRuntimeAwareFetch(older.base)(DOCUMENT_URL);
    const second = lectureBoardRuntimeAwareFetch(newer.base)(DOCUMENT_URL);
    older.resolve(answer('expandable'));
    await first;
    // Superseded before it ended: nothing is installed while the current read is in flight.
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    newer.resolve(answer('expandable'));
    await second;
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
  });

  it('a stale read cannot clear what the current read selected', async () => {
    const older = pendingRead();
    const first = lectureBoardRuntimeAwareFetch(older.base)(DOCUMENT_URL);
    await documentRead(answer('expandable')); // started later, ended first
    older.resolve(answer(null));
    await first;
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
    // Nor can a stale read that fails.
    const failing = pendingRead();
    const third = lectureBoardRuntimeAwareFetch(failing.base)(DOCUMENT_URL);
    await documentRead(answer('expandable'));
    failing.reject(new TypeError('aborted'));
    await expect(third).rejects.toThrow('aborted');
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
  });

  it('while a new read is in flight the Stage keeps what its last counted read selected', async () => {
    await documentRead(answer('expandable'));
    const next = pendingRead();
    const reading = lectureBoardRuntimeAwareFetch(next.base)(DOCUMENT_URL);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
    next.resolve(answer(null));
    await reading;
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });

  it('reads of two Stages do not supersede each other', async () => {
    const a = pendingRead();
    const readingA = lectureBoardRuntimeAwareFetch(a.base)(DOCUMENT_URL);
    await documentRead(answer(null), OTHER); // another Stage, started later
    a.resolve(answer('expandable'));
    await readingA;
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
    expect(lectureBoardRuntimeFor(OTHER)).toBe('legacy');
  });
});

describe('the stage-meta selection and the document read of another session', () => {
  it('an authoring session keeps its stage-meta selection: its own document reads carry no header (both orders)', async () => {
    // stage-meta answers first, the document read ends after it.
    noteStageOwnership(STAGE, true, AUTHORING_SELECTED);
    await documentRead(answer(null));
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
    // Every later read of the same session (a save reads the document first) changes nothing.
    await documentRead(answer(null));
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');

    // The document read ends first, stage-meta answers after it.
    resetStageOwnershipSignals();
    await documentRead(answer(null));
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    noteStageOwnership(STAGE, true, AUTHORING_SELECTED);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
  });

  it('a document read in ANOTHER session, without the header, decides alone: legacy, with the stale stage-meta record still there', async () => {
    // The Stage was opened as an authoring session, in session A.
    noteStageOwnership(STAGE, true, AUTHORING_SELECTED);
    await documentRead(answer(null));
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');

    // Another handoff was redeemed for it (session B). The next document read of the Stage
    // is that session's, and it carries no header.
    session(SESSION_B);
    await documentRead(answer(null));
    expect(getStageAccessSignal(STAGE)).toEqual(AUTHORING_SELECTED); // the stale record
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });

  it('a document read in another session WITH the header selects (a Staff Preview session)', async () => {
    noteStageOwnership(STAGE, true, AUTHORING_SELECTED);
    session(SESSION_B);
    await documentRead(answer('expandable'));
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
    // And when that session's later read loses the header, the stale record does not hold it.
    await documentRead(answer(null));
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });

  it('a refusal of the read in another session: legacy, with the stale record still there', async () => {
    noteStageOwnership(STAGE, true, AUTHORING_SELECTED);
    session(SESSION_B);
    await documentRead(answer(null, 404, { error: { code: 'NOT_FOUND' } }));
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });

  it('a new stage-meta answer in the new session counts again', async () => {
    noteStageOwnership(STAGE, true, AUTHORING_SELECTED);
    session(SESSION_B);
    await documentRead(answer(null));
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    // The Stage is still held as an authoring session: stage-meta says so again.
    noteStageOwnership(STAGE, true, AUTHORING_SELECTED);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
  });

  it('the session is the one the read STARTED in', async () => {
    noteStageOwnership(STAGE, true, AUTHORING_SELECTED);
    const read = pendingRead();
    const reading = lectureBoardRuntimeAwareFetch(read.base)(DOCUMENT_URL); // started in A
    session(SESSION_B); // another handoff is redeemed while it is in flight
    read.resolve(answer(null));
    await reading;
    // The answer is session A's, as the stage-meta record is.
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
  });

  it('a record stage-meta wrote for a learner delivery never selects', async () => {
    noteStageOwnership(STAGE, true, {
      isOwner: false,
      learnerDelivery: true,
      learnerKey: SESSION_A,
      lectureBoardRuntime: 'expandable',
    });
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    await documentRead(answer(null));
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    // Its own document read does select.
    await documentRead(answer('expandable'));
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
  });
});

describe('a learner change clears the document read’s selection', () => {
  it('retiring the learner clears it for EVERY Stage, also one stage-meta never answered for', async () => {
    // A gated deployment: stage-meta answers a learner session 404, so the Stage has no
    // learner-delivery record. Another Stage has one.
    noteStageOwnership(STAGE, true, null);
    noteStageOwnership(OTHER, true, {
      isOwner: false,
      learnerDelivery: true,
      learnerKey: SESSION_A,
    });
    await documentRead(answer('expandable'));
    await documentRead(answer('expandable'), OTHER);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
    expect(lectureBoardRuntimeFor(OTHER)).toBe('expandable');

    retireLearnerIdentity();
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    expect(lectureBoardRuntimeFor(OTHER)).toBe('legacy');
  });

  it('a read that was in flight for the learner who left installs nothing when it ends', async () => {
    const read = pendingRead();
    const reading = lectureBoardRuntimeAwareFetch(read.base)(DOCUMENT_URL);
    retireLearnerIdentity();
    read.resolve(answer('expandable'));
    await reading;
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    // The next read, of whoever holds the Stage now, counts.
    await documentRead(answer('expandable'));
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
  });

  it('retiring rewrites a learner Stage’s record without any stage-meta selection', async () => {
    noteStageOwnership(STAGE, true, {
      isOwner: false,
      learnerDelivery: true,
      learnerKey: SESSION_A,
      lectureBoardRuntime: 'expandable',
    });
    retireLearnerIdentity();
    expect(getStageAccessSignal(STAGE)).toEqual({
      isOwner: false,
      learnerDelivery: true,
      learnerKey: null,
    });
    expect(getStageAccessSignal(STAGE)).not.toHaveProperty('lectureBoardRuntime');
  });

  it('stage-meta answers 404 on a re-ask: that Stage’s selection is cleared, another Stage’s is not', async () => {
    await documentRead(answer('expandable'));
    await documentRead(answer('expandable'), OTHER);
    await noteLearnerChanged(
      STAGE,
      vi.fn(async () => Response.json({ error: 'not_found' }, { status: 404 })) as never,
    );
    expect(getStageAccessSignal(STAGE)).toBeNull();
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    expect(lectureBoardRuntimeFor(OTHER)).toBe('expandable');
  });

  it('a re-ask that finds the Stage leaves the document read’s selection as it is', async () => {
    await documentRead(answer('expandable'));
    await noteLearnerChanged(
      STAGE,
      vi.fn(async () =>
        Response.json({ isOwner: false, learnerDelivery: true, learnerKey: SESSION_A }),
      ) as never,
    );
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
  });

  it('a re-ask that finds the SAME learner on record, and an authoring answer, clear and announce nothing', async () => {
    noteStageOwnership(STAGE, true, {
      isOwner: false,
      learnerDelivery: true,
      learnerKey: SESSION_A,
    });
    await documentRead(answer('expandable'));
    await documentRead(answer('expandable'), OTHER);
    const heard: (string | null)[] = [];
    const stop = watchLectureBoardRuntimeRevoked((stageId) => heard.push(stageId));
    await noteLearnerChanged(
      STAGE,
      vi.fn(async () =>
        Response.json({ isOwner: false, learnerDelivery: true, learnerKey: SESSION_A }),
      ) as never,
    );
    // An authoring answer names no learner, before or after.
    await noteLearnerChanged(
      OTHER,
      vi.fn(async () => Response.json({ isOwner: true, learnerDelivery: false })) as never,
    );
    stop();
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
    expect(lectureBoardRuntimeFor(OTHER)).toBe('expandable');
    expect(heard).toEqual([]);
  });

  it('a retired record (no learner on record any more): the answer that names the new learner does not clear the new learner’s own read', async () => {
    noteStageOwnership(STAGE, true, {
      isOwner: false,
      learnerDelivery: true,
      learnerKey: SESSION_A,
    });
    await documentRead(answer('expandable'));
    // The learner of the page changed: everything is cleared, and the record has no learner.
    session(SESSION_B);
    retireLearnerIdentity();
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    // The new learner's own document read selects, before stage-meta has answered.
    await documentRead(answer('expandable'));
    const heard: (string | null)[] = [];
    const stop = watchLectureBoardRuntimeRevoked((stageId) => heard.push(stageId));
    await noteLearnerChanged(
      STAGE,
      vi.fn(async () =>
        Response.json({ isOwner: false, learnerDelivery: true, learnerKey: SESSION_B }),
      ) as never,
    );
    stop();
    expect(getStageAccessSignal(STAGE)).toMatchObject({ learnerKey: SESSION_B });
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
    expect(heard).toEqual([]);
  });

  it('a re-ask whose answer names ANOTHER learner for the Stage clears its selection, with no sign-out in between', async () => {
    // Staff Preview learner X plays the Stage; another Stage is played too.
    noteStageOwnership(STAGE, true, {
      isOwner: false,
      learnerDelivery: true,
      learnerKey: SESSION_A,
    });
    await documentRead(answer('expandable'));
    await documentRead(answer('expandable'), OTHER);
    const heard: (string | null)[] = [];
    const stop = watchLectureBoardRuntimeRevoked((stageId) => heard.push(stageId));

    // Learner Y redeemed the Stage in another tab; stage-meta's answer is how this page learns.
    session(SESSION_B);
    await noteLearnerChanged(
      STAGE,
      vi.fn(async () =>
        Response.json({ isOwner: false, learnerDelivery: true, learnerKey: SESSION_B }),
      ) as never,
    );
    expect(getStageAccessSignal(STAGE)).toMatchObject({ learnerKey: SESSION_B });
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    expect(lectureBoardRuntimeFor(OTHER)).toBe('expandable');
    expect(heard).toEqual([STAGE]);

    // Y's own document read then states the selection for Y.
    await documentRead(answer('expandable'));
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');

    // The answer says the Stage is no learner delivery any more: also a change.
    await noteLearnerChanged(
      STAGE,
      vi.fn(async () => Response.json({ isOwner: false, learnerDelivery: false })) as never,
    );
    stop();
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    expect(heard).toEqual([STAGE, STAGE]);
  });

  it('the clear of one Stage, of every Stage, and the test reset', async () => {
    await documentRead(answer('expandable'));
    await documentRead(answer('expandable'), OTHER);
    clearDocumentRuntimeRead(STAGE);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    expect(lectureBoardRuntimeFor(OTHER)).toBe('expandable');
    clearDocumentRuntimeRead();
    expect(lectureBoardRuntimeFor(OTHER)).toBe('legacy');

    await documentRead(answer('expandable'));
    const read = pendingRead();
    const reading = lectureBoardRuntimeAwareFetch(read.base)(DOCUMENT_URL);
    resetStageOwnershipSignals();
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    // A read from before the reset installs nothing.
    read.resolve(answer('expandable'));
    await reading;
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });
});

describe('a refusal and a scope change are announced, at once', () => {
  let heard: (string | null)[];
  let stopHearing: () => void;
  beforeEach(() => {
    heard = [];
    stopHearing = watchLectureBoardRuntimeRevoked((stageId) => heard.push(stageId));
  });
  afterEach(() => stopHearing());

  it.each([401, 403, 404])(
    'a document read refused with %s is announced for its Stage, and clears its selection',
    async (status) => {
      await documentRead(answer('expandable'));
      expect(heard).toEqual([]);
      // A refusal never selects, even with the header on it.
      await documentRead(answer('expandable', status, { error: { code: 'refused' } }));
      expect(heard).toEqual([STAGE]);
      expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    },
  );

  it('an answer, a server error and a request that failed are not a refusal: nothing is announced', async () => {
    await documentRead(answer('expandable'));
    await documentRead(answer(null));
    await documentRead(answer(null, 500, {}));
    await documentRead(answer(null, 503, {}));
    const failing = lectureBoardRuntimeAwareFetch((async () => {
      throw new TypeError('offline');
    }) as typeof fetch);
    await expect(failing(DOCUMENT_URL)).rejects.toThrow('offline');
    expect(heard).toEqual([]);
  });

  it('a refusal of a read that is no longer the Stage’s latest is not announced', async () => {
    const older = pendingRead();
    const reading = lectureBoardRuntimeAwareFetch(older.base)(DOCUMENT_URL);
    await documentRead(answer('expandable'));
    older.resolve(answer(null, 403, {}));
    await reading;
    expect(heard).toEqual([]);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
  });

  it('a scope change is announced, for one Stage or for every Stage; not for the caller that invalidated the board itself', async () => {
    await documentRead(answer('expandable'));
    clearDocumentRuntimeRead(STAGE);
    expect(heard).toEqual([STAGE]);
    clearDocumentRuntimeRead();
    expect(heard).toEqual([STAGE, null]);

    await documentRead(answer('expandable'));
    clearDocumentRuntimeRead(STAGE, false);
    expect(heard).toEqual([STAGE, null]);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });

  it('retiring the learner announces every Stage; stage-meta’s 404 on a re-ask announces that Stage', async () => {
    retireLearnerIdentity();
    expect(heard).toEqual([null]);
    await noteLearnerChanged(
      STAGE,
      vi.fn(async () => Response.json({ error: 'not_found' }, { status: 404 })) as never,
    );
    expect(heard).toEqual([null, STAGE]);
  });

  it('a listener that throws stops neither the clear nor the other listeners; the unsubscribe ends a listener', async () => {
    const stopThrowing = watchLectureBoardRuntimeRevoked(() => {
      throw new Error('a listener failed');
    });
    const later: (string | null)[] = [];
    const stopLater = watchLectureBoardRuntimeRevoked((stageId) => later.push(stageId));
    await documentRead(answer('expandable'));
    clearDocumentRuntimeRead(STAGE);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    expect(later).toEqual([STAGE]);

    stopLater();
    stopThrowing();
    clearDocumentRuntimeRead(STAGE);
    expect(later).toEqual([STAGE]);
    expect(heard).toEqual([STAGE, STAGE]);
  });

  it('which answers are a refusal: 401, 403 and 404 only', () => {
    for (const status of [401, 403, 404]) {
      expect(isAccessRefusal(answer(null, status, {})), String(status)).toBe(true);
    }
    for (const status of [200, 400, 409, 412, 429, 500, 503]) {
      expect(isAccessRefusal(answer(null, status, {})), String(status)).toBe(false);
    }
  });

  it('a response whose headers cannot be read selects nothing', () => {
    for (const headers of [undefined, null, {}]) {
      const response = { ok: true, status: 200, headers } as unknown as Response;
      expect(lectureBoardRuntimeOf(response)).toBeNull();
    }
  });
});

describe('a released scene’s own read: remembered at its start, adopted with its scene', () => {
  it('the mark is the Stage’s read generation and the grant session; taking it starts no read', async () => {
    expect(markReleasedRuntimeRead(STAGE)).toEqual({ generation: 0, session: SESSION_A });
    await documentRead(answer('expandable'));
    const mark = markReleasedRuntimeRead(STAGE);
    expect(mark.generation).toBeGreaterThan(0);
    expect(markReleasedRuntimeRead(STAGE)).toEqual(mark);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
    session(null);
    expect(markReleasedRuntimeRead(STAGE).session).toBeUndefined();
  });

  it('adopted: the header records the selection and no header clears it; an adoption is never announced', async () => {
    const heard: (string | null)[] = [];
    const stop = watchLectureBoardRuntimeRevoked((stageId) => heard.push(stageId));
    await documentRead(answer(null));
    expect(adoptReleasedRuntimeRead(STAGE, markReleasedRuntimeRead(STAGE), 'expandable')).toBe(
      true,
    );
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
    expect(lectureBoardRuntimeFor(OTHER)).toBe('legacy');
    expect(adoptReleasedRuntimeRead(STAGE, markReleasedRuntimeRead(STAGE), null)).toBe(true);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    expect(heard).toEqual([]);
    stop();
  });

  it('an adoption counts as a read of the Stage: the same mark is stale afterwards', () => {
    const mark = markReleasedRuntimeRead(STAGE); // a Stage with no read yet
    expect(adoptReleasedRuntimeRead(STAGE, mark, 'expandable')).toBe(true);
    expect(adoptReleasedRuntimeRead(STAGE, mark, null)).toBe(false);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
  });

  it('not adopted when a read of the Stage was started since, even one still in flight', async () => {
    await documentRead(answer(null));
    const mark = markReleasedRuntimeRead(STAGE);
    const newer = pendingRead();
    const reading = lectureBoardRuntimeAwareFetch(newer.base)(DOCUMENT_URL);
    expect(adoptReleasedRuntimeRead(STAGE, mark, 'expandable')).toBe(false);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    // The newer read is the one that decides when it ends.
    newer.resolve(answer(null));
    await reading;
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });

  it('a read of another Stage does not make it stale', async () => {
    await documentRead(answer(null));
    const mark = markReleasedRuntimeRead(STAGE);
    await documentRead(answer(null), OTHER);
    expect(adoptReleasedRuntimeRead(STAGE, mark, 'expandable')).toBe(true);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
    expect(lectureBoardRuntimeFor(OTHER)).toBe('legacy');
  });

  it('not adopted after a scope change cleared the Stage’s selection', async () => {
    await documentRead(answer('expandable'));
    const mark = markReleasedRuntimeRead(STAGE);
    clearDocumentRuntimeRead(STAGE);
    expect(adoptReleasedRuntimeRead(STAGE, mark, 'expandable')).toBe(false);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });

  it('not adopted in another grant session than the one the read was started in', async () => {
    await documentRead(answer(null));
    const mark = markReleasedRuntimeRead(STAGE);
    session(SESSION_B); // another handoff was redeemed while the re-read was in flight
    expect(adoptReleasedRuntimeRead(STAGE, mark, 'expandable')).toBe(false);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    session(null); // or the session was released
    expect(adoptReleasedRuntimeRead(STAGE, mark, 'expandable')).toBe(false);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });
});

describe('the stage-meta selection, stated again', () => {
  const AUTHORING = { isOwner: true, learnerDelivery: false, learnerKey: null } as const;

  it('only the selection and its session move; the rest of the record stays as recorded', async () => {
    noteStageOwnership(STAGE, true, AUTHORING);
    expect(stageMetaRuntimeStages()).toEqual([]);
    restateStageMetaRuntime(STAGE, true);
    expect(getStageAccessSignal(STAGE)).toEqual(AUTHORING_SELECTED);
    expect(stageMetaRuntimeStages()).toEqual([STAGE]);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');

    restateStageMetaRuntime(STAGE, false);
    expect(getStageAccessSignal(STAGE)).toEqual(AUTHORING);
    expect(getStageAccessSignal(STAGE)).not.toHaveProperty('lectureBoardRuntime');
    expect(stageMetaRuntimeStages()).toEqual([]);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });

  it('dropping a selection the record held is announced for that Stage, after the write; nothing else is', () => {
    const heard: Array<[string | null, string]> = [];
    const stop = watchLectureBoardRuntimeRevoked((stageId) =>
      heard.push([stageId, lectureBoardRuntimeFor(STAGE)]),
    );
    // A record that holds none: stating "not selected" again changes nothing.
    noteStageOwnership(STAGE, true, AUTHORING);
    restateStageMetaRuntime(STAGE, false);
    // Selecting, and keeping a selection: no announcement.
    restateStageMetaRuntime(STAGE, true);
    restateStageMetaRuntime(STAGE, true);
    expect(heard).toEqual([]);
    // Dropping it: announced once, and the reader already answers legacy when it is heard.
    restateStageMetaRuntime(STAGE, false);
    expect(heard).toEqual([[STAGE, 'legacy']]);
    restateStageMetaRuntime(STAGE, false);
    expect(heard).toEqual([[STAGE, 'legacy']]);

    // A learner delivery's record never held a selection the reader takes: nothing to drop.
    noteStageOwnership(OTHER, true, {
      isOwner: false,
      learnerDelivery: true,
      learnerKey: SESSION_A,
      lectureBoardRuntime: 'expandable',
    });
    restateStageMetaRuntime(OTHER, false);
    stop();
    expect(heard).toEqual([[STAGE, 'legacy']]);
  });

  it('it is stated in the session of now, so that session’s document reads agree with it', async () => {
    noteStageOwnership(STAGE, true, AUTHORING_SELECTED); // answered in session A
    session(SESSION_B);
    await documentRead(answer(null));
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    restateStageMetaRuntime(STAGE, true);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
  });

  it('a Stage with no resolved record is left alone: none, a 404, an outage', () => {
    restateStageMetaRuntime(STAGE, true);
    expect(getStageAccessSignal(STAGE)).toBeNull();
    noteStageOwnership(STAGE, true, null);
    restateStageMetaRuntime(STAGE, true);
    expect(getStageAccessSignal(STAGE)).toBeNull();
    noteStageOwnership(OTHER, false);
    restateStageMetaRuntime(OTHER, true);
    expect(isStageOwnershipUnknown(OTHER)).toBe(true);
    expect(stageMetaRuntimeStages()).toEqual([]);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    expect(lectureBoardRuntimeFor(OTHER)).toBe('legacy');
  });

  it('the Stages that hold it: resolved authoring records only, never a learner delivery', () => {
    noteStageOwnership(STAGE, true, AUTHORING_SELECTED);
    noteStageOwnership(OTHER, true, {
      isOwner: false,
      learnerDelivery: true,
      learnerKey: SESSION_A,
      lectureBoardRuntime: 'expandable',
    });
    noteStageOwnership('stage-3', true, AUTHORING);
    noteStageOwnership('stage-4', true, null);
    noteStageOwnership('stage-5', false, AUTHORING_SELECTED);
    expect(stageMetaRuntimeStages()).toEqual([STAGE]);
  });
});

describe('another handoff was redeemed in this browser: an authoring Stage’s selection is asked again', () => {
  const META_URL = `/api/stage-meta/${STAGE}`;
  const SESSION_C = 'tp:session-c';
  const SELECTED_ANSWER = {
    isOwner: true,
    learnerDelivery: false,
    lectureBoardRuntime: 'expandable',
  };
  const AUTHORING = { isOwner: true, learnerDelivery: false, learnerKey: null } as const;

  let asked: string[];
  let replies: Array<Response | Promise<Response> | 'network'>;
  let stopWatching: () => void;
  /** What was announced as revoked: `null` is "every Stage" (the learner of the page changed). */
  let heard: (string | null)[];
  let stopHearing: () => void;

  beforeEach(() => {
    asked = [];
    replies = [];
    stopWatching = () => {};
    heard = [];
    stopHearing = watchLectureBoardRuntimeRevoked((stageId) => heard.push(stageId));
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        asked.push(input);
        const reply = replies.shift();
        if (reply === undefined || reply === 'network') throw new TypeError('the network failed');
        return reply;
      }),
    );
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    stopWatching();
    stopHearing();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** An answer of stage-meta the test hands over when it chooses to. */
  function pendingAnswer() {
    let resolve!: (response: Response) => void;
    const promise = new Promise<Response>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }

  /** Another tab redeemed a handoff: the readable cookie is another one, and this tab notices. */
  function redeemedElsewhere(key: string): void {
    session(key);
    window.dispatchEvent(new Event('focus'));
  }

  /**
   * The end of the watcher's own question for the Stage. Asking while it runs joins it, so
   * this makes no request of its own (each test checks the list of requests).
   */
  const answered = (stageId = STAGE): Promise<void> => refreshRuntimeSelection(stageId);

  it('two authoring tabs: a redeem for another Stage, then a save in the first tab; expandable again once the re-ask answers', async () => {
    // Tab 1 holds the Stage as an authoring session (session A), and has read its document.
    noteStageOwnership(STAGE, true, AUTHORING_SELECTED);
    await documentRead(answer(null));
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
    stopWatching = watchLearnerIdentity();

    // Tab 2 redeems a handoff for ANOTHER Stage. Tab 1 notices, and asks stage-meta again.
    const meta = pendingAnswer();
    replies = [meta.promise];
    redeemedElsewhere(SESSION_B);
    expect(asked).toEqual([META_URL]);
    // A save in the first tab reads its document first: session B's read, with no header.
    await documentRead(answer(null));
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy'); // until stage-meta answers

    // The Stage is still held as an authoring session: stage-meta says so again.
    meta.resolve(Response.json(SELECTED_ANSWER));
    await answered();
    expect(asked).toEqual([META_URL]);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
    // The tab's later saves agree with it, and nothing else of the record moved.
    await documentRead(answer(null));
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
    expect(getStageAccessSignal(STAGE)).toEqual(AUTHORING_SELECTED);
    // Announced: only "every Stage", when the browser's learner changed. An answer that
    // keeps the selection announces nothing for the Stage.
    expect(heard).toEqual([null]);
  });

  it('the save comes first and the tab notices after it: the same end', async () => {
    noteStageOwnership(STAGE, true, AUTHORING_SELECTED);
    await documentRead(answer(null));
    stopWatching = watchLearnerIdentity();
    session(SESSION_B); // redeemed in the other tab, not noticed here yet
    await documentRead(answer(null));
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
    expect(asked).toEqual([]);

    replies = [Response.json(SELECTED_ANSWER)];
    window.dispatchEvent(new Event('focus'));
    await answered();
    expect(asked).toEqual([META_URL]);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
  });

  it.each([
    [
      'it became a learner session in another tab',
      () =>
        Response.json({
          isOwner: false,
          learnerDelivery: true,
          learnerKey: SESSION_B,
          lectureBoardRuntime: 'expandable',
        }),
    ],
    ['an answer without the field', () => Response.json({ isOwner: true, learnerDelivery: false })],
    ['a 404', () => Response.json({ error: 'not_found' }, { status: 404 })],
  ])(
    'the Stage is held differently now (%s): the re-ask clears the selection, and only the selection',
    async (_name, reply) => {
      noteStageOwnership(STAGE, true, AUTHORING_SELECTED);
      await documentRead(answer(null));
      stopWatching = watchLearnerIdentity();
      replies = [reply()];
      redeemedElsewhere(SESSION_B);
      // The redeem itself announced "every Stage" only.
      expect(heard).toEqual([null]);
      await answered();
      expect(asked).toEqual([META_URL]);
      expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
      expect(getStageAccessSignal(STAGE)).toEqual(AUTHORING);
      expect(stageMetaRuntimeStages()).toEqual([]);
      // The answer dropped the selection: that Stage is announced, by name, at that moment.
      expect(heard).toEqual([null, STAGE]);

      // Nothing brings it back: not the session's later reads, and the next change of the
      // cookie asks nothing, because no record holds a selection any more.
      await documentRead(answer(null));
      expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
      redeemedElsewhere(SESSION_C);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(asked).toEqual([META_URL]);
      expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
      expect(heard).toEqual([null, STAGE, null]);
    },
  );

  it('no request when no record holds a selection', async () => {
    noteStageOwnership(STAGE, true, AUTHORING); // an authoring session that was not selected
    noteStageOwnership(OTHER, true, null); // stage-meta answered 404
    noteStageOwnership('stage-3', false); // stage-meta did not answer
    await documentRead(answer('expandable'), 'stage-4'); // selected by its document read only
    stopWatching = watchLearnerIdentity();
    redeemedElsewhere(SESSION_B);
    redeemedElsewhere(SESSION_C);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(asked).toEqual([]);
  });

  it('a learner delivery gets its own question only, never this one', async () => {
    noteStageOwnership(STAGE, true, {
      isOwner: false,
      learnerDelivery: true,
      learnerKey: SESSION_A,
      lectureBoardRuntime: 'expandable',
    });
    stopWatching = watchLearnerIdentity();
    replies = [Response.json({ isOwner: false, learnerDelivery: true, learnerKey: SESSION_B })];
    redeemedElsewhere(SESSION_B);
    await noteLearnerChanged(STAGE); // joins the watcher's own question
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(asked).toEqual([META_URL]);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });

  it('one re-ask per Stage per change of the cookie: further notices of the same change ask nothing', async () => {
    noteStageOwnership(STAGE, true, AUTHORING_SELECTED);
    noteStageOwnership(OTHER, true, AUTHORING_SELECTED);
    stopWatching = watchLearnerIdentity();
    replies = [Response.json(SELECTED_ANSWER), Response.json(SELECTED_ANSWER)];
    redeemedElsewhere(SESSION_B);
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new StorageEvent('storage', { key: null }));
    await Promise.all([answered(STAGE), answered(OTHER)]);
    expect([...asked].sort()).toEqual([META_URL, `/api/stage-meta/${OTHER}`]);
    window.dispatchEvent(new Event('focus'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(asked).toHaveLength(2);

    // The next change of the cookie asks again, once per Stage.
    replies = [Response.json(SELECTED_ANSWER), Response.json(SELECTED_ANSWER)];
    redeemedElsewhere(SESSION_C);
    await Promise.all([answered(STAGE), answered(OTHER)]);
    expect(asked).toHaveLength(4);
    expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
    expect(lectureBoardRuntimeFor(OTHER)).toBe('expandable');
  });

  it.each([
    ['a 503', () => Response.json({ error: 'unavailable' }, { status: 503 })],
    ['the network', () => 'network' as const],
    ['a body that is not JSON', () => new Response('<html>', { status: 200 })],
  ])(
    'no answer (%s): the record is left as it is, legacy until an answer, and there is no retry',
    async (_name, reply) => {
      vi.useFakeTimers();
      try {
        noteStageOwnership(STAGE, true, AUTHORING_SELECTED);
        await documentRead(answer(null));
        stopWatching = watchLearnerIdentity();
        replies = [reply()];
        redeemedElsewhere(SESSION_B);
        await answered();
        expect(asked).toEqual([META_URL]);
        expect(getStageAccessSignal(STAGE)).toEqual(AUTHORING_SELECTED);
        expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
        // No answer announces nothing for the Stage.
        expect(heard).toEqual([null]);

        // No retry: the slow check runs, the tab is focused again, and nothing is asked while
        // the cookie stays as it is.
        await vi.advanceTimersByTimeAsync(20_000);
        window.dispatchEvent(new Event('focus'));
        await vi.advanceTimersByTimeAsync(0);
        expect(asked).toEqual([META_URL]);
        expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');

        // The next change of the cookie asks again, and an answer then counts.
        replies = [Response.json(SELECTED_ANSWER)];
        redeemedElsewhere(SESSION_C);
        await answered();
        expect(asked).toEqual([META_URL, META_URL]);
        expect(lectureBoardRuntimeFor(STAGE)).toBe('expandable');
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it.each([
    [
      'it would clear',
      { isOwner: true, learnerDelivery: false },
      SELECTED_ANSWER,
      'expandable',
      [STAGE],
    ],
    [
      'it would select',
      SELECTED_ANSWER,
      { isOwner: false, learnerDelivery: true, learnerKey: SESSION_C },
      'legacy',
      [],
    ],
  ] as const)(
    'an answer for a session that is no longer the browser’s is dropped (%s); the session of now asks its own question',
    async (_name, staleAnswer, currentAnswer, runtime, holding) => {
      noteStageOwnership(STAGE, true, AUTHORING_SELECTED);
      await documentRead(answer(null));
      stopWatching = watchLearnerIdentity();
      const first = pendingAnswer();
      const second = pendingAnswer();
      replies = [first.promise, second.promise];
      redeemedElsewhere(SESSION_B);
      const firstAsk = answered();
      redeemedElsewhere(SESSION_C); // the cookie changes again while the first is in flight
      const secondAsk = answered();
      expect(asked).toEqual([META_URL, META_URL]); // the earlier session's question is not joined

      first.resolve(Response.json(staleAnswer));
      await firstAsk;
      // Dropped: the record is as it was, and legacy until the session of now is answered.
      expect(getStageAccessSignal(STAGE)).toEqual(AUTHORING_SELECTED);
      expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
      // A dropped answer announces nothing, whatever it said.
      expect(heard).toEqual([null, null]);

      second.resolve(Response.json(currentAnswer));
      await secondAsk;
      expect(lectureBoardRuntimeFor(STAGE)).toBe(runtime);
      expect(stageMetaRuntimeStages()).toEqual(holding);
      expect(asked).toEqual([META_URL, META_URL]);
    },
  );

  it('asked directly for a Stage with no record: nothing is written', async () => {
    replies = [Response.json(SELECTED_ANSWER)];
    await refreshRuntimeSelection(STAGE);
    expect(asked).toEqual([META_URL]);
    expect(getStageAccessSignal(STAGE)).toBeNull();
    expect(lectureBoardRuntimeFor(STAGE)).toBe('legacy');
  });
});
