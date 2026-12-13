import type { WhiteboardBridgeOp } from '../host-protocol';
import type { WhiteboardExtensionDrawing } from './types';

declare const katex: {
  renderToString(
    source: string,
    options: {
      output: 'mathml';
      throwOnError: boolean;
      trust: boolean;
      maxExpand: number;
      maxSize: number;
    },
  ): string;
};

export function drawWhiteboardEquation(
  op: Extract<WhiteboardBridgeOp, { op: 'equation' }>,
  drawing: WhiteboardExtensionDrawing,
): void {
  const svg = drawing.group.ownerSVGElement;
  const scale = svg?.getScreenCTM();
  if (!scale || !scale.a || !scale.d) throw new Error('Equation requires a measurable board');
  const doc = drawing.group.ownerDocument;
  const equation = doc.createElementNS('http://www.w3.org/2000/svg', 'foreignObject');
  equation.setAttribute('width', '1');
  equation.setAttribute('height', '1');
  equation.setAttribute('overflow', 'visible');
  const contents = doc.createElementNS('http://www.w3.org/1999/xhtml', 'div');
  contents.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
  contents.setAttribute('dir', 'ltr');
  contents.style.display = 'inline-block';
  contents.style.width = 'max-content';
  contents.style.fontSize = `${op.size ?? 40}px`;
  contents.style.color = drawing.color;
  contents.innerHTML = katex.renderToString(op.latex, {
    output: 'mathml',
    throwOnError: true,
    trust: false,
    maxExpand: 1000,
    maxSize: 50,
  });
  equation.append(contents);
  drawing.group.append(equation);
  const bounds = contents.getBoundingClientRect();
  const width = bounds.width / Math.abs(scale.a);
  const height = bounds.height / Math.abs(scale.d);
  if (!(width > 0 && height > 0)) throw new Error('Equation produced no measurable ink');
  const x = op.x - (op.anchor === 'end' ? width : op.anchor === 'middle' ? width / 2 : 0);
  equation.setAttribute('x', String(x));
  equation.setAttribute('y', String(op.y));
  equation.setAttribute('width', String(width));
  equation.setAttribute('height', String(height));
  drawing.reveal(equation, Math.max(280, op.latex.length * 62));
}
