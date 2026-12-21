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
  /** Timed, typed stops for optional thinking in an explanation. */
  readonly timedThinkingStops?: boolean;
  /** Keep each step visible with the information it uses. */
  readonly stepContext?: boolean;
  /** One board section governs placement, progressive writing and figure selection. */
  readonly unifiedBoardRules?: boolean;
  /** Use the approved short Najdi persona and the textbook-only user message. */
  readonly minimalPersona?: boolean;
  /** Let the shared teacher persona guide humor without a prescribed moment. */
  readonly naturalHumor?: boolean;
  /**
   * Written Phase 1 elements (Arabic titles, text, equations, solution steps, their
   * labels and results) carry a relative place and a visual role instead of
   * coordinates. The server's layout engine owns their position, size and alignment.
   */
  readonly relationalLayout?: boolean;
  /** Tables and images use relative placement, with progressive cell writes. */
  readonly blockLayout?: boolean;
  /** Construct measured figures from supplied mathematical and scientific data. */
  readonly semanticFigures?: boolean;
  /** Source-verified semantic teacher-pen marks and exact targeting. */
  readonly semanticMarks?: boolean;
  /** Guided equation reveals, inline math and precise teaching labels. */
  readonly guidedBoard?: boolean;
  /**
   * The profile's own approved mathematics board text, a file beside the baseline method.
   * Absent selects the baseline method. Null omits the subject skill from the
   * episode Writer, including the full skill fallback.
   */
  readonly boardMethod?: string | null;
}

const mathBoard4 = {
  teaching: true,
  drawing: true,
  thinkingStops: true,
  timedThinkingStops: true,
  naturalHumor: true,
  boardMethod: 'mathematics-v6-math-board-4.md',
} as const;

const mathBoard5 = { ...mathBoard4, stepContext: true } as const;
const mathBoard6 = { ...mathBoard5, unifiedBoardRules: true } as const;
const mathBoard7 = { ...mathBoard6, boardMethod: null } as const;
const mathBoard9 = {
  ...mathBoard7,
  minimalPersona: true,
  relationalLayout: true,
  blockLayout: true,
} as const;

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
  'math-board-4': mathBoard4,
  'math-board-5': mathBoard5,
  'math-board-6': mathBoard6,
  'math-board-7': mathBoard7,
  'math-board-7-persona': { ...mathBoard7, minimalPersona: true },
  // Phase 1 of the relational board: the teacher places written elements relative to
  // one another; the engine measures, positions and aligns them.
  'math-board-8': { ...mathBoard7, minimalPersona: true, relationalLayout: true },
  'math-board-9': mathBoard9,
  'math-board-10': { ...mathBoard9, semanticFigures: true },
  'math-board-11': { ...mathBoard9, semanticFigures: true, semanticMarks: true },
  'math-board-12': { ...mathBoard9, semanticFigures: true, semanticMarks: true, guidedBoard: true },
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
