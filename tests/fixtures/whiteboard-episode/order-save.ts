import type { WhiteboardOp } from '@openmaic/dsl';
import type { AppScene } from '@/lib/types/stage';
import { cueRetimeScene } from './cue-retime';

type NativeScene = Extract<AppScene, { type: 'whiteboard-episode' }>;
export type OrderCase =
  | 'independent'
  | 'mixed shapes'
  | 'below title'
  | 'title overlap'
  | 'held'
  | 'cross-sentence'
  | 'references'
  | 'protected overlap'
  | 'mixed';

export function orderSaveScene(
  base: NativeScene,
  thirdId = 'target',
  variant: OrderCase = 'independent',
  figure?: WhiteboardOp,
): NativeScene {
  const source = cueRetimeScene(base);
  const [first, second, held] = source.content.program.steps[0]!.sentences;
  const a: WhiteboardOp = {
    op: 'rect',
    id: 'order-left',
    x: variant === 'protected overlap' ? 920 : 100,
    y: 120,
    w: 50,
    h: 40,
  };
  const b: WhiteboardOp =
    variant === 'mixed shapes'
      ? { op: 'ellipse', id: 'order-right', cx: 325, cy: 140, rx: 26, ry: 18, fill: 'blue' }
      : { op: 'rect', id: 'order-right', x: 300, y: 120, w: 50, h: 40 };
  const third: WhiteboardOp = { op: 'rect', id: thirdId, x: 700, y: 200, w: 80, h: 50 };
  const initial: WhiteboardOp[] = figure ? [figure] : [];
  if (variant === 'below title' || variant === 'title overlap') {
    initial.push({
      op: 'write',
      id: 'board-heading',
      x: 100,
      y: variant === 'below title' ? 30 : 112,
      size: 20,
      text: 'عنوان الدرس',
    });
  }
  if (variant !== 'held') initial.push(a, b);
  if (variant !== 'cross-sentence') initial.push(third);
  if (variant === 'references') initial.push({ op: 'refer', ids: ['order-left'] });
  const afterHold =
    variant === 'held'
      ? [a, b]
      : variant === 'cross-sentence'
        ? [third]
        : source.content.program.steps[0]!.ops.slice(-1);

  return {
    ...source,
    content: {
      ...source.content,
      program: {
        ...source.content.program,
        steps: [
          {
            id: 'first-step',
            title: 'Inspect the boxes',
            say: variant === 'cross-sentence' ? first!.text + ' ' + second!.text : first!.text,
            sentences: variant === 'cross-sentence' ? [first!, second!] : [first!],
            ops: initial,
          },
          ...(variant === 'cross-sentence'
            ? []
            : [
                {
                  id: 'second-step',
                  title: 'Compare',
                  say: second!.text,
                  sentences: [second!],
                  ops: [],
                },
              ]),
          {
            id: 'held-step',
            title: 'After the hold',
            say: held!.text,
            sentences: [held!],
            ops: afterHold,
          },
        ],
      },
    },
  };
}

export function swapFixtureOrder(scene: NativeScene): NativeScene {
  const candidate = structuredClone(scene);
  const step = candidate.content.program.steps.find(({ ops }) =>
    ops.some((op) => op.op === 'rect' && op.id === 'order-left'),
  )!;
  const at = step.ops.findIndex((op) => op.op === 'rect' && op.id === 'order-left');
  [step.ops[at], step.ops[at + 1]] = [step.ops[at + 1]!, step.ops[at]!];
  return candidate;
}
