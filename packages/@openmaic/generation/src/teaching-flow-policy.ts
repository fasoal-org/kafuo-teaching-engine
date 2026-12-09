/**
 * Teaching Model Flow position policy — ONE source for the outline prompt and
 * the outline validator.
 *
 * A flow position's scene policy says which scene types, slide types and
 * content roles may fill it, whether a (textbook-grounded) visual is required,
 * and how many outlines it takes. Since g5.v5 the Teaching Model owner authors
 * it on the flow definition item and sends it on the wire
 * (`TeachingFlowEntry.scenePolicy`). Entries from older Teaching Model versions
 * carry none; for them {@link scenePolicyFor} returns the stage-keyed
 * {@link LEGACY_STAGE_SCENE_POLICIES}, which reproduce the rules the validator
 * enforced before policies existed — so a g5.v1–v4 attempt never changes
 * meaning.
 *
 * Everything here is pure: no I/O, no logging, no mutation of inputs.
 */
import {
  SLIDE_CONTENT_ROLES,
  SLIDE_TYPES,
  isSlideContentRole,
  isSlideType,
  type SlideContentRole,
  type StageTeachingMode,
  type SlideType,
} from '@openmaic/dsl';
import { sortDocumentImagesForVision } from './outline-formatters.js';
import type { OutlineDiagnostic } from './outline-diagnostics.js';
import type {
  PdfImage,
  SceneOutline,
  TeachingFlowEntry,
  TeachingScenePolicy,
  TeachingSceneType,
  VisualTeachingNote,
  WidgetType,
} from './outline-types.js';

const SCENE_TYPES: readonly TeachingSceneType[] = ['slide', 'quiz', 'interactive', 'pbl'];
const VISUAL_REQUIREMENTS = ['required', 'source_grounded'] as const;
const CARDINALITIES = ['exactly_one', 'one_or_more'] as const;
const VISUAL_MODES = ['image', 'native'] as const;

/**
 * The rules each known stage key carried before scene policies existed,
 * expressed as policies. Applied ONLY to a flow entry that carries no
 * `scenePolicy`. A stage key absent here has no position rules (only the
 * `teachingStage` carrier and the flow sequence are checked), exactly as before.
 */
export const LEGACY_STAGE_SCENE_POLICIES: Readonly<Record<string, TeachingScenePolicy>> =
  Object.freeze({
    lesson_opener: {
      sceneTypes: ['slide'],
      slideTypes: ['cover'],
      contentRoles: ['orientation'],
      visual: 'required',
      cardinality: 'exactly_one',
    },
    lesson_learning_map: {
      sceneTypes: ['slide'],
      slideTypes: ['content'],
      contentRoles: ['orientation'],
      cardinality: 'exactly_one',
    },
    outcome_visual_explanations: {
      sceneTypes: ['slide'],
      contentRoles: ['explanation'],
      visual: 'source_grounded',
      cardinality: 'one_or_more',
    },
    outcome_check_understanding: { sceneTypes: ['quiz'], cardinality: 'exactly_one' },
    lesson_learning_game: {
      sceneTypes: ['interactive'],
      widgetTypes: ['game'],
      cardinality: 'exactly_one',
    },
  });

/** The policy that governs a flow position: its own, else the legacy stage rules. */
export function scenePolicyFor(
  entry: Pick<TeachingFlowEntry, 'stage' | 'scenePolicy'> | undefined,
): TeachingScenePolicy | undefined {
  if (!entry) return undefined;
  if (entry.scenePolicy) return entry.scenePolicy;
  return Object.prototype.hasOwnProperty.call(LEGACY_STAGE_SCENE_POLICIES, entry.stage)
    ? LEGACY_STAGE_SCENE_POLICIES[entry.stage]
    : undefined;
}

/** True when at least one entry carries an explicit (wire) scene policy. */
export function flowHasScenePolicies(flow: readonly TeachingFlowEntry[] | undefined): boolean {
  return (flow ?? []).some((entry) => entry.scenePolicy !== undefined);
}

// ---------------------------------------------------------------------------
// Wire parsing (the caller's single parse seam maps a thrown Error to its own
// refusal code). Arrays and present keys are kept exactly as received: the
// policy participates in a shared canonical digest.
// ---------------------------------------------------------------------------

function stringList<T extends string>(
  raw: unknown,
  field: string,
  where: string,
  known?: readonly string[],
): T[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error(`${where}.${field} must be a non-empty array`);
  }
  const seen = new Set<string>();
  for (const value of raw) {
    if (typeof value !== 'string' || value.trim() === '') {
      throw new Error(`${where}.${field} must contain non-empty strings`);
    }
    if (known && !known.includes(value)) {
      throw new Error(`${where}.${field} contains unknown value ${JSON.stringify(value)}`);
    }
    if (seen.has(value)) {
      throw new Error(`${where}.${field} lists ${JSON.stringify(value)} more than once`);
    }
    seen.add(value);
  }
  return raw as T[];
}

/**
 * Validate a received scene policy. Throws an `Error` describing the first
 * fault; returns a policy carrying exactly the received keys and values.
 */
export function parseTeachingScenePolicy(raw: unknown, where: string): TeachingScenePolicy {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${where} must be an object`);
  }
  const record = raw as Record<string, unknown>;
  const allowedKeys = [
    'sceneTypes',
    'slideTypes',
    'contentRoles',
    'widgetTypes',
    'visual',
    'cardinality',
  ];
  for (const key of Object.keys(record)) {
    if (!allowedKeys.includes(key)) {
      throw new Error(`${where} has an unknown field ${JSON.stringify(key)}`);
    }
  }
  const sceneTypes = stringList<TeachingSceneType>(
    record.sceneTypes,
    'sceneTypes',
    where,
    SCENE_TYPES,
  );
  if (!(CARDINALITIES as readonly unknown[]).includes(record.cardinality)) {
    throw new Error(`${where}.cardinality must be one of: ${CARDINALITIES.join(', ')}`);
  }
  const policy: TeachingScenePolicy = {
    sceneTypes,
    cardinality: record.cardinality as TeachingScenePolicy['cardinality'],
  };
  const slideOnly = (field: string) => {
    if (!sceneTypes.includes('slide')) {
      throw new Error(`${where}.${field} requires "slide" in sceneTypes`);
    }
  };
  if (record.slideTypes !== undefined) {
    slideOnly('slideTypes');
    policy.slideTypes = stringList<SlideType>(record.slideTypes, 'slideTypes', where, SLIDE_TYPES);
  }
  if (record.contentRoles !== undefined) {
    slideOnly('contentRoles');
    policy.contentRoles = stringList<SlideContentRole>(
      record.contentRoles,
      'contentRoles',
      where,
      SLIDE_CONTENT_ROLES,
    );
  }
  if (record.widgetTypes !== undefined) {
    if (!sceneTypes.includes('interactive')) {
      throw new Error(`${where}.widgetTypes requires "interactive" in sceneTypes`);
    }
    policy.widgetTypes = stringList<WidgetType>(record.widgetTypes, 'widgetTypes', where);
  }
  if (record.visual !== undefined) {
    slideOnly('visual');
    if (!(VISUAL_REQUIREMENTS as readonly unknown[]).includes(record.visual)) {
      throw new Error(`${where}.visual must be one of: ${VISUAL_REQUIREMENTS.join(', ')}`);
    }
    policy.visual = record.visual as TeachingScenePolicy['visual'];
  }
  // Re-assemble in the received key order so the policy re-serializes exactly.
  const ordered: Record<string, unknown> = {};
  for (const key of Object.keys(record))
    ordered[key] = (policy as unknown as Record<string, unknown>)[key];
  return ordered as unknown as TeachingScenePolicy;
}

// ---------------------------------------------------------------------------
// Prompt rendering
// ---------------------------------------------------------------------------

/** The policy as one compact line for the outline prompt's flow table. */
function flowSceneTypes(policy: TeachingScenePolicy, teachingMode?: StageTeachingMode) {
  return policy.sceneTypes.map((type) =>
    type === 'slide' && teachingMode === 'whiteboard' ? 'whiteboard-episode' : type,
  );
}

export function describeScenePolicy(
  policy: TeachingScenePolicy,
  teachingMode?: StageTeachingMode,
): string {
  const whiteboard = teachingMode === 'whiteboard';
  const parts = [`type: ${flowSceneTypes(policy, teachingMode).join(' or ')}`];
  if (policy.widgetTypes?.length) parts.push(`widgetType: ${policy.widgetTypes.join(' or ')}`);
  if (!whiteboard && policy.slideTypes?.length)
    parts.push(`slideType: ${policy.slideTypes.join(' or ')}`);
  if (policy.contentRoles?.length) {
    parts.push(
      `${whiteboard ? 'teachingRole' : 'contentRole'}: one of ${policy.contentRoles.join(', ')}`,
    );
  }
  if (policy.visual === 'required') {
    parts.push(
      whiteboard
        ? 'boardNeeds: meaningful board use required'
        : 'visual: required (image or native)',
    );
  }
  if (policy.visual === 'source_grounded') {
    parts.push(
      whiteboard
        ? 'boardNeeds: board use grounded in the textbook'
        : 'visual: textbook-grounded (required)',
    );
  }
  parts.push(`outlines: ${policy.cardinality === 'exactly_one' ? 'exactly one' : 'one or more'}`);
  return parts.join(' | ');
}

// ---------------------------------------------------------------------------
// Deterministic textbook-visual completion (machine repair)
// ---------------------------------------------------------------------------

/** Diagnostic code recorded when a textbook-grounded visual carrier is completed. */
export const SOURCE_VISUAL_NORMALIZED = 'SOURCE_VISUAL_NORMALIZED';

function positionPolicy(
  outline: SceneOutline,
  flow: readonly TeachingFlowEntry[],
): { policy: TeachingScenePolicy | undefined; entry: TeachingFlowEntry | undefined } {
  const position = outline.teachingStage;
  if (
    !position ||
    !Number.isInteger(position.flowIndex) ||
    position.flowIndex < 0 ||
    position.flowIndex >= flow.length ||
    flow[position.flowIndex]!.stage !== position.key
  ) {
    return { policy: undefined, entry: undefined };
  }
  const entry = flow[position.flowIndex]!;
  return { policy: scenePolicyFor(entry), entry };
}

/** Diagnostic code recorded when a structural slide's disallowed `contentRole` is dropped. */
export const STRUCTURAL_CONTENT_ROLE_DROPPED = 'STRUCTURAL_CONTENT_ROLE_DROPPED';

/** Slides that frame the lesson and teach nothing themselves. */
const STRUCTURAL_SLIDE_TYPES: readonly string[] = ['contents', 'transition', 'end'];

/**
 * g5.v10 (quality plan W4, 15 Nov 2026): the visual rules of a learner-first run.
 * Present only on g5.v10; every other run keeps the rules below unchanged.
 * - A part opener or contents slide needs no visual at all (the summary `end` slide
 *   keeps the usual rules).
 * - A slide that cites only exercise units is never forced to show a book image
 *   (item 208 slide 26 showed the circle patterns of items the lesson skips).
 * - A unit's book image is required once per lesson, not on every slide citing it
 *   (item 208 slide 5 had to take the 54-segment answer figure).
 */
export interface LearnerFirstVisualOptions {
  /** The book's exercise units («تمارين»), as Content Unit ids. */
  exerciseUnitIds: readonly string[];
}

/**
 * The slides the learner-first rules treat as teaching nothing: a part opener
 * (transition) and a contents slide. An `end` slide is the lesson's summary
 * (contentRole summary), so it keeps its content, source text and visual rules
 * (item 208's summary showed only its title, 15 Nov 2026).
 */
const LEARNER_FIRST_FRAME_SLIDE_TYPES: readonly string[] = ['contents', 'transition'];

export function isLearnerFirstFrameSlide(
  outline: Pick<SceneOutline, 'type' | 'slideType'>,
): boolean {
  return (
    outline.type === 'slide' && LEARNER_FIRST_FRAME_SLIDE_TYPES.includes(String(outline.slideType))
  );
}

/** A v10 slide that cites only exercise units: it never has to show a book image. */
function citesOnlyExercises(
  outline: SceneOutline,
  options: LearnerFirstVisualOptions | undefined,
): boolean {
  if (!options) return false;
  const cited = (outline.sourceContentUnitIds ?? []).map(String);
  const exercises = new Set(options.exerciseUnitIds.map(String));
  return cited.length > 0 && cited.every((id) => exercises.has(id));
}

/**
 * A structural slide (contents, transition, end) needs no content role: it gets
 * the structural guidance whatever the role. When the planner nevertheless gave
 * it a role its position does not allow — lesson 306's part transitions came
 * back as `orientation` — the role (and any kind) is dropped and recorded,
 * instead of pausing the whole run on `CONTENT_ROLE_NOT_ALLOWED`. A content
 * slide with a disallowed role is left alone: validation still reports it.
 */
export function dropStructuralSlideRoles(
  outlines: readonly SceneOutline[],
  flow: readonly TeachingFlowEntry[],
): { outlines: SceneOutline[]; repairs: OutlineDiagnostic[] } {
  const repairs: OutlineDiagnostic[] = [];
  const normalized = outlines.map((outline, index) => {
    if (outline.type !== 'slide' || !STRUCTURAL_SLIDE_TYPES.includes(String(outline.slideType))) {
      return outline;
    }
    const { policy } = positionPolicy(outline, flow);
    if (
      !policy?.contentRoles ||
      !isSlideContentRole(outline.contentRole) ||
      policy.contentRoles.includes(outline.contentRole)
    ) {
      return outline;
    }
    const { contentRole, contentKind: _droppedKind, ...rest } = outline;
    repairs.push({
      code: STRUCTURAL_CONTENT_ROLE_DROPPED,
      disposition: 'repaired',
      outlineIndex: index,
      ...(outline.id ? { outlineId: outline.id } : {}),
      field: 'contentRole',
      previousValue: contentRole,
      message: `contentRole ${JSON.stringify(contentRole)} was dropped from ${outline.slideType} slide: a structural slide needs no content role and this position does not allow it`,
    });
    return rest as SceneOutline;
  });
  return { outlines: normalized, repairs };
}

/**
 * Deterministically complete the textbook-visual carrier of every outline at a
 * `visual: source_grounded` position, without ever choosing an image for the
 * planner: the planner's own linked selection is kept (`visualPlan: image`, with
 * unlinked extras and their notes dropped); a slide with no linked image at all
 * gets a native diagram; AI image requests are dropped. A slide that has a
 * linked image but selected none is left as planned, so validation reports
 * `SOURCE_VISUAL_NOT_SELECTED` and the planner re-plans it — the image a slide
 * shows is the one its plan and narration were written for. Each change is
 * recorded as a `repaired` diagnostic; validation still enforces the result.
 */
export function normalizeSourceGroundedVisuals(
  outlines: readonly SceneOutline[],
  flow: readonly TeachingFlowEntry[],
  sourceImages: readonly PdfImage[],
  options: { learnerFirstVisuals?: LearnerFirstVisualOptions } = {},
): { outlines: SceneOutline[]; repairs: OutlineDiagnostic[] } {
  const orderedImages = sortDocumentImagesForVision([...sourceImages]);
  const imageById = new Map(orderedImages.map((image) => [image.id, image] as const));
  const repairs: OutlineDiagnostic[] = [];
  const v10 = options.learnerFirstVisuals;
  const linkedOf = (outline: SceneOutline) => {
    const contentUnitIds = new Set(outline.sourceContentUnitIds ?? []);
    return orderedImages.filter((image) =>
      (image.sourceContentUnitIds ?? []).some((id) => contentUnitIds.has(id)),
    );
  };
  /**
   * The images an outline keeps after the v10 strips below (a part opener or contents
   * slide keeps none, an exercise-only slide none of its own units'). "Shown elsewhere" is read from
   * these, so normalisation and validation agree (review HIGH-1).
   */
  const keptImages = (outline: SceneOutline): string[] => {
    const suggested = (outline.suggestedImageIds ?? []).filter((id) => imageById.has(id));
    if (!v10 || outline.type !== 'slide') return suggested;
    if (isLearnerFirstFrameSlide(outline)) return [];
    if (!citesOnlyExercises(outline, v10)) return suggested;
    const linked = linkedOf(outline);
    return suggested.filter((id) => !linked.some((image) => image.id === id));
  };
  const selectedAnywhere = new Set(outlines.flatMap(keptImages));

  const normalized = outlines.map((outline, index) => {
    const { policy, entry } = positionPolicy(outline, flow);
    if (outline.type !== 'slide' || policy?.visual !== 'source_grounded') return outline;

    // W4 (g5.v10): a part opener or contents slide shows no visual; its plan's visual and
    // any AI image request are dropped (an `end` summary slide keeps its visual).
    if (v10 && isLearnerFirstFrameSlide(outline)) {
      const aiImages = (outline.mediaGenerations ?? []).some((request) => request.type === 'image');
      if (!outline.visualPlan && !outline.suggestedImageIds?.length && !aiImages) return outline;
      const {
        visualPlan: _droppedPlan,
        suggestedImageIds: _droppedIds,
        imagePlans: _droppedImagePlans,
        mediaGenerations: _droppedMedia,
        ...bare
      } = outline;
      const otherMedia = (outline.mediaGenerations ?? []).filter(
        (request) => request.type !== 'image',
      );
      if (otherMedia.length > 0) (bare as SceneOutline).mediaGenerations = otherMedia;
      repairs.push({
        code: SOURCE_VISUAL_NORMALIZED,
        disposition: 'repaired',
        outlineIndex: index,
        outlineId: outline.id,
        field: 'visualPlan',
        previousValue: {
          visualPlan: outline.visualPlan ?? null,
          suggestedImageIds: outline.suggestedImageIds ?? [],
        },
        message: `a ${outline.slideType} slide teaches nothing, so its visual was dropped (g5.v10)`,
        ...(entry ? { flowIndex: outline.teachingStage!.flowIndex, stage: entry.stage } : {}),
      });
      return bare as SceneOutline;
    }

    const linked = linkedOf(outline);
    // W4 (g5.v10): an exercise slide shows no book image of its unit — the image
    // belongs to the whole exercise list, not to the exercises the lesson selected
    // (item 208 slide 26). A unit's image another slide already shows is not forced
    // here again.
    const exerciseOnly = v10 !== undefined && citesOnlyExercises(outline, v10);
    const suggested = keptImages(outline);
    const linkedChosenHere = linked.some((image) => suggested.includes(image.id));
    const relaxed =
      v10 !== undefined &&
      !linkedChosenHere &&
      (exerciseOnly || linked.some((image) => selectedAnywhere.has(image.id)));
    const grounded = relaxed ? [] : linked;
    const selectedGrounded = suggested.filter((id) => grounded.some((image) => image.id === id));
    const nonImageMedia = (outline.mediaGenerations ?? []).filter(
      (request) => request.type !== 'image',
    );
    const {
      mediaGenerations: _discardedMedia,
      suggestedImageIds: _discardedIds,
      imagePlans: _discardedPlans,
      ...rest
    } = outline;
    const withoutAiImages: SceneOutline = {
      ...outline,
      ...(nonImageMedia.length > 0 ? { mediaGenerations: nonImageMedia } : {}),
    };
    if (nonImageMedia.length === 0) delete withoutAiImages.mediaGenerations;

    let next: SceneOutline;
    if (grounded.length > 0 && selectedGrounded.length === 0) {
      // A linked image exists but the planner chose none: never swap one in.
      next = withoutAiImages;
    } else {
      const selectedBookImages = selectedGrounded.length ? selectedGrounded : suggested;
      const imagePlans = (outline.imagePlans ?? []).filter((plan) =>
        selectedBookImages.includes(plan.imageId),
      );
      const mode = selectedBookImages.length > 0 ? 'image' : 'native';
      next = {
        ...rest,
        visualPlan: {
          mode,
          ...(mode === 'native' && outline.visualPlan?.diagram
            ? { diagram: outline.visualPlan.diagram }
            : {}),
        },
        ...(selectedBookImages.length > 0 ? { suggestedImageIds: selectedBookImages } : {}),
        ...(imagePlans.length > 0 ? { imagePlans } : {}),
        ...(nonImageMedia.length > 0 ? { mediaGenerations: nonImageMedia } : {}),
      };
    }

    const changed =
      outline.visualPlan?.mode !== next.visualPlan?.mode ||
      JSON.stringify(outline.suggestedImageIds ?? []) !==
        JSON.stringify(next.suggestedImageIds ?? []) ||
      (outline.mediaGenerations?.length ?? 0) !== (next.mediaGenerations?.length ?? 0);
    if (changed) {
      repairs.push({
        code: SOURCE_VISUAL_NORMALIZED,
        disposition: 'repaired',
        outlineIndex: index,
        outlineId: outline.id,
        field: 'visualPlan',
        previousValue: {
          visualPlan: outline.visualPlan ?? null,
          suggestedImageIds: outline.suggestedImageIds ?? [],
          aiImageRequests: (outline.mediaGenerations ?? []).filter((r) => r.type === 'image')
            .length,
        },
        message:
          next === withoutAiImages
            ? 'AI image requests were removed; the textbook visual linked to this slide is chosen by its planner'
            : next.suggestedImageIds?.length
              ? `the textbook visual ${next.suggestedImageIds.join(', ')} linked to this slide's Content Units was selected as its visual; AI image requests were removed`
              : 'no textbook visual is linked to this slide, so a native diagram built from the source content is planned; AI image requests were removed',
        ...(entry ? { flowIndex: outline.teachingStage!.flowIndex, stage: entry.stage } : {}),
      });
    }
    return next;
  });
  return { outlines: normalized, repairs };
}

// ---------------------------------------------------------------------------
// Flow diagnostics (admin-correctable)
// ---------------------------------------------------------------------------

function sceneTypesPhrase(policy: TeachingScenePolicy, teachingMode?: StageTeachingMode): string {
  const types = flowSceneTypes(policy, teachingMode)
    .map((type) =>
      type === 'interactive' && policy.widgetTypes?.length === 1
        ? `interactive ${policy.widgetTypes[0]}`
        : type,
    )
    .join(' or ');
  return policy.cardinality === 'exactly_one' ? `exactly one ${types}` : `${types} scenes`;
}

/**
 * Every Teaching Model Flow violation of a candidate outline list, as
 * admin-correctable diagnostics, in outline order then flow order:
 *
 * - the `teachingStage` carrier: present, in range, and naming the stage at
 *   that index;
 * - the position's scene policy ({@link scenePolicyFor}): scene type, widget
 *   type, slide type, content role (a MISSING or unknown role is reported by the
 *   slide-semantics contract, not twice here), and the visual requirement;
 * - once every carrier is valid: the exact ordered coverage of the flow (no
 *   gap, no reorder, no re-entry) and each `exactly_one` position's count.
 *
 * Run {@link normalizeSourceGroundedVisuals} first so a deterministic carrier
 * completion is not reported as a violation.
 */
export function teachingFlowDiagnostics(
  outlines: readonly SceneOutline[],
  flow: readonly TeachingFlowEntry[],
  sourceImages: readonly PdfImage[] = [],
  options: {
    learnerFirstVisuals?: LearnerFirstVisualOptions;
    teachingMode?: StageTeachingMode;
  } = {},
): OutlineDiagnostic[] {
  const v10 = options.learnerFirstVisuals;
  const diagnostics: OutlineDiagnostic[] = [];
  // Textbook images some slide already shows: a unit split over several slides
  // shows its image once, on the slide it illustrates (lesson 306's check 4025).
  const selectedImageIds = new Set(outlines.flatMap((outline) => outline.suggestedImageIds ?? []));
  if (outlines.length === 0) {
    return [
      {
        code: 'NO_OUTLINES',
        disposition: 'admin_correctable',
        message: `no outlines were returned for a ${flow.length}-position Teaching Model Flow`,
      },
    ];
  }
  const flowIndices = flow.map((_, index) => index);
  let carriersValid = true;
  const indices: number[] = [];
  const countByFlowIndex = new Map<number, number>();

  for (const [outlineIndex, outline] of outlines.entries()) {
    const label = `outline #${outlineIndex + 1} (${JSON.stringify(outline.id)})`;
    const base = {
      disposition: 'admin_correctable' as const,
      outlineIndex,
      ...(outline.id ? { outlineId: outline.id } : {}),
    };
    const position = outline.teachingStage;
    if (!position) {
      carriersValid = false;
      diagnostics.push({
        ...base,
        code: 'TEACHING_STAGE_MISSING',
        field: 'teachingStage',
        allowedValues: flowIndices,
        message: `${label} must carry teachingStage copied from the authoritative Teaching Model Flow`,
      });
      continue;
    }
    if (
      !Number.isInteger(position.flowIndex) ||
      position.flowIndex < 0 ||
      position.flowIndex >= flow.length
    ) {
      carriersValid = false;
      diagnostics.push({
        ...base,
        code: 'TEACHING_STAGE_INVALID',
        field: 'teachingStage',
        allowedValues: flowIndices,
        message: `${label} has flowIndex ${String(position.flowIndex)} outside 0..${flow.length - 1}`,
      });
      continue;
    }
    const entry = flow[position.flowIndex]!;
    if (position.key !== entry.stage) {
      carriersValid = false;
      diagnostics.push({
        ...base,
        code: 'TEACHING_STAGE_MISMATCH',
        field: 'teachingStage',
        allowedValues: flowIndices,
        flowIndex: position.flowIndex,
        message: `${label} has teachingStage.key ${JSON.stringify(position.key)} but flow[${position.flowIndex}].stage is ${JSON.stringify(entry.stage)}`,
      });
      continue;
    }
    indices.push(position.flowIndex);
    countByFlowIndex.set(position.flowIndex, (countByFlowIndex.get(position.flowIndex) ?? 0) + 1);

    const policy = scenePolicyFor(entry);
    if (outline.type === 'slide') {
      diagnostics.push(
        ...visualTeachingNoteDiagnostics(
          outline,
          label,
          { ...base, flowIndex: position.flowIndex, stage: entry.stage },
          // W4 (g5.v10, review MED-2): a slide that only solves exercises shows its
          // working, not a diagram, so its native visual needs no diagram note.
          policy?.visual === 'source_grounded' &&
            !(v10 && citesOnlyExercises(outline, v10) && !outline.visualPlan?.diagram),
        ),
      );
    }
    if (!policy) continue;
    const at = { ...base, flowIndex: position.flowIndex, stage: entry.stage };

    const sceneTypes = flowSceneTypes(policy, options.teachingMode);
    if (!sceneTypes.some((type) => type === outline.type)) {
      diagnostics.push({
        ...at,
        code: 'SCENE_TYPE_NOT_ALLOWED',
        field: 'type',
        allowedValues: sceneTypes,
        message: `${label} covers ${entry.stage} but has type ${JSON.stringify(outline.type)}; this stage requires ${sceneTypesPhrase(policy, options.teachingMode)}`,
      });
      continue;
    }
    if (
      outline.type === 'interactive' &&
      policy.widgetTypes &&
      !policy.widgetTypes.includes(outline.widgetType as WidgetType)
    ) {
      diagnostics.push({
        ...at,
        code: 'WIDGET_TYPE_NOT_ALLOWED',
        field: 'widgetType',
        allowedValues: [...policy.widgetTypes],
        message: `${label} covers ${entry.stage} but has widgetType ${JSON.stringify(outline.widgetType ?? null)}; this stage requires ${sceneTypesPhrase(policy)}`,
      });
    }
    if (outline.type === 'whiteboard-episode') {
      if (
        policy.contentRoles &&
        isSlideContentRole(outline.teachingRole) &&
        !policy.contentRoles.includes(outline.teachingRole)
      ) {
        diagnostics.push({
          ...at,
          code: 'TEACHING_ROLE_NOT_ALLOWED',
          field: 'teachingRole',
          allowedValues: [...policy.contentRoles],
          message: `${label} covers ${entry.stage} with teachingRole ${JSON.stringify(outline.teachingRole)}, which this position does not allow; choose one of: ${policy.contentRoles.join(', ')}`,
        });
      }
      if (policy.visual && !outline.boardNeeds?.length) {
        diagnostics.push({
          ...at,
          code: 'BOARD_NEEDS_REQUIRED',
          field: 'boardNeeds',
          message: `${label} covers ${entry.stage}, which requires planned board work`,
        });
      }
      continue;
    }
    if (outline.type !== 'slide') continue;

    if (
      policy.slideTypes &&
      isSlideType(outline.slideType) &&
      !policy.slideTypes.includes(outline.slideType)
    ) {
      diagnostics.push({
        ...at,
        code: 'SLIDE_TYPE_NOT_ALLOWED',
        field: 'slideType',
        allowedValues: [...policy.slideTypes],
        message: `${label} covers ${entry.stage} with slideType ${JSON.stringify(outline.slideType)}; this position allows slideType ${policy.slideTypes.join(' or ')}`,
      });
    }
    if (
      policy.contentRoles &&
      isSlideContentRole(outline.contentRole) &&
      !policy.contentRoles.includes(outline.contentRole)
    ) {
      diagnostics.push({
        ...at,
        code: 'CONTENT_ROLE_NOT_ALLOWED',
        field: 'contentRole',
        allowedValues: [...policy.contentRoles],
        message: `${label} covers ${entry.stage} with contentRole ${JSON.stringify(outline.contentRole)}, which this position does not allow; choose one of: ${policy.contentRoles.join(', ')}`,
      });
    }
    // W4 (g5.v10): a part opener or contents slide teaches nothing and needs no visual.
    if (v10 && isLearnerFirstFrameSlide(outline)) continue;
    if (policy.visual) {
      const mode = outline.visualPlan?.mode;
      if (mode !== 'image' && mode !== 'native') {
        diagnostics.push({
          ...at,
          code: 'VISUAL_REQUIRED',
          field: 'visualPlan',
          allowedValues: [...VISUAL_MODES],
          message: `${label} covers ${entry.stage}, which requires a meaningful visual; visualPlan.mode must be "image" or "native"`,
        });
      }
    }
    if (policy.visual === 'source_grounded') {
      diagnostics.push(
        ...sourceGroundedVisualDiagnostics(outline, label, at, sourceImages, selectedImageIds, v10),
      );
    }
  }

  if (!carriersValid) return diagnostics;

  const collapsed = indices.filter((value, index) => index === 0 || value !== indices[index - 1]);
  if (
    collapsed.length !== flowIndices.length ||
    collapsed.some((value, index) => value !== flowIndices[index])
  ) {
    diagnostics.push({
      code: 'FLOW_SEQUENCE_INVALID',
      disposition: 'admin_correctable',
      field: 'teachingStage',
      allowedValues: flowIndices,
      message: `outline teachingStage sequence must cover the exact flow in order (collapsed [${collapsed.join(', ')}], expected [${flowIndices.join(', ')}])`,
    });
  }
  for (const [flowIndex, entry] of flow.entries()) {
    const policy = scenePolicyFor(entry);
    if (policy?.cardinality === 'exactly_one' && countByFlowIndex.get(flowIndex) !== 1) {
      diagnostics.push({
        code: 'POSITION_CARDINALITY',
        disposition: 'admin_correctable',
        field: 'teachingStage',
        flowIndex,
        stage: entry.stage,
        message: `flow[${flowIndex}] stage ${JSON.stringify(entry.stage)} requires exactly one outline, received ${countByFlowIndex.get(flowIndex) ?? 0}`,
      });
    }
  }
  return diagnostics;
}

/** Diagnostic code: a selected image, or a planned native diagram, has no teaching note. */
export const VISUAL_TEACHING_NOTE_MISSING = 'VISUAL_TEACHING_NOTE_MISSING';

function isTeachingNote(note: unknown): note is VisualTeachingNote {
  const candidate = note as Partial<VisualTeachingNote> | null | undefined;
  return (
    typeof candidate?.shows === 'string' &&
    candidate.shows.trim() !== '' &&
    typeof candidate.teachingPoint === 'string' &&
    candidate.teachingPoint.trim() !== ''
  );
}

/**
 * The planner delivers every visual with its own teaching note, so the canvas
 * and the narration explain the visual the slide actually shows: exactly one
 * complete `imagePlans` entry per selected image (and none for an image the
 * slide does not show), and — at a textbook-grounded position — a
 * `visualPlan.diagram` note for a native diagram.
 */
function visualTeachingNoteDiagnostics(
  outline: SceneOutline,
  label: string,
  at: Pick<OutlineDiagnostic, 'disposition' | 'outlineIndex' | 'outlineId' | 'flowIndex' | 'stage'>,
  sourceGrounded: boolean,
): OutlineDiagnostic[] {
  const diagnostics: OutlineDiagnostic[] = [];
  const ids = outline.suggestedImageIds ?? [];
  const plans: unknown[] = Array.isArray(outline.imagePlans) ? outline.imagePlans : [];
  const planIds = plans.map((plan) => (plan as { imageId?: unknown } | null)?.imageId);
  const incomplete = ids.filter((id) => {
    const matching = plans.filter((_, index) => planIds[index] === id);
    return matching.length !== 1 || !isTeachingNote(matching[0]);
  });
  const orphaned = planIds.filter((id) => typeof id !== 'string' || !ids.includes(id));
  if (incomplete.length > 0 || orphaned.length > 0) {
    diagnostics.push({
      ...at,
      code: VISUAL_TEACHING_NOTE_MISSING,
      field: 'imagePlans',
      allowedValues: [...ids],
      message: [
        `${label} must carry exactly one imagePlans entry { imageId, shows, teachingPoint } per selected image`,
        ...(incomplete.length > 0 ? [`missing or incomplete for ${incomplete.join(', ')}`] : []),
        ...(orphaned.length > 0
          ? [`no selected image for ${orphaned.map((id) => String(id)).join(', ')}`]
          : []),
      ].join('; '),
    });
  }
  if (
    sourceGrounded &&
    outline.visualPlan?.mode === 'native' &&
    !isTeachingNote(outline.visualPlan.diagram)
  ) {
    diagnostics.push({
      ...at,
      code: VISUAL_TEACHING_NOTE_MISSING,
      field: 'visualPlan',
      message: `${label} plans a native diagram but visualPlan.diagram { shows, teachingPoint } is missing or incomplete`,
    });
  }
  return diagnostics;
}

function sourceGroundedVisualDiagnostics(
  outline: SceneOutline,
  label: string,
  at: Pick<OutlineDiagnostic, 'disposition' | 'outlineIndex' | 'outlineId' | 'flowIndex' | 'stage'>,
  sourceImages: readonly PdfImage[],
  selectedElsewhere: ReadonlySet<string> = new Set(),
  v10?: LearnerFirstVisualOptions,
): OutlineDiagnostic[] {
  const stage = at.stage;
  if (outline.mediaGenerations?.some((request) => request.type === 'image')) {
    return [
      {
        ...at,
        code: 'AI_IMAGE_NOT_ALLOWED',
        field: 'mediaGenerations',
        message: `${label} covers ${stage} but requests an AI-generated image; its visual must come from the authoritative textbook, or be a native diagram grounded only in the textbook content`,
      },
    ];
  }
  const contentUnitIds = new Set(outline.sourceContentUnitIds ?? []);
  // W4 (g5.v10): an exercise slide is never required to show its unit's book image.
  const groundedBookImages = citesOnlyExercises(outline, v10)
    ? []
    : sourceImages.filter((image) =>
        (image.sourceContentUnitIds ?? []).some((id) => contentUnitIds.has(id)),
      );
  const suggested = new Set(outline.suggestedImageIds ?? []);
  const selectedBookImages = sourceImages.filter((image) => suggested.has(image.id));
  // Another slide on the same unit already shows its image: this one may use a
  // native diagram (or another selected image) and is checked as such below.
  // W4 (g5.v10): once per lesson — one of the unit's images shown elsewhere is enough.
  const notChosenHere = !groundedBookImages.some((image) => suggested.has(image.id));
  const shownElsewhere =
    groundedBookImages.length > 0 &&
    notChosenHere &&
    (v10
      ? groundedBookImages.some((image) => selectedElsewhere.has(image.id))
      : groundedBookImages.every((image) => selectedElsewhere.has(image.id)));
  if (groundedBookImages.length > 0 && !shownElsewhere) {
    const selectedGrounded = groundedBookImages.some((image) => suggested.has(image.id));
    if (outline.visualPlan?.mode !== 'image' || !selectedGrounded) {
      return [
        {
          ...at,
          code: 'SOURCE_VISUAL_NOT_SELECTED',
          field: 'suggestedImageIds',
          allowedValues: groundedBookImages.map((image) => image.id),
          message: `${label} has a textbook visual linked to the same Content Unit but did not select it; set visualPlan.mode "image" and include at least one matching id in suggestedImageIds`,
        },
      ];
    }
  } else if (selectedBookImages.length > 0) {
    if (outline.visualPlan?.mode !== 'image') {
      return [
        {
          ...at,
          code: 'VISUAL_MODE_MISMATCH',
          field: 'visualPlan',
          allowedValues: ['image'],
          message: `${label} selected a textbook visual but visualPlan.mode is not "image"`,
        },
      ];
    }
  } else if (outline.visualPlan?.mode !== 'native') {
    return [
      {
        ...at,
        code: 'VISUAL_MODE_MISMATCH',
        field: 'visualPlan',
        allowedValues: ['native'],
        message: `${label} has no selected textbook visual; use visualPlan.mode "native" so the slide is visualised only from its authoritative source content`,
      },
    ];
  }
  return [];
}

/**
 * Narrow the allowed values of semantics diagnostics (`contentRole`,
 * `slideType`) to what the outline's flow position permits, so a person is
 * offered only values that can pass. Diagnostics without a valid position are
 * returned unchanged.
 */
export function narrowDiagnosticsToPositionPolicy(
  diagnostics: readonly OutlineDiagnostic[],
  outlines: readonly SceneOutline[],
  flow: readonly TeachingFlowEntry[],
): OutlineDiagnostic[] {
  return diagnostics.map((diagnostic) => {
    if (diagnostic.outlineIndex === undefined) return diagnostic;
    const outline = outlines[diagnostic.outlineIndex];
    if (!outline) return diagnostic;
    const { policy } = positionPolicy(outline, flow);
    if (diagnostic.field === 'contentRole' && policy?.contentRoles) {
      return { ...diagnostic, allowedValues: [...policy.contentRoles] };
    }
    if (diagnostic.field === 'slideType' && policy?.slideTypes) {
      return { ...diagnostic, allowedValues: [...policy.slideTypes] };
    }
    return diagnostic;
  });
}
