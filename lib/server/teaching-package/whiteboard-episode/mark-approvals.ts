import type { WhiteboardMarkTarget, WhiteboardRegion } from '@openmaic/dsl';

type Point = { x: number; y: number };

/** A region independently verified against the original approved source asset. */
export interface ApprovedImageRegion {
  assetRef: string;
  region: string;
  area: WhiteboardRegion;
  path?: readonly Point[];
}

/** A source-verified equation step and the exact terms permitted to be cancelled. */
export interface ApprovedCancellationStep {
  id: string;
  sourceUnitId: string;
  equationLatex: string;
  terms: readonly { math: string; occurrence: number }[];
}

/** Trusted server evidence only; it must never be read from a Writer response. */
export interface MarkApprovalContext {
  imageRegions?: readonly ApprovedImageRegion[];
  solutionSteps?: readonly ApprovedCancellationStep[];
}

const unit = (v: number) => Number.isFinite(v) && v >= 0 && v <= 1;
function validArea(a: WhiteboardRegion) {
  return unit(a.x) && unit(a.y) && a.w > 0 && a.h > 0 && unit(a.x + a.w) && unit(a.y + a.h);
}
function contains(a: WhiteboardRegion, p: Point) {
  return p.x >= a.x && p.x <= a.x + a.w && p.y >= a.y && p.y <= a.y + a.h;
}
function containsArea(a: WhiteboardRegion, b: WhiteboardRegion) {
  return contains(a, b) && contains(a, { x: b.x + b.w, y: b.y + b.h });
}

/** Resolve only a unique exact approved region, fully contained by the displayed crop. */
export function resolveApprovedImageRegion(
  approvals: MarkApprovalContext | undefined,
  assetRef: string,
  region: string,
  crop: WhiteboardRegion = { x: 0, y: 0, w: 1, h: 1 },
): Pick<WhiteboardMarkTarget, 'area' | 'path'> {
  const matches =
    approvals?.imageRegions?.filter((a) => a.assetRef === assetRef && a.region === region) ?? [];
  if (matches.length !== 1 || !validArea(crop))
    throw new Error('Image mark has no unique approved source region');
  const approved = matches[0]!;
  if (!validArea(approved.area) || !containsArea(crop, approved.area))
    throw new Error('Approved image mark region is invalid or cropped out');
  if (
    approved.path &&
    (approved.path.length < 2 ||
      approved.path.length > 512 ||
      approved.path.some(
        (p) => !unit(p.x) || !unit(p.y) || !contains(approved.area, p) || !contains(crop, p),
      ))
  )
    throw new Error('Approved image trace path is invalid or cropped out');
  const display = (p: Point): Point => ({
    x: (p.x - crop.x) / crop.w,
    y: (p.y - crop.y) / crop.h,
  });
  const area = {
    ...display(approved.area),
    w: approved.area.w / crop.w,
    h: approved.area.h / crop.h,
  };
  return { area, ...(approved.path && { path: approved.path.map(display) }) };
}

function occurrences(haystack: string, needle: string) {
  if (!needle) return 0;
  // A literal numeral must be a complete mathematical token, not a digit
  // inside another number. TeX commands and single variables are likewise exact.
  if (/^(?:\p{N}+(?:\.\p{N}+)?|\p{L}|\\[a-zA-Z]+)$/u.test(needle)) {
    const tokens = haystack.match(/\\[a-zA-Z]+|\p{N}+(?:\.\p{N}+)?|\p{L}/gu) ?? [];
    return tokens.filter((token) => token === needle).length;
  }
  let count = 0;
  let at = 0;
  while ((at = haystack.indexOf(needle, at)) >= 0) {
    count++;
    at += needle.length;
  }
  return count;
}

/** A cancellation must match the live approved equation and a specific approved term. */
export function assertApprovedCancellation(
  approvals: MarkApprovalContext | undefined,
  sourceStep: string | undefined,
  target: WhiteboardMarkTarget,
  liveLatex: string,
): void {
  const matches = approvals?.solutionSteps?.filter((s) => s.id === sourceStep) ?? [];
  const step = matches[0];
  if (
    !step ||
    matches.length !== 1 ||
    !step.sourceUnitId ||
    step.equationLatex !== liveLatex ||
    !target.math ||
    target.text !== undefined ||
    target.region !== undefined ||
    target.row !== undefined ||
    target.column !== undefined
  )
    throw new Error('Cancel mark needs a source-approved live equation and exact term');
  const { terms } = step;
  const unique = new Set(terms.map((t) => JSON.stringify([t.math, t.occurrence])));
  if (
    terms.length < 2 ||
    unique.size !== terms.length ||
    terms.some(
      (t) =>
        !t.math.trim() ||
        !Number.isSafeInteger(t.occurrence) ||
        t.occurrence < 1 ||
        occurrences(liveLatex, t.math) < t.occurrence,
    )
  )
    throw new Error('Approved cancellation step needs verified matching terms');
  const count = occurrences(liveLatex, target.math);
  if (
    (target.occurrence === undefined && count !== 1) ||
    !terms.some((t) => t.math === target.math && t.occurrence === (target.occurrence ?? 1))
  )
    throw new Error('Cancel mark term is ambiguous or not approved');
}

/** Scope independently verified evidence to the assets and source units of this episode. */
export function scopeMarkApprovals(
  approvals: MarkApprovalContext | undefined,
  assetRefs: ReadonlySet<string>,
  sourceUnitIds: ReadonlySet<string>,
): MarkApprovalContext | undefined {
  if (!approvals) return undefined;
  return {
    imageRegions: approvals.imageRegions?.filter((r) => assetRefs.has(r.assetRef)),
    solutionSteps: approvals.solutionSteps?.filter((s) => sourceUnitIds.has(s.sourceUnitId)),
  };
}

/** The Writer receives only names/selectors, never source image geometry or paths. */
export function approvedMarkInstructions(
  approvals: MarkApprovalContext | undefined,
): string | undefined {
  if (!approvals) return undefined;
  const regions =
    approvals.imageRegions?.map(({ assetRef, region }) => ({ assetRef, region })) ?? [];
  const steps =
    approvals.solutionSteps?.map(({ id, sourceUnitId, equationLatex, terms }) => ({
      id,
      sourceUnitId,
      equationLatex,
      terms,
    })) ?? [];
  if (!regions.length && !steps.length) return undefined;
  return (
    'Source-verified mark selectors for this episode: ' +
    JSON.stringify({ regions, cancellationSteps: steps })
  );
}
