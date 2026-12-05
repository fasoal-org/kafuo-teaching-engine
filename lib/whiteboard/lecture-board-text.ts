/**
 * The lecture board's written content, in action order (whiteboard plan F-19). One entry
 * per board line: a `wb_draw_text` content, a `wb_draw_latex` formula, one
 * `wb_draw_table` row with its string cells joined by ` | `, or (GTP DG4-L6) a
 * connector's `label` and a `wb_transform` result.
 *
 * The answer guard (`guide-answer-guard.ts` `spoken()`) and the package reviewer input
 * (GTP DG1-WP4 T5, `package-review-input.ts`) read the board through this one helper, so
 * the reviewer judges exactly what the guard screens. Values are returned raw; each
 * caller formats them.
 *
 * Pure and dependency-free.
 */
export type LectureBoardLine =
  | { kind: 'text'; value: string }
  | { kind: 'latex'; value: string }
  | { kind: 'row'; value: string };

/**
 * GTP DG4 B.11 item 5: the learner-visible `label` text of `annotate` Actions (mark
 * `label`, or any mark carrying a label), in action order. Only a development version
 * (g5.v16) generates `annotate`, so every other scene returns `[]`.
 */
export function annotationLabels(
  actions: ReadonlyArray<{ type?: unknown }> | null | undefined,
): string[] {
  return (actions ?? []).flatMap((action) => {
    const mark = action as { type?: unknown; label?: unknown };
    return mark.type === 'annotate' && typeof mark.label === 'string' && mark.label.trim()
      ? [mark.label]
      : [];
  });
}

export function lectureBoardLines(
  actions: ReadonlyArray<{ type?: unknown }> | null | undefined,
): LectureBoardLine[] {
  return (actions ?? []).flatMap((action): LectureBoardLine[] => {
    const board = action as { type?: unknown; content?: unknown; latex?: unknown; data?: unknown };
    if (board.type === 'wb_draw_text' && typeof board.content === 'string') {
      return [{ kind: 'text', value: board.content }];
    }
    if (board.type === 'wb_draw_latex' && typeof board.latex === 'string') {
      return [{ kind: 'latex', value: board.latex }];
    }
    // GTP DG4-L6 T1: a connector's label is written beside it (only g5.v16 generates one).
    const label = (action as { label?: unknown }).label;
    if (board.type === 'wb_draw_line') {
      return typeof label === 'string' && label.trim() ? [{ kind: 'text', value: label }] : [];
    }
    // GTP DG4-L6 T3: a transform writes its result in place (only g5.v16 generates one).
    if (board.type === 'wb_transform') {
      if (typeof board.latex === 'string') return [{ kind: 'latex', value: board.latex }];
      return typeof board.content === 'string' ? [{ kind: 'text', value: board.content }] : [];
    }
    if (board.type !== 'wb_draw_table' || !Array.isArray(board.data)) return [];
    return (board.data as unknown[]).map((row) => ({
      kind: 'row' as const,
      value: Array.isArray(row) ? row.filter((cell) => typeof cell === 'string').join(' | ') : '',
    }));
  });
}
