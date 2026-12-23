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
 * - **Release events honoured.** GTP fix-plan V1.1 A4 (owner ruling d-22/d-27): the matrix of
 *   {@link releaseEventsFor}. A release with any other pairing is ignored (still held).
 */
import { learnerActivityAction, PAUSE_CAPABILITY } from '@/lib/delivery/interactive-compatibility';
import { projectActionsFor } from '@/lib/delivery/visual-action-compatibility';
import type { SceneAttemptBoundary } from '@/lib/server/teaching-package/attempt-boundary';

const NO_VISUAL_CAPABILITIES: ReadonlySet<string> = new Set();
const PAUSE_ONLY_CAPABILITIES: ReadonlySet<string> = new Set([PAUSE_CAPABILITY]);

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
  /**
   * GTP fix-plan V1.1 B-review Major 1 (contract K5): the in-slide activity whose verified
   * attempt proves this held activity ({@link proofActivityIdOf}). In-slide classes only;
   * absent: a verified attempt never releases it (the backend fails closed).
   */
  proofActivityId?: string;
  detection: SceneAttemptBoundary;
}

/** K5: the classes whose release-read entry may carry `proofActivityId` (never an exercise). */
export const PROOF_LINKED_CLASSES: ReadonlySet<HeldActivityClass> = new Set([
  'one_slide_check',
  'slide_try',
  'independent_attempt',
]);

const PROOF_SOURCES: ReadonlySet<string> = new Set(['guide_item', 'calculation']);

/**
 * GTP fix-plan V1.1 B-review Major 1 (K5, the TE lead's link): the proof of a held in-slide
 * activity is the ONE `activity` of its own STORED scene that the TE grades by a C2 binding:
 * evaluation `deterministic` or `graded`, a stored `guide_item` or `calculation` authority,
 * an id of 1–200 chars. Zero or several such activities: no link (fail closed; show
 * solution is unchanged). `ack`, unbound and `bank` bound activities never prove.
 */
export function proofActivityIdOf(scene: SceneLike): string | null {
  const actions = Array.isArray(scene.actions) ? (scene.actions as Action[]) : [];
  const ids: string[] = [];
  for (const action of actions) {
    if (!action || action.type !== 'activity') continue;
    // GTP fix-plan V1.1 D1: an authored recheck plays only after an incorrect verdict, so it
    // is never the proof every learner attempts.
    if ((action as { conditional?: unknown }).conditional !== undefined) continue;
    if (action.evaluation !== 'deterministic' && action.evaluation !== 'graded') continue;
    const source = (action.authority as { source?: unknown } | null | undefined)?.source;
    if (typeof source !== 'string' || !PROOF_SOURCES.has(source)) continue;
    const id = action.id;
    if (typeof id !== 'string' || id.length < 1 || id.length > 200) return null;
    ids.push(id);
  }
  return ids.length === 1 ? ids[0]! : null;
}

/**
 * GTP fix-plan V1.1 C1, lead ruling 1 (a) (attempt before reveal; g5.v16 content only — no
 * pinned version stores a bound activity): the ONE activity a held scene still delivers, and
 * the ONLY activity of a held scene the grader accepts — its K5 proof
 * ({@link proofActivityIdOf}), for an in-slide class ({@link PROOF_LINKED_CLASSES}; an
 * exercise solution releases through its attempt quiz). `null`: nothing is delivered or
 * graded (every activity of the scene stays withheld, as before).
 */
export function heldDeliverableActivityId(
  scene: SceneLike,
  activityClass: HeldActivityClass | null,
): string | null {
  if (!activityClass || !PROOF_LINKED_CLASSES.has(activityClass)) return null;
  return proofActivityIdOf(scene);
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
  /**
   * GTP fix-plan V1.1 A4 (additive): a non-Math pause-and-try whose delivered scene keeps its
   * pause offers "show solution" only after that pause ends (the player enforces it; the
   * backend has no pause clock). B-review minor 5: also when no pause is kept (a try
   * detected only from its speech cue): the player then waits for the scene's narration end.
   */
  showSolutionAfterPause?: true;
  capability: typeof ATTEMPT_RELEASE_CAPABILITY;
}

export function declaresAttemptRelease(headers: { get(name: string): string | null }): boolean {
  const raw = headers.get(CLIENT_CAPABILITIES_HEADER) ?? '';
  return raw
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .includes(ATTEMPT_RELEASE_CAPABILITY);
}

/** The held class a detection names (`null`: no candidate). */
export function heldClassOf(detection: SceneAttemptBoundary): HeldActivityClass | null {
  return classOf(detection);
}

function classOf(detection: SceneAttemptBoundary): HeldActivityClass | null {
  // GTP fix-plan V1.1 C1 lead ruling (6 Dec): an in-slide held scene whose bound proof is an
  // `independent_application` (the detector's `independent_application_proof`) is an
  // independent attempt. Was: a development-only scene flag nothing set.
  const independent = detection.reasons.includes('independent_application_proof');
  switch (detection.candidate) {
    case 'one-slide-check':
      return independent ? 'independent_attempt' : 'one_slide_check';
    case 'exercise-solution':
      return 'exercise_solution';
    case 'slide-try':
      return independent ? 'independent_attempt' : 'slide_try';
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

function isKnownSubject(subjectCode: string | null | undefined): boolean {
  return (subjectCode ?? '').trim() !== '';
}

/**
 * The events that may release an activity on this Stage. GTP fix-plan V1.1 A4 (owner ruling
 * d-22/d-27, contract K5), which knowingly reverses review m1 for the listed in-slide classes:
 * - scored exercise: a verified attempt;
 * - check: Math "show solution"; non-Math a verified attempt or "show solution";
 * - try: Math a verified attempt or "show solution"; non-Math "show solution" after its pause
 *   (the TE enforces the pause, {@link withholdScene});
 * - independent application: a verified attempt only;
 * - an unknown subject: the most restrictive (checks and tries "show solution" only, as the
 *   backend writes a verified attempt for neither without a resolved subject).
 * Skip and timeout never release (no event is ever written for them).
 */
export function releaseEventsFor(
  activityClass: HeldActivityClass,
  subjectCode: string | null | undefined,
): ReleaseEvent[] {
  if (activityClass === 'exercise_solution' || activityClass === 'independent_attempt') {
    return ['verified_attempt'];
  }
  if (!isKnownSubject(subjectCode)) return ['show_solution'];
  if (activityClass === 'one_slide_check') {
    return isMath(subjectCode) ? ['show_solution'] : ['verified_attempt', 'show_solution'];
  }
  return isMath(subjectCode) ? ['verified_attempt', 'show_solution'] : ['show_solution'];
}

/** A4 / P2 GT-01d: a non-Math (or unknown-subject / SECTION) try offers "show solution" only after its pause. */
export function showSolutionAfterPause(
  activityClass: HeldActivityClass,
  subjectCode: string | null | undefined,
): boolean {
  return activityClass === 'slide_try' && !isMath(subjectCode);
}

/**
 * Review M1: the detection that decides one scene (the book-map run when it names a
 * candidate, else the structural run). GTP fix-plan V1.1 C1 ruling 1: the grader reads the
 * same choice, so a scene the delivery holds is held for grading too.
 */
export function heldDetectionOf(
  structural: SceneAttemptBoundary,
  context: SceneAttemptBoundary | undefined,
): SceneAttemptBoundary {
  const counts = (detection: SceneAttemptBoundary | undefined) =>
    !!detection && detection.candidate !== 'none' && detection.boundaryClass !== 'not-applicable';
  return counts(context) ? context! : structural;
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
  const chosen = detections.structural.map((structural, index) =>
    heldDetectionOf(structural, detections.context[index]),
  );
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
 * GTP V1.1 P2 (GT-01c): delivery-time check of `help.hint` and `help.help` on a held scene's
 * deliverable proof activity. Strips any string that triggers `sanitizeHeldHelp` (leaking or
 * unverifiable corpus), and drops `help` completely if neither field survives.
 */
function sanitizeDeliveredProofActivity(
  action: Record<string, unknown>,
  sanitizeHeldHelp?: (text: string, prompt: string) => boolean,
): Record<string, unknown> {
  if (!sanitizeHeldHelp) return action;
  const help = action.help as { hint?: unknown; help?: unknown } | undefined;
  if (!help || typeof help !== 'object') return action;
  const prompt = typeof action.prompt === 'string' ? action.prompt : '';
  const keptHelp: Record<string, string> = {};
  if (typeof help.hint === 'string' && !sanitizeHeldHelp(help.hint, prompt)) {
    keptHelp.hint = help.hint;
  }
  if (typeof help.help === 'string' && !sanitizeHeldHelp(help.help, prompt)) {
    keptHelp.help = help.help;
  }
  if (Object.keys(keptHelp).length === 0) {
    const { help: _dropped, ...rest } = action;
    return rest;
  }
  return { ...action, help: keptHelp };
}

/**
 * A held scene as a learner may receive it (D3, D5). A copy; the stored scene is untouched.
 */
export function withholdScene<T extends SceneLike>(
  scene: T,
  activity: HeldActivity,
  options: {
    itemsCard: string | null;
    releaseEvents: ReleaseEvent[];
    /** A4: the Stage subject (decides the pause gate of a try); absent: no gate. */
    subjectCode?: string | null;
    /**
     * GTP V1.1 P2 (GT-01c): delivery-time predicate returning `true` when a held proof
     * activity's `help.hint` or `help.help` must be stripped (leaking or unverifiable corpus).
     */
    sanitizeHeldHelp?: (text: string, prompt: string) => boolean;
  },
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
  // GTP fix-plan V1.1 A4: a non-Math pause-and-try keeps its kept `pause` (no text, no
  // element: nothing it could reveal), so the player can end it before offering "show
  // solution". The learner delivery projection still removes it for a client without
  // `pause_v1`. Every other held scene is projected exactly as before.
  const pauseGated =
    'subjectCode' in options &&
    options.releaseEvents.includes('show_solution') &&
    showSolutionAfterPause(activity.activityClass, options.subjectCode);
  const projected = projectActionsFor(
    actions.filter((action, index) => keepActions.has(actionIdAt(action, index))),
    pauseGated ? PAUSE_ONLY_CAPABILITIES : NO_VISUAL_CAPABILITIES,
  );
  // GTP fix-plan V1.1 C1, lead ruling 1 (a): the scene's bound proof activity is delivered
  // (attempt before reveal) in its LEARNER form only — no key, binding or explanation (Help
  // grounds on this view too) — at its stored place among the kept actions. Every other
  // activity stays withheld; a scene without one is projected exactly as before.
  const proofId = heldDeliverableActivityId(scene, activity.activityClass);
  const proofIndex = proofId
    ? actions.findIndex((action) => action?.type === 'activity' && action.id === proofId)
    : -1;
  let keptActions = projected;
  if (proofIndex >= 0) {
    const indexOf = new Map(actions.map((action, index) => [actionIdAt(action, index), index]));
    const before = projected.filter((action) => {
      const index = typeof action.id === 'string' ? indexOf.get(action.id) : undefined;
      return (index ?? -1) < proofIndex;
    }).length;
    keptActions = [
      ...projected.slice(0, before),
      sanitizeDeliveredProofActivity(
        learnerActivityAction(actions[proofIndex]!),
        options.sanitizeHeldHelp,
      ) as Action,
      ...projected.slice(before),
    ];
  }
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
    // GTP fix-plan V1.1 B-review minor 5: also a try detected only from its speech cue (no
    // pause kept): the player offers "show solution" after the cue's narration ends.
    ...(pauseGated ? { showSolutionAfterPause: true as const } : {}),
    capability: ATTEMPT_RELEASE_CAPABILITY,
  };
  return {
    ...scene,
    // A title can say the withheld answer. The released scene has its own again.
    ...('title' in scene ? { title: '' } : {}),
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

/**
 * GTP fix-plan V1.1 A-review B1: per held activity, the files it actually WITHHOLDS (its
 * scene's withheld actions and elements reference them, {@link protectedMediaPaths}), minus
 * every file the same Stage hands out openly: a kept part of a held scene or any part of an
 * unheld scene. Only these wait for the activity's release; the rest of
 * {@link heldSceneMediaPaths} only needs a signed, admitted learner link.
 */
export function withheldMediaByActivity<T extends SceneLike>(
  scenes: readonly T[],
  held: readonly HeldActivity[],
): Map<string, Set<string>> {
  const bySceneId = new Map(held.map((activity) => [activity.sceneId, activity]));
  const open = new Set<string>();
  const out = new Map<string, Set<string>>();
  for (const scene of scenes) {
    const activity = typeof scene.id === 'string' ? bySceneId.get(scene.id) : undefined;
    if (!activity) {
      mediaRefsIn({ actions: scene.actions, content: scene.content }, open);
      continue;
    }
    const kept = withholdScene(scene, activity, { itemsCard: null, releaseEvents: [] });
    mediaRefsIn({ actions: kept.actions, content: kept.content }, open);
    out.set(activity.activityId, protectedMediaPaths(scene, activity));
  }
  for (const files of out.values()) {
    for (const file of [...files]) if (open.has(file)) files.delete(file);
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
    /**
     * GTP V1.1 P2 (GT-01c): returns the delivery-time hint/help leak predicate for one held
     * scene (evaluated against the STORED scene's held-answer corpus).
     */
    sanitizeHeldHelpForScene?: (scene: T) => (text: string, prompt: string) => boolean;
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
    const sanitizeHeldHelp = options.sanitizeHeldHelpForScene?.(scene);
    return withholdScene(scene, activity, {
      itemsCard: itemsCardOf(activity, options.unitTexts),
      releaseEvents: releaseEventsFor(activity.activityClass, options.subjectCode),
      subjectCode: options.subjectCode ?? null,
      ...(sanitizeHeldHelp ? { sanitizeHeldHelp } : {}),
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
