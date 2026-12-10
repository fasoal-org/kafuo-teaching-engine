import { isTeachingPackageApiConfigured } from '@/lib/config/feature-flags';
import { getServerPersistenceProvider } from '@/lib/persistence/server-provider';
import { isComparisonRevision, readEditorGrants } from '@/lib/server/teaching-package/editor-grant';
import { describeErrorSafely } from '@/lib/server/teaching-package/safe-error';
import { readNativeWhiteboardComparison } from '@/lib/server/teaching-package/whiteboard-episode/comparison-preview';

export const runtime = 'nodejs';

const ID = /^[A-Za-z0-9_-]{1,200}$/;
const PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store' };

export async function GET(
  request: Request,
  context: { params: Promise<{ stageId: string; sceneId: string }> },
) {
  const unavailable = () => new Response(null, { status: 404, headers: PRIVATE_HEADERS });
  if (!isTeachingPackageApiConfigured()) return unavailable();
  const { stageId, sceneId } = await context.params;
  const query = new URL(request.url).searchParams;
  const version = query.get('version');
  const revision = query.get('revision');
  const namedRun = query.get('run');
  const runIndex = namedRun === null ? undefined : Number(namedRun);
  if (
    !ID.test(stageId) ||
    !ID.test(sceneId) ||
    query.size !== (namedRun === null ? 2 : 3) ||
    !version ||
    !ID.test(version) ||
    !revision ||
    !/^\d+$/.test(revision) ||
    !isComparisonRevision(Number(revision)) ||
    (namedRun !== null && (!/^\d+$/.test(namedRun) || !Number.isSafeInteger(runIndex)))
  )
    return unavailable();

  const grant = readEditorGrants(request.headers).find(
    (candidate) =>
      candidate.stageId === stageId &&
      candidate.versionId === version &&
      candidate.comparisonRevision === Number(revision) &&
      candidate.purpose === 'preview' &&
      candidate.capability === 'read',
  );
  if (!grant) return unavailable();
  try {
    const { pool } = await getServerPersistenceProvider(process.env.DATABASE_URL ?? '');
    const input = await readNativeWhiteboardComparison(pool, grant, sceneId, runIndex);
    return input ? Response.json(input, { headers: PRIVATE_HEADERS }) : unavailable();
  } catch (error) {
    console.error('Whiteboard comparison read failed', JSON.stringify(describeErrorSafely(error)));
    return new Response(null, { status: 503, headers: PRIVATE_HEADERS });
  }
}
