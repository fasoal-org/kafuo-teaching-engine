import { pendingBoardNote, type PendingReason } from '@/lib/i18n/whiteboard-partial-ar';

// Only match verified codes. Never interpolate exception text or provider payloads.
export function pendingBoardReason(code: string): PendingReason {
  switch (code) {
    case 'WHITEBOARD_GEOMETRY_INVALID':
    case 'WHITEBOARD_PATH_INVALID':
      return 'geometry';
    case 'WHITEBOARD_OBJECT_ID_INVALID':
    case 'WHITEBOARD_DUPLICATE_OBJECT_ID':
    case 'WHITEBOARD_DUPLICATE_EPISODE_ID':
      return 'identifier';
    case 'WHITEBOARD_WIDGET_INVALID':
      return 'widget';
    case 'WHITEBOARD_REFERENCE_UNVERIFIABLE':
      return 'target';
    case 'WHITEBOARD_CONTENT_INVALID':
    case 'WHITEBOARD_WRITER_INVALID_JSON':
      return 'structure';
    case 'WHITEBOARD_WRITER_INVALID_PROGRAM':
    case 'WHITEBOARD_WRITER_WRONG_EPISODE':
    case 'WHITEBOARD_NARRATION_ORDER':
      return 'field';
    case 'WHITEBOARD_WRITER_UNAPPROVED_IMAGE':
      return 'asset';
    case 'WB_PREDECESSOR_NOT_COMMITTED':
      return 'predecessor';
    case 'WHITEBOARD_EQUATION_SYNTAX':
    case 'WB_TEX_PARSE_FAILED':
    case 'WB_TEX_UNSUPPORTED_COMMAND':
      return 'equation';
    case 'WB_INVALID_DIMENSIONS':
      return 'dimensions';
    case 'WHITEBOARD_REFERENCE_NOT_LIVE':
      return 'reference';
    case 'WHITEBOARD_LAYOUT_OVERLAP':
      return 'overlap';
    case 'WHITEBOARD_OUT_OF_BOUNDS':
      return 'bounds';
    default:
      return 'unknown';
  }
}
// Existing checkpoints contain these closed server templates. Treat any
// unrecognised wording as unknown rather than rendering a provider message.
export function pendingBoardMessage(message: string, previous?: string) {
  if (message === 'ينتظر اكتمال مشهد سابق يعتمد عليه.') return pendingBoardNote('predecessor');
  if (message.startsWith('تعذّر قياس السبورة. أعد القياس من المحتوى المحفوظ ('))
    return pendingBoardNote('measurement');
  if (message.startsWith('تعذّر الاستكمال مؤقتًا.')) {
    const parts = previous && /^الأجزاء المطلوب استكمالها ([0-9، ]+) \(/.exec(previous);
    return pendingBoardNote('paused', parts ? parts[1]!.split('، ').map(Number) : []);
  }
  const match =
    /^(?:المشهد يحتاج إصلاحًا|المشهد المحفوظ يحتاج إصلاحًا|تعذّر قياس المشهد المحفوظ|الأجزاء المطلوب استكمالها ([0-9، ]+)) \(([A-Z_0-9، ]+)\)$/.exec(
      message,
    );
  if (!match) return pendingBoardNote('unknown');
  const cause = match[2]!
    .split('، ')
    .map(pendingBoardReason)
    .find((c) => c !== 'unknown');
  return pendingBoardNote(
    cause ?? (message.startsWith('المشهد المحفوظ') ? 'technical' : 'unknown'),
    match[1]?.split('، ').map(Number),
  );
}
