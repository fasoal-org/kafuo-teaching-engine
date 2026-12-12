import {
  regenerationErrorResponse,
  resolveRegenerationGrant,
} from '@/lib/server/teaching-package/regeneration-grant';
import {
  draftRepairSchema,
  repairDraft,
} from '@/lib/server/teaching-package/whiteboard-episode/draft-repair';

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const resolved = await resolveRegenerationGrant(req.headers, id, { requireWrite: true });
    if (!resolved.ok) return resolved.response;
    const parsed = draftRepairSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success)
      return Response.json({ error: { code: 'INVALID_REQUEST' } }, { status: 400 });
    return Response.json(await repairDraft(resolved.value, parsed.data), {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (error) {
    return regenerationErrorResponse(error, 'whiteboard draft repair');
  }
}
