/**
 * Pure, dependency-free structural validators for the slide DSL contract.
 *
 * This is the contract's authoritative, zero-dependency validation boundary for
 * in-process (TS / JS) producers and consumers — generators, importers, the
 * runtime engine. It checks object shape, required fields (including each action
 * variant's), known discriminants, and the scene `type` <-> `content` binding
 * that the public {@link Scene} type enforces. Producers can rely on it without
 * shipping a schema validator, because it adds no runtime dependency.
 *
 * The shipped JSON Schema (`@openmaic/dsl/schema/*`) is the cross-language
 * mirror of the same contract — reach for it from non-TS consumers, or when you
 * want exhaustive value-level (type / format) checking. These validators are a
 * structural subset (presence + discriminants); the schema additionally checks
 * each field's value shape. Both describe the same contract. No runtime
 * dependencies.
 *
 * Two fields are checked for their value here as well, because every document
 * write is validated by these functions: `wb_refer.elementIds` and the `groupId`
 * of a lecture board drawing ({@link boardContractIssues}). The schema states the
 * same two rules, from the `@pattern` and `@minItems` annotations on the types.
 */
import { isActionType } from './action.js';
import type { ActionType, SpeechAudioProvenance } from './action.js';
import { BOARD_ELEMENT_ID, BOARD_GROUP_DRAWING_TYPES, BOARD_GROUP_ID } from './board-geometry.js';
import { isWidgetType } from './interactive.js';
import { isPBLProject } from './pbl.js';
import { isSceneType, isSpeechReadingMode } from './stage.js';
import { isSlideType } from './slides.js';
import {
  REQUIRED_SLIDE_ASSISTANCE_TIERS,
  SLIDE_ASSISTANCE_ROLES,
  SLIDE_ASSISTANCE_TIERS,
  SLIDE_CONTENT_KINDS_BY_ROLE,
  isSlideContentRole,
  slideRoleAllowsAssistance,
  slideSemanticsRequireAssistance,
} from './slide-semantics.js';
import { isTextDirection } from './language.js';
import { isIsoTimestamp, isRuntimeSessionStatus } from './runtime.js';
import { isWellFormedDslVersion } from './version.js';
import { whiteboardEpisodeIssues } from './whiteboard-episode.js';

export interface ValidationIssue {
  /** JSON-pointer-ish path to the offending value, e.g. `/actions/0/elementId`. */
  path: string;
  message: string;
}

export type ValidationResult = { valid: true } | { valid: false; errors: ValidationIssue[] };

/** Runtime kind of a required field, checked with `typeof` / `Array.isArray`. */
type FieldKind = 'string' | 'number' | 'boolean' | 'object' | 'array';

/**
 * Required fields beyond `ActionBase` (`id`) for each action variant, with the
 * runtime kind each must have. Checked for presence AND shape. Kept in lockstep
 * (both directions, names + kinds) with the generated `action.schema.json` by a
 * test — the schema, derived from the TS types, is the source of truth.
 */
const ACTION_REQUIRED_FIELDS: Record<ActionType, Readonly<Record<string, FieldKind>>> = {
  spotlight: { elementId: 'string' },
  laser: { elementId: 'string' },
  play_video: { elementId: 'string' },
  speech: { text: 'string' },
  wb_open: {},
  wb_draw_text: { content: 'string', x: 'number', y: 'number' },
  wb_draw_shape: { shape: 'string', x: 'number', y: 'number', width: 'number', height: 'number' },
  wb_draw_chart: {
    chartType: 'string',
    x: 'number',
    y: 'number',
    width: 'number',
    height: 'number',
    data: 'object',
  },
  wb_draw_latex: { latex: 'string', x: 'number', y: 'number' },
  wb_draw_table: { x: 'number', y: 'number', width: 'number', height: 'number', data: 'array' },
  wb_draw_line: { startX: 'number', startY: 'number', endX: 'number', endY: 'number' },
  wb_draw_code: { language: 'string', code: 'string', x: 'number', y: 'number' },
  wb_edit_code: { elementId: 'string', operation: 'string' },
  wb_clear: {},
  wb_delete: { elementId: 'string' },
  wb_close: {},
  discussion: { topic: 'string' },
  widget_highlight: { target: 'string' },
  widget_setState: { state: 'object' },
  widget_annotation: { target: 'string' },
  widget_reveal: { target: 'string' },
  annotate: { elementId: 'string', mark: 'string' },
  reveal: { elementIds: 'array' },
  pause: { purpose: 'string', resume: 'string' },
  activity: { pattern: 'string', prompt: 'string', inputType: 'string', evaluation: 'string' },
  wb_transform: { elementId: 'string', kind: 'string' },
  wb_refer: { elementIds: 'array' },
};

function matchesKind(value: unknown, kind: FieldKind): boolean {
  if (kind === 'array') return Array.isArray(value);
  if (kind === 'object') return isObject(value);
  return typeof value === kind;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function reqString(
  o: Record<string, unknown>,
  key: string,
  path: string,
  errors: ValidationIssue[],
): void {
  if (typeof o[key] !== 'string')
    errors.push({ path: `${path}/${key}`, message: `expected string \`${key}\`` });
}

function reqNumber(
  o: Record<string, unknown>,
  key: string,
  path: string,
  errors: ValidationIssue[],
): void {
  if (typeof o[key] !== 'number')
    errors.push({ path: `${path}/${key}`, message: `expected number \`${key}\`` });
}

function done(errors: ValidationIssue[]): ValidationResult {
  return errors.length === 0 ? { valid: true } : { valid: false, errors };
}

/**
 * Check a table of root-level envelope fields against their declared runtime
 * kinds, pushing one {@link ValidationIssue} per violation at path `/<field>`.
 *
 * One helper for all three runtime-envelope tables (session-required,
 * record-required, record-optional) so the presence / kind / emptiness rules
 * cannot drift between the copies. Two modes:
 *
 * - required (`opts.optional` falsy): the field must be present with its kind,
 *   and a required `'string'` must additionally be **non-empty** — an empty
 *   `id` / `learnerKey` passes `typeof` yet is useless as an identity/partition
 *   key, so it is a contract violation, not valid data.
 * - optional (`opts.optional` true): the field is only checked *when present*,
 *   and only for its `typeof` kind. Optional anchors (`sceneId`, `subAnchor`)
 *   stay lax on emptiness — an empty best-effort anchor is the app's business.
 *
 * `checkAction`'s variant-field loop is deliberately NOT routed through here:
 * it uses nested paths and a different "requires"/"must be" message shape.
 */
function checkFields(
  doc: Record<string, unknown>,
  fields: Readonly<Record<string, FieldKind>>,
  opts: { optional?: boolean },
  errors: ValidationIssue[],
): void {
  for (const [field, kind] of Object.entries(fields)) {
    const value = doc[field];
    if (opts.optional) {
      if (value !== undefined && !matchesKind(value, kind)) {
        errors.push({ path: `/${field}`, message: `expected ${kind} \`${field}\`` });
      }
      continue;
    }
    if (!matchesKind(value, kind)) {
      errors.push({ path: `/${field}`, message: `expected ${kind} \`${field}\`` });
      continue;
    }
    if (kind === 'string' && value === '') {
      errors.push({ path: `/${field}`, message: `expected non-empty string \`${field}\`` });
    }
  }
}

/** One breach of the canonical stored form of a lecture board addition, on one action. */
export interface BoardContractIssue {
  field: 'elementIds' | 'groupId';
  /** The path below the action: `/elementIds`, `/elementIds/1`, `/groupId`. */
  path: string;
  /** States the rule. It never quotes the stored value. */
  message: string;
}

const GROUP_DRAWING_TYPES: ReadonlySet<unknown> = new Set(BOARD_GROUP_DRAWING_TYPES);

/**
 * The canonical stored form of the two lecture board additions, on one action. This is the
 * one statement of the two rules: {@link validateAction} rejects with it wherever a
 * document is written, and generation removes with it what a model wrote unasked, so the
 * two cannot drift apart.
 *
 * - `wb_refer.elementIds`: an array with at least one item, every item a string that
 *   matches `^wb_[0-9]+$`. Duplicates are valid; a hole in the list is not an item.
 * - `groupId` on one of the five drawing types that may carry it: absent, or a string that
 *   matches `^wbg_[0-9]+$`.
 * - `groupId` on any other action: absent.
 *
 * A `groupId` is present when its key holds anything other than `undefined`, `null`
 * included. The required-field table cannot state these rules: its kinds test the
 * container only, and it never looks at an optional field. What needs the board's timeline
 * (whether a named drawing is on the board, whether a board carries group ids on all of
 * its drawings or on none) is not checked here: the write boundary sees one action at a
 * time.
 */
export function boardContractIssues(
  action: Readonly<Record<string, unknown>>,
): BoardContractIssue[] {
  const issues: BoardContractIssue[] = [];
  if (action.type === 'wb_refer') {
    const ids = action.elementIds;
    if (!Array.isArray(ids) || ids.length === 0) {
      issues.push({
        field: 'elementIds',
        path: '/elementIds',
        message: 'wb_refer action field `elementIds` must be an array with at least one id',
      });
    } else {
      // By index, so that a hole of a sparse list is read (as `undefined`) and refused.
      for (let index = 0; index < ids.length; index += 1) {
        const id: unknown = ids[index];
        if (typeof id === 'string' && BOARD_ELEMENT_ID.test(id)) continue;
        issues.push({
          field: 'elementIds',
          path: `/elementIds/${index}`,
          message: `wb_refer action field \`elementIds\` items must be strings matching ${BOARD_ELEMENT_ID.source}`,
        });
      }
    }
  }
  const groupId = action.groupId;
  if (groupId !== undefined) {
    if (!GROUP_DRAWING_TYPES.has(action.type)) {
      issues.push({
        field: 'groupId',
        path: '/groupId',
        message: `${typeof action.type === 'string' ? action.type : 'this'} action must not carry \`groupId\``,
      });
    } else if (typeof groupId !== 'string' || !BOARD_GROUP_ID.test(groupId)) {
      issues.push({
        field: 'groupId',
        path: '/groupId',
        message: `${String(action.type)} action field \`groupId\` must be a string matching ${BOARD_GROUP_ID.source}`,
      });
    }
  }
  return issues;
}

function checkAction(doc: unknown, path: string, errors: ValidationIssue[]): void {
  if (!isObject(doc)) {
    errors.push({ path: path || '/', message: 'action must be an object' });
    return;
  }
  reqString(doc, 'id', path, errors);
  if (!isActionType(doc.type)) {
    errors.push({
      path: `${path}/type`,
      message: `unknown action type: ${JSON.stringify(doc.type)}`,
    });
    return; // can't check variant fields without a known type
  }
  const flagged = new Set<string>();
  for (const [field, kind] of Object.entries(ACTION_REQUIRED_FIELDS[doc.type])) {
    const value = doc[field];
    if (value === undefined) {
      flagged.add(field);
      errors.push({
        path: `${path}/${field}`,
        message: `${doc.type} action requires \`${field}\``,
      });
    } else if (!matchesKind(value, kind)) {
      flagged.add(field);
      errors.push({
        path: `${path}/${field}`,
        message: `${doc.type} action field \`${field}\` must be ${kind}`,
      });
    }
  }
  // The canonical form of the two lecture board additions. A list the loop above has
  // already reported as missing or mis-typed is not reported a second time.
  for (const issue of boardContractIssues(doc)) {
    if (issue.path === `/${issue.field}` && flagged.has(issue.field)) continue;
    errors.push({ path: `${path}${issue.path}`, message: issue.message });
  }
}

function checkInteractiveContent(doc: unknown, path: string, errors: ValidationIssue[]): void {
  if (!isObject(doc)) {
    errors.push({ path: path || '/', message: 'interactive content must be an object' });
    return;
  }
  if (doc.type !== 'interactive') {
    errors.push({ path: `${path}/type`, message: 'expected `interactive` content type' });
  }
  if (typeof doc.html !== 'string' && typeof doc.url !== 'string') {
    errors.push({
      path: path || '/',
      message: 'interactive content requires `html` or `url` as a string',
    });
  }
  if (doc.url !== undefined && typeof doc.url !== 'string') {
    errors.push({ path: `${path}/url`, message: '`url` must be a string when present' });
  }
  if (doc.html !== undefined && typeof doc.html !== 'string') {
    errors.push({ path: `${path}/html`, message: '`html` must be a string when present' });
  }
  if (doc.widgetType !== undefined && !isWidgetType(doc.widgetType)) {
    errors.push({
      path: `${path}/widgetType`,
      message: `unknown widget type: ${JSON.stringify(doc.widgetType)}`,
    });
  }
  if (doc.widgetConfig !== undefined) {
    if (!isObject(doc.widgetConfig)) {
      errors.push({
        path: `${path}/widgetConfig`,
        message: '`widgetConfig` must be an object when present',
      });
    } else if (!isWidgetType(doc.widgetConfig.type)) {
      errors.push({
        path: `${path}/widgetConfig/type`,
        message: `unknown widget config type: ${JSON.stringify(doc.widgetConfig.type)}`,
      });
    }
  }
}

function checkPBLContent(doc: unknown, path: string, errors: ValidationIssue[]): void {
  if (!isObject(doc)) {
    errors.push({ path: path || '/', message: 'pbl content must be an object' });
    return;
  }
  if (doc.type !== 'pbl') {
    errors.push({ path: `${path}/type`, message: 'expected `pbl` content type' });
  }
  if (doc.projectV2 !== undefined && !isPBLProject(doc.projectV2)) {
    errors.push({
      path: `${path}/projectV2`,
      message: '`projectV2` must be a structurally valid PBL project when present',
    });
  }
  if (doc.projectConfig !== undefined && !isObject(doc.projectConfig)) {
    errors.push({
      path: `${path}/projectConfig`,
      message: '`projectConfig` must be an object when present',
    });
  }
}

/**
 * Check the optional pedagogical metadata on slide content (see
 * `./slide-semantics.ts`). Both fields absent is valid — that is every document
 * written before the fields existed. When present: `contentRole` must be a known
 * role, and `contentKind` requires a `contentRole` that lists it as one of its
 * specializations (a role with no specializations accepts no kind at all).
 *
 * This role<->kind pairing is a value-level rule the generated JSON Schema does
 * not express (it checks each field's enum independently), so this function is
 * its authoritative check.
 */
function checkSlideContentSemantics(
  content: Record<string, unknown>,
  path: string,
  errors: ValidationIssue[],
): void {
  const { contentRole, contentKind } = content;
  if (contentRole !== undefined && !isSlideContentRole(contentRole)) {
    errors.push({
      path: `${path}/contentRole`,
      message: `unknown content role: ${JSON.stringify(contentRole)}`,
    });
  }
  if (contentKind === undefined) return;
  if (contentRole === undefined) {
    errors.push({
      path: `${path}/contentKind`,
      message: '`contentKind` requires a `contentRole`',
    });
    return;
  }
  // An unknown role was already reported; its kind can't be judged against it.
  if (!isSlideContentRole(contentRole)) return;
  const allowed: readonly string[] = SLIDE_CONTENT_KINDS_BY_ROLE[contentRole];
  if (typeof contentKind !== 'string' || !allowed.includes(contentKind)) {
    errors.push({
      path: `${path}/contentKind`,
      message:
        allowed.length === 0
          ? `content role ${JSON.stringify(contentRole)} has no content kinds; got ${JSON.stringify(contentKind)}`
          : `content kind ${JSON.stringify(contentKind)} is not valid for content role ${JSON.stringify(contentRole)} (expected one of: ${allowed.join(', ')})`,
    });
  }
}

/**
 * Check a whiteboard episode content (`./whiteboard-episode.ts`): every problem
 * `whiteboardEpisodeIssues` reports, at its path below `path`.
 */
function checkWhiteboardEpisodeContent(
  doc: unknown,
  path: string,
  errors: ValidationIssue[],
): void {
  for (const issue of whiteboardEpisodeIssues(doc)) {
    errors.push({ path: `${path}${issue.path}` || '/', message: issue.message });
  }
}

function checkScene(doc: unknown, path: string, errors: ValidationIssue[]): void {
  if (!isObject(doc)) {
    errors.push({ path: path || '/', message: 'scene must be an object' });
    return;
  }
  reqString(doc, 'id', path, errors);
  reqString(doc, 'stageId', path, errors);
  reqString(doc, 'title', path, errors);
  reqNumber(doc, 'order', path, errors);

  // The scene `type` is bound to its `content` (see `Scene`) for all five
  // persisted kinds owned by the contract.
  const t = doc.type;
  if (!isSceneType(t)) {
    errors.push({
      path: `${path}/type`,
      message: `unknown scene type: ${JSON.stringify(t)}`,
    });
  }

  // Optional Content Unit binding: absent is "unknown" and passes untouched;
  // present, it must be a list of non-empty strings (never repaired).
  if (doc.sourceContentUnitIds !== undefined) {
    const ids = doc.sourceContentUnitIds;
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string' || id === '')) {
      errors.push({
        path: `${path}/sourceContentUnitIds`,
        message: '`sourceContentUnitIds` must be an array of non-empty strings when present',
      });
    }
  }

  const content = doc.content;
  if (!isObject(content)) {
    errors.push({ path: `${path}/content`, message: 'scene `content` must be an object' });
  } else if (isSceneType(t)) {
    if (content.type !== t) {
      errors.push({
        path: `${path}/content/type`,
        message: `content type ${JSON.stringify(content.type)} does not match scene type ${JSON.stringify(t)}`,
      });
    } else if (t === 'slide') {
      if (!isObject(content.canvas)) {
        errors.push({
          path: `${path}/content/canvas`,
          message: 'slide content requires an object `canvas`',
        });
      }
      checkSlideContentSemantics(content, `${path}/content`, errors);
    } else if (t === 'quiz' && !Array.isArray(content.questions)) {
      errors.push({
        path: `${path}/content/questions`,
        message: 'quiz content requires a `questions` array',
      });
    } else if (t === 'interactive') {
      checkInteractiveContent(content, `${path}/content`, errors);
    } else if (t === 'pbl') {
      checkPBLContent(content, `${path}/content`, errors);
    } else if (t === 'whiteboard-episode') {
      checkWhiteboardEpisodeContent(content, `${path}/content`, errors);
    }
  }

  if (doc.actions !== undefined) {
    if (!Array.isArray(doc.actions)) {
      errors.push({ path: `${path}/actions`, message: '`actions` must be an array' });
    } else {
      doc.actions.forEach((a, i) => checkAction(a, `${path}/actions/${i}`, errors));
    }
  }
}

/** Validate a {@link Stage} aggregate (course metadata; scenes are separate). */
export function validateStage(doc: unknown): ValidationResult {
  const errors: ValidationIssue[] = [];
  if (!isObject(doc))
    return { valid: false, errors: [{ path: '/', message: 'stage must be an object' }] };
  reqString(doc, 'id', '', errors);
  reqString(doc, 'name', '', errors);
  reqNumber(doc, 'createdAt', '', errors);
  reqNumber(doc, 'updatedAt', '', errors);
  // Optional language metadata (see `./language.ts`). Both absent is valid —
  // that is every stage written before the fields existed.
  if (doc.language !== undefined && (typeof doc.language !== 'string' || !doc.language.trim())) {
    errors.push({ path: '/language', message: '`language` must be a non-empty string' });
  }
  if (doc.textDirection !== undefined && !isTextDirection(doc.textDirection)) {
    errors.push({
      path: '/textDirection',
      message: `unknown text direction: ${JSON.stringify(doc.textDirection)} (expected "ltr" or "rtl")`,
    });
  }
  // Optional speech metadata. Absent is valid (legacy and non-governed stages).
  if (
    doc.subjectCode !== undefined &&
    (typeof doc.subjectCode !== 'string' || !doc.subjectCode.trim())
  ) {
    errors.push({ path: '/subjectCode', message: '`subjectCode` must be a non-empty string' });
  }
  if (doc.speechReadingMode !== undefined && !isSpeechReadingMode(doc.speechReadingMode)) {
    errors.push({
      path: '/speechReadingMode',
      message: `unknown speech reading mode: ${JSON.stringify(doc.speechReadingMode)} (expected "natural" or "accessible")`,
    });
  }
  // Optional teaching mode (Whiteboard Teaching Mode plan v1.2 S1, WB-C01 / R1-07).
  // Absent is valid (legacy stages and unresolved automatic requests).
  if (
    doc.teachingMode !== undefined &&
    doc.teachingMode !== 'slide' &&
    doc.teachingMode !== 'whiteboard'
  ) {
    errors.push({
      path: '/teachingMode',
      message: `unknown teaching mode: ${JSON.stringify(doc.teachingMode)} (expected "slide" or "whiteboard")`,
    });
  }
  return done(errors);
}

/**
 * Read-side guard for `SpeechAction.audioProvenance`. A malformed provenance
 * never fails validation — it is dropped on read and the audio is treated as
 * legacy. Returns the value when it is an object whose `fingerprint`,
 * `providerId`, `modelId`, `voice` and `preparedDigest` are strings, otherwise
 * `undefined`. Never throws.
 */
export function sanitizeAudioProvenance(value: unknown): SpeechAudioProvenance | undefined {
  if (!isObject(value)) return undefined;
  for (const key of ['fingerprint', 'providerId', 'modelId', 'voice', 'preparedDigest']) {
    if (typeof value[key] !== 'string') return undefined;
  }
  return value as unknown as SpeechAudioProvenance;
}

/** Validate a {@link Scene} aggregate, including its nested content + actions. */
export function validateScene(doc: unknown): ValidationResult {
  const errors: ValidationIssue[] = [];
  checkScene(doc, '', errors);
  return done(errors);
}

/**
 * Validate the optional `contentRole` / `contentKind` pair on its own — the
 * same check `validateScene` applies to slide content. Accepts any object
 * carrying the two fields (slide content, or a producer's draft before it is
 * attached to a scene); an object with neither field is valid.
 */
export function validateSlideContentSemantics(doc: unknown): ValidationResult {
  if (!isObject(doc)) {
    return {
      valid: false,
      errors: [{ path: '/', message: 'slide content semantics must be an object' }],
    };
  }
  const errors: ValidationIssue[] = [];
  checkSlideContentSemantics(doc, '', errors);
  return done(errors);
}

export interface GeneratedSlideSemanticsOptions {
  /**
   * Whether independent practice must already carry its `assistance`. Default
   * `true`. A caller validating a slide BEFORE its separate assistance-authoring
   * step has run passes `false`; the assembled scene is checked with the default.
   */
  requireAssistance?: boolean;
}

/** Slide types that teach: a newly generated one must state its role. */
const INSTRUCTIONAL_SLIDE_TYPES: readonly string[] = ['cover', 'content'];

/**
 * STRICT semantic check for NEWLY GENERATED scene content. It is deliberately
 * separate from the lenient {@link validateSlideContentSemantics} /
 * `validateScene` pair, which must keep accepting every persisted legacy
 * document: nothing here may run on a read path.
 *
 * Slide content:
 * - `canvas.type` is required and must be a known `SlideType`;
 * - an instructional slide (`cover` / `content`) requires a `contentRole`; a
 *   purely structural `contents` / `transition` / `end` slide may omit it;
 * - a role, when present on any slide type, must be known; its `contentKind`
 *   is an OPTIONAL specialization — when present it must be one of the role's
 *   kinds, and it is forbidden on a role that defines none;
 * - `assistance` is an object of non-empty string tiers, allowed only beside a
 *   `practice` / `check_understanding` role, and required (`hint` +
 *   `explanation`) for `practice` / `independent`.
 *
 * Non-slide content must not carry any of the slide-only fields.
 *
 * It only reports — it never assigns, defaults, or repairs a classification.
 */
export function validateGeneratedSlideSemantics(
  doc: unknown,
  options: GeneratedSlideSemanticsOptions = {},
): ValidationResult {
  if (!isObject(doc)) {
    return { valid: false, errors: [{ path: '/', message: 'scene content must be an object' }] };
  }
  const errors: ValidationIssue[] = [];
  if (doc.type !== 'slide') {
    for (const field of ['contentRole', 'contentKind', 'assistance']) {
      if (doc[field] !== undefined) {
        errors.push({
          path: `/${field}`,
          message: `\`${field}\` is slide-only and must not appear on ${JSON.stringify(doc.type)} content`,
        });
      }
    }
    return done(errors);
  }

  const slideType = isObject(doc.canvas) ? doc.canvas.type : undefined;
  if (!isSlideType(slideType)) {
    errors.push({
      path: '/canvas/type',
      message:
        slideType === undefined
          ? 'a generated slide requires a canvas `type`'
          : `unknown slide type: ${JSON.stringify(slideType)}`,
    });
  }

  const { contentRole, contentKind, assistance } = doc;
  if (contentRole === undefined) {
    if (isSlideType(slideType) && INSTRUCTIONAL_SLIDE_TYPES.includes(slideType)) {
      errors.push({
        path: '/contentRole',
        message: `an instructional slide (${slideType}) requires a \`contentRole\``,
      });
    }
  }
  // `contentKind` is an optional specialization: an absent kind is valid for
  // every role. Unknown role, kind without a role, kind outside its role's list.
  checkSlideContentSemantics(doc, '', errors);

  if (assistance !== undefined) {
    if (!slideRoleAllowsAssistance(contentRole)) {
      errors.push({
        path: '/assistance',
        message: `\`assistance\` is only allowed with content role ${SLIDE_ASSISTANCE_ROLES.join(' / ')}`,
      });
    }
    if (!isObject(assistance)) {
      errors.push({ path: '/assistance', message: '`assistance` must be an object' });
    } else {
      const tiers: readonly string[] = SLIDE_ASSISTANCE_TIERS;
      for (const [key, value] of Object.entries(assistance)) {
        if (!tiers.includes(key)) {
          errors.push({ path: `/assistance/${key}`, message: `unknown assistance tier: ${key}` });
        } else if (typeof value !== 'string' || value.trim() === '') {
          errors.push({
            path: `/assistance/${key}`,
            message: `assistance tier \`${key}\` must be a non-empty string`,
          });
        }
      }
      if (Object.keys(assistance).length === 0) {
        errors.push({ path: '/assistance', message: '`assistance` must carry at least one tier' });
      }
    }
  }
  if (
    options.requireAssistance !== false &&
    slideSemanticsRequireAssistance(contentRole, contentKind)
  ) {
    const given = isObject(assistance) ? assistance : {};
    for (const tier of REQUIRED_SLIDE_ASSISTANCE_TIERS) {
      if (typeof given[tier] !== 'string' || given[tier].trim() === '') {
        errors.push({
          path: `/assistance/${tier}`,
          message: `independent practice requires on-demand assistance \`${tier}\``,
        });
      }
    }
  }
  return done(errors);
}

/** Validate a standalone interactive content payload. */
export function validateInteractiveContent(doc: unknown): ValidationResult {
  const errors: ValidationIssue[] = [];
  checkInteractiveContent(doc, '', errors);
  return done(errors);
}

/** Validate a standalone current or legacy PBL content payload. */
export function validatePBLContent(doc: unknown): ValidationResult {
  const errors: ValidationIssue[] = [];
  checkPBLContent(doc, '', errors);
  return done(errors);
}

/** Validate a standalone whiteboard episode content payload (a board program). */
export function validateWhiteboardEpisodeContent(doc: unknown): ValidationResult {
  const errors: ValidationIssue[] = [];
  checkWhiteboardEpisodeContent(doc, '', errors);
  return done(errors);
}

/** Validate a single {@link Action}, including its variant-required fields. */
export function validateAction(doc: unknown): ValidationResult {
  const errors: ValidationIssue[] = [];
  checkAction(doc, '', errors);
  return done(errors);
}

/** Required envelope fields of a runtime session, with their runtime kinds. */
const RUNTIME_SESSION_REQUIRED_FIELDS: Readonly<Record<string, FieldKind>> = {
  id: 'string',
  kind: 'string',
  stageId: 'string',
  learnerKey: 'string',
  status: 'string',
  createdAt: 'string',
  updatedAt: 'string',
};

/**
 * Validate a runtime session envelope (#869). Payloads live on records, so
 * this is a pure envelope check; `kind` is an open string by design.
 */
export function validateRuntimeSession(doc: unknown): ValidationResult {
  const errors: ValidationIssue[] = [];
  if (!isObject(doc)) {
    return { valid: false, errors: [{ path: '/', message: 'runtime session must be an object' }] };
  }
  checkFields(doc, RUNTIME_SESSION_REQUIRED_FIELDS, {}, errors);
  if (typeof doc.status === 'string' && !isRuntimeSessionStatus(doc.status)) {
    errors.push({
      path: '/status',
      message: `unknown session status: ${JSON.stringify(doc.status)}`,
    });
  }
  // `createdAt` / `updatedAt` are documented ISO-8601 strings. The table check
  // above only proves they are strings and, being required, already reports an
  // empty string as non-empty. Refine only a present NON-EMPTY string to the ISO
  // format, so an empty (or wrong-typed) value is reported once — by the table —
  // not twice at the same path.
  if (typeof doc.createdAt === 'string' && doc.createdAt !== '' && !isIsoTimestamp(doc.createdAt)) {
    errors.push({ path: '/createdAt', message: 'expected ISO 8601 `createdAt`' });
  }
  if (typeof doc.updatedAt === 'string' && doc.updatedAt !== '' && !isIsoTimestamp(doc.updatedAt)) {
    errors.push({ path: '/updatedAt', message: 'expected ISO 8601 `updatedAt`' });
  }
  // `runtimeDslVersion` is REQUIRED on a session: sessions are stamped at write
  // time and the runtime line has no unversioned epoch (nothing legitimately
  // predates the runtime envelope), so an absent stamp is a bug — a misrouted
  // legacy document or an unstamped producer write — not legacy data to lift.
  // Kept as its own block (not folded into the required-field table) so an
  // absent stamp gets a specific message and is reported exactly once at
  // `/runtimeDslVersion`. A present stamp must be a well-formed `x.y.z` string:
  // `migrateRuntime`/`runtimeDslVersionOf` throw on a malformed stamp, so
  // accepting a string like `'legacy'` here would only defer the failure to
  // read time.
  if (doc.runtimeDslVersion === undefined) {
    errors.push({
      path: '/runtimeDslVersion',
      message: 'missing `runtimeDslVersion`; runtime sessions are stamped at write time',
    });
  } else if (typeof doc.runtimeDslVersion !== 'string') {
    errors.push({ path: '/runtimeDslVersion', message: 'expected string `runtimeDslVersion`' });
  } else if (!isWellFormedDslVersion(doc.runtimeDslVersion)) {
    errors.push({
      path: '/runtimeDslVersion',
      message: 'malformed `runtimeDslVersion`: expected x.y.z',
    });
  }
  // A session versions on `runtimeDslVersion`; the document line's `dslVersion`
  // is never part of a session's shape. This is the one deliberate exception to
  // the structural-subset rule (unknown fields ignored): a stray sibling stamp
  // is evidence of a misrouted migration, and once stored it makes the envelope
  // ambiguous to the cross-line guard (`migrate`/`migrateRuntime` fail loud on
  // own-stamp-absent + sibling-stamp-present), so reject it at the door.
  if (doc.dslVersion !== undefined) {
    errors.push({
      path: '/dslVersion',
      message:
        'unexpected document-line `dslVersion` on a runtime session; sessions version on `runtimeDslVersion`',
    });
  }
  return done(errors);
}

/** Required envelope fields of a runtime record, with their runtime kinds. */
const RUNTIME_RECORD_REQUIRED_FIELDS: Readonly<Record<string, FieldKind>> = {
  id: 'string',
  sessionId: 'string',
  seq: 'number',
  createdAt: 'string',
};

/** Optional anchor fields of a runtime record, with their runtime kinds. */
const RUNTIME_RECORD_OPTIONAL_FIELDS: Readonly<Record<string, FieldKind>> = {
  sceneId: 'string',
  actionIndex: 'number',
  subAnchor: 'string',
};

/**
 * Validate a runtime record envelope (#869). The payload is app-owned and
 * checked only for presence — per-kind payload validators are injected at
 * the store boundary, exactly like scene-content validators (#860).
 */
export function validateRuntimeRecord(doc: unknown): ValidationResult {
  const errors: ValidationIssue[] = [];
  if (!isObject(doc)) {
    return { valid: false, errors: [{ path: '/', message: 'runtime record must be an object' }] };
  }
  checkFields(doc, RUNTIME_RECORD_REQUIRED_FIELDS, {}, errors);
  checkFields(doc, RUNTIME_RECORD_OPTIONAL_FIELDS, { optional: true }, errors);

  // `seq` is the sole replay ordering key, so it must be a real array-like
  // index. `matchesKind(_, 'number')` above already accepts NaN / Infinity /
  // negative / fractional (all `typeof === 'number'`); narrow to a non-negative
  // integer here so a malformed value can't silently corrupt replay order.
  if (typeof doc.seq === 'number' && !(Number.isInteger(doc.seq) && doc.seq >= 0)) {
    errors.push({ path: '/seq', message: 'expected non-negative integer `seq`' });
  }
  // `actionIndex` is an index into a scene's actions when present: same
  // non-negative-integer rule as `seq` (a wrong-typed value was already flagged
  // by the optional-field check above, so only refine a present number here).
  if (
    typeof doc.actionIndex === 'number' &&
    !(Number.isInteger(doc.actionIndex) && doc.actionIndex >= 0)
  ) {
    errors.push({ path: '/actionIndex', message: 'expected non-negative integer `actionIndex`' });
  }

  // `createdAt` is a documented ISO-8601 string (display metadata; ordering is
  // `seq`). Refine only a present non-empty string to the ISO format; an empty
  // string is already reported once by the required-field table above.
  if (typeof doc.createdAt === 'string' && doc.createdAt !== '' && !isIsoTimestamp(doc.createdAt)) {
    errors.push({ path: '/createdAt', message: 'expected ISO 8601 `createdAt`' });
  }

  // Require a real payload value, not merely the key. `'payload' in doc` would
  // pass an explicit `{ payload: undefined }`; reject that. `null` stays legal —
  // it is a value an app may have deliberately stored.
  if (doc.payload === undefined) {
    errors.push({ path: '/payload', message: 'expected `payload`' });
  }
  return done(errors);
}
