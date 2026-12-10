/**
 * POST /api/stages/[id]/scenes/[sceneId]/narration-audio — a reviewer's audio
 * repair of ONE Teaching Package Scene (scene-narration-audio-regeneration-plan).
 *
 * Synthesizes the spoken lines that have no audio with the Stage's TTS route
 * and saves the Scene: `{ sceneId, scene, rev, generated, missing }`. A body
 * selects an exact native sentence revision. The caller can explicitly request new audio.
 * The Stage, version and tenant come from the write Editor grant. The run
 * ignores `req.signal`: a client disconnect never cancels a paid synthesis
 * half-way.
 */
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';

import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import {
  regenerationErrorResponse,
  resolveRegenerationGrant,
} from '@/lib/server/teaching-package/regeneration-grant';
import {
  regenerateSceneNarrationAudio,
  repairWhiteboardSentenceAudio,
} from '@/lib/server/teaching-package/scene-narration-audio';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type Params = { params: Promise<{ id: string; sceneId: string }> };

const cachedRepair = z
  .object({
    stageRevision: z.number().int().nonnegative().safe(),
    sceneRevision: z.number().int().nonnegative().safe(),
    stepId: z.string().min(1).max(256),
    sentenceId: z.string().min(1).max(256),
    previousText: z.string().min(1).max(6000),
    text: z.string().min(1).max(6000),
    allowSynthesis: z.boolean().optional(),
  })
  .strict();

export async function POST(req: NextRequest, { params }: Params) {
  try {
    const { id: stageId, sceneId } = await params;
    const resolved = await resolveRegenerationGrant(req.headers, stageId, { requireWrite: true });
    if (!resolved.ok) return resolved.response;
    const { grant, pool } = resolved.value;
    const target = {
      tenantId: grant.tenantId,
      versionId: grant.versionId,
      stageId,
      learnerKey: grant.learnerKey,
    };
    if (req.body) {
      const edit = cachedRepair.safeParse(await req.json().catch(() => null));
      if (!edit.success)
        throw new TeachingPackageError(
          'INVALID_REQUEST',
          'An exact whiteboard sentence repair is required.',
        );
      const result = await repairWhiteboardSentenceAudio(target, sceneId, edit.data, pool);
      return NextResponse.json(result, { headers: { 'Cache-Control': 'private, no-store' } });
    }
    const result = await regenerateSceneNarrationAudio(target, sceneId, { pool });
    return NextResponse.json(result, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    return regenerationErrorResponse(error, 'scene narration audio');
  }
}
