/**
 * g5.v12 (fact-coverage plan, 28 Nov 2026): a book unit's paragraph groups.
 *
 * The planner is asked for one teaching slide per paragraph group, and the fact check names
 * the group a printed fact lies in. A group is one printed block of the unit's text; a block
 * the book cut mid-sentence (a heading «الشكل 4-1 يستعمل العلماء أنواعًا») joins the block
 * that finishes it. A picture's machine-written description (a long line of English and
 * nothing else) is not the book's text: it prints nothing the lesson teaches, so it is no
 * group.
 *
 * Pure: no I/O, no model call.
 */

const GROUP_END = /[.؟!…؛;?»”')\]]$/u;

/** A picture's machine-written description: a long line of English and nothing else. */
export function isAltTextLine(line: string): boolean {
  if (/[\u0600-\u06FF]/u.test(line)) return false;
  const words = line.split(/\s+/).filter(Boolean);
  const english = words.filter((word) => /[a-z]/i.test(word));
  return words.length >= 10 && english.length / words.length >= 0.85;
}

/** A unit's paragraph groups, in book order, each its blocks joined by one line break. */
export function paragraphGroupsOf(text: string): string[] {
  const groups: string[] = [];
  let current: string[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '' || isAltTextLine(trimmed)) continue;
    current.push(trimmed);
    if (GROUP_END.test(trimmed)) {
      groups.push(current.join('\n'));
      current = [];
    }
  }
  if (current.length > 0) groups.push(current.join('\n'));
  return groups;
}

/** How many paragraph groups a unit's text has: what the planner is told for it. */
export function paragraphCountOf(text: string): number {
  return paragraphGroupsOf(text).length;
}
