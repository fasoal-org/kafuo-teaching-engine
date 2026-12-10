import type { NextRequest } from 'next/server';
import { renderComparisonView } from '@/components/compare/comparison-view';
import { isTeachingPackageApiConfigured } from '@/lib/config/feature-flags';
import {
  comparisonProof,
  parseComparisonSelection,
  readComparisonEvidence,
  readExactComparisonReview,
  resolveComparisonPair,
  serializeComparisonSelection,
} from '@/lib/server/teaching-package/comparison-session';
import { readEditorGrants } from '@/lib/server/teaching-package/editor-grant';
import { describeErrorSafely } from '@/lib/server/teaching-package/safe-error';

export const runtime = 'nodejs';

const PRIVATE_HEADERS = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
};

export async function GET(request: NextRequest): Promise<Response> {
  const refused = () => new Response('Not found', { status: 404, headers: PRIVATE_HEADERS });
  if (!isTeachingPackageApiConfigured()) return refused();
  const query = request.nextUrl.searchParams;
  const [left, right] = query.getAll('candidate').map(parseComparisonSelection);
  if (query.size !== 2 || !left || !right) return refused();

  const proofs = readEditorGrants(request.headers).flatMap((grant) => {
    const proof = comparisonProof(grant);
    return proof ? [proof] : [];
  });
  const proofFor = (selector: typeof left) =>
    proofs.find(
      (proof) => serializeComparisonSelection(proof) === serializeComparisonSelection(selector),
    );
  const leftProof = proofFor(left);
  const rightProof = proofFor(right);
  if (!leftProof || !rightProof) return refused();

  try {
    const candidates = await resolveComparisonPair([leftProof, rightProof]);
    if (!candidates) return refused();
    const panels = await Promise.all(
      candidates.map(async (candidate) => {
        const [review, evidence] = await Promise.all([
          readExactComparisonReview(leftProof.tenantId, candidate).catch(() => null),
          readComparisonEvidence(leftProof.tenantId, candidate).catch(() => null),
        ]);
        return { candidate, review, evidence };
      }),
    );
    const language = request.headers.get('accept-language')?.split(',')[0]?.trim();
    const locale = language && /^ar(?:-|$)/i.test(language) ? 'ar' : 'en';
    return new Response(renderComparisonView(panels, locale), {
      headers: {
        ...PRIVATE_HEADERS,
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy':
          "default-src 'none'; style-src 'unsafe-inline'; frame-src 'self'; frame-ancestors 'self'; base-uri 'none'",
      },
    });
  } catch (error) {
    console.error('Comparison read failed', JSON.stringify(describeErrorSafely(error)));
    return new Response('Comparison unavailable', { status: 503, headers: PRIVATE_HEADERS });
  }
}
