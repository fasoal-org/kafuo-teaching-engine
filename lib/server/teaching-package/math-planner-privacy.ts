/**
 * The private assessment references of a mathematics Planner V3 lesson, on the server's side.
 *
 * A reference is for the Planner, the server and the person who corrects the plan. No other
 * model request, stored answer, log or learner text may hold one. What counts as one is read
 * by a single rule in the package (`math-planner-prompt.ts`), which the answer reader uses
 * too, so refusing and cleaning always agree. A reference of the lesson is found with any
 * separator, formatting or none, attached, in another case, in Arabic digits, or by its ten
 * digits alone. An unknown or stale one is found by the general form.
 */
import { holdsMathPlannerReference, redactMathPlannerReferences } from '@openmaic/generation';

/** What an attempt retains or a run holds: the items offered, and the items bound. */
export interface ReferenceHolder {
  offered?: readonly { ref: string }[];
  bindings?: readonly { items: readonly { ref: string }[] }[];
}

/** Every reference the lesson's Planner was given, each once. */
export function issuedReferencesOf(record: ReferenceHolder | null | undefined): string[] {
  return [
    ...new Set([
      ...(record?.offered ?? []).map(({ ref }) => ref),
      ...(record?.bindings ?? []).flatMap(({ items }) => items.map(({ ref }) => ref)),
    ]),
  ];
}

/** Whether any name or string of a value, at any depth, holds a reference. */
export const holdsReference = (value: unknown, issued: readonly string[]): boolean =>
  holdsMathPlannerReference(value, issued);

/** The text without any reference: the word `ref` stands where one was. */
export const withoutReferences = (text: string, issued: readonly string[]): string =>
  redactMathPlannerReferences(text, issued);

/** A model call that is never given a reference, in either message. The rest is as it was. */
export function withoutReferencesIn<Rest extends unknown[], Answer>(
  aiCall: (system: string, user: string, ...rest: Rest) => Answer,
  issued: readonly string[],
): (system: string, user: string, ...rest: Rest) => Answer {
  return (system, user, ...rest) =>
    aiCall(withoutReferences(system, issued), withoutReferences(user, issued), ...rest);
}

/**
 * Fields of a stored Scene that only name or bind something for the server. A plan whose id
 * holds a reference is refused when it is answered, so an id is no hiding place.
 */
const PRIVATE_FIELD =
  /^(?:ids?|\w+Ids?|refs?|reference|learningObjectives|teachingStage|teachingSkills|alignmentBaseline|visualValidation)$/;

/**
 * Where a live Scene shows a reference of the lesson: field paths, each once and in the Scene's
 * order, never the reference itself. Everything else a Scene stores is read, the marks for the
 * reviewer included: a field nobody thought of is then not a way out.
 */
export function shownReferences(scene: unknown, issued: readonly string[]): string[] {
  // Most scenes have no match in an individual field. A table still needs its
  // visible rows read across cell boundaries (board strings or canvas cells).
  const individual = holdsReference(scene, issued);
  const found = new Set<string>();
  const walk = (value: unknown, path: string): void => {
    if (typeof value === 'string') {
      if (individual && holdsReference(value, issued)) found.add(path);
    } else if (Array.isArray(value)) {
      if (/(?:^|\.)(?:rows|data)\[\d+\]$/u.test(path) && value.length > 1) {
        const cells = value.map((cell) =>
          typeof cell === 'string' ? cell : (cell as { text?: unknown } | null)?.text,
        );
        if (
          cells.every((cell) => typeof cell === 'string') &&
          holdsReference(cells.join(' '), issued) &&
          !cells.some((cell) => holdsReference(cell, issued))
        )
          found.add(path);
      }
      value.forEach((entry, index) => walk(entry, `${path}[${index}]`));
    } else if (typeof value === 'object' && value !== null) {
      for (const [name, entry] of Object.entries(value)) {
        if (PRIVATE_FIELD.test(name)) continue;
        // A name can hold one as well, and then the path must not repeat it.
        const isShown = individual && holdsReference(name, issued);
        const at = `${path ? `${path}.` : ''}${isShown ? '(name)' : name}`;
        if (isShown) found.add(at);
        walk(entry, at);
      }
    }
  };
  walk(scene, '');
  return [...found];
}
