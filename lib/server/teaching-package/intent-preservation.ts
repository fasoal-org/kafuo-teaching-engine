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

/** The ids of the slide's tagged questions and threads, with their kind and naming labels. */
function intentsOf(
  outlines: readonly Pick<SceneOutline, 'id' | 'description'>[],
  outlineId: string,
): Array<{ id: string; label: string; kind: 'open' | 'thread' | 'resolve' }> {
  const index = outlines.findIndex((outline) => outline.id === outlineId);
  if (index < 0) return [];
  const tags = parseIntentTags(outlines[index]!.description);
  const live = liveIntentsFor(outlines, index + 1);
  const resolved = live.resolvesHere
    .map((id) => live.open.find((open) => open.id === id))
    .filter((open): open is NonNullable<typeof open> => open !== undefined)
    .map(({ id, label }) => ({ id, label, kind: 'resolve' as const }));
  return [
    ...tags.opens.map(({ id, label }) => ({ id, label, kind: 'open' as const })),
    ...live.threadsHere.map(({ id, label }) => ({ id, label, kind: 'thread' as const })),
    ...resolved,
  ];
}

/**
 * GT-07 payoff: split spoken narration into sentence/clause units and keep only declarative
 * statements (not pure unanswered questions ending in `?` / `؟` or starting solely as a bare
 * interrogative clause). A `[resolve Qn]` slide must deliver a declarative resolution payoff,
 * not merely repeat the unanswered question.
 */
function declarativeTextOf(text: string): string {
  const segments = text
    .split(/(?<=[.!؟?\n؛;])|\n+/u)
    .map((segment) => segment.trim())
    .filter(Boolean);
  const declarative = segments.filter((segment) => {
    if (/[؟?]\s*$/u.test(segment)) return false;
    return true;
  });
  return declarative.join('\n');
}

/**
 * The ids of the slide's tagged questions and threads the re-written narration dropped
 * (said before, no longer said). For `[resolve Qn]` intents (GT-07 payoff), a narration that
 * voiced the resolution declaratively must still voice it declaratively (merely re-asking
 * the unanswered question is a drop).
 *
 * The comparison is like for like: when `before` is a real narration that only ASKED the
 * question (no declarative payoff of its own), a re-write that still asks it lost nothing and
 * is not a drop -- the same narration compared with itself is never marked.
 * `options.planIsBefore` is for the callers whose `before` carries the slide's tag LABELS
 * (`intentLabelText`: an edited, inserted or already marked slide has no narration evidence
 * of its own): the plan itself demands the payoff there, so a `[resolve Qn]` intent always
 * needs the declarative voicing (a label is the question; it has no declarative part).
 * Empty when nothing can be told or nothing was dropped.
 */
export function droppedIntentIds(
  outlines: readonly Pick<SceneOutline, 'id' | 'description'>[],
  outlineId: string,
  before: string,
  after: string,
  options: { planIsBefore?: boolean } = {},
): string[] {
  const beforeForms = narrationFormsOf(wordsOf(before));
  const afterForms = narrationFormsOf(wordsOf(after));
  const declarativeBeforeForms = narrationFormsOf(wordsOf(declarativeTextOf(before)));
  const declarativeAfterForms = narrationFormsOf(wordsOf(declarativeTextOf(after)));
  const dropped: string[] = [];
  for (const { id, label, kind } of intentsOf(outlines, outlineId)) {
    const named = [...wordsOf(label)];
    if (named.length === 0) continue;
    const said = named.some((word) => saysWord(word, beforeForms));
    const voiced = named.some((word) => saysWord(word, afterForms));
    let kept = voiced;
    if (kind === 'resolve') {
      const payoffDue =
        options.planIsBefore === true ||
        named.some((word) => saysWord(word, declarativeBeforeForms));
      kept = payoffDue ? named.some((word) => saysWord(word, declarativeAfterForms)) : voiced;
    }
    if (said && !kept && !dropped.includes(id)) dropped.push(id);
  }
  return dropped;
}

/**
 * GT-07a: one teaching-intent or planned-payoff obligation derived for a newly inserted
 * slide from explicit tags, active surrounding plan intents, and the inserted outline's own
 * planned key points / source units.
 */
export interface InsertionIntentObligation {
  id: string;
  label: string;
  kind: 'open' | 'thread' | 'resolve' | 'payoff';
}

type OutlineWithPlanFields = Pick<SceneOutline, 'id' | 'description'> & {
  title?: string;
  keyPoints?: readonly string[];
  narrationPoints?: readonly string[];
  sourceContentUnitIds?: readonly string[];
};

function outlineTopicWords(outline: OutlineWithPlanFields): Set<string> {
  return wordsOf(
    [
      outline.title ?? '',
      outline.description ?? '',
      ...(outline.keyPoints ?? []),
      ...(outline.narrationPoints ?? []),
    ].join(' '),
  );
}

/**
 * GT-07a: derive required teaching-intent and planned-payoff obligations for an inserted
 * slide (`insert-one-scene.ts`).
 * - Explicit `[open]`/`[thread]`/`[resolve]` tags on `outline.description` are always kept.
 * - When the insertion planner writes no tags on `outline.description`, derive:
 *   1. Active surrounding plan intents (`open` questions / `thread`s live at the insertion
 *      point) whose owning outline shares `sourceContentUnitIds` or substantive topic words
 *      with the inserted outline;
 *   2. Substantive planned teaching-payoff points (`keyPoints` / `narrationPoints` with at
 *      least two naming words, or substantive `sourceUnits` concepts when none exist on the
 *      outline), so an inserted slide cannot pass with a vacuous narration.
 */
type InsertionSourceUnitLike = {
  unitId?: string;
  text?: string | null;
  title?: string | null;
};

export function derivedInsertionObligations(
  plannedOutlines: readonly OutlineWithPlanFields[],
  outline: OutlineWithPlanFields,
  sourceUnits?: readonly InsertionSourceUnitLike[],
): InsertionIntentObligation[] {
  const explicit = intentsOf(plannedOutlines, outline.id);
  if (explicit.length > 0) return explicit;

  const obligations: InsertionIntentObligation[] = [];
  const seen = new Set<string>();
  const add = (entry: InsertionIntentObligation) => {
    if (seen.has(entry.id)) return;
    seen.add(entry.id);
    obligations.push(entry);
  };

  const index = plannedOutlines.findIndex((item) => item.id === outline.id);
  const insertedUnits = new Set((outline.sourceContentUnitIds ?? []).map(String));
  const insertedWords = outlineTopicWords(outline);
  const insertedForms = narrationFormsOf(insertedWords);

  if (index >= 0) {
    const live = liveIntentsFor(plannedOutlines, index + 1);
    const activeEntries: Array<{
      id: string;
      label: string;
      kind: 'open' | 'thread';
      page: number;
    }> = [
      ...live.open.map((entry) => ({
        id: entry.id,
        label: entry.label,
        kind: 'open' as const,
        page: entry.openedOnPage,
      })),
      ...live.threadsHere.map((entry) => ({
        id: entry.id,
        label: entry.label,
        kind: 'thread' as const,
        page: index + 1,
      })),
    ];
    for (const entry of activeEntries) {
      const owner = plannedOutlines[entry.page - 1];
      const sharesUnit =
        owner?.sourceContentUnitIds?.some((uid) => insertedUnits.has(String(uid))) ?? false;
      const ownerWords = new Set<string>([
        ...wordsOf(entry.label),
        ...(owner ? outlineTopicWords(owner) : []),
      ]);
      const sharesTopic = [...ownerWords].some((word) => saysWord(word, insertedForms));
      if (sharesUnit || sharesTopic) {
        add({ id: entry.id, label: entry.label, kind: entry.kind });
      }
    }
  }

  const plannedPoints = [...(outline.keyPoints ?? []), ...(outline.narrationPoints ?? [])]
    .map((point) => point.trim())
    .filter((point) => wordsOf(point).size >= 2);
  plannedPoints.forEach((point, idx) => {
    add({ id: `PAYOFF_${idx + 1}`, label: point, kind: 'payoff' });
  });

  if (obligations.length === 0 && sourceUnits && sourceUnits.length > 0) {
    for (let i = 0; i < sourceUnits.length; i += 1) {
      const unit = sourceUnits[i]!;
      const label = (unit.title?.trim() || unit.text?.split(/[.!؟?\n]/u)[0]?.trim() || '').trim();
      if (wordsOf(label).size >= 2) {
        add({ id: `SOURCE_PAYOFF_${i + 1}`, label, kind: 'payoff' });
        break;
      }
    }
  }

  return obligations;
}

/**
 * GT-07a: return the subset of `obligations` omitted by `spokenText`.
 */
export function droppedDerivedObligations(
  obligations: readonly InsertionIntentObligation[],
  spokenText: string,
): InsertionIntentObligation[] {
  if (obligations.length === 0) return [];
  const afterForms = narrationFormsOf(wordsOf(spokenText));
  const declarativeForms = narrationFormsOf(wordsOf(declarativeTextOf(spokenText)));
  const dropped: InsertionIntentObligation[] = [];
  const seen = new Set<string>();
  for (const entry of obligations) {
    if (seen.has(entry.id)) continue;
    const named = [...wordsOf(entry.label)];
    if (named.length === 0) continue;
    const kept =
      entry.kind === 'resolve' || entry.kind === 'payoff'
        ? named.some((word) => saysWord(word, declarativeForms))
        : named.some((word) => saysWord(word, afterForms));
    if (!kept) {
      seen.add(entry.id);
      dropped.push(entry);
    }
  }
  return dropped;
}

/**
 * GT-07a: return the ids of derived insertion obligations omitted by `spokenText`.
 */
export function droppedInsertionIntentIds(
  plannedOutlines: readonly OutlineWithPlanFields[],
  outline: OutlineWithPlanFields,
  spokenText: string,
  sourceUnits?: readonly InsertionSourceUnitLike[],
): string[] {
  return droppedDerivedObligations(
    derivedInsertionObligations(plannedOutlines, outline, sourceUnits),
    spokenText,
  ).map((entry) => entry.id);
}

/**
 * GT-07a: read persisted derived intent/payoff obligations from a scene's `INTENT_DROPPED`
 * or `INTENT_DROPPED_AFTER_FIX` issues.
 */
export function persistedIntentObligationsOf(scene: {
  generationIssues?: ReadonlyArray<{
    code: string;
    intentObligations?: ReadonlyArray<InsertionIntentObligation>;
  }>;
}): InsertionIntentObligation[] {
  const out: InsertionIntentObligation[] = [];
  const seen = new Set<string>();
  for (const issue of scene.generationIssues ?? []) {
    if (!isIntentDropIssue(issue) || !Array.isArray(issue.intentObligations)) continue;
    for (const entry of issue.intentObligations) {
      if (
        entry &&
        typeof entry.id === 'string' &&
        typeof entry.label === 'string' &&
        !seen.has(entry.id)
      ) {
        seen.add(entry.id);
        out.push({ id: entry.id, label: entry.label, kind: entry.kind });
      }
    }
  }
  return out;
}

/**
 * GT-07a: resolve derived (non-explicit-tag) teaching-intent/payoff obligations for a slide
 * during regeneration or lifecycle rechecks. Reuses persisted `intentObligations` on the
 * scene's intent mark (surviving even when an inserted `ins_*` outline is not in
 * `outlineSnapshot`), plus `derivedInsertionObligations` when an untagged inserted outline
 * (`ins_*`) is present in `outlines`.
 */
export function resolveSlideDerivedObligations(
  outlines: readonly OutlineWithPlanFields[],
  outlineId: string | undefined,
  scene: {
    generationIssues?: ReadonlyArray<{
      code: string;
      intentIds?: string[];
      intentObligations?: ReadonlyArray<InsertionIntentObligation>;
    }>;
  },
): InsertionIntentObligation[] {
  const out: InsertionIntentObligation[] = [];
  const seen = new Set<string>();
  const add = (entry: InsertionIntentObligation) => {
    if (seen.has(entry.id)) return;
    seen.add(entry.id);
    out.push(entry);
  };

  for (const entry of persistedIntentObligationsOf(scene)) {
    add(entry);
  }

  if (outlineId) {
    const outline = outlines.find((item) => item.id === outlineId);
    const hasExplicitTags = outline ? intentsOf(outlines, outlineId).length > 0 : false;
    const namesDerivedMark = (scene.generationIssues ?? []).some(
      (issue) =>
        isIntentDropIssue(issue) &&
        (issue.intentIds ?? []).some(
          (id) => id.startsWith('PAYOFF_') || id.startsWith('SOURCE_PAYOFF_'),
        ),
    );
    if (outline && !hasExplicitTags && (outline.id.startsWith('ins_') || namesDerivedMark)) {
      for (const entry of derivedInsertionObligations(outlines, outline)) {
        add(entry);
      }
    }
  }
  return out;
}

/**
 * GT-07a: short writer directive carrying derived insertion intent/payoff obligations into
 * the narration writer before generation. Empty when no derived obligations exist.
 */
export function insertionIntentPromptDirective(
  plannedOutlines: readonly OutlineWithPlanFields[],
  outline: OutlineWithPlanFields,
  sourceUnits?: readonly InsertionSourceUnitLike[],
): string | undefined {
  return formatIntentObligationsDirective(
    derivedInsertionObligations(plannedOutlines, outline, sourceUnits),
  );
}

/** Format a list of derived intent/payoff obligations as a short writer directive. */
export function formatIntentObligationsDirective(
  obligations: readonly InsertionIntentObligation[],
): string | undefined {
  if (obligations.length === 0) return undefined;
  return [
    'TEACHING INTENT OBLIGATIONS FOR THIS SLIDE (must be voiced clearly in the narration):',
    ...obligations.map((entry) => `- [${entry.id}] ${entry.label}`),
  ].join('\n');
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

/** The scene issue of a re-written narration that dropped tagged or derived intents. */
export function intentDroppedIssue(
  ids: readonly string[],
  obligations?: readonly InsertionIntentObligation[],
): {
  code: string;
  message: string;
  intentIds: string[];
  intentObligations?: InsertionIntentObligation[];
} {
  return {
    code: INTENT_DROPPED,
    message: `the re-written narration no longer carries the tagged question or thread ${ids.join(', ')} the plan places on this slide`,
    intentIds: [...ids],
    ...(obligations && obligations.length > 0
      ? { intentObligations: obligations.map((entry) => ({ ...entry })) }
      : {}),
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

/** The after-fix note of a regenerated narration that still drops tagged or derived intents. */
export function intentDroppedAfterFixIssue(
  ids: readonly string[],
  obligations?: readonly InsertionIntentObligation[],
): {
  code: string;
  message: string;
  intentIds: string[];
  intentObligations?: InsertionIntentObligation[];
} {
  return {
    code: INTENT_DROPPED_AFTER_FIX,
    message: `after its regeneration the narration still does not carry the tagged question or thread ${ids.join(', ')} the plan places on this slide`,
    intentIds: [...ids],
    ...(obligations && obligations.length > 0
      ? { intentObligations: obligations.map((entry) => ({ ...entry })) }
      : {}),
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
    generationIssues?: ReadonlyArray<{
      code: string;
      message: string;
      intentIds?: string[];
      intentObligations?: ReadonlyArray<InsertionIntentObligation>;
    }>;
  },
>(scenes: readonly T[], outlines: readonly OutlineWithPlanFields[]): T[] {
  return scenes.map((scene) => {
    if (!hasIntentDropMark(scene)) return scene;
    const explicit = scene.outlineId !== undefined ? intentsOf(outlines, scene.outlineId) : [];
    const derived = resolveSlideDerivedObligations(outlines, scene.outlineId, scene);
    const checkableIds = new Set([...explicit.map(({ id }) => id), ...derived.map(({ id }) => id)]);
    if (checkableIds.size === 0) return scene;
    const spoken = spokenTextOf(scene.actions);
    const droppedExplicit =
      scene.outlineId !== undefined && explicit.length > 0
        ? droppedIntentIds(
            outlines,
            scene.outlineId,
            intentLabelText(outlines, scene.outlineId),
            spoken,
            { planIsBefore: true },
          )
        : [];
    const droppedDerived = droppedDerivedObligations(derived, spoken);
    const droppedAll = [
      ...new Set([...droppedExplicit, ...droppedDerived.map((entry) => entry.id)]),
    ];
    // D2-rereview minor 1 + GT-07a: a mark clears when every id IT names (tagged OR derived
    // payoff) is voiced; a kept mark carries the ids (and any derived obligations) still
    // missing in memory. A mark naming an unknown id stays as-is (fail closed).
    const issues = (scene.generationIssues ?? []).flatMap((issue) => {
      if (!isIntentDropIssue(issue)) return [issue];
      const named = markIntentIds(issue);
      if (named && named.some((id) => !checkableIds.has(id))) return [issue];
      const missing = named ? droppedAll.filter((id) => named.includes(id)) : droppedAll;
      if (missing.length === 0) return [];
      const missingSet = new Set(missing);
      const remainingObligations = droppedDerived.filter((entry) => missingSet.has(entry.id));
      const { intentObligations: _prev, ...base } = issue;
      return [
        {
          ...base,
          intentIds: missing,
          ...(remainingObligations.length > 0 ? { intentObligations: remainingObligations } : {}),
        },
      ];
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
