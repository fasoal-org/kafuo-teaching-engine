/**
 * GT-07 (audit PA-02, g5.v16 only): deterministic checks that a re-written narration (the
 * lesson-budget trim, the native visual repair) keeps the plan's teaching intent, and the
 * plan's own intent diagnostics as run plan warnings. No model call; never a refusal of a
 * plan (warnings only); identity-only messages (ids and pages, never narration text).
 *
 * Drop rule: the slide's tagged question or thread (`[open Qn: …]`, `[thread Tn: …]`, and the
 * question a `[resolve Qn]` answers) is named by its label's words. When the narration
 * before the re-write said at least one of those words and the narration after says none,
 * that intent was dropped. A label the earlier narration never voiced cannot be told and
 * is not reported.
 */
import {
  intentDiagnostics,
  liveIntentsFor,
  parseIntentTags,
  type SceneOutline,
} from '@openmaic/generation';

import type { PlanWarning } from '@/lib/server/teaching-package/book-coverage';
import { normalizeGuideText } from '@/lib/server/teaching-package/guide-answer-compare';

/** Words too common to name a question or a thread. */
const COMMON = new Set(
  [
    'the',
    'and',
    'why',
    'how',
    'what',
    'does',
    'with',
    'for',
    'are',
    'لماذا',
    'كيف',
    'ماذا',
    'هل',
    'التي',
    'الذي',
    'هذا',
    'هذه',
    'على',
    'الي',
    'الى',
    'من',
    'في',
    'عن',
    'مع',
  ].map((word) => normalizeGuideText(word)),
);

function wordsOf(text: string): Set<string> {
  return new Set(
    normalizeGuideText(text)
      .split(/\s+/u)
      .filter((word) => word.length >= 3 && !COMMON.has(word)),
  );
}

/** The ids of the slide's tagged questions and threads, with the labels that name them. */
function intentsOf(
  outlines: readonly Pick<SceneOutline, 'id' | 'description'>[],
  outlineId: string,
): Array<{ id: string; label: string }> {
  const index = outlines.findIndex((outline) => outline.id === outlineId);
  if (index < 0) return [];
  const tags = parseIntentTags(outlines[index]!.description);
  const live = liveIntentsFor(outlines, index + 1);
  const resolved = live.resolvesHere
    .map((id) => live.open.find((open) => open.id === id))
    .filter((open): open is NonNullable<typeof open> => open !== undefined)
    .map(({ id, label }) => ({ id, label }));
  return [...tags.opens, ...live.threadsHere, ...resolved];
}

/**
 * The ids of the slide's tagged questions and threads the re-written narration dropped
 * (said before, no longer said). Empty when nothing can be told or nothing was dropped.
 */
export function droppedIntentIds(
  outlines: readonly Pick<SceneOutline, 'id' | 'description'>[],
  outlineId: string,
  before: string,
  after: string,
): string[] {
  const beforeWords = wordsOf(before);
  const afterWords = wordsOf(after);
  const dropped: string[] = [];
  for (const { id, label } of intentsOf(outlines, outlineId)) {
    const named = [...wordsOf(label)];
    if (named.length === 0) continue;
    const said = named.some((word) => beforeWords.has(word));
    const kept = named.some((word) => afterWords.has(word));
    if (said && !kept && !dropped.includes(id)) dropped.push(id);
  }
  return dropped;
}

/**
 * GTP Fix Plan V1.1 D2: the labels of the slide's tagged questions and threads, one per
 * line -- the "before" text of a narration that has none of its own to compare (an
 * inserted slide, or a slide whose narration already carries `INTENT_DROPPED`), so every
 * tagged intent the new narration does not voice counts as dropped. Empty when the slide
 * has no tagged intent.
 */
export function intentLabelText(
  outlines: readonly Pick<SceneOutline, 'id' | 'description'>[],
  outlineId: string,
): string {
  return intentsOf(outlines, outlineId)
    .map(({ label }) => label)
    .join('\n');
}

/** The spoken text of a narration (its speech actions), for {@link droppedIntentIds}. */
export function spokenTextOf(
  actions: ReadonlyArray<{ type: string; text?: unknown }> | undefined | null,
): string {
  return (actions ?? [])
    .filter((action) => action.type === 'speech' && typeof action.text === 'string')
    .map((action) => action.text as string)
    .join('\n');
}

/** The scene issue code of a re-written narration that dropped tagged intents. */
export const INTENT_DROPPED = 'INTENT_DROPPED';

/** The scene issue of a re-written narration that dropped tagged intents (ids only). */
export function intentDroppedIssue(ids: readonly string[]): { code: string; message: string } {
  return {
    code: INTENT_DROPPED,
    message: `the re-written narration no longer carries the tagged question or thread ${ids.join(', ')} the plan places on this slide`,
  };
}

/**
 * The plan's teaching-intent diagnostics (`intentDiagnostics`: an unknown resolve, a
 * duplicated open, an unresolved question or thread) as run plan warnings, each on the
 * outline it points at. Warnings only.
 */
export function intentPlanWarnings(
  outlines: readonly Pick<SceneOutline, 'id' | 'description'>[],
): PlanWarning[] {
  return intentDiagnostics(outlines).map((diagnostic) => {
    const outline = outlines[diagnostic.page - 1];
    return {
      code: diagnostic.code,
      ...(outline ? { outlineId: outline.id } : {}),
      message: `teaching intent ${diagnostic.id} on page ${diagnostic.page}: ${
        diagnostic.code === 'INTENT_UNRESOLVED'
          ? 'opened and never resolved'
          : diagnostic.code === 'INTENT_DUPLICATE_OPEN'
            ? 'opened twice'
            : 'resolved but never opened'
      }`,
    };
  });
}
