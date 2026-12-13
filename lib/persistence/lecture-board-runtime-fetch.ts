/**
 * The browser half of the Staff Preview runtime selection (vertical expandable whiteboard,
 * plan §4.10 and §4.14).
 *
 * A learner read that the server allows to carry the lecture board answers with the header
 * `x-kafuo-lecture-board-runtime: expandable`, on the SAME response as the projected
 * document. `HttpDocumentStore` hands its caller the parsed body only, so the one place the
 * browser can see that header is the `fetch` the store is given (as `revisionAwareFetch`
 * does for the scene revisions). It is read here and nowhere else:
 *
 * - only for a whole-document read, `GET …/documents/<stageId>`. A scene read, the document
 *   list and every write pass through untouched;
 * - only the response header. The body is never read, so a stored document that carries a
 *   field of that name selects nothing;
 * - bound to the Stage of the request path and to the request generation: when two reads of
 *   one Stage overlap, only the one that started last counts, so a stale response cannot
 *   install a selection. The grant and the version are bound by the server, which computed
 *   the header from the grant cookie of this same request;
 * - every read that ends states the selection again. The exact value on a 2xx records it. No
 *   header, another value, a refusal and a request that failed all clear it;
 * - a refusal (401, 403, 404: access has ended) is also announced at once, so the player
 *   invalidates the board that is shown. Every other answer applies from the next lifetime.
 *
 * The selection names a player runtime and authorizes nothing: board actions reach the
 * browser only in the body of the same read, under the server's own checks.
 */
import {
  claimDocumentRuntimeRead,
  settleDocumentRuntimeRead,
} from '@/lib/classroom/stage-ownership-signal';
import {
  EXPANDABLE_LECTURE_BOARD_RUNTIME,
  LECTURE_BOARD_RUNTIME_HEADER,
} from '@/lib/whiteboard/lecture-board-delivery';

/** The Stage of a whole-document read (`GET …/documents/<stageId>`), or `null`. */
export function documentReadStageId(method: string, pathOrUrl: string): string | null {
  if (method.toUpperCase() !== 'GET') return null;
  let pathname: string;
  try {
    pathname = new URL(pathOrUrl, 'http://local.invalid').pathname;
  } catch {
    return null;
  }
  const parts = pathname.split('/').filter(Boolean);
  const at = parts.indexOf('documents');
  if (at < 0 || parts.length !== at + 2) return null;
  try {
    return decodeURIComponent(parts[at + 1]!) || null;
  } catch {
    return null;
  }
}

/**
 * What a response selects: the runtime only for a 2xx that carries the exact header value.
 * A response whose headers cannot be read selects nothing.
 */
export function lectureBoardRuntimeOf(response: Response): 'expandable' | null {
  const headers = (response as { headers?: Pick<Headers, 'get'> | null }).headers;
  return response.ok &&
    typeof headers?.get === 'function' &&
    headers.get(LECTURE_BOARD_RUNTIME_HEADER) === EXPANDABLE_LECTURE_BOARD_RUNTIME
    ? 'expandable'
    : null;
}

/** The server refused the read because access has ended: 401, 403 or 404. */
export function isAccessRefusal(response: Response): boolean {
  return response.status === 401 || response.status === 403 || response.status === 404;
}

/**
 * A `fetch` for the document store that records, for every whole-document read, whether the
 * server selected the expandable player runtime for that Stage.
 */
export function lectureBoardRuntimeAwareFetch(base: typeof fetch): typeof fetch {
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method =
      init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET');
    const stageId = documentReadStageId(method, url);
    if (stageId === null) return base(input, init);
    // The record is bookkeeping beside the read. It never fails the document load and never
    // costs a caller its response: a claim that cannot be made leaves the read unrecorded,
    // and a settle that fails is dropped.
    let generation: number;
    try {
      generation = claimDocumentRuntimeRead(stageId);
    } catch {
      return base(input, init);
    }
    let response: Response;
    try {
      response = await base(input, init);
    } catch (error) {
      quietly(() => settleDocumentRuntimeRead(stageId, generation, null));
      throw error;
    }
    // A refusal of the Stage's current read is also announced, so the board that is shown is
    // invalidated at once (plan §4.14); every other answer applies from the next lifetime.
    quietly(() =>
      settleDocumentRuntimeRead(
        stageId,
        generation,
        lectureBoardRuntimeOf(response),
        isAccessRefusal(response),
      ),
    );
    return response;
  };
}

function quietly(bookkeeping: () => void): void {
  try {
    bookkeeping();
  } catch {
    // The selection is not recorded; the Stage's next document read states it again.
  }
}
