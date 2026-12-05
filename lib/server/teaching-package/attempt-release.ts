/**
 * GTP DG1-WP3 T6 (D3, D5, D6, D7): learner withholding of held activities, from the T3
 * detector (`attempt-boundary.ts`) and the backend's release record (migration 354, read
 * over the signed channel). Design: `docs/frds/kafuo-global-teaching-performance-dg1-wp3-
 * t5-release-design-2026-12-04.md` §2–§4.
 *
 * Pure: no I/O. The persistence route, the media route and Help call it.
 *
 * - **Who is held.** Every detector candidate (`one-slide-check`, `exercise-solution`,
 *   `slide-try`, independent attempt) whose class is not `not-applicable` and whose
 *   activity the backend has not released.
 * - **What a held scene keeps.** `clean` + `separable`: the pre-release actions, the item and
 *   decoration elements; every protected element becomes a same-box placeholder (layout
 *   kept, no text, no `src`). Fully protected: only the clean item reading (D3) and the
 *   decoration; the canvas waits behind the items card. The scene carries an
 *   `attemptBoundary` marker (additive) naming the activity, the card text and the approved
 *   release events (DEC-04 a).
 * - **Release events honoured (DEC-04 a, T8).** `verified_attempt` for an exercise solution;
 *   `show_solution` for a one-slide check or a slide pause-and-try on a **MATH** Stage. A
 *   release with any other pairing is ignored (still held). A held activity with no approved
 *   event (a non-MATH check or pause-and-try) stays held: unconfident → protected
 *   (condition 4); queued for the owner (run log R-14x).
 */
import { projectActionsFor } from '@/lib/delivery/visual-action-compatibility';
import type { SceneAttemptBoundary } from '@/lib/server/teaching-package/attempt-boundary';

const NO_VISUAL_CAPABILITIES: ReadonlySet<string> = new Set();

export const ATTEMPT_RELEASE_CAPABILITY = 'attempt_release_v1';
/** A client declares capabilities here (comma separated). It never authorizes by itself. */
export const CLIENT_CAPABILITIES_HEADER = 'x-kafuo-client-capabilities';

export type HeldActivityClass =
  | 'one_slide_check'
  | 'exercise_solution'
  | 'slide_try'
  | 'independent_attempt';
export type ReleaseEvent = 'verified_attempt' | 'show_solution';

export interface HeldActivity {
  sceneId: string;
  activityId: string;
  activityClass: HeldActivityClass;
  attemptQuizSceneId?: string;
  detection: SceneAttemptBoundary;
}

export interface AttemptBoundaryMarker {
  state: 'held';
  activityId: string;
  activityClass: HeldActivityClass;
  boundaryClass: SceneAttemptBoundary['boundaryClass'];
  /** Deterministic text of the `try_it` / exercise unit (no AI); `null` when none is known. */
  itemsCard: string | null;
  /** The release events that can open it (DEC-04 a); empty: none approved yet. */
  releaseEvents: ReleaseEvent[];
  capability: typeof ATTEMPT_RELEASE_CAPABILITY;
}

export function declaresAttemptRelease(headers: { get(name: string): string | null }): boolean {
  const raw = headers.get(CLIENT_CAPABILITIES_HEADER) ?? '';
  return raw
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .includes(ATTEMPT_RELEASE_CAPABILITY);
}

function classOf(detection: SceneAttemptBoundary): HeldActivityClass | null {
  switch (detection.candidate) {
    case 'one-slide-check':
      return detection.reasons.includes('independent_attempt_flag')
        ? 'independent_attempt'
        : 'one_slide_check';
    case 'exercise-solution':
      return 'exercise_solution';
    case 'slide-try':
      return 'slide_try';
    default:
      return null;
  }
}

/** The activities a Stage holds (every candidate that is not `not-applicable`). */
export function heldActivitiesOf(detections: readonly SceneAttemptBoundary[]): HeldActivity[] {
  const out: HeldActivity[] = [];
  for (const detection of detections) {
    const activityClass = classOf(detection);
    if (!activityClass || detection.boundaryClass === 'not-applicable') continue;
    out.push({
      sceneId: detection.sceneId,
      activityId: `${activityClass}:${detection.sceneId}`,
      activityClass,
      ...(detection.attemptQuizSceneId ? { attemptQuizSceneId: detection.attemptQuizSceneId } : {}),
      detection,
    });
  }
  return out;
}

function isMath(subjectCode: string | null | undefined): boolean {
  return (subjectCode ?? '').trim().toUpperCase() === 'MATH';
}

/** DEC-04 (a): the events that may release an activity on this Stage. */
export function releaseEventsFor(
  activityClass: HeldActivityClass,
  subjectCode: string | null | undefined,
): ReleaseEvent[] {
  if (activityClass === 'exercise_solution') return ['verified_attempt'];
  // Review M3: exactly DEC-04 (a), "show solution" for MATH one-slide checks. A MATH
  // `slide_try` is an owner decision (run log R-28x); until then it has no event.
  if (activityClass === 'one_slide_check' && isMath(subjectCode)) return ['show_solution'];
  return [];
}

/**
 * Review M1 + M3: THE held set of a Stage, used by every path (learner document, gated
 * per-scene read, legacy logging and signing, media route, both Help paths).
 *
 * - Detection is the union of the structural run and the book-map run (a scene a candidate
 *   in either is a candidate; the book-map result wins when both are).
 * - Review M3: only an activity with an approved release event is held (DEC-04 a, WP3 ¶17:
 *   "hold ships only with approved events"). The others are `ungated`: today's delivery,
 *   for every client, logged as a gap.
 */
export function resolveHeldSet(
  detections: {
    structural: readonly SceneAttemptBoundary[];
    context: readonly SceneAttemptBoundary[];
  },
  subjectCode: string | null | undefined,
): { held: HeldActivity[]; ungated: HeldActivity[] } {
  const chosen = detections.structural.map((structural, index) => {
    const context = detections.context[index];
    const counts = (detection: SceneAttemptBoundary | undefined) =>
      !!detection && detection.candidate !== 'none' && detection.boundaryClass !== 'not-applicable';
    return counts(context) ? context! : structural;
  });
  const held: HeldActivity[] = [];
  const ungated: HeldActivity[] = [];
  for (const activity of heldActivitiesOf(chosen)) {
    (releaseEventsFor(activity.activityClass, subjectCode).length > 0 ? held : ungated).push(
      activity,
    );
  }
  return { held, ungated };
}

/** The activity ids the backend released through an approved event (others stay held). */
export function releasedActivityIds(
  held: readonly HeldActivity[],
  releases: ReadonlyArray<{ sceneId: string; activityId: string; reason: string }>,
  subjectCode: string | null | undefined,
): Set<string> {
  const byId = new Map(held.map((activity) => [activity.activityId, activity] as const));
  const out = new Set<string>();
  for (const release of releases) {
    const activity = byId.get(release.activityId);
    if (!activity || activity.sceneId !== release.sceneId) continue;
    const events = releaseEventsFor(activity.activityClass, subjectCode) as string[];
    if (events.includes(release.reason)) out.add(activity.activityId);
  }
  return out;
}

type Element = Record<string, unknown> & { id?: unknown };
type Action = Record<string, unknown> & { id?: unknown; type?: unknown };
type SceneLike = {
  id?: unknown;
  actions?: unknown;
  content?: unknown;
};

function placeholderOf(element: Element): Element {
  return {
    id: element.id,
    type: 'text',
    left: element.left ?? 0,
    top: element.top ?? 0,
    width: element.width ?? 0,
    height: element.height ?? 0,
    rotate: element.rotate ?? 0,
    content: '',
    defaultFontName: element.defaultFontName ?? '',
    defaultColor: element.defaultColor ?? '#000000',
    attemptProtected: true,
  };
}

function actionIdAt(action: Action, index: number): string {
  return typeof action.id === 'string' && action.id ? action.id : `#${index}`;
}

/**
 * A held scene as a learner may receive it (D3, D5). A copy; the stored scene is untouched.
 */
export function withholdScene<T extends SceneLike>(
  scene: T,
  activity: HeldActivity,
  options: { itemsCard: string | null; releaseEvents: ReleaseEvent[] },
): T {
  const detection = activity.detection;
  const keepActions = new Set(detection.preReleaseActionIds);
  const shownElements = new Set(
    detection.fullyProtected
      ? detection.decorationElementIds
      : [...detection.decorationElementIds, ...detection.itemElementIds],
  );
  const actions = Array.isArray(scene.actions) ? (scene.actions as Action[]) : [];
  // GTP DG4-WP4 T2: a held scene never carries the DG4 visual additions, whatever the
  // client declares: an `annotate` label is new text the detector does not read, and a
  // `reveal`, `target` or `anchor` may name withheld content. They are removed from the
  // kept actions (the projection of a client that declares nothing); a no-op for every
  // scene without them, so existing withholding is unchanged.
  const keptActions = projectActionsFor(
    actions.filter((action, index) => keepActions.has(actionIdAt(action, index))),
    NO_VISUAL_CAPABILITIES,
  );
  const storedContent = (scene.content ?? null) as Record<string, unknown> | null;
  // GTP DG1-WP3 (run log R-264 fix): slide `content.assistance` can carry the full
  // explanation (the solution). A held scene never carries it; it returns with the
  // released scene. A no-op for content without assistance.
  const content =
    storedContent && 'assistance' in storedContent
      ? Object.fromEntries(Object.entries(storedContent).filter(([key]) => key !== 'assistance'))
      : storedContent;
  const canvas = (content?.canvas ?? null) as Record<string, unknown> | null;
  const elements = Array.isArray(canvas?.elements) ? (canvas!.elements as Element[]) : null;
  const marker: AttemptBoundaryMarker = {
    state: 'held',
    activityId: activity.activityId,
    activityClass: activity.activityClass,
    boundaryClass: detection.boundaryClass,
    itemsCard: options.itemsCard,
    releaseEvents: options.releaseEvents,
    capability: ATTEMPT_RELEASE_CAPABILITY,
  };
  return {
    ...scene,
    actions: keptActions,
    ...(content && canvas && elements
      ? {
          content: {
            ...content,
            canvas: {
              ...canvas,
              elements: elements.map((element) =>
                typeof element.id === 'string' && shownElements.has(element.id)
                  ? element
                  : placeholderOf(element),
              ),
            },
          },
        }
      : content !== storedContent
        ? { content }
        : {}),
    attemptBoundary: marker,
  };
}

const MEDIA_REFERENCE =
  /\/api\/classroom-media\/([A-Za-z0-9_-]+)\/((?:media|audio)\/[^\s"'<>()?#\\&]+)/g;

function mediaRefsIn(value: unknown, into: Set<string>): void {
  if (typeof value === 'string') {
    for (const match of value.matchAll(MEDIA_REFERENCE)) {
      try {
        const path = match[2]!
          .split('/')
          .map((segment) => decodeURIComponent(segment))
          .join('/');
        into.add(`${match[1]}/${path}`);
      } catch {
        // A malformed escape is no servable file.
      }
    }
  } else if (Array.isArray(value)) {
    for (const item of value) mediaRefsIn(item, into);
  } else if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) mediaRefsIn(child, into);
  }
}

/**
 * D6: the classroom-media files (`<stageId>/<media|audio>/<file>`) a held scene withholds:
 * those its withheld actions and elements reference and its kept ones do not.
 */
export function protectedMediaPaths<T extends SceneLike>(
  scene: T,
  activity: HeldActivity,
): Set<string> {
  const all = new Set<string>();
  mediaRefsIn({ actions: scene.actions, content: scene.content }, all);
  const kept = new Set<string>();
  const withheld = withholdScene(scene, activity, { itemsCard: null, releaseEvents: [] });
  mediaRefsIn({ actions: withheld.actions, content: withheld.content }, kept);
  return new Set([...all].filter((path) => !kept.has(path)));
}

/**
 * D6 (c), the media route's set: every classroom-media file a held scene references at all
 * (a superset of what any delivery withholds, so a file is never served unsigned or
 * cacheable while some learner may hold it back).
 */
export function heldSceneMediaPaths<T extends SceneLike>(
  scenes: readonly T[],
  held: readonly HeldActivity[],
): Set<string> {
  const ids = new Set(held.map((activity) => activity.sceneId));
  const out = new Set<string>();
  for (const scene of scenes) {
    if (typeof scene.id === 'string' && ids.has(scene.id)) {
      mediaRefsIn({ actions: scene.actions, content: scene.content }, out);
    }
  }
  return out;
}

/** The items card: the `try_it` / exercise unit text the scene cites (deterministic). */
export function itemsCardOf(
  activity: HeldActivity,
  unitTexts: ReadonlyMap<string, string>,
): string | null {
  const text = activity.detection.checkUnitIds
    .map((id) => unitTexts.get(id)?.trim() ?? '')
    .filter(Boolean)
    .join('\n\n');
  return text || null;
}

export interface WithheldStage<T> {
  scenes: T[];
  heldSceneIds: string[];
  /** Files no held scene may hand out: `<stageId>/<media|audio>/<file>`. */
  protectedMedia: Set<string>;
}

/** Withhold every held, unreleased activity of a Stage's scenes (D5). */
export function withholdStageScenes<T extends SceneLike>(
  scenes: readonly T[],
  held: readonly HeldActivity[],
  options: {
    released: ReadonlySet<string>;
    subjectCode: string | null | undefined;
    unitTexts: ReadonlyMap<string, string>;
  },
): WithheldStage<T> {
  const bySceneId = new Map<string, HeldActivity>();
  for (const activity of held) {
    if (!options.released.has(activity.activityId)) bySceneId.set(activity.sceneId, activity);
  }
  const heldSceneIds: string[] = [];
  const protectedMedia = new Set<string>();
  const out = scenes.map((scene) => {
    const activity = typeof scene.id === 'string' ? bySceneId.get(scene.id) : undefined;
    if (!activity) return scene;
    heldSceneIds.push(activity.sceneId);
    for (const path of protectedMediaPaths(scene, activity)) protectedMedia.add(path);
    return withholdScene(scene, activity, {
      itemsCard: itemsCardOf(activity, options.unitTexts),
      releaseEvents: releaseEventsFor(activity.activityClass, options.subjectCode),
    });
  });
  return { scenes: out, heldSceneIds, protectedMedia };
}

/** Condition 2: content generated with boundary markers (development version) is new. */
export function carriesGeneratedBoundaries(scenes: readonly SceneLike[]): boolean {
  return scenes.some((scene) => {
    const marker = (scene as { attemptBoundary?: unknown }).attemptBoundary;
    return marker !== undefined && (marker as { state?: unknown } | null)?.state !== 'held';
  });
}
