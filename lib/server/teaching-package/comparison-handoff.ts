import { randomBytes } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { capBodyStream } from '@/lib/server/capped-stream';
import {
  comparisonProof,
  resolveComparisonPair,
  serializeComparisonSelection,
} from '@/lib/server/teaching-package/comparison-session';
import {
  buildEditorGrantPayload,
  editorGrantCookieHeaders,
  grantCookieValueForRedeem,
  serializeGrantCookie,
  verifyEditorHandoffToken,
} from '@/lib/server/teaching-package/editor-grant';

const COOKIE = 'teaching_package_comparison_bootstrap';
const REDEEM_PATH = '/api/teaching-packages/editor-handoff';
const TOKEN = /^[A-Za-z0-9_-]{1,1000}\.[A-Za-z0-9_-]{1,100}$/;
const NONCE = /^[A-Za-z0-9_-]{22}$/;
const PRIVATE_HEADERS = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };

function refused() {
  return new Response('Comparison unavailable', { status: 404, headers: PRIVATE_HEADERS });
}

function setBootstrapCookie(response: Response, value: string, age: number) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  response.headers.append(
    'Set-Cookie',
    `${COOKIE}=${value}; Path=${REDEEM_PATH}; HttpOnly; SameSite=Lax; Max-Age=${age}${secure}`,
  );
}

async function verifiedPair(tokens: readonly string[]) {
  if (tokens.length !== 2 || tokens.some((token) => !TOKEN.test(token))) return null;
  const [leftToken, rightToken] = tokens.map(verifyEditorHandoffToken);
  const left = leftToken && comparisonProof(leftToken);
  const right = rightToken && comparisonProof(rightToken);
  return left && right && (await resolveComparisonPair([left, right]))
    ? ([left, right] as const)
    : null;
}

/** Top-level Admin POST. A subsequent safe navigation includes the browser's existing Lax grants. */
export async function startComparisonHandoff(request: NextRequest): Promise<Response> {
  if (
    !request.body ||
    request.headers.get('content-type')?.split(';', 1)[0] !== 'application/x-www-form-urlencoded'
  ) {
    return refused();
  }
  const { stream } = capBodyStream(request.body, 2400);
  const body = await new Response(stream).text().catch(() => null);
  if (!body) return refused();
  const fields = new URLSearchParams(body);
  const tokens = fields.getAll('token');
  if (fields.size !== 2 || !(await verifiedPair(tokens))) return refused();

  const nonce = randomBytes(16).toString('base64url');
  const bootstrap = Buffer.from(JSON.stringify({ nonce, tokens })).toString('base64url');
  const response = new Response(null, {
    status: 303,
    headers: { ...PRIVATE_HEADERS, Location: `${REDEEM_PATH}?comparison=${nonce}` },
  });
  setBootstrapCookie(response, bootstrap, 30);
  return response;
}

/** Merge the exact read grants into one cookie, so the two redemptions cannot overwrite one another. */
export async function finishComparisonHandoff(
  request: NextRequest,
  nonce: string,
): Promise<Response> {
  const bootstrap = request.cookies.get(COOKIE)?.value;
  if (
    request.nextUrl.searchParams.size !== 1 ||
    !NONCE.test(nonce) ||
    !bootstrap ||
    !/^[A-Za-z0-9_-]{1,3200}$/.test(bootstrap)
  ) {
    return refused();
  }
  let parsed: { nonce?: unknown; tokens?: unknown } | null;
  try {
    parsed = JSON.parse(Buffer.from(bootstrap, 'base64url').toString('utf8'));
  } catch {
    return refused();
  }
  if (
    parsed?.nonce !== nonce ||
    !Array.isArray(parsed.tokens) ||
    parsed.tokens.some((token) => typeof token !== 'string')
  ) {
    return refused();
  }
  const pair = await verifiedPair(parsed.tokens);
  if (!pair) return refused();

  const [left, right] = pair.map(({ revision, ...scope }) =>
    buildEditorGrantPayload({
      ...scope,
      purpose: 'preview',
      capability: 'read',
      comparisonRevision: revision,
    }),
  );
  const leftMerged = grantCookieValueForRedeem(request.headers, left.token, left.payload.stageId);
  const merged = serializeGrantCookie(JSON.parse(leftMerged), right.token, right.payload.stageId);
  const query = new URLSearchParams(
    pair.map((proof) => ['candidate', serializeComparisonSelection(proof)]),
  );
  const response = new Response(null, {
    status: 303,
    headers: { ...PRIVATE_HEADERS, Location: `/api/teaching-packages/compare?${query}` },
  });
  for (const cookie of editorGrantCookieHeaders(merged, right.payload.learnerKey)) {
    response.headers.append('Set-Cookie', cookie);
  }
  setBootstrapCookie(response, '', 0);
  return response;
}
