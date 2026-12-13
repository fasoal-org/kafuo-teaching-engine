import type { WhiteboardBridgeOp } from '../host-protocol';
import type { WhiteboardExtensionDrawing } from './types';

export function drawWhiteboardTable(
  op: Extract<WhiteboardBridgeOp, { op: 'table' }>,
  drawing: WhiteboardExtensionDrawing,
): void {
  const size = op.size ?? 32;
  const padding = size * 0.5;
  const rowHeight = size * 1.65;
  const widths = Array<number>(op.rows[0]!.length).fill(size * 2);
  const cells = op.rows.map((row, rowIndex) =>
    row.map((value, column) => {
      const baseline = op.y + rowHeight * rowIndex + size * 1.15;
      const cell = drawing.write(value, 0, baseline, size, 'middle');
      if (rowIndex === 0) cell.setAttribute('font-weight', 'bold');
      widths[column] = Math.max(widths[column]!, cell.getBBox().width + padding * 2);
      return cell;
    }),
  );

  let x = op.x;
  const bottom = op.y + rowHeight * cells.length;
  const lineWidth = Math.max(1, size / 16);
  drawing.stroke(`M ${x} ${op.y} V ${bottom}`, lineWidth);
  // Table data is in reading order. Retain its semantic cell indices while
  // painting the first column of an Arabic header on the right.
  const columns = widths.map((_, index) => index);
  if (/^[^\p{Letter}]*\p{Script=Arabic}/u.test(op.rows[0]!.join(' '))) columns.reverse();
  columns.forEach((column) => {
    const width = widths[column]!;
    for (const row of cells) row[column]!.setAttribute('x', String(x + width / 2));
    x += width;
    drawing.stroke(`M ${x} ${op.y} V ${bottom}`, lineWidth);
  });
  for (let index = 0; index <= cells.length; index++) {
    const y = op.y + rowHeight * index;
    drawing.stroke(`M ${op.x} ${y} H ${x}`, lineWidth);
  }
}
