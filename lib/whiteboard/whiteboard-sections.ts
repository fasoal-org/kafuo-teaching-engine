/**
 * The parts of one board lesson a learner can move between. A part starts where the lesson
 * asks a new question: the step an authored hold follows. Titles are the approved step
 * titles. Only the steps given here are named, so a released prefix names no later part.
 */
export interface WhiteboardSection {
  readonly stepId: string;
  readonly title: string;
}

export function whiteboardSections(
  steps: readonly {
    readonly id: string;
    readonly title: string;
    readonly sentences: readonly { readonly id: string }[];
  }[],
  /** The last sentence before each authored hold. */
  heldAfter: ReadonlySet<string>,
): WhiteboardSection[] {
  const sections = steps
    .filter(({ sentences }, index) => index === 0 || sentences.some(({ id }) => heldAfter.has(id)))
    .map(({ id, title }) => ({ stepId: id, title }));
  return sections.length > 1 ? sections : [];
}
