import type { WhiteboardBridgeOp, WhiteboardJsonValue } from '../../host-protocol';

type Parameters = Record<string, WhiteboardJsonValue>;
type ParameterKey<P> = Extract<keyof P, string>;
type RawParameters = Readonly<Record<string, unknown>>;

export type ScientificWidgetDrawing = Extract<
  WhiteboardBridgeOp,
  { op: 'write' | 'line' | 'rect' | 'ellipse' | 'path' }
>;

interface BoardPoint {
  x: number;
  y: number;
}

type HitArea =
  | { type: 'line'; x1: number; y1: number; x2: number; y2: number; w?: number }
  | { type: 'circle'; cx: number; cy: number; r?: number };

interface LocalFeedback<P> {
  ok?: boolean;
  say?: string;
  patch?: Partial<P>;
  result?: WhiteboardJsonValue;
}

export type ScientificWidgetHandle<P extends Parameters> = {
  [K in ParameterKey<P>]: {
    param: K;
    hit: HitArea;
    value(point: BoardPoint, params: Readonly<P>): P[K];
    /** Local widget feedback for the pinned runtime's event trace. */
    onDrop?(params: Readonly<P>, change: { from: P[K]; to: P[K] }): LocalFeedback<P> | null;
  };
}[ParameterKey<P>];

interface WidgetMotion<P extends Parameters> {
  readonly animate?: readonly ParameterKey<P>[];
  lerp?<K extends ParameterKey<P>>(
    key: K,
    from: P[K],
    to: P[K],
    progress: number,
  ): P[K] | undefined;
}

export interface ScientificWidgetDefinition<
  P extends Parameters,
  V extends Parameters,
> extends WidgetMotion<P> {
  readonly defaults: Readonly<P>;
  normalize(params: RawParameters, changed?: RawParameters): P;
  /** Evaluate the definition's approved source facts as a pure function of its parameters. */
  calculate(params: Readonly<P>): V;
  draw(params: Readonly<P>, values: Readonly<V>): readonly ScientificWidgetDrawing[];
  handles?(params: Readonly<P>, values: Readonly<V>): readonly ScientificWidgetHandle<P>[];
  publicParams?(params: Readonly<P>): Parameters;
}

export interface ScientificWidgetRegistryEntry<
  P extends Parameters,
  V extends Parameters,
> extends WidgetMotion<P> {
  readonly defaults: Readonly<P>;
  normalize(params: RawParameters, changed?: RawParameters): P;
  expand(params: RawParameters): {
    ops: readonly ScientificWidgetDrawing[];
    handles?: readonly ScientificWidgetHandle<P>[];
  };
  summary(params: RawParameters): V;
  publicParams(params: RawParameters): Parameters;
}

/** Prepare a descriptor for the upstream registerWidget(kind, descriptor) call.
 * The caller owns registration and provides a definition backed by approved facts. */
export function defineScientificWidget<P extends Parameters, V extends Parameters>(
  definition: ScientificWidgetDefinition<P, V>,
): ScientificWidgetRegistryEntry<P, V> {
  const defaults = Object.freeze({ ...definition.defaults });
  const normalize = (params: RawParameters, changed?: RawParameters) =>
    definition.normalize({ ...defaults, ...params }, changed);

  const evaluate = (raw: RawParameters) => {
    const params = normalize(raw);
    return { params, values: definition.calculate(params) };
  };

  return {
    defaults,
    normalize,
    expand(raw) {
      const { params, values } = evaluate(raw);
      const handles = definition.handles?.(params, values);
      return { ops: definition.draw(params, values), ...(handles ? { handles } : {}) };
    },
    summary: (raw) => evaluate(raw).values,
    publicParams(raw) {
      const params = normalize(raw);
      return definition.publicParams?.(params) ?? params;
    },
    ...(definition.animate ? { animate: definition.animate } : {}),
    ...(definition.lerp ? { lerp: definition.lerp } : {}),
  };
}
