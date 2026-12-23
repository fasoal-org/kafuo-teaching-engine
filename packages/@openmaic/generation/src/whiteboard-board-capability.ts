import type { WhiteboardInstructionFeatures } from './whiteboard-instruction-profile.js';

/**
 * Versioned board capability of a whiteboard attempt, for every subject.
 *
 * It is separate from the mathematics instruction profile: it says what the BOARD can do
 * (placement, tables, figures, teacher pen, progressive equations, exact sources), never
 * how a subject is taught. An attempt keeps the label it was admitted with. No label, or
 * an unknown one, leaves the attempt exactly as it was before this table existed.
 *
 * The table is append-only: a released capability never changes.
 */
const capabilities: Readonly<Record<string, true>> = {
  // Exact sources of new work (`from`), brace and distribution, with the approved wording.
  'board-links-1': true,
};

export function isWhiteboardBoardCapability(label: string | null | undefined): label is string {
  return typeof label === 'string' && Object.hasOwn(capabilities, label);
}

export function whiteboardBoardCapabilities(): string[] {
  return Object.keys(capabilities);
}

/** The approved board wording and mechanics alone: no persona, teaching or subject text. */
const boardOnly: WhiteboardInstructionFeatures = {
  teaching: false,
  drawing: false,
  thinkingStops: false,
  relationalLayout: true,
  blockLayout: true,
  semanticFigures: true,
  semanticMarks: true,
  guidedBoard: true,
  boardLinks: true,
  boardOnly: true,
  compactPlacementRules: true,
  compactCaptionRule: true,
  compactBelowRule: true,
  compactInsideRule: true,
  compactTargetRule: true,
  compactRoleRule: true,
  compactSubstitutionExample: true,
  shapeBeforeCoordinateLabels: true,
  clarifyPointLabelAnchor: true,
  preferFigureLabelSizes: true,
  compactFigureLabelSpacing: true,
  compactOperationNotes: true,
  compactNativeContract: true,
};

/**
 * What one writer call may use: its mathematics profile, the board capability, or both.
 *
 * - No capability: the profile alone, unchanged.
 * - A mathematics profile whose board text is the one the approved wording fits: that same
 *   profile with exact sources added. An older profile stays as it is.
 * - Another subject: the board alone. Mathematics without a profile stays on its baseline.
 */
export function whiteboardBoardFeatures(
  profile: WhiteboardInstructionFeatures | undefined,
  capability: string | null | undefined,
  subjectCode: string | null | undefined,
): WhiteboardInstructionFeatures | undefined {
  if (!isWhiteboardBoardCapability(capability)) return profile;
  if (profile)
    return profile.guidedBoard &&
      profile.compactNativeContract &&
      profile.compactSubstitutionExample
      ? { ...profile, boardLinks: true }
      : profile;
  const subject = subjectCode?.trim().toUpperCase();
  return subject && subject !== 'MATH' ? boardOnly : undefined;
}
