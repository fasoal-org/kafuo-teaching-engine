import { createHash } from 'node:crypto';

import { isWhiteboardEpisodeContent, sanitizeAudioProvenance } from '@openmaic/dsl';
import type { WhiteboardWriterBoardObject } from '@openmaic/generation';
import { readStageFreshnessManifest } from '@openmaic/storage';
import type { Queryable } from '@openmaic/storage/document/pg';
import {
  nodePostgresTransaction,
  type ConnectableQueryable,
} from '@openmaic/storage/server/reference';
import {
  WHITEBOARD_BRIDGE_MAX_BOXES,
  WHITEBOARD_BRIDGE_MAX_SNAPSHOTS,
  parseWhiteboardHostMessage,
  parseWhiteboardRuntimeMessage,
  whiteboardHostMessage,
  type WhiteboardBridgeEpisode,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';

import { isDevelopmentTeachingModel } from '@/lib/server/teaching-package/book-coverage';
import type { VerifiedEditorGrant } from '@/lib/server/teaching-package/editor-grant';
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import { readStageScenesOn } from '@/lib/server/teaching-package/package-review-freshness';
import { canonicalJson } from '@/lib/server/teaching-package/package-review-input';
import { assertStageWritable } from '@/lib/server/teaching-package/stage-guard';
import { episodeSentenceTimeMap } from '@/lib/server/speech/episode-alignment';
import { narrationAudioFileName } from '@/lib/server/speech/narration-audio-store';
import { verifyNativeNarrationRun } from '@/lib/server/speech/step-audio-file';
import type { AppScene, SceneWhiteboardRenderedEvidence } from '@/lib/types/stage';
import type { LegacySpeechAction } from '@/lib/types/action';
import {
  MAX_WHITEBOARD_EVIDENCE_BYTES,
  MAX_WHITEBOARD_RENDITION_CAPTURE_BYTES,
  whiteboardEvidenceDeliveryDigest,
  type WhiteboardEvidenceCaptureBody,
  type WhiteboardEvidenceReply,
} from '@/lib/whiteboard/whiteboard-evidence-capture';
import { whiteboardRenditionWidget } from '@/lib/whiteboard/whiteboard-rendition-widget';
import {
  whiteboardDerivedRenditionDigest,
  type WhiteboardDerivedRendition,
} from './derived-rendition';
import { foldWhiteboardWriterBoard } from './board-replay';
import { replayDigest, verifyInkReplay } from './ink-replay';
import { projectWhiteboardEpisodeParticipation } from './participation';
import {
  parseRenditionCapture,
  readRenditionCapture,
  renditionManifest,
  storeRenditionCapture,
} from './rendition-capture';
import {
  readRenditionRasterDelivery,
  whiteboardProgramHasRaster,
  whiteboardRenditionRasterStepDigest,
} from './rendition-rasters';
import { whiteboardRuntimeDocumentForScenes } from './runtime-profile';

const RUNTIME_HASH = /^[0-9a-f]{64}$/;
const DELIVERY_DIGEST = /^sha256:[0-9a-f]{64}$/;

function revision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function invalid(message: string): TeachingPackageError {
  return new TeachingPackageError('INVALID_REQUEST', message);
}

function stale(): TeachingPackageError {
  return new TeachingPackageError(
    'STALE_STATE',
    'The rendered whiteboard input changed. Reload its authoring preview.',
  );
}

/** The production pin is from the same built artifact embedded in the preview. */
export async function whiteboardEvidenceRuntimeHash(
  scenes: readonly AppScene[] = [],
): Promise<string> {
  return (await whiteboardRuntimeDocumentForScenes(scenes)).sha256;
}

/** Apply the wire-byte bound while reading, including requests without Content-Length. */
export async function readWhiteboardEvidenceCapture(
  request: Request,
): Promise<WhiteboardEvidenceCaptureBody> {
  const stream = request.body?.getReader();
  if (!stream) throw invalid('Rendered evidence is required');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let body = '';
  try {
    for (;;) {
      const chunk = await stream.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > MAX_WHITEBOARD_EVIDENCE_BYTES + MAX_WHITEBOARD_RENDITION_CAPTURE_BYTES + 32) {
        await stream.cancel().catch(() => {});
        throw invalid('The rendered evidence is too large');
      }
      body += decoder.decode(chunk.value, { stream: true });
    }
    body += decoder.decode();
  } catch (error) {
    if (error instanceof TeachingPackageError) throw error;
    throw invalid('The rendered evidence could not be read');
  } finally {
    stream.releaseLock();
  }
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    throw invalid('The rendered evidence is not JSON');
  }
  const capture = parseWhiteboardEvidenceCapture(raw);
  if (!capture.rendition && bytes > MAX_WHITEBOARD_EVIDENCE_BYTES)
    throw invalid('The rendered evidence is too large');
  return capture;
}

// Storage keeps the validated, fully expanded snapshots for existing readers.
const MAX_EXPANDED_EVIDENCE_BYTES = 2 * 1024 * 1024;

// Expand only bounded same-slot copies, then require the normal runtime and
// authored-step checks. Cache lengths so repeated large values cannot amplify work.
function expandBoardEvidence(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || !('snapshotEncoding' in raw)) return raw;
  const { snapshotEncoding, ...reply } = raw;
  if (
    snapshotEncoding !== 'same-slot-v1' ||
    !('snapshots' in reply) ||
    !Array.isArray(reply.snapshots) ||
    reply.snapshots.length > WHITEBOARD_BRIDGE_MAX_SNAPSHOTS
  )
    return null;
  let bytes = 0;
  let previous: { value: object; size: number }[] = [];
  const snapshots = [];
  for (const snapshot of reply.snapshots) {
    const objects: unknown = snapshot?.state?.objects;
    if (!Array.isArray(objects) || objects.length > WHITEBOARD_BRIDGE_MAX_BOXES) return null;
    const current: typeof previous = [];
    for (const [i, value] of objects.entries()) {
      if (typeof value !== 'object' || Array.isArray(value)) return null;
      const item =
        value === null ? previous[i] : { value, size: Buffer.byteLength(JSON.stringify(value)) };
      if (!item || (bytes += item.size) > MAX_EXPANDED_EVIDENCE_BYTES) return null;
      current.push(item);
    }
    previous = current;
    snapshots.push({
      ...snapshot,
      state: { ...snapshot.state, objects: current.map((item) => item.value) },
    });
  }
  return { ...reply, snapshots };
}

export function parseWhiteboardEvidenceCapture(raw: unknown): WhiteboardEvidenceCaptureBody {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw invalid('The evidence must be an object');
  const fields = Object.keys(raw);
  if (
    (fields.length !== 5 && fields.length !== 6) ||
    fields.some(
      (field) =>
        ![
          'stageRev',
          'sceneRev',
          'runtimeSha256',
          'deliveryDigest',
          'evidence',
          'rendition',
        ].includes(field),
    )
  ) {
    throw invalid('The evidence capture has unexpected fields');
  }
  const { stageRev, sceneRev, runtimeSha256, deliveryDigest, evidence, rendition } = raw as Record<
    string,
    unknown
  >;
  if (
    !revision(stageRev) ||
    !revision(sceneRev) ||
    typeof runtimeSha256 !== 'string' ||
    !RUNTIME_HASH.test(runtimeSha256) ||
    typeof deliveryDigest !== 'string' ||
    !DELIVERY_DIGEST.test(deliveryDigest)
  ) {
    throw invalid('The evidence must include the rendered input, runtime and revisions');
  }
  if (
    Buffer.byteLength(
      JSON.stringify({ stageRev, sceneRev, runtimeSha256, deliveryDigest, evidence }),
    ) > MAX_WHITEBOARD_EVIDENCE_BYTES
  )
    throw invalid('The rendered evidence is too large');
  const parsed = parseWhiteboardRuntimeMessage(expandBoardEvidence(evidence));
  if (parsed?.kind !== 'evidence') throw invalid('The runtime evidence is invalid');
  if (rendition === undefined)
    return { stageRev, sceneRev, runtimeSha256, deliveryDigest, evidence: parsed };
  if (Buffer.byteLength(JSON.stringify(rendition)) > MAX_WHITEBOARD_RENDITION_CAPTURE_BYTES)
    throw invalid('The whiteboard rendition is too large');
  const capture = parseRenditionCapture(rendition);
  if (!capture) throw invalid('The whiteboard rendition bands are invalid');
  return {
    stageRev,
    sceneRev,
    runtimeSha256,
    deliveryDigest,
    evidence: parsed,
    rendition: capture,
  };
}

interface EvidenceInput {
  /** Exact C1 prefix in authored order, including the target. */
  readonly prefix: readonly {
    id: string;
    content: Extract<AppScene['content'], { type: 'whiteboard-episode' }>;
  }[];
  readonly inputDigest: string;
  readonly needsReplay: boolean;
  readonly dynamicVisibility: boolean;
  /** The same normalized load the actual runtime receives. */
  readonly delivery: readonly WhiteboardBridgeEpisode[];
}

export function whiteboardEvidenceInput(
  stageId: string,
  sceneId: string,
  scenes: readonly AppScene[],
  runtimeSha256: string,
): EvidenceInput | null {
  const ordered = [...scenes].sort(
    (left, right) =>
      left.order - right.order || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
  );
  const at = ordered.findIndex(({ id }) => id === sceneId);
  if (at < 0 || ordered[at]?.type !== 'whiteboard-episode') return null;
  const prefix = [];
  for (const scene of ordered.slice(0, at + 1)) {
    if (scene.stageId !== stageId) return null;
    if (scene.type === 'quiz' && scene.content.type === 'quiz') continue;
    if (
      scene.type !== 'whiteboard-episode' ||
      !isWhiteboardEpisodeContent(scene.content) ||
      scene.content.program.episodeId !== scene.outlineId
    )
      return null;
    prefix.push({ id: scene.id, content: scene.content });
  }
  const load = parseWhiteboardHostMessage(
    whiteboardHostMessage('load', {
      episodes: prefix.map(({ content }) => ({
        episodeId: content.program.episodeId,
        program: content.program,
      })),
    }),
  );
  if (load?.kind !== 'load') return null;
  const inputDigest = createHash('sha256')
    .update(
      canonicalJson({
        kind: 'whiteboard-rendered-evidence-v1',
        stageId,
        sceneId,
        runtimeSha256,
        prefix,
      }),
    )
    .digest('hex');
  const dynamicVisibility = prefix.some(({ content }) =>
    content.program.steps.some((step) =>
      step.ops.some((op) => op.op === 'widget' || (op.op === 'erase' && 'region' in op)),
    ),
  );
  // A client can hide a collision even for stationary text by sending
  // matching fake boxes and an empty lint result.
  const needsReplay =
    dynamicVisibility ||
    prefix.some(({ content }) =>
      content.program.steps.some(({ ops }) =>
        ops.some(
          (op) =>
            op.op === 'transform' ||
            op.op === 'write' ||
            op.op === 'equation' ||
            op.op === 'table' ||
            op.op === 'mark' ||
            (op.op === 'laser' && !!op.part),
        ),
      ),
    );
  return { prefix, inputDigest, delivery: load.episodes, needsReplay, dynamicVisibility };
}

/** Review may attach this exact private still only while its approved figure inputs still match. */
export async function readReviewRenditionCapture(
  pool: Queryable,
  rendition: WhiteboardDerivedRendition,
  scenes: readonly AppScene[],
) {
  const { scope } = rendition;
  if (scope.rasterStepDigests) {
    const input = whiteboardEvidenceInput(
      scope.stageId,
      scope.sceneId,
      scenes,
      scope.runtimeSha256,
    );
    if (input?.inputDigest !== scope.inputDigest) return null;
    const delivery = await readRenditionRasterDelivery(
      pool,
      scope.stageId,
      scope.runtimeSha256,
      scenes,
      input.prefix.map(({ id }, index) => ({ id, episode: input.delivery[index]! })),
    );
    if (
      !delivery ||
      (await whiteboardEvidenceDeliveryDigest(delivery.episodes)) !== scope.deliveryDigest
    )
      return null;
  }
  return readRenditionCapture(rendition);
}

/** The runtime samples all surviving ink at each target step and reports the
 * final set again as unrounded boxes. A matching input hash alone cannot prove
 * that a capture observed that ink. Replay the same erasures as the writer. */
function coversVisibleInk(
  input: EvidenceInput,
  { snapshots, boxes }: Pick<SceneWhiteboardRenderedEvidence, 'snapshots' | 'boxes'>,
): boolean {
  const target = input.prefix.at(-1);
  if (!target || snapshots.length !== target.content.program.steps.length) return false;
  const board = new Map<string, WhiteboardWriterBoardObject>();
  for (const entry of input.prefix) {
    const { program } = entry.content;
    if (entry !== target) {
      foldWhiteboardWriterBoard(board, program);
      continue;
    }
    for (const [index, step] of program.steps.entries()) {
      foldWhiteboardWriterBoard(board, { ...program, steps: [step] });
      const snapshot = snapshots[index];
      if (snapshot?.stepId !== step.id) return false;
      const measured = new Map(snapshot.objects.map((object) => [object.id, object]));
      if (measured.size !== snapshot.objects.length) return false;
      for (const object of measured.values()) {
        const { bbox } = object;
        if (
          !bbox ||
          bbox.length !== 4 ||
          !bbox.every(Number.isFinite) ||
          bbox[2] < 0 ||
          bbox[3] < 0 ||
          (bbox[2] === 0 && bbox[3] === 0) ||
          ((bbox[2] === 0 || bbox[3] === 0) && !['line', 'connector', 'path'].includes(object.type))
        )
          return false;
      }
      if (new Set(snapshot.widgets.map((w) => w.id)).size !== snapshot.widgets.length) return false;
      // Ambiguous prefixes use the pinned browser replay and its stored stamp.
      // Ordinary authored programs have an exact, synchronous visibility set.
      if (!input.dynamicVisibility) {
        const marks = new Set([...board.values()].flatMap((o) => o.marks?.map((m) => m.id) ?? []));
        if (board.size + marks.size !== measured.size || snapshot.widgets.length) return false;
        for (const mark of marks) if (measured.get(mark)?.type !== 'mark') return false;
        for (const { id, drawing, replacement } of board.values()) {
          const type = replacement ? ('latex' in replacement ? 'equation' : 'write') : drawing.op;
          if (measured.get(id)?.type !== type) return false;
        }
      }
      if (index === snapshots.length - 1) {
        if (
          boxes.length !== measured.size ||
          new Set(boxes.map((box) => box.id)).size !== boxes.length
        )
          return false;
        for (const { id, x, y, w, h } of boxes) {
          const bbox = measured.get(id)?.bbox;
          if (
            !bbox ||
            w < 0 ||
            h < 0 ||
            !Number.isFinite(x + w) ||
            !Number.isFinite(y + h) ||
            (w === 0 && h === 0) ||
            ![x, y, w, h].every((value, i) => Math.round(value) === bbox[i])
          )
            return false;
        }
      }
    }
  }
  return true;
}

export function currentWhiteboardRenderedEvidence(
  stageId: string,
  scene: AppScene,
  scenes: readonly AppScene[],
  runtimeSha256: string,
): SceneWhiteboardRenderedEvidence | null {
  const record = scene.visualValidation?.whiteboardEpisode;
  if (!record || record.runtimeSha256 !== runtimeSha256) return null;
  const input = whiteboardEvidenceInput(stageId, scene.id, scenes, runtimeSha256);
  if (!input || input.inputDigest !== record.inputDigest || !coversVisibleInk(input, record))
    return null;
  if (input.needsReplay && record.replayDigest !== replayDigest(input.inputDigest, record))
    return null;
  if (record.rendition && !renditionMatches(record.rendition, scene, input, runtimeSha256)) {
    const { rendition: _stale, ...current } = record;
    return current;
  }
  return record;
}

function renditionNarration(scene: AppScene) {
  if (scene.type !== 'whiteboard-episode' || !isWhiteboardEpisodeContent(scene.content))
    return null;
  const actions = scene.actions ?? [];
  const speech = actions.filter((action): action is LegacySpeechAction => action.type === 'speech');
  const sources = [];
  for (const action of speech) {
    const provenance = sanitizeAudioProvenance(action.audioProvenance);
    const format = provenance?.responseFormat;
    const segmentMap = provenance?.episodeSegmentMap;
    if (
      action.audioInvalidated ||
      !action.audioId ||
      !provenance ||
      !segmentMap ||
      provenance.measuredDurationMs !== segmentMap.durationMs ||
      !/^fp1:[A-Za-z0-9_-]{43}$/.test(provenance.fingerprint) ||
      (format !== 'mp3' && format !== 'wav')
    )
      return null;
    const fileName = narrationAudioFileName(action.id, provenance.fingerprint, format);
    const url = `/api/classroom-media/${scene.stageId}/audio/${fileName}`;
    if (!action.audioUrl) return null;
    try {
      const stored = new URL(action.audioUrl, 'https://rendition.invalid');
      if (
        !['http:', 'https:'].includes(stored.protocol) ||
        stored.pathname !== url ||
        stored.search ||
        stored.hash
      )
        return null;
    } catch {
      return null;
    }
    sources.push({ id: action.id, asset: action.audioId, fileName, provenance, segmentMap });
  }
  if (!sources.length) return null;
  const timeMap = episodeSentenceTimeMap(
    scene.content,
    sources.map(({ segmentMap }) => segmentMap),
  );
  if (!timeMap) return null;
  try {
    const { participation } = projectWhiteboardEpisodeParticipation(
      scene.content,
      timeMap,
      actions,
    );
    const digest = createHash('sha256')
      .update(canonicalJson({ sources, participation }))
      .digest('hex');
    return { digest, sources };
  } catch {
    return null;
  }
}

function renditionMatches(
  rendition: NonNullable<SceneWhiteboardRenderedEvidence['rendition']>,
  scene: AppScene,
  input: EvidenceInput,
  runtimeSha256: string,
) {
  const { scope } = rendition;
  return (
    scope.stageId === scene.stageId &&
    scope.sceneId === scene.id &&
    scope.runtimeSha256 === runtimeSha256 &&
    scope.inputDigest === input.inputDigest &&
    scope.narrationDigest === renditionNarration(scene)?.digest &&
    whiteboardDerivedRenditionDigest(rendition) !== null
  );
}

function assertUniqueIds(rows: readonly { id: string }[]): void {
  if (new Set(rows.map(({ id }) => id)).size !== rows.length) {
    throw invalid('The rendered state has duplicate object IDs');
  }
}

/** Match compiled evidence to the target and every authored step it could have replayed. */
function checkedEvidence(input: EvidenceInput, evidence: WhiteboardEvidenceReply) {
  const { prefix } = input;
  const target = prefix.at(-1)!.content.program;
  if (
    evidence.episodeId !== target.episodeId ||
    evidence.snapshots.length !== target.steps.length
  ) {
    throw invalid('The rendered snapshots do not match this episode');
  }

  const objects = new Set<string>();
  const groups = new Map<string, Set<string>>();
  const referenceIds = new Set<string>();
  const widgets = new Map<string, string>();
  let absoluteStep = 0;
  const canShow = (id: string) =>
    objects.has(id) ||
    [...widgets.keys()].some(
      (widget) => id.startsWith(widget + '.') && id.length > widget.length + 1,
    );
  const snapshots: SceneWhiteboardRenderedEvidence['snapshots'] = [];
  for (const { content } of prefix) {
    const targetEpisode = content.program.episodeId === target.episodeId;
    for (const [index, step] of content.program.steps.entries()) {
      absoluteStep += 1;
      for (const op of step.ops) {
        if (op.op === 'mark') {
          if (op.persistence === 'persistent') objects.add(op.id);
          for (const t of [op.target, op.to])
            if (t) for (const id of t.members ?? [t.id]) referenceIds.add(id);
          continue;
        }
        if ('id' in op) {
          if (op.op === 'widget') widgets.set(op.id, op.kind);
          else objects.add(op.id);
          if (op.groupId) {
            const known = groups.get(op.id) ?? new Set<string>();
            known.add(op.groupId);
            groups.set(op.id, known);
          }
        }
        if (op.op === 'refer' || (op.op === 'erase' && 'ids' in op))
          op.ids.forEach((id) => referenceIds.add(id));
        if (op.op === 'connector') {
          referenceIds.add(op.from);
          referenceIds.add(op.to);
        }
        if (op.op === 'transform' || op.op === 'spotlight' || op.op === 'laser')
          referenceIds.add(op.target);
      }
      if (!targetEpisode) continue;
      const snapshot = evidence.snapshots[index]!;
      const { state } = snapshot;
      if (
        snapshot.stepId !== step.id ||
        state.stepId !== step.id ||
        state.episodeId !== target.episodeId ||
        state.atStep !== absoluteStep ||
        (state.script != null && state.script !== target.episodeId) ||
        state.sentenceId != null ||
        state.midStep === true ||
        state.student_events?.length
      ) {
        throw invalid('The rendered step cursor does not match the authored step');
      }
      assertUniqueIds(state.objects);
      assertUniqueIds(state.widgets ?? []);
      if (
        state.objects.some(
          ({ id, step, groupId, bbox }) =>
            !canShow(id) ||
            (step !== undefined && step > absoluteStep) ||
            (groupId !== undefined && !groups.get(id)?.has(groupId)) ||
            (bbox !== undefined &&
              (!Number.isFinite(bbox[0] + bbox[2]) || !Number.isFinite(bbox[1] + bbox[3]))),
        ) ||
        state.widgets?.some(({ id, kind }) => widgets.get(id) !== kind)
      ) {
        throw invalid('The rendered step contains a foreign or future object');
      }
      // Text is already in the authored ops. Omit echoed text, arbitrary lint copy,
      // and all learner state; preserve measured geometry and static widget state.
      snapshots.push({
        stepId: snapshot.stepId,
        objects: state.objects.map(({ text: _echo, ...object }) => object),
        widgets: state.widgets ?? [],
      });
    }
  }
  assertUniqueIds(evidence.boxes);
  if (!coversVisibleInk(input, { snapshots, boxes: evidence.boxes }))
    throw invalid('The rendered measurements do not cover the visible whiteboard objects');
  if (
    evidence.boxes.some(
      ({ id, x, y, w, h }) => !canShow(id) || !Number.isFinite(x + w) || !Number.isFinite(y + h),
    )
  ) {
    throw invalid('The rendered evidence contains a foreign or invalid measurement');
  }
  const cleanLint = (entries: WhiteboardEvidenceReply['lint']['hard']) =>
    entries.map(({ code, step, ids }) => {
      if (step > absoluteStep || ids.some((id) => !canShow(id) && !referenceIds.has(id))) {
        throw invalid('The runtime lint contains a foreign or undelivered step');
      }
      return { code, step, ids };
    });
  return {
    boxes: evidence.boxes,
    lint: { hard: cleanLint(evidence.lint.hard), soft: cleanLint(evidence.lint.soft) },
    snapshots,
  };
}

/** Store only evidence, in the same lock order as all owner-bound authoring writes. */
export async function saveWhiteboardRenderedEvidence(
  pool: ConnectableQueryable,
  grant: Pick<VerifiedEditorGrant, 'tenantId' | 'versionId' | 'stageId' | 'capability' | 'purpose'>,
  sceneId: string,
  capture: WhiteboardEvidenceCaptureBody,
): Promise<{ inputDigest: string; sceneRev: number; stageRev: number }> {
  if (grant.capability !== 'write' || grant.purpose === 'preview' || grant.purpose === 'learner') {
    throw new TeachingPackageError('READ_ONLY_GRANT', 'An authoring write grant is required');
  }
  const transaction = nodePostgresTransaction(pool);
  const attempt = async (queryable: Queryable, verified?: string) => {
    const stageId = grant.stageId;
    const metadata = await queryable.query<{ owner_id: string; deleted_at: unknown }>(
      'SELECT owner_id, deleted_at FROM stage_meta WHERE stage_id = $1 FOR UPDATE',
      [stageId],
    );
    const stageMeta = metadata.rows[0];
    if (stageMeta?.owner_id !== TEACHING_PACKAGE_STAGE_OWNER || stageMeta.deleted_at !== null) {
      throw new TeachingPackageError('STAGE_NOT_LIVE', 'The teaching package stage is not live');
    }
    const version = await queryable.query<{
      teaching_model_key: string;
      teaching_model_version: string;
    }>(
      `SELECT teaching_model_key, teaching_model_version FROM teaching_package_versions
       WHERE id = $1 AND tenant_id = $2 AND current_stage_id = $3 FOR SHARE`,
      [grant.versionId, grant.tenantId, stageId],
    );
    const model = version.rows[0];
    if (!model) throw new TeachingPackageError('NOT_FOUND', 'Teaching package not found');
    if (
      !isDevelopmentTeachingModel({
        key: model.teaching_model_key,
        version: model.teaching_model_version,
      })
    ) {
      throw new TeachingPackageError(
        'SCENE_RUNTIME_UNAVAILABLE',
        'Whiteboard-Only requires the g5.v16 Teaching Model',
      );
    }
    await assertStageWritable(queryable, { stageId, mode: 'mutate', scope: 'content' });
    const stage = await queryable.query<{ teaching_mode: unknown }>(
      `SELECT data->>'teachingMode' AS teaching_mode FROM document_stages WHERE id = $1`,
      [stageId],
    );
    if (stage.rows[0]?.teaching_mode !== 'whiteboard') {
      throw invalid('The selected stage does not have a native whiteboard episode');
    }
    const freshness = await readStageFreshnessManifest(stageId, queryable);
    const existing = freshness.scenes.find(({ id }) => id === sceneId);
    if (freshness.rev !== capture.stageRev || existing?.rev !== capture.sceneRev) throw stale();
    const scenes = await readStageScenesOn(queryable, stageId);
    const runtime = await whiteboardRuntimeDocumentForScenes(scenes);
    const runtimeSha256 = runtime.sha256;
    if (capture.runtimeSha256 !== runtimeSha256) throw stale();
    const input = whiteboardEvidenceInput(stageId, sceneId, scenes, runtimeSha256);
    if (!input) throw stale();
    const hasRasters = input.delivery.some(whiteboardProgramHasRaster);
    // A digest of raw image URLs cannot attest to the approved pixels. Resolve
    // every image even for a capture without the optional still rendition.
    const rasterDelivery = hasRasters
      ? await readRenditionRasterDelivery(
          queryable,
          stageId,
          runtimeSha256,
          scenes,
          input.prefix.map(({ id }, index) => ({ id, episode: input.delivery[index]! })),
        )
      : null;
    if (
      (hasRasters && !rasterDelivery) ||
      (await whiteboardEvidenceDeliveryDigest(rasterDelivery?.episodes ?? input.delivery)) !==
        capture.deliveryDigest
    )
      throw stale();
    const scene = scenes.find(({ id }) => id === sceneId)!;
    const measured = checkedEvidence(input, capture.evidence);
    const previous = scene.visualValidation?.whiteboardEpisode;
    const stamp = input.needsReplay ? replayDigest(input.inputDigest, measured) : undefined;
    if (stamp && stamp !== previous?.replayDigest && stamp !== verified) {
      if (verified) throw stale();
      return {
        replay: {
          stamp,
          html: runtime.html,
          episodes: rasterDelivery?.episodes ?? input.delivery,
          measured,
        },
      };
    }
    let rendition = previous?.rendition;
    if (rendition && !renditionMatches(rendition, scene, input, runtimeSha256))
      rendition = undefined;
    if (capture.rendition) {
      const bands = parseRenditionCapture(capture.rendition);
      const narration = renditionNarration(scene);
      if (
        !bands ||
        !narration ||
        bands.length !== measured.snapshots.length ||
        bands.some(({ stepId }, index) => stepId !== measured.snapshots[index]?.stepId) ||
        input.delivery.some(({ program }) =>
          program.steps.some(({ ops }) =>
            ops.some((op) => op.op === 'widget' && !whiteboardRenditionWidget(op)),
          ),
        )
      )
        throw invalid('The rendition must match every measured step and its recorded narration');
      for (const { fileName, segmentMap } of narration.sources) {
        if (
          !(await verifyNativeNarrationRun(
            stageId,
            fileName,
            segmentMap,
            process.env.OPENMAIC_CLASSROOMS_DIR,
          ))
        )
          throw invalid('The measured rendition narration is unavailable');
      }
      const candidate = renditionManifest(
        {
          stageId,
          stageRev: capture.stageRev,
          sceneId,
          sceneRev: capture.sceneRev,
          episodeId: capture.evidence.episodeId,
          inputDigest: input.inputDigest,
          runtimeSha256,
          deliveryDigest: capture.deliveryDigest,
          narrationDigest: narration.digest,
          ...(rasterDelivery && {
            rasterStepDigests: await Promise.all(
              bands.map((_, index) =>
                whiteboardRenditionRasterStepDigest(rasterDelivery.episodes, index + 1),
              ),
            ),
          }),
        },
        bands,
      );
      const exact =
        rendition &&
        rendition.scope.deliveryDigest === candidate.scope.deliveryDigest &&
        canonicalJson(rendition.steps) === canonicalJson(candidate.steps)
          ? rendition
          : candidate;
      if (await storeRenditionCapture(exact, bands)) rendition = exact;
      else
        console.warn(
          JSON.stringify({
            event: 'whiteboard_rendition_skipped',
            reason: 'storage',
            steps: bands.length,
          }),
        );
    }
    if (
      previous?.inputDigest === input.inputDigest &&
      previous.replayDigest === stamp &&
      canonicalJson([previous.boxes, previous.lint, previous.snapshots, previous.rendition]) ===
        canonicalJson([measured.boxes, measured.lint, measured.snapshots, rendition])
    ) {
      return { inputDigest: input.inputDigest, sceneRev: existing.rev, stageRev: freshness.rev };
    }
    const record: SceneWhiteboardRenderedEvidence = {
      inputDigest: input.inputDigest,
      runtimeSha256,
      captureStageRev: capture.stageRev,
      captureSceneRev: capture.sceneRev,
      ...measured,
      ...(stamp && { replayDigest: stamp }),
      ...(rendition && { rendition }),
    };
    const stored = JSON.stringify(record);
    if (Buffer.byteLength(stored) > MAX_EXPANDED_EVIDENCE_BYTES)
      throw invalid('The rendered evidence is too large');
    await queryable.query(
      `UPDATE document_scenes SET data = jsonb_set(
         data, '{visualValidation}', (CASE WHEN jsonb_typeof(data->'visualValidation') = 'object' THEN data->'visualValidation' ELSE '{}'::jsonb END) ||
           jsonb_build_object('whiteboardEpisode', $3::jsonb)
       ) WHERE stage_id = $1 AND id = $2`,
      [stageId, sceneId, stored],
    );
    const after = await readStageFreshnessManifest(stageId, queryable);
    return {
      inputDigest: input.inputDigest,
      sceneRev: after.scenes.find(({ id }) => id === sceneId)!.rev,
      stageRev: after.rev,
    };
  };
  const first = await transaction(attempt);
  if (!first.replay) return first;
  const { stamp, html, episodes, measured } = first.replay;
  if (!(await verifyInkReplay(html, episodes, measured)))
    throw invalid('The rendered geometry or layout findings do not match the whiteboard replay');
  // Re-check authorization, revisions, raster verdicts and the exact proof after replay.
  const saved = await transaction((tx) => attempt(tx, stamp));
  if (saved.replay) throw stale();
  return saved;
}
