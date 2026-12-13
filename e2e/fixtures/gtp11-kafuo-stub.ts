/**
 * GTP fix-plan V1.1 F7: an out-of-process Kafuo backend stub for the signed journeys.
 * TEST-ONLY; never paid.
 *
 * A real HTTP server on 127.0.0.1 that the Teaching Engine reaches through
 * `KAFUO_INTEGRATION_BASE_URL` (in-process route handlers and a separately started `pnpm dev`
 * alike), so the TE's REAL client signs, sends and maps every call. It keeps the minimum
 * backend state the journeys need, per signed `studentRef`:
 * - `/learner-access/check`: allowed;
 * - `/learner-activity-outcomes`: grades through the TE's own service grader (the
 *   `grade` hook, as the backend does with `POST /api/teaching-packages/[id]/activity-grades`),
 *   records the submission, and keeps a proof row for a correct answer (K5);
 * - `/activity-releases`: releases an activity whose proof row exists (`verified_attempt`);
 * - `/learner-submission-reads`: reads back a recorded submission of the SAME studentRef;
 * - `/meters/reserve` + `/meters/finalize`: allowed / 204 (a stub meter, no money);
 * - `/learner-stage-quiz-grades`: not used by these journeys (404 `stub_unhandled`).
 * Every request is signature-checked with the shared webhook secret (`X-Teaching-Engine-*`):
 * a bad signature is a 401 and counted.
 *
 * Paid providers: the TE is started with its provider base URLs pointing at `paidBaseUrl`;
 * any request there is counted in `paidCalls` and refused (503). The journeys assert 0.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export const KAFUO_STUB_PREFIX = '/internal/teaching-engine';
export const PAID_STUB_PREFIX = '/paid';

export interface StubRequest {
  path: string;
  body: Record<string, unknown>;
  signatureValid: boolean;
}

export interface StubGrade {
  status: string;
  code?: string | null;
  recognitionEvidence?: string;
}

/** The backend's grading call: the TE service grader for one answer. */
export type StubGrader = (input: {
  versionId: string;
  tenantId: string;
  sceneId: string;
  activityId: string;
  response: string | null;
}) => Promise<StubGrade>;

/**
 * `late` (F4-review M2 (c)): the outcome is NOT settled now (409 uncertain); it settles later
 * through {@link KafuoStub.settleLate}, as a slow backend worker would.
 */
export type StubFault = 'unknown_outcome' | '5xx' | 'late';

export interface KafuoStub {
  /** `KAFUO_INTEGRATION_BASE_URL` for the TE. */
  baseUrl: string;
  /** The base URL every paid provider is pointed at (counted, refused). */
  paidBaseUrl: string;
  port: number;
  requests: StubRequest[];
  callsTo(path: string): number;
  readonly paidCalls: number;
  readonly badSignatures: number;
  /** The next call to `path` fails with `fault` (after recording, for `unknown_outcome`). */
  failNext(path: string, fault: StubFault): void;
  setGrader(grader: StubGrader): void;
  /** Activity ids holding a proof row for this student (K5). */
  proofsOf(studentRef: string): string[];
  /**
   * F4-review M2 (c): settles every `late` outcome now (grades and records it). As the backend
   * does (K2, d-27), a settled attempt that was superseded meanwhile records its result but
   * never becomes a proof: it never releases.
   */
  settleLate(): Promise<void>;
  reset(): void;
  close(): Promise<void>;
}

/** An independent check of the TE's `v1=` HMAC over `<timestamp>.<raw body>` (as the backend). */
function verify(secret: string, timestamp: string, signature: string, raw: string): boolean {
  const expected = `v1=${createHmac('sha256', secret).update(`${timestamp}.${raw}`).digest('hex')}`;
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function readRaw(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

function send(response: ServerResponse, status: number, body?: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(body === undefined ? '' : JSON.stringify(body));
}

/** Starts the stub on 127.0.0.1 (`port` 0 = any free port). */
export async function startKafuoStub(options: {
  secret: string;
  port?: number;
}): Promise<KafuoStub> {
  const requests: StubRequest[] = [];
  const faults = new Map<string, StubFault>();
  const submissions = new Map<string, Record<string, unknown>>();
  const proofs = new Map<string, Set<string>>();
  // F4-review M2 (c), K2 lineage: `studentRef|key` → the key of the retake that superseded it.
  const supersededBy = new Map<string, string>();
  // F4-review M2 (c): outcomes accepted but not yet settled (the `late` fault).
  const pendingLate: Array<Record<string, unknown>> = [];
  let paidCalls = 0;
  let badSignatures = 0;
  let grader: StubGrader | null = null;

  /** The newest key of `key`'s lineage (itself when never superseded). */
  const newestOf = (studentRef: string, key: string): string => {
    let current = key;
    for (let next = supersededBy.get(`${studentRef}|${current}`); next; ) {
      current = next;
      next = supersededBy.get(`${studentRef}|${current}`);
    }
    return current;
  };
  const isSuperseded = (studentRef: string, key: unknown) =>
    typeof key === 'string' && supersededBy.has(`${studentRef}|${key}`);

  const outcomeReply = async (body: Record<string, unknown>) => {
    const response = body.outcome === 'answered' ? ((body.response as string) ?? null) : null;
    const grade = grader
      ? await grader({
          versionId: String(body.versionId),
          tenantId: String(body.tenantId),
          sceneId: String(body.sceneId),
          activityId: String(body.activityId),
          response,
        })
      : { status: 'not_gradable', code: 'STUB_NO_GRADER' };
    // K2 (d-27): a superseded attempt's result is recorded but never proves anything.
    if (grade.status === 'correct' && !isSuperseded(String(body.studentRef), body.submissionKey)) {
      const set = proofs.get(String(body.studentRef)) ?? new Set<string>();
      set.add(String(body.activityId));
      proofs.set(String(body.studentRef), set);
    }
    return {
      sceneId: body.sceneId,
      activityId: body.activityId,
      outcome: body.outcome,
      status: grade.status,
      code: grade.code ?? null,
      evidenceClass: 'formative',
      explanation: null,
      feedback: null,
      recorded: true,
      attemptId: `att-${String(body.submissionKey ?? 'none')}`,
      retryable: false,
      recordState: 'recorded',
      ...(grade.recognitionEvidence ? { recognitionEvidence: grade.recognitionEvidence } : {}),
    };
  };

  const handle = async (path: string, body: Record<string, unknown>, res: ServerResponse) => {
    const studentRef = String(body.studentRef ?? '');
    const fault = faults.get(path);
    if (fault) faults.delete(path);
    if (fault === '5xx') return send(res, 503, { error: { code: 'stub_unavailable' } });
    switch (path) {
      case '/learner-access/check':
        return send(res, 200, { allowed: true });
      case '/learner-activity-outcomes': {
        // K2: a retake names the key it supersedes; an already superseded key is refused
        // with the lineage's newest key (another device retook it first).
        const supersedes = body.supersedesSubmissionKey;
        if (typeof supersedes === 'string') {
          if (isSuperseded(studentRef, supersedes)) {
            return send(res, 409, {
              error: {
                code: 'teaching_stage_attempt_already_superseded',
                currentSubmissionKey: newestOf(studentRef, supersedes),
              },
            });
          }
          supersededBy.set(`${studentRef}|${supersedes}`, String(body.submissionKey));
        }
        if (fault === 'late') {
          pendingLate.push(body);
          return send(res, 409, {
            error: { code: 'teaching_stage_quiz_outcome_uncertain', recordState: 'uncertain' },
          });
        }
        const reply = await outcomeReply(body);
        if (typeof body.submissionKey === 'string') {
          submissions.set(`${studentRef}|${body.submissionKey}`, reply);
        }
        if (fault === 'unknown_outcome') {
          // Recorded, but the reply is lost: the TE must keep it pending and read it back.
          return send(res, 409, {
            error: { code: 'teaching_stage_quiz_outcome_uncertain', recordState: 'uncertain' },
          });
        }
        return send(res, 200, reply);
      }
      case '/learner-submission-reads': {
        const key = `${studentRef}|${String(body.submissionKey)}`;
        const outcome = submissions.get(key);
        if (!outcome) {
          return send(res, 404, { error: { code: 'teaching_stage_submission_unknown' } });
        }
        return send(res, 200, {
          recordState: 'recorded',
          superseded: isSuperseded(studentRef, body.submissionKey),
          currentSubmissionKey: newestOf(studentRef, String(body.submissionKey)),
          grade: null,
          outcome,
        });
      }
      case '/activity-releases': {
        const held = proofs.get(studentRef) ?? new Set<string>();
        const activities = (body.activities as Array<Record<string, unknown>>) ?? [];
        return send(res, 200, {
          released: activities
            .filter((entry) => typeof entry.proofActivityId === 'string')
            .filter((entry) => held.has(entry.proofActivityId as string))
            .map((entry) => ({
              sceneId: entry.sceneId,
              activityId: entry.activityId,
              reason: 'verified_attempt',
            })),
        });
      }
      case '/meters/reserve':
        return send(res, 200, {
          allowed: true,
          reservationId: `res-${requests.length}`,
          status: 'reserved',
        });
      case '/meters/finalize':
        res.writeHead(204);
        return res.end();
      default:
        return send(res, 404, { error: { code: 'stub_unhandled' } });
    }
  };

  const server: Server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const raw = await readRaw(req);
      if (url.pathname.startsWith(PAID_STUB_PREFIX)) {
        paidCalls += 1;
        return send(res, 503, { error: { message: 'gtp11 stub: paid providers are refused' } });
      }
      if (!url.pathname.startsWith(KAFUO_STUB_PREFIX)) {
        return send(res, 404, { error: { code: 'stub_unhandled' } });
      }
      const path = url.pathname.slice(KAFUO_STUB_PREFIX.length);
      const timestamp = String(req.headers['x-teaching-engine-timestamp'] ?? '');
      const signature = String(req.headers['x-teaching-engine-signature'] ?? '');
      const signatureValid = verify(options.secret, timestamp, signature, raw);
      let body: Record<string, unknown> = {};
      try {
        body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      } catch {
        body = {};
      }
      requests.push({ path, body, signatureValid });
      if (!signatureValid) {
        badSignatures += 1;
        return send(res, 401, { error: { code: 'invalid_signature' } });
      }
      await handle(path, body, res);
    })().catch(() => send(res, 500, { error: { code: 'stub_error' } }));
  });

  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}${KAFUO_STUB_PREFIX}`,
    paidBaseUrl: `http://127.0.0.1:${port}${PAID_STUB_PREFIX}`,
    port,
    requests,
    callsTo: (path) => requests.filter((request) => request.path === path).length,
    get paidCalls() {
      return paidCalls;
    },
    get badSignatures() {
      return badSignatures;
    },
    failNext: (path, fault) => {
      faults.set(path, fault);
    },
    setGrader: (next) => {
      grader = next;
    },
    proofsOf: (studentRef) => [...(proofs.get(studentRef) ?? [])],
    settleLate: async () => {
      for (const body of pendingLate.splice(0)) {
        const reply = await outcomeReply(body);
        if (typeof body.submissionKey === 'string') {
          submissions.set(`${String(body.studentRef ?? '')}|${body.submissionKey}`, reply);
        }
      }
    },
    reset: () => {
      requests.length = 0;
      faults.clear();
      submissions.clear();
      proofs.clear();
      supersededBy.clear();
      pendingLate.length = 0;
      paidCalls = 0;
      badSignatures = 0;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
