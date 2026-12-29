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
   * New written content names the exact earlier parts it comes from, and the teacher pen
   * adds a brace and a distribution. Never set by a profile in this table: only the
   * attempt's board capability adds it (`whiteboard-board-capability.ts`).
   */
  readonly boardLinks?: boolean;
  /** The board capability of a subject without a profile: board text only, no teaching text. */
  readonly boardOnly?: boolean;
  /** Omit the two separate spoken-language and spoken-script Writer sections. */
  readonly omitSpokenSections?: boolean;
  /** Separate verbatim book readings from the teacher's Najdi explanations. */
  readonly separateBookReadings?: boolean;
  readonly najdiExplanations?: boolean;
  /** Omit the separate Writer section prescribing topic signposting. */
  readonly omitTopicSignposting?: boolean;
  /** Use the deduplicated teaching and narration Writer section. */
  readonly compactTeachingNarration?: boolean;
  /** Use shorter next and beside placement explanations. */
  readonly compactPlacementRules?: boolean;
  /** Use a concise description of explanatory captions. */
  readonly compactCaptionRule?: boolean;
  /** Use a concise description of below placement. */
  readonly compactBelowRule?: boolean;
  /** Use a concise description of inside placement. */
  readonly compactInsideRule?: boolean;
  /** Use the concise target-reference placement rules. */
  readonly compactTargetRule?: boolean;
  /** Use the concise written-element role descriptions. */
  readonly compactRoleRule?: boolean;
  /** Show the concise substitution example with its explicit wire colour. */
  readonly compactSubstitutionExample?: boolean;
  /** Draw the relevant shape before its coordinate labels. */
  readonly shapeBeforeCoordinateLabels?: boolean;
  /** Clarify that point labels always take the middle anchor. */
  readonly clarifyPointLabelAnchor?: boolean;
  /** Express figure-label sizes as a preference. */
  readonly preferFigureLabelSizes?: boolean;
  /** Keep a clear gap between figure strokes and labels. */
  readonly compactFigureLabelSpacing?: boolean;
  /** Use the concise approved write, erase and column guidance. */
  readonly compactOperationNotes?: boolean;
  /** Use the reviewed concise Native Kafuo contract after strict schema compaction. */
  readonly compactNativeContract?: boolean;
  /** Select the reviewed math objective Flow guidance by cited scene content. */
  readonly compactSceneMathFlow?: boolean;
  /** Use the episode-specific learner and assessment contract guidance. */
  readonly compactEpisodeContract?: boolean;
  /** Use the approved concise mission, learner checks and final review. */
  readonly compactRemainingSections?: boolean;
  /** Short, ungraded learner turns within fully sourced worked examples. */
  readonly workedExampleTurns?: boolean;
  /** Approved Arabic wording and proofreading for Planner V3 and the Najdi maths Writer. */
  readonly arabicProofreading?: boolean;
  /** B+ Mark delivery in every Najdi maths episode, independent of learner turns. */
  readonly conversationalTeaching?: boolean;
  /** Require timed B+ Mark turns in sourced examples and task-free explanations. */
  readonly mandatoryThinkingTurns?: boolean;
  /** Classify this episode's teaching, topical rules and actual learner turns together. */
  readonly scopedMathTeaching?: boolean;
  /** Budget the entire lesson and vary narration by prior use of the method. */
  readonly pacedMathExamples?: boolean;
  /** Keep the spoken calculation in full while reducing repeated Writer narration. */
  readonly explainEveryCalculation?: boolean;
  /** The Planner owns method reuse, time and the main thinking decisions. */
  readonly plannedMathTeaching?: boolean;
  /** Connect each decision to evidence and give concrete help after a guided hold. */
  readonly guidedMathClarity?: boolean;
  /**
   * Board words follow the teacher's own: no book stickers about a foldable, a request the learner
   * can read at every stop, and an entry box that asks for one value without naming the method.
   */
  readonly lessonClarity?: boolean;
  /** The linked board revision a new lesson is measured on and played by. Absent is the first. */
  readonly boardRevision?: 2;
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

const mathBoard12 = { ...mathBoard9, semanticFigures: true, semanticMarks: true, guidedBoard: true } as const;

const mathBoard13 = { ...mathBoard12, omitSpokenSections: true } as const;

const mathBoard14 = { ...mathBoard13, omitTopicSignposting: true } as const;

const mathBoard15 = { ...mathBoard14, compactTeachingNarration: true } as const;

const mathBoard16 = { ...mathBoard15, compactPlacementRules: true } as const;

const mathBoard17 = { ...mathBoard16, compactCaptionRule: true } as const;

const mathBoard18 = { ...mathBoard17, compactBelowRule: true } as const;

const mathBoard19 = { ...mathBoard18, compactInsideRule: true } as const;

const mathBoard20 = { ...mathBoard19, compactTargetRule: true } as const;

const mathBoard21 = { ...mathBoard20, compactRoleRule: true } as const;

const mathBoard22 = { ...mathBoard21, compactSubstitutionExample: true } as const;

const mathBoard23 = { ...mathBoard22, shapeBeforeCoordinateLabels: true } as const;

const mathBoard24 = { ...mathBoard23, clarifyPointLabelAnchor: true } as const;

const mathBoard25 = { ...mathBoard24, preferFigureLabelSizes: true } as const;

const mathBoard26 = { ...mathBoard25, compactFigureLabelSpacing: true } as const;

const mathBoard27 = { ...mathBoard26, compactOperationNotes: true } as const;

const mathBoard28 = { ...mathBoard27, compactNativeContract: true } as const;

const mathBoard29 = { ...mathBoard28, compactSceneMathFlow: true } as const;

const mathBoard30 = { ...mathBoard29, compactEpisodeContract: true } as const;
const mathBoard31 = { ...mathBoard30, compactRemainingSections: true } as const;

const mathBoard32 = { ...mathBoard31, workedExampleTurns: true } as const;

const mathBoard33 = { ...mathBoard32, arabicProofreading: true } as const;

const mathBoard34 = { ...mathBoard33, conversationalTeaching: true } as const;

const mathBoard35 = { ...mathBoard34, mandatoryThinkingTurns: true } as const;
const mathBoard36 = { ...mathBoard35, scopedMathTeaching: true } as const;

const mathBoard37 = { ...mathBoard36, pacedMathExamples: true } as const;

const mathBoard39 = { ...mathBoard37, explainEveryCalculation: true, plannedMathTeaching: true } as const;

const mathBoard40 = { ...mathBoard39, guidedMathClarity: true } as const;
const mathBoard41 = { ...mathBoard40, lessonClarity: true, boardRevision: 2 } as const;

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
  'math-board-12': mathBoard12,
  'math-board-13': mathBoard13,
  'math-board-14': mathBoard14,
  'math-board-15': mathBoard15,
  'math-board-16': mathBoard16,
  'math-board-17': mathBoard17,
  'math-board-18': mathBoard18,
  'math-board-19': mathBoard19,
  'math-board-20': mathBoard20,
  'math-board-21': mathBoard21,
  'math-board-22': mathBoard22,
  'math-board-23': mathBoard23,
  'math-board-24': mathBoard24,
  'math-board-25': mathBoard25,
  'math-board-26': mathBoard26,
  'math-board-27': mathBoard27,
  'math-board-28': mathBoard28,
  'math-board-29': mathBoard29,
  'math-board-30': mathBoard30,
  'math-board-31': mathBoard31,
  'math-board-32': mathBoard32,
  'math-board-33': mathBoard33,
  'math-board-34': mathBoard34,
  'math-board-35': mathBoard35,
  'math-board-36': mathBoard36,
  'math-board-37': mathBoard37,
  'math-board-38': { ...mathBoard37, explainEveryCalculation: true },
  'math-board-39': mathBoard39,
  'math-board-40': mathBoard40,
  'math-board-41': mathBoard41,
  'math-board-42': { ...mathBoard41, omitSpokenSections: false, separateBookReadings: true },
  'math-board-43': { ...mathBoard41, omitSpokenSections: false, najdiExplanations: true },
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
