import {
  walkWhiteboardContent,
  whiteboardMarkSelectors,
  whiteboardSelectorPlaces,
  whiteboardTargetIds,
  whiteboardWrittenText,
  type WhiteboardBoardLink,
  type WhiteboardMarkTarget,
  type WhiteboardProgram,
} from '@openmaic/dsl';

/**
 * Teaching quality of a linked board, for a person to read. It is apart from validation:
 * nothing here rejects, repairs, retries or adds anything, and an empty list is no proof
 * that every relationship and useful gesture is there.
 */
export interface BoardReviewFinding {
  kind: 'missing-link' | 'unshown-merge' | 'repeated-gesture';
  /** `certain` only against a relationship the caller knows. The rest needs judgement. */
  certainty: 'certain' | 'judgement';
  stepId: string;
  /** The spoken sentence the finding belongs to. */
  sentenceId?: string;
  /** The board objects it is about. */
  ids: string[];
}

/** A relationship known from outside the reply, such as an approved solution step. */
export interface ExpectedBoardLink {
  id: string;
  /**
   * The exact part of the content that has these sources, as an author would name it. The
   * first occurrence, unless one is given. Every piece it was written in needs one of the
   * sources, and together they need all of them. Absent: any of its versions.
   */
  part?: string;
  occurrence?: number;
  sources: readonly string[];
}

const selector = ({ id, text, math, occurrence, region, members }: WhiteboardMarkTarget) =>
  JSON.stringify([id, text, math, occurrence, region, members]);

export function reviewBoardTeaching(
  program: WhiteboardProgram,
  expected: readonly ExpectedBoardLink[] = [],
): BoardReviewFinding[] {
  if (!program.boardLinks) return [];
  const findings: BoardReviewFinding[] = [];
  const contents: { id: string; version: number; stepIndex: number; opIndex: number }[] = [];
  walkWhiteboardContent(program.steps, (item) => void contents.push(item));
  const at = (id: string, version: number) => {
    const item = contents.find((entry) => entry.id === id && entry.version === version);
    const step = program.steps[item?.stepIndex ?? 0]!;
    const op = item && step.ops[item.opIndex];
    return {
      stepId: step.id,
      ...(op && 'cue' in op && op.cue && { sentenceId: op.cue.sentenceId }),
    };
  };
  const { links } = program.boardLinks;
  const linkOf = (id: string, version: number) =>
    links.find((link) => link.id === id && link.version === version);
  const from = (link: WhiteboardBoardLink | undefined) =>
    new Set(link?.sources.map(({ target }) => target.id));
  /** The pieces each version of an object stands in, with the origins of each piece. */
  const piecesOf = (wanted: string) => {
    let before = '';
    let pieces: { start: number; end: number; sources: ReadonlySet<string> }[] = [];
    return contents.flatMap(({ id, version, stepIndex, opIndex }) => {
      if (id !== wanted) return [];
      const op = program.steps[stepIndex]!.ops[opIndex]!;
      const written = whiteboardWrittenText(op) ?? '';
      const link = linkOf(id, version);
      // A link with no span supplies the whole new version. Only an unlinked
      // transform needs inference (an extend with no source leaves no link).
      const appended =
        !link &&
        op.op === 'transform' &&
        before !== '' &&
        written.length > before.length &&
        written.startsWith(before);
      const start = link?.span?.start ?? (appended ? before.length : 0);
      const piece = { start, end: written.length, sources: from(link) };
      pieces = start ? [...pieces, piece] : [piece];
      before = written;
      return [{ op, pieces }];
    });
  };
  /** Whether the whole of a part comes from these sources, and from all of them. */
  const comesFrom = ({ id, part, occurrence = 1, sources }: ExpectedBoardLink) =>
    piecesOf(id).some(({ op, pieces }) => {
      const kind = 'latex' in op && op.latex !== undefined ? 'math' : 'text';
      const place = whiteboardSelectorPlaces(op, { id, [kind]: part })?.[occurrence - 1];
      if (!place) return false;
      const own = pieces.filter((piece) => piece.start < place.end && place.start < piece.end);
      return (
        own.every((piece) => sources.some((source) => piece.sources.has(source))) &&
        sources.every((source) => own.some((piece) => piece.sources.has(source)))
      );
    });

  for (const known of expected) {
    const found =
      known.part === undefined
        ? links.some(
            (link) =>
              link.id === known.id && known.sources.every((source) => from(link).has(source)),
          )
        : comesFrom(known);
    if (found) continue;
    const last = contents.findLast(({ id }) => id === known.id);
    findings.push({
      kind: 'missing-link',
      certainty: 'certain',
      ...at(known.id, last?.version ?? 1),
      ids: [known.id, ...known.sources],
    });
  }

  const marks = program.steps.flatMap((step) =>
    step.ops.flatMap((op) => {
      const targets =
        op.op === 'mark'
          ? whiteboardMarkSelectors(op)
          : op.op === 'laser'
            ? [op.part ?? { id: op.target }]
            : op.op === 'refer'
              ? op.ids.map((id) => ({ id }))
              : [];
      return targets.length ? [{ op, stepId: step.id, targets }] : [];
    }),
  );
  // Several sources became one result and nothing on the board pointed at any of them.
  for (const link of links) {
    if (link.sources.length < 2) continue;
    const place = at(link.id, link.version);
    const ids = [link.id, ...link.sources.flatMap(({ target }) => whiteboardTargetIds(target))];
    const pointed = marks.some(
      ({ stepId, targets }) =>
        stepId === place.stepId &&
        targets.some((target) => whiteboardTargetIds(target).some((id) => ids.includes(id))),
    );
    if (!pointed) findings.push({ kind: 'unshown-merge', certainty: 'judgement', ...place, ids });
  }

  // The same gesture on the same part twice in one step.
  const seen = new Set<string>();
  for (const { op, stepId, targets } of marks) {
    if (op.op !== 'mark') continue;
    const key = [stepId, op.style, ...targets.map(selector)].join('|');
    if (seen.has(key))
      findings.push({
        kind: 'repeated-gesture',
        certainty: 'judgement',
        stepId,
        ...(op.cue && { sentenceId: op.cue.sentenceId }),
        ids: [op.id, ...targets.map(({ id }) => id)],
      });
    seen.add(key);
  }
  return findings;
}
