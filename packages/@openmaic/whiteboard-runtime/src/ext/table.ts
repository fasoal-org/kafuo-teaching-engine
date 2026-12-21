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
      // semantic-marks:begin
      cell.dataset.wbCellRow=String(rowIndex);
      cell.dataset.wbCellCol=String(column);
      // semantic-marks:end
      widths[column] = Math.max(widths[column]!, cell.getBBox().width + padding * 2);
      return cell;
    }),
  );

  let x = op.x;
  const bottom = op.y + rowHeight * cells.length;
  const lineWidth = Math.max(1, size / 16);
  drawing.stroke(`M ${x} ${op.y} V ${bottom}`, lineWidth);
  // rtl-layout:begin
  // Reverse only the local paint handles. Keep the original table and indices intact.
  if (/^[^\p{Letter}]*\p{Script=Arabic}/u.test(op.rows[0]!.join(' '))) {
    widths.reverse();
    for (const row of cells) row.reverse();
  }
  // rtl-layout:end
  widths.forEach((width, column) => {
    for (const row of cells) row[column]!.setAttribute('x', String(x + width / 2));
    // semantic-marks:begin
    for (const [rowIndex,row] of cells.entries()){const cell=row[column]!;cell.dataset.wbCellX=String(x);cell.dataset.wbCellY=String(op.y+rowIndex*rowHeight);cell.dataset.wbCellW=String(width);cell.dataset.wbCellH=String(rowHeight);}
    // semantic-marks:end
    x += width;
    drawing.stroke(`M ${x} ${op.y} V ${bottom}`, lineWidth);
  });
  for (let index = 0; index <= cells.length; index++) {
    const y = op.y + rowHeight * index;
    drawing.stroke(`M ${op.x} ${y} H ${x}`, lineWidth);
  }
}
