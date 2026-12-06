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
 * is not reported. A word counts as said with or without its Arabic clitics (و، ف، ب، ك، ل،
 * ال and their combinations; GTP V1.1 D2-review B2).
 */
import {
  intentDiagnostics,
  liveIntentsFor,
  parseIntentTags,
  type SceneOutline,
} from '@openmaic/generation';

import { sceneMaterialFingerprint } from '@/lib/server/teaching-package/alignment';
import type { PlanWarning } from '@/lib/server/teaching-package/book-coverage';
import { normalizeGuideText } from '@/lib/server/teaching-package/guide-answer-compare';
import type { AppScene } from '@/lib/types/stage';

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

/** A form that may name an intent: three letters or more and not a common word. */
const naming = (form: string) => form.length >= 3 && !COMMON.has(form);

/**
 * GTP Fix Plan V1.1 D2-review B2, narrowed by the re-review (M-A): how a label word may be
 * said. Local to this check (`normalizeGuideText` is unchanged). A form shorter than three
 * letters, or a common word, never names an intent.
 *
 * - A LABEL word is never stripped of letters that may be its own: it is compared as
 *   written and without its article ال only («فكرة» is not «كرة», «وحدة» is not «حدة»).
 * - A NARRATION word loses its clitics:
 *   - freely before the article: an optional و / ف, an optional ب / ك / ل, then ال (or لل,
 *     the ل of «للكرة» before a dropped ا) -- «بالكرة», «وللكرة», «فالكرة» say «الكرة»;
 *   - on a bare word (no article), one و / ف / ب / ك / ل at a time, only while four letters
 *     or more remain (`bare` forms, «بمغناطيس» says «مغناطيس»), and a bare form says only
 *     the label word as written, never its article-less form («بطاقة» does not say
 *     «الطاقة»). «بكرة» says nothing of «الكرة» or «كرة»: three letters would remain, and
 *     the word may be its own (an ambiguity the check leaves as a drop).
 */
function labelForms(word: string): string[] {
  const forms = [word];
  if (word.startsWith('ال')) forms.push(word.slice(2));
  return forms.filter(naming);
}

interface NarrationForms {
  /** The words as said, and their forms through an article. */
  free: Set<string>;
  /** Forms of bare words that lost a clitic (four letters or more remain). */
  bare: Set<string>;
}

function narrationFormsOf(words: ReadonlySet<string>): NarrationForms {
  const free = new Set<string>();
  const bare = new Set<string>();
  for (const word of words) {
    free.add(word);
    const afterConj = /^[وف]/u.test(word) ? [word, word.slice(1)] : [word];
    for (const conj of afterConj) {
      if (conj.startsWith('لل')) free.add(conj.slice(2));
      const afterPrep = /^[بكل]/u.test(conj) ? [conj, conj.slice(1)] : [conj];
      for (const prep of afterPrep) {
        if (!prep.startsWith('ال')) continue;
        free.add(prep);
        free.add(prep.slice(2));
      }
    }
    let rest = word;
    for (let step = 0; step < 2 && /^[وفبكل]/u.test(rest) && rest.length - 1 >= 4; step += 1) {
      rest = rest.slice(1);
      bare.add(rest);
    }
  }
  return {
    free: new Set([...free].filter(naming)),
    bare: new Set([...bare].filter(naming)),
  };
}

/** Whether a label word is said in a narration (`labelForms`, `narrationFormsOf`). */
function saysWord(word: string, forms: NarrationForms): boolean {
  return labelForms(word).some((form) => forms.free.has(form)) || forms.bare.has(word);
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
  const beforeForms = narrationFormsOf(wordsOf(before));
  const afterForms = narrationFormsOf(wordsOf(after));
  const dropped: string[] = [];
  for (const { id, label } of intentsOf(outlines, outlineId)) {
    const named = [...wordsOf(label)];
    if (named.length === 0) continue;
    const said = named.some((word) => saysWord(word, beforeForms));
    const kept = named.some((word) => saysWord(word, afterForms));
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

/**
 * D2-review M1 (and D2-rereview M-C): whether a slide was changed since it was generated
 * (or regenerated). Its generation baseline (`alignmentBaseline`, origin `generation`)
 * records the material fingerprint it was generated with; a narration-audio pass carries it
 * forward only when nothing else changed. No baseline, or one a person confirmed after a
 * change (`reviewer-confirmation`), counts as edited: fail closed. The generated narration
 * itself is not stored, so on an edited slide the "said before" rule cannot run: the slide's
 * tag labels are the "before" (strict). (A staff workbench write on a g5.v16 Stage stamps
 * no fresh baseline -- it is marked ungoverned -- so it reads as edited too.)
 */
export function editedSinceGeneration(scene: AppScene): boolean {
  const baseline = scene.alignmentBaseline;
  if (!baseline || baseline.origin !== 'generation') return true;
  return baseline.fingerprint !== sceneMaterialFingerprint(scene);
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
export function intentDroppedIssue(ids: readonly string[]): {
  code: string;
  message: string;
  intentIds: string[];
} {
  return {
    code: INTENT_DROPPED,
    message: `the re-written narration no longer carries the tagged question or thread ${ids.join(', ')} the plan places on this slide`,
    intentIds: [...ids],
  };
}

/**
 * GTP Fix Plan V1.1 D2-review B2 (lead ruling): the NOTE a regeneration leaves when the
 * slide still does not voice its tagged intents after its one regeneration -- a slide
 * already marked regenerated again, or the fix loop's own regeneration (origin `auto_fix`,
 * which IS the mark's one G1 regeneration). Advisory (`isAdvisorySceneIssue`): it blocks
 * nothing and is no G1; `teaching-intent-warnings.ts` raises it as an accepted-warnings
 * gate warning instead, so no version is blocked forever without a manual edit.
 */
export const INTENT_DROPPED_AFTER_FIX = 'INTENT_DROPPED_AFTER_FIX';

/** The after-fix note of a regenerated narration that still drops tagged intents (ids only). */
export function intentDroppedAfterFixIssue(ids: readonly string[]): {
  code: string;
  message: string;
  intentIds: string[];
} {
  return {
    code: INTENT_DROPPED_AFTER_FIX,
    message: `after its regeneration the narration still does not carry the tagged question or thread ${ids.join(', ')} the plan places on this slide`,
    intentIds: [...ids],
  };
}

/** The ids an intent mark names (D2-rereview minor 1); null when it names none (older). */
function markIntentIds(issue: { intentIds?: unknown }): string[] | null {
  const ids = issue.intentIds;
  return Array.isArray(ids) && ids.length > 0 && ids.every((id) => typeof id === 'string')
    ? (ids as string[])
    : null;
}

/** Whether a scene issue is an intent-drop mark: the blocking one or the after-fix note. */
export function isIntentDropIssue(issue: { code: string }): boolean {
  return issue.code === INTENT_DROPPED || issue.code === INTENT_DROPPED_AFTER_FIX;
}

/** Whether a scene carries an intent-drop mark (`isIntentDropIssue`). */
export function hasIntentDropMark(scene: {
  generationIssues?: ReadonlyArray<{ code: string }>;
}): boolean {
  return (scene.generationIssues ?? []).some(isIntentDropIssue);
}

/**
 * GTP Fix Plan V1.1 D2-review B2: the word check re-run on what is saved, so a person's own
 * narration fix clears an intent mark (the editor re-sends a scene's cached marks). A scene
 * whose live narration voices every tagged intent of its outline (each tag label's words
 * as the "before", the rule of a slide already marked) is returned without either mark; any
 * other scene is returned as it is. In memory only (the gate, the review, the count): the
 * stored scene is never written here. Nothing to check against (no plan, an outline not in
 * it, an outline with no tag) keeps the mark: fail closed. No model call.
 */
export function withLiveIntentMarks<
  T extends {
    outlineId?: string;
    actions?: ReadonlyArray<{ type: string; text?: unknown }>;
    generationIssues?: ReadonlyArray<{ code: string; message: string; intentIds?: string[] }>;
  },
>(scenes: readonly T[], outlines: readonly Pick<SceneOutline, 'id' | 'description'>[]): T[] {
  return scenes.map((scene) => {
    if (!hasIntentDropMark(scene) || scene.outlineId === undefined) return scene;
    const tagged = new Set(intentsOf(outlines, scene.outlineId).map(({ id }) => id));
    if (tagged.size === 0) return scene;
    const dropped = droppedIntentIds(
      outlines,
      scene.outlineId,
      intentLabelText(outlines, scene.outlineId),
      spokenTextOf(scene.actions),
    );
    // D2-rereview minor 1: a mark clears when the ids IT names are voiced (all tags for a mark
    // that names none); a kept mark carries the ids still missing (in memory). A mark naming
    // an id the outline no longer tags is kept as it is: nothing to check it against.
    const issues = (scene.generationIssues ?? []).flatMap((issue) => {
      if (!isIntentDropIssue(issue)) return [issue];
      const named = markIntentIds(issue);
      if (named && named.some((id) => !tagged.has(id))) return [issue];
      const missing = named ? dropped.filter((id) => named.includes(id)) : dropped;
      return missing.length > 0 ? [{ ...issue, intentIds: missing }] : [];
    });
    const { generationIssues: _marked, ...rest } = scene;
    return (issues.length > 0 ? { ...rest, generationIssues: issues } : rest) as T;
  });
}

/** The ids a scene's intent marks still name after `withLiveIntentMarks` (sorted, unique). */
export function intentMarkIds(
  scene: { generationIssues?: ReadonlyArray<{ code: string; intentIds?: string[] }> },
  code?: string,
): string[] {
  const ids = new Set<string>();
  for (const issue of scene.generationIssues ?? []) {
    if (!isIntentDropIssue(issue) || (code !== undefined && issue.code !== code)) continue;
    for (const id of markIntentIds(issue) ?? []) ids.add(id);
  }
  return [...ids].sort();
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
