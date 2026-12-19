/**
 * Internal compatibility label for the mathematics whiteboard instructions.
 * It is not a Teaching Model version and not a Skill version. An attempt keeps
 * the label it was admitted with, so a release never changes the instructions
 * of a lesson that is already being written, and its saved replies stay
 * reachable under the exact prompt that produced them.
 *
 * No label means the instructions as they were before any profile existed,
 * byte for byte. An unknown label is read the same way.
 *
 * The table is append-only. A released profile's rendered text never changes:
 * a correction is a new profile.
 */
export interface WhiteboardInstructionFeatures {
  /** Concept preparation, grounded illustrations, relevant side notes and teaching moves. */
  readonly teaching: boolean;
  /** Progressive native drawing and the fixed colour meanings. */
  readonly drawing: boolean;
  /** Optional learner thinking stops inside an explanation. */
  readonly thinkingStops: boolean;
  /**
   * The profile's own approved mathematics board text, a file beside the baseline method.
   * Absent → the baseline method. A revised text is a new file with its own digest.
   */
  readonly boardMethod?: string;
}

const profiles: Readonly<Record<string, WhiteboardInstructionFeatures>> = {
  // Mechanism rehearsal: a labelled attempt that renders the baseline bytes.
  'math-board-0': { teaching: false, drawing: false, thinkingStops: false },
  // Concept preparation before the statement, grounded illustrations, complete answers
  // and relevant side notes (teaching experience plan, Phase 3).
  'math-board-1': {
    teaching: true,
    drawing: false,
    thinkingStops: false,
    boardMethod: 'mathematics-v6-math-board-1.md',
  },
  // Adds progressive native drawing for fully specified figures, fixed colour meanings
  // and the fallback rules for book images (Phase 5).
  'math-board-2': {
    teaching: true,
    drawing: true,
    thinkingStops: false,
    boardMethod: 'mathematics-v6-math-board-2.md',
  },
  // Adds one optional thinking stop inside an explanation, in the existing `think` form
  // of the existing checks contract (Phase 6).
  'math-board-3': {
    teaching: true,
    drawing: true,
    thinkingStops: true,
    boardMethod: 'mathematics-v6-math-board-3.md',
  },
};

/** The features of a known profile. Undefined for no label and for an unknown one. */
export function whiteboardInstructionFeatures(
  profile: string | null | undefined,
): WhiteboardInstructionFeatures | undefined {
  return typeof profile === 'string' && Object.hasOwn(profiles, profile)
    ? profiles[profile]
    : undefined;
}

export function whiteboardInstructionProfiles(): string[] {
  return Object.keys(profiles);
}
