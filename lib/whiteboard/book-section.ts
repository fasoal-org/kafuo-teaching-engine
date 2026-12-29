/** A part of the printed lesson, by its place in the book. The title is there when it is known. */
export interface BookSection {
  readonly order: number;
  readonly title?: string;
}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The section that a stored or delivered scene names itself. It is never read from the scenes
 * around it: a learner's list can hold parts whose section has not been released.
 */
export function bookSectionOf(scene: unknown): BookSection | undefined {
  if (!record(scene)) return undefined;
  const stage = scene.teachingStage;
  const own = scene.bookSection ?? (record(stage) ? stage.bookSection : undefined);
  if (!record(own) || !Number.isInteger(own.order) || (own.order as number) < 1) return undefined;
  const title = typeof own.title === 'string' ? own.title.trim() : '';
  return { order: own.order as number, ...(title && { title }) };
}

export interface OutlineGroup<T> {
  readonly section?: BookSection;
  readonly items: readonly { readonly scene: T; readonly index: number }[];
}

/** Neighbours of one section stand together. A part without a section stays on its own. */
export function outlineGroups<T>(scenes: readonly T[]): OutlineGroup<T>[] {
  const groups: { section?: BookSection; items: { scene: T; index: number }[] }[] = [];
  for (const [index, scene] of scenes.entries()) {
    const section = bookSectionOf(scene);
    const last = groups.at(-1);
    if (last && last.section?.order === section?.order) {
      last.items.push({ scene, index });
      // The printed title comes with the first part that may show it.
      if (section?.title && !last.section?.title) last.section = section;
    } else groups.push({ ...(section && { section }), items: [{ scene, index }] });
  }
  return groups;
}
