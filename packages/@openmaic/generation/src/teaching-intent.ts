/**
 * GTP DG2-WP3 Option A (prep doc §5.2, A1; checkpoint C3a, g5.v16 only): the lesson-level
 * teaching intent the planner writes as short tags at the end of a slide outline's
 * `description`. Pure functions, no model call.
 *
 * Grammar (fixed):
 * - `[open Q<n>: <label ≤ 80 chars>]` — the slide raises a question the lesson answers;
 * - `[resolve Q<n>]` — the slide's taught idea answers it;
 * - `[thread T<n>: <label ≤ 80>]` — the slide carries one running example or scenario;
 * - `[resolve T<n>]` — the thread concludes here;
 * - `[beat: reset|participation|humor|breathing|reveal]` — what the moment is for;
 * - `[visual: <≤ 80>]` — what the learner should notice in the visual;
 * - `[board: <≤ 80>]` — the planner chose the lecture whiteboard for this slide, and what is
 *   worked on it (g5.v16 board subjects only; owner, 7 Dec 2026: the planner decides).
 *
 * Tags are plan text: they never reach the slide canvas (`stripIntentTags` before the
 * content prompt), are never read aloud, and carry no answer. Their diagnostics are
 * warnings only (admin-correctable, never refusing a plan; no quota).
 */

export const TEACHING_INTENT_LABEL_MAX = 80;
export const TEACHING_INTENT_BEATS = [
  'reset',
  'participation',
  'humor',
  'breathing',
  'reveal',
] as const;
export type TeachingIntentBeat = (typeof TEACHING_INTENT_BEATS)[number];

export interface ParsedIntentTags {
  opens: Array<{ id: string; label: string }>;
  resolves: string[];
  threads: Array<{ id: string; label: string }>;
  beats: TeachingIntentBeat[];
  visual: string | null;
  /** What the planner chose to work on the lecture whiteboard; `null` → no board. */
  board: string | null;
}

export interface LiveIntents {
  open: Array<{ id: string; label: string; openedOnPage: number }>;
  resolvesHere: string[];
  threadsHere: Array<{ id: string; label: string }>;
}

export type IntentDiagnosticCode =
  | 'INTENT_RESOLVE_UNKNOWN'
  | 'INTENT_DUPLICATE_OPEN'
  | 'INTENT_UNRESOLVED';

export interface IntentDiagnostic {
  code: IntentDiagnosticCode;
  severity: 'warning';
  id: string;
  /** 1-based page of the outline the diagnostic points at. */
  page: number;
}

const OPEN_RE = /\[open (Q\d+):\s*([^\]]{1,200})\]/g;
const RESOLVE_RE = /\[resolve ([QT]\d+)\]/g;
const THREAD_RE = /\[thread (T\d+):\s*([^\]]{1,200})\]/g;
const BEAT_RE = /\[beat:\s*([a-z]+)\]/g;
const VISUAL_RE = /\[visual:\s*([^\]]{1,200})\]/g;
const BOARD_RE = /\[board:\s*([^\]]{1,200})\]/g;
/** Every tag of the grammar, for stripping. */
const ANY_TAG_RE =
  /\s*\[(?:open Q\d+:[^\]]*|resolve [QT]\d+|thread T\d+:[^\]]*|beat:\s*[a-z]+|visual:[^\]]*|board:[^\]]*)\]/g;

function label(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > TEACHING_INTENT_LABEL_MAX
    ? trimmed.slice(0, TEACHING_INTENT_LABEL_MAX).trimEnd()
    : trimmed;
}

/** The tags of one outline description, in order of appearance. */
export function parseIntentTags(description: string | null | undefined): ParsedIntentTags {
  const text = typeof description === 'string' ? description : '';
  const opens = [...text.matchAll(OPEN_RE)].map((m) => ({ id: m[1]!, label: label(m[2]!) }));
  const resolves = [...text.matchAll(RESOLVE_RE)].map((m) => m[1]!);
  const threads = [...text.matchAll(THREAD_RE)].map((m) => ({ id: m[1]!, label: label(m[2]!) }));
  const beats = [...text.matchAll(BEAT_RE)]
    .map((m) => m[1]!)
    .filter((beat): beat is TeachingIntentBeat =>
      (TEACHING_INTENT_BEATS as readonly string[]).includes(beat),
    );
  const visual = [...text.matchAll(VISUAL_RE)].map((m) => label(m[1]!))[0] ?? null;
  const board = [...text.matchAll(BOARD_RE)].map((m) => label(m[1]!))[0] ?? null;
  return { opens, resolves, threads, beats, visual, board };
}

/** The description without any tag (what the canvas writer and learner-facing maps see). */
export function stripIntentTags(description: string): string {
  return description.replace(ANY_TAG_RE, '').trimEnd();
}

/** The raw tags of a description (each `[…]` exactly as written), in order. */
export function intentTagsOf(description: string | null | undefined): string[] {
  if (typeof description !== 'string') return [];
  return [...description.matchAll(new RegExp(ANY_TAG_RE.source, 'g'))].map((m) => m[0].trim());
}

/**
 * `description` plus every tag of `previous` it does not already carry (appended in order).
 * A re-planned slide keeps its place in the lesson's questions and threads. With no tags
 * in `previous` (every pinned version), the description is returned unchanged.
 */
export function withCarriedIntentTags(
  description: string,
  previous: string | null | undefined,
): string {
  const missing = intentTagsOf(previous).filter((tag) => !description.includes(tag));
  return missing.length === 0 ? description : `${description.trimEnd()} ${missing.join(' ')}`;
}

/** Whether a description carries any tag of the grammar. */
export function hasIntentTags(description: string | null | undefined): boolean {
  return typeof description === 'string' && new RegExp(ANY_TAG_RE.source).test(description);
}

/**
 * The live questions and threads at a page of the plan (1-based `pageIndex`): questions
 * opened on earlier pages and not yet resolved, what this page resolves, and the threads
 * this page continues. Read from the plan only, never from generated narration.
 */
export function liveIntentsFor(
  outlines: ReadonlyArray<{ description?: string | null }>,
  pageIndex: number,
): LiveIntents {
  const open = new Map<string, { id: string; label: string; openedOnPage: number }>();
  const threadLabels = new Map<string, string>();
  const limit = Math.min(Math.max(pageIndex - 1, 0), outlines.length);
  for (let index = 0; index < limit; index += 1) {
    const tags = parseIntentTags(outlines[index]?.description);
    for (const opened of tags.opens) {
      if (!open.has(opened.id)) open.set(opened.id, { ...opened, openedOnPage: index + 1 });
    }
    for (const thread of tags.threads) threadLabels.set(thread.id, thread.label);
    for (const resolved of tags.resolves) open.delete(resolved);
  }
  const here = parseIntentTags(outlines[pageIndex - 1]?.description);
  for (const thread of here.threads) threadLabels.set(thread.id, thread.label);
  return {
    open: [...open.values()],
    resolvesHere: here.resolves.filter((id) => id.startsWith('Q')),
    threadsHere: here.threads.map((thread) => ({
      id: thread.id,
      label: threadLabels.get(thread.id) ?? thread.label,
    })),
  };
}

/**
 * Warnings over a whole plan: a resolve of an id never opened, an id opened twice, and an
 * opened question or thread never resolved. Never a refusal, never a quota.
 */
export function intentDiagnostics(
  outlines: ReadonlyArray<{ description?: string | null }>,
): IntentDiagnostic[] {
  const diagnostics: IntentDiagnostic[] = [];
  const opened = new Map<string, number>();
  const resolved = new Set<string>();
  outlines.forEach((outline, index) => {
    const page = index + 1;
    const tags = parseIntentTags(outline.description);
    for (const { id } of tags.opens) {
      if (opened.has(id)) {
        diagnostics.push({ code: 'INTENT_DUPLICATE_OPEN', severity: 'warning', id, page });
      } else {
        opened.set(id, page);
      }
    }
    // A thread is tagged on every slide that carries it: its first slide opens it.
    for (const { id } of tags.threads) {
      if (!opened.has(id)) opened.set(id, page);
    }
    for (const id of tags.resolves) {
      if (!opened.has(id)) {
        diagnostics.push({ code: 'INTENT_RESOLVE_UNKNOWN', severity: 'warning', id, page });
      } else {
        resolved.add(id);
      }
    }
  });
  for (const [id, page] of opened) {
    if (!resolved.has(id)) {
      diagnostics.push({ code: 'INTENT_UNRESOLVED', severity: 'warning', id, page });
    }
  }
  return diagnostics;
}
