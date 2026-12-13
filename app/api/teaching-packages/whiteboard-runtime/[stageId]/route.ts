import { getServerPersistenceProvider } from '@/lib/persistence/server-provider';
import { isValidClassroomId } from '@/lib/server/classroom-storage';
import { editorGrantCoversStage } from '@/lib/server/teaching-package/comparison-candidate';
import { evaluateLearnerGrantAccess } from '@/lib/server/tutor/learner-access';
import { readEditorGrant } from '@/lib/server/teaching-package/editor-grant';
import { isBoardLearnerGrant } from '@/lib/server/teaching-package/learner-audience';
import { readStageScenesOn } from '@/lib/server/teaching-package/package-review-freshness';
import { whiteboardRuntimeDocumentForScenes } from '@/lib/server/teaching-package/whiteboard-episode/runtime-profile';

export const runtime = 'nodejs';
const PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store' } as const;
const MAX_ARTIFACT_BYTES = 3 * 1024 * 1024;

/** The canonical player source, with no lesson, learner, or version data. */
export async function GET(request: Request, context: { params: Promise<{ stageId: string }> }) {
  const { stageId } = await context.params;
  const grant = isValidClassroomId(stageId) ? readEditorGrant(request.headers, stageId) : null;
  if (
    process.env.TEACHING_ENGINE_WHITEBOARD_STAFF_PREVIEW_QUALIFIED !== 'true' ||
    !grant ||
    grant.capability !== 'read' ||
    !isBoardLearnerGrant(grant) ||
    grant.learnerKey !== request.headers.get('x-learner-key')
  )
    return new Response(null, { status: 404, headers: PRIVATE_HEADERS });

  try {
    const { pool } = await getServerPersistenceProvider(process.env.DATABASE_URL ?? '');
    if (!(await editorGrantCoversStage(pool, grant))) {
      return new Response(null, { status: 404, headers: PRIVATE_HEADERS });
    }
    const access = await evaluateLearnerGrantAccess(grant, { pool, bypassCache: true });
    if (access.kind !== 'allowed' || !access.scope) {
      return new Response(null, {
        status: access.kind === 'unavailable' ? 503 : 404,
        headers: PRIVATE_HEADERS,
      });
    }
    const scenes = await readStageScenesOn(pool, grant.stageId);
    const { html, sha256 } = await whiteboardRuntimeDocumentForScenes(scenes);
    if (Buffer.byteLength(html, 'utf8') > MAX_ARTIFACT_BYTES) throw new Error('Artifact too large');
    return new Response(html, {
      headers: {
        ...PRIVATE_HEADERS,
        'Content-Type': 'text/plain; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
        'X-Kafuo-Whiteboard-Runtime-Sha256': sha256,
      },
    });
  } catch {
    return new Response(null, { status: 503, headers: PRIVATE_HEADERS });
  }
}
