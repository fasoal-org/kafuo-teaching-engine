/**
 * POST /api/stages/[id]/scenes/[sceneId]/board-edit — a reviewer's correction of ONE board that
 * was measured for several widths. The body lists only the operations they changed, on an exact
 * stage and scene revision. The server works out the rest and saves the scene:
 * `{ sceneId, scene, rev }`.
 *
 * The Stage, version and tenant come from the write Editor grant. A correction that has no safe
 * place is refused with `422 WHITEBOARD_EDIT_REFUSED` and `details.at`, and nothing is written.
 * It never asks for narration or a model.
 */
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';

import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import {
  regenerationErrorResponse,
  resolveRegenerationGrant,
} from '@/lib/server/teaching-package/regeneration-grant';
import { BoardEditRefused } from '@/lib/server/teaching-package/whiteboard-episode/board-edit';
import {
  boardEditSchema,
  saveBoardEdit,
  WhiteboardEditGuardRefusal,
} from '@/lib/server/teaching-package/whiteboard-episode/board-edit-save';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

type Params = { params: Promise<{ id: string; sceneId: string }> };

export async function POST(req: NextRequest, { params }: Params) {
  try {
    const { id: stageId, sceneId } = await params;
    const resolved = await resolveRegenerationGrant(req.headers, stageId, { requireWrite: true });
    if (!resolved.ok) return resolved.response;
    const edit = boardEditSchema.safeParse(await req.json().catch(() => null));
    if (!edit.success)
      throw new TeachingPackageError('INVALID_REQUEST', 'An exact board edit is required.');
    const result = await saveBoardEdit(resolved.value, sceneId, edit.data);
    return NextResponse.json(result, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    if (error instanceof BoardEditRefused)
      return NextResponse.json(
        {
          error: {
            code: 'WHITEBOARD_EDIT_REFUSED',
            message: error.message,
            details: { at: error.at, sceneId: error.place.scene.id },
          },
        },
        { status: 422 },
      );
    if (error instanceof WhiteboardEditGuardRefusal) {
      const { status, code, message, sceneId } = error.refusal;
      return NextResponse.json(
        { error: { code, message, ...(sceneId && { details: { sceneId } }) } },
        { status },
      );
    }
    return regenerationErrorResponse(error, 'whiteboard board edit');
  }
}
