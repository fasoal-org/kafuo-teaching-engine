/**
 * Action Parser - converts structured JSON Array output to Action[]
 *
 * Bridges the stateless-generate parser (used for online streaming) with the
 * offline generation pipeline, producing typed Action objects that preserve
 * the original interleaving order from the LLM output.
 *
 * For complete (non-streaming) responses, uses JSON.parse with partial-json
 * fallback for robustness.
 */

import type { Action, ActionType } from '@openmaic/dsl';
import { isActionType, SLIDE_ONLY_ACTIONS } from '@openmaic/dsl';
import { nanoid } from 'nanoid';
import { parse as parsePartialJson, Allow } from 'partial-json';
import { jsonrepair } from 'jsonrepair';
import { noopGenerationLogger, type GenerationLogger } from './logger.js';

/**
 * SCI-02: canonical scientific error categories that the narration generator
 * may emit in an internal `scientific_issue_report` side-channel item.
 */
export const SCIENTIFIC_ISSUE_CATEGORIES = [
  'scientific_inaccuracy',
  'formula_or_calculation_error',
  'definition_or_concept_error',
  'source_contradiction',
  'visual_or_image_attribution_error',
  'unit_or_value_error',
  'other',
] as const;

export type ScientificIssueCategory = (typeof SCIENTIFIC_ISSUE_CATEGORIES)[number];

const SCIENTIFIC_ISSUE_CATEGORY_SET: ReadonlySet<string> = new Set(SCIENTIFIC_ISSUE_CATEGORIES);

/**
 * Action types a generation call gets only when it asks for them by name: in its
 * `allowedActions`, or in its `admitByName` list, which admits them and filters no other
 * type. One call asks for `wb_refer`: the checked board call of g5.v16, whose reply the
 * board guard reads (expandable whiteboard plan v1.4 §4.1, §4.3). A teaching-target
 * reference a model writes anywhere else never reaches a stored scene.
 */
const ASKED_BY_NAME_ONLY: ReadonlySet<string> = new Set(['wb_refer']);

const REPORT_TEXT_MAX = 2_000;
const REPORT_EVIDENCE_MAX = 1_200;
const REPORT_ID_MAX = 200;
const REPORTS_MAX_PER_SCENE = 10;

/**
 * SCI-02: structured scientific error report emitted by the narration model
 * alongside `Action[]`. Carries content-only discovery fields; authoritative
 * ownership and lineage (`tenantId`, `versionId`, `attemptId`, `stageId`,
 * `sceneId`, `sceneDigest`) are always bound server-side.
 */
export interface ScientificIssueReportInput {
  elementId?: string;
  category: ScientificIssueCategory;
  suspectedContent: string;
  proposedCorrection: string;
  explanation: string;
  sourceEvidence?: string;
  sourceUnitIds?: string[];
}

export interface ParsedStructuredSceneActions {
  actions: Action[];
  scientificIssueReports: ScientificIssueReportInput[];
}

function boundedText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
}

function parseScientificIssueReportItem(
  item: Record<string, unknown>,
  logger: GenerationLogger,
): ScientificIssueReportInput | null {
  const category = typeof item.category === 'string' ? item.category.trim() : '';
  if (!SCIENTIFIC_ISSUE_CATEGORY_SET.has(category)) {
    logger.warn(
      `Dropping scientific_issue_report item with invalid category: ${JSON.stringify(item.category ?? null)}`,
    );
    return null;
  }
  const suspectedContent = boundedText(item.suspectedContent, REPORT_TEXT_MAX);
  const proposedCorrection = boundedText(item.proposedCorrection, REPORT_TEXT_MAX);
  const explanation = boundedText(item.explanation, REPORT_TEXT_MAX);
  if (!suspectedContent || !proposedCorrection || !explanation) {
    logger.warn('Dropping incomplete scientific_issue_report item');
    return null;
  }
  const elementId = boundedText(item.elementId, REPORT_ID_MAX) ?? undefined;
  const sourceEvidence = boundedText(item.sourceEvidence, REPORT_EVIDENCE_MAX) ?? undefined;
  let sourceUnitIds: string[] | undefined;
  if (Array.isArray(item.sourceUnitIds)) {
    const cleaned = [
      ...new Set(
        item.sourceUnitIds
          .map((id) => boundedText(id, REPORT_ID_MAX))
          .filter((id): id is string => id !== null),
      ),
    ];
    if (cleaned.length > 0) sourceUnitIds = cleaned;
  }
  return {
    ...(elementId ? { elementId } : {}),
    category: category as ScientificIssueCategory,
    suspectedContent,
    proposedCorrection,
    explanation,
    ...(sourceEvidence ? { sourceEvidence } : {}),
    ...(sourceUnitIds ? { sourceUnitIds } : {}),
  };
}

/**
 * Strip markdown code fences (```json ... ``` or ``` ... ```) from a response string.
 */
function stripCodeFences(text: string): string {
  // Remove opening ```json or ``` and closing ```
  return text.replace(/^```(?:json)?\s*\n?/i, '').replace(/\n?\s*```\s*$/i, '');
}

/**
 * Parse a complete LLM response in JSON Array format into an ordered `Action[]`
 * array plus any internal SCI-02 `scientific_issue_report` items.
 *
 * Scientific issue reports are extracted into a separate channel and NEVER
 * emitted into `Action[]`. Malformed report items are dropped safely without
 * affecting valid teaching actions.
 *
 * `admitByName` names the by-name types ({@link ASKED_BY_NAME_ONLY}) this call asks for. It
 * only admits them: unlike a non-empty `allowedActions`, it never switches the type filter
 * on, so the call keeps every other type it kept without it.
 */
export function parseActionsAndReportsFromStructuredOutput(
  response: string,
  sceneType?: string,
  allowedActions?: string[],
  logger: GenerationLogger = noopGenerationLogger,
  admitByName: readonly string[] = [],
): ParsedStructuredSceneActions {
  const log = logger;
  const askedByName = (type: string): boolean =>
    ASKED_BY_NAME_ONLY.has(type) && admitByName.includes(type);
  // Step 1: Strip markdown code fences if present
  const cleaned = stripCodeFences(response.trim());

  // Step 2: Find the JSON array range
  const startIdx = cleaned.indexOf('[');
  const endIdx = cleaned.lastIndexOf(']');

  if (startIdx === -1) {
    log.warn('No JSON array found in response');
    return { actions: [], scientificIssueReports: [] };
  }

  const jsonStr = endIdx > startIdx ? cleaned.slice(startIdx, endIdx + 1) : cleaned.slice(startIdx); // unclosed array — let partial-json handle it

  // Step 3: Parse — try JSON.parse first, then jsonrepair, fallback to partial-json
  let items: unknown[];
  try {
    items = JSON.parse(jsonStr);
  } catch {
    // Try jsonrepair to fix malformed JSON (e.g. unescaped quotes in Chinese text)
    try {
      items = JSON.parse(jsonrepair(jsonStr));
      log.info('Recovered malformed JSON via jsonrepair');
    } catch {
      try {
        items = parsePartialJson(
          jsonStr,
          Allow.ARR | Allow.OBJ | Allow.STR | Allow.NUM | Allow.BOOL | Allow.NULL,
        );
      } catch {
        // §5.11: the JSON error message can quote the model's text, so only a code is logged.
        log.warn('ACTION_JSON_UNPARSEABLE');
        return { actions: [], scientificIssueReports: [] };
      }
    }
  }

  if (!Array.isArray(items)) {
    log.warn('Parsed result is not an array');
    return { actions: [], scientificIssueReports: [] };
  }

  // Step 4: Convert items to Action[] and extract internal scientific_issue_report items
  const actions: Action[] = [];
  const scientificIssueReports: ScientificIssueReportInput[] = [];
  // GTP V1.1 P6 (E1): local labels (`cue_id` / `action_id` on text or action items) let
  // g5.v16 authoring bind `annotate`/`reveal` `until` to a later speech without sacrificing
  // uniquely minted speech action ids (`action_${nanoid(8)}`).
  const LOCAL_LABEL = /^[A-Za-z0-9_-]{1,64}$/;
  const localLabels = new Map<string, string>();
  const registerLocalLabel = (candidate: unknown, actionId: string): void => {
    if (
      typeof candidate === 'string' &&
      LOCAL_LABEL.test(candidate) &&
      !localLabels.has(candidate)
    ) {
      localLabels.set(candidate, actionId);
    }
  };

  for (const item of items) {
    if (!item || typeof item !== 'object' || !('type' in item)) continue;
    const typedItem = item as Record<string, unknown>;

    if (typedItem.type === 'scientific_issue_report') {
      if (scientificIssueReports.length >= REPORTS_MAX_PER_SCENE) continue;
      const parsed = parseScientificIssueReportItem(typedItem, log);
      if (parsed) scientificIssueReports.push(parsed);
      continue;
    }

    if (typedItem.type === 'text') {
      const text = ((typedItem.content as string) || '').trim();
      if (text) {
        const id = `action_${nanoid(8)}`;
        registerLocalLabel(typedItem.cue_id, id);
        registerLocalLabel(typedItem.action_id, id);
        actions.push({
          id,
          type: 'speech',
          text,
        });
      }
    } else if (typedItem.type === 'action') {
      try {
        // Support both new format (name/params) and legacy format (tool_name/parameters)
        const actionName = typedItem.name || typedItem.tool_name;
        const actionParams = (typedItem.params || typedItem.parameters || {}) as Record<
          string,
          unknown
        >;
        // The LLM is free to omit `name`/`tool_name` entirely, or to invent one.
        // Nothing downstream re-checks it: `processActions` copies `type` through,
        // the slide-only and allowedActions filters both fall through on a
        // non-member, and the document store's validator is the first thing to
        // look — by which point the untyped action has already been written into
        // the Scene, so `@openmaic/storage` refuses the whole Scene and the entire
        // package generation fails (`/actions/N/type: unknown action type:
        // undefined`). One malformed item out of dozens must not cost the package,
        // so it is dropped here, at the boundary where model output first becomes
        // an `Action`. A stable code only in the log — never the model's type name or the
        // action's content (lecture whiteboard plan rev 4 §5.11).
        // A type a call gets only by name (`ASKED_BY_NAME_ONLY`) is dropped the same way
        // when the model writes it unasked, as it was while the DSL did not know it.
        if (
          !isActionType(actionName) ||
          (ASKED_BY_NAME_ONLY.has(actionName) &&
            !allowedActions?.includes(actionName) &&
            !askedByName(actionName))
        ) {
          log.warn('[Action parser] ACTION_TYPE_UNKNOWN: dropped one action item');
          continue;
        }
        // Params spread FIRST: `id` and `type` are the action's identity, and a
        // `params` object that happens to carry either of them must not silently
        // replace the id we minted or the type we just validated. No action
        // variant declares an `id` or `type` field, so nothing legitimate is lost.
        const action = {
          ...actionParams,
          id: (typedItem.action_id || typedItem.tool_id || `action_${nanoid(8)}`) as string,
          type: actionName,
        } as Action;
        // A by-name type takes no local label: the board guard gives the stored reference
        // another id, so an `until` bound to it would name no action. The label stays free
        // for the text or the action that carries it next.
        if (!ASKED_BY_NAME_ONLY.has(actionName)) registerLocalLabel(typedItem.cue_id, action.id);
        // `widget_setState.state` is required by the type, but the LLM may omit it.
        // The former TeacherAction→Action converter always defaulted it to `{}`;
        // restore that guard so a missing `state` can't reach the iframe as
        // `state: undefined` (SET_WIDGET_STATE handlers dereference it).
        if (action.type === 'widget_setState' && action.state == null) {
          action.state = {};
        }
        actions.push(action);
      } catch (_e) {
        log.warn('[Action parser] ACTION_ITEM_INVALID: skipped one action item');
      }
    }
  }

  // Resolve local labels used in `annotate` / `reveal` `until` fields to their minted ids.
  if (localLabels.size > 0) {
    for (let i = 0; i < actions.length; i++) {
      const action = actions[i]!;
      if (action.type !== 'annotate' && action.type !== 'reveal') continue;
      const until = (action as { until?: unknown }).until;
      if (typeof until !== 'string') continue;
      const resolved = localLabels.get(until);
      if (!resolved) continue;
      const targetIndex = actions.findIndex(
        (candidate, idx) => idx > i && candidate.id === resolved,
      );
      if (targetIndex > i) {
        (action as { until?: string }).until = resolved;
      }
    }
  }

  // Step 5: Post-processing — discussion must be the last action, and at most one
  const discussionIdx = actions.findIndex((a) => a.type === 'discussion');
  if (discussionIdx !== -1 && discussionIdx < actions.length - 1) {
    actions.splice(discussionIdx + 1);
  }

  // Step 6: Filter out slide-only actions for non-slide scenes (defense in depth)
  let result = actions;
  if (sceneType && sceneType !== 'slide') {
    const before = result.length;
    result = result.filter((a) => !SLIDE_ONLY_ACTIONS.includes(a.type as ActionType));
    if (result.length < before) {
      log.info(`Stripped ${before - result.length} slide-only action(s) from ${sceneType} scene`);
    }
  }

  // Step 7: Filter by allowedActions whitelist (defense in depth for role-based isolation)
  // Catches hallucinated actions not in the agent's permitted set, e.g. a student agent
  // mimicking spotlight/laser after seeing widget actions in chat history.
  if (allowedActions && allowedActions.length > 0) {
    const before = result.length;
    result = result.filter(
      (a) => a.type === 'speech' || allowedActions.includes(a.type) || askedByName(a.type),
    );
    if (result.length < before) {
      log.info(
        `Stripped ${before - result.length} disallowed action(s) by allowedActions whitelist`,
      );
    }
  }

  return { actions: result, scientificIssueReports };
}

/**
 * Parse a complete LLM response in JSON Array format into an ordered Action[] array.
 *
 * Expected format (new):
 * [{"type":"action","name":"spotlight","params":{"elementId":"..."}},
 *  {"type":"text","content":"speech content"},...]
 *
 * Also supports legacy format:
 * [{"type":"action","tool_name":"spotlight","parameters":{"elementId":"..."}},...]
 *
 * Text items become `speech` actions; action items are converted to their
 * respective action types (spotlight, discussion, etc.).
 * The original interleaving order is preserved.
 */
export function parseActionsFromStructuredOutput(
  response: string,
  sceneType?: string,
  allowedActions?: string[],
  logger: GenerationLogger = noopGenerationLogger,
  admitByName: readonly string[] = [],
): Action[] {
  return parseActionsAndReportsFromStructuredOutput(
    response,
    sceneType,
    allowedActions,
    logger,
    admitByName,
  ).actions;
}
