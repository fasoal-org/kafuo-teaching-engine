import {
  liveWhiteboardVersion,
  walkWhiteboardContent,
  whiteboardTargetIds,
  type WhiteboardBoardLink,
  type WhiteboardBoardLinks,
  type WhiteboardOp,
} from '@openmaic/dsl';

/**
 * The links of an episode that name only the work in `steps`, for a partial delivery. A
 * result, a source or a range that is not delivered takes its whole link with it.
 *
 * `steps` is the delivered form: the same operations, some of them left out. Ink of an
 * earlier episode counts only when the caller says that it was disclosed.
 */
export function visibleBoardLinks(
  program: { readonly boardLinks?: WhiteboardBoardLinks },
  delivered: readonly { readonly ops: readonly unknown[] }[],
  predecessors?: ReadonlySet<string>,
): WhiteboardBoardLinks | undefined {
  if (!program.boardLinks) return undefined;
  const steps = delivered as readonly { readonly ops: readonly WhiteboardOp[] }[];
  const byContent = new Map(
    program.boardLinks.links.map((link) => [link.version + ':' + link.id, link] as const),
  );
  const links: WhiteboardBoardLink[] = [];
  walkWhiteboardContent(steps, ({ id, version, op }, live) => {
    const link = byContent.get(version + ':' + id);
    if (!link) return;
    const latex = 'latex' in op ? op.latex : undefined;
    if (link.span && latex?.length !== link.span.end) return;
    const visible = link.sources.every(({ target, versions }) =>
      whiteboardTargetIds(target).every(
        (member, i) =>
          liveWhiteboardVersion(live, member) === versions[i] &&
          (versions[i] !== 0 || predecessors === undefined || predecessors.has(member)),
      ),
    );
    if (visible) links.push(link);
  });
  return { v: 1, links };
}
