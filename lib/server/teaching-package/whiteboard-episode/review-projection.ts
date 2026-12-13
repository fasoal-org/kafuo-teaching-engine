import { createHash } from 'node:crypto';

import {
  isWhiteboardEpisodeContent,
  sanitizeAudioProvenance,
  type ActivityAction,
  type SpeechAction,
  type WhiteboardEpisodeContent,
  type WhiteboardOp,
  type WhiteboardTimeMap,
} from '@openmaic/dsl';
import type { WhiteboardWriterBoardObject } from '@openmaic/generation';

import type { AppDocumentOutline } from '@/lib/document-store/persistence-types';
import { episodeSentenceTimeMap } from '@/lib/server/speech/episode-alignment';
import { citedContentUnitIds } from '@/lib/server/teaching-package/content-unit-coverage';
import { canonicalJson } from '@/lib/server/teaching-package/package-review-input';
import { boardEvidence } from '@/lib/server/teaching-package/whiteboard-episode/edit';
import {
  currentWhiteboardRenderedEvidence,
  whiteboardEvidenceRuntimeHash,
} from '@/lib/server/teaching-package/whiteboard-episode/rendered-evidence';
import type { AppScene, SceneWhiteboardRenderedEvidence } from '@/lib/types/stage';
import type { SourceVisualManifestEntry } from '@/lib/types/teaching-package';

export interface WhiteboardAcademicReviewContext {
  readonly stageId: string;
  readonly runtimeSha256: string | null;
  readonly outline: AppDocumentOutline | null;
}

/** The same trusted scope is used by the review worker and the lifecycle read. */
export async function whiteboardAcademicReviewContext(
  stageId: string,
  outline: unknown,
  scenes: readonly AppScene[],
): Promise<WhiteboardAcademicReviewContext> {
  const plan = outline as AppDocumentOutline | undefined;
  return {
    stageId,
    runtimeSha256: await whiteboardEvidenceRuntimeHash(scenes).catch(() => null),
    outline: plan && Array.isArray(plan.outlines) ? plan : null,
  };
}

type NativeCapture =
  | {
      state: 'current';
      artifact: Omit<SceneWhiteboardRenderedEvidence, 'captureStageRev' | 'captureSceneRev'>;
    }
  | { state: 'unqualified' };

interface PredecessorReviewScope {
  episodeId: string;
  authoredDigest: string | null;
  boardContextDigest?: string;
}

export interface WhiteboardAcademicProjection {
  episodeId: string;
  language: string;
  authoredDigest: string;
  runtimeSha256: string | null;
  steps: Array<{
    id: string;
    title: string;
    sentences: WhiteboardEpisodeContent['program']['steps'][number]['sentences'];
    ops: unknown[];
  }>;
  boardReferences: unknown[];
  boardReferenceDigest: string;
  declaredPredecessors: PredecessorReviewScope[];
  prerequisiteQuizOutlineIds?: string[];
  sourceFigures: Array<{
    id: string;
    sha256: string;
    contentRevisionId: string | null;
    unitIds: string[];
  }>;
  widgets: Array<{ kind: string; runtimeSha256: string | null; definition: string | null }>;
  rendered: NativeCapture;
  narration: {
    audio: Array<{
      actionId: string;
      actionIndex: number;
      text: string;
      assetDigest: string | null;
      fingerprint: string | null;
      measuredDurationMs: number | null;
      voice: string | null;
      speed: number | null;
    }>;
    questions: Array<{
      actionIndex: number;
      afterSentenceId: string | null;
      action: ActivityAction;
    }>;
    holds: Array<{
      actionId: string;
      actionIndex: number;
      purpose: string;
      resume: string;
      durationMs: number | null;
    }>;
    measuredSentences: WhiteboardTimeMap | null;
    wordTiming: 'unqualified';
    operationTiming: 'unqualified';
  };
}

// Review descriptions of the two primitives in the pinned widget protocol.
const WIDGET_DEFINITIONS: Readonly<Record<string, string>> = {
  'supply-demand':
    'Demand is P = 10 + demandShift − Q. Supply is P = Q − supplyShift. Equilibrium is the intersection, unshifted at (Q=5, P=5). The expectation compares price and quantity with that starting equilibrium.',
  seasons:
    'The Earth’s axis remains tilted 23.5° in the same direction through the orbit. The expectation names the season in the northern hemisphere and the latitude band where the midday Sun is directly overhead.',
};

function digest(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

export function approvedWhiteboardSourceFigures(
  scene: AppScene,
  context: WhiteboardAcademicReviewContext | undefined,
): SourceVisualManifestEntry[] {
  const outline = context?.outline;
  if (!outline || scene.stageId !== context?.stageId) return [];
  const planned = outline.outlines.find(
    (entry) => entry.id === scene.outlineId && entry.type === 'whiteboard-episode',
  );
  const figures = new Set(planned?.sourceFigureIds ?? []);
  const units = new Set(citedContentUnitIds(scene, outline));
  return (outline.sourceVisuals ?? []).filter(
    (entry) =>
      figures.has(entry.id) && (entry.sourceContentUnitIds ?? []).some((id) => units.has(id)),
  );
}

function reviewOperation(
  op: WhiteboardOp,
  knownFigures: ReadonlyMap<string, SourceVisualManifestEntry>,
): unknown {
  if (op.op !== 'image') return op;
  const { src, ...drawing } = op;
  const figure = knownFigures.get(src);
  return {
    ...drawing,
    sourceFigureId: figure?.id ?? null,
    sourceFigureDigest: figure?.sha256 ?? null,
  };
}

/** Board reads may contain earlier drawings. Do not pass serving paths to a reviewer. */
function reviewedBoardReference(
  value: unknown,
  knownFigures: ReadonlyMap<string, SourceVisualManifestEntry>,
): unknown {
  if (Array.isArray(value))
    return value.map((entry) => reviewedBoardReference(entry, knownFigures));
  if (value === null || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  if (record.op === 'image')
    return reviewOperation(record as unknown as WhiteboardOp, knownFigures);
  return Object.fromEntries(
    Object.entries(record).map(([key, entry]) => [
      key,
      reviewedBoardReference(entry, knownFigures),
    ]),
  );
}

function narrationEvidence(
  scene: AppScene,
  content: WhiteboardEpisodeContent,
): WhiteboardAcademicProjection['narration'] {
  const actions = scene.actions ?? [];
  const speech = actions.filter((action): action is SpeechAction => action.type === 'speech');
  const available = speech.map((action) => Boolean(action.audioId && !action.audioInvalidated));
  const verifiedMaps = speech.map((action, index) => {
    const provenance = sanitizeAudioProvenance(action.audioProvenance);
    if (
      !available[index] ||
      !provenance ||
      provenance.originalDigest !== createHash('sha256').update(action.text).digest('hex')
    )
      return null;
    const segments = provenance.episodeSegmentMap;
    if (
      !segments ||
      (provenance.measuredDurationMs !== undefined &&
        provenance.measuredDurationMs !== segments.durationMs)
    )
      return null;
    return segments;
  });
  const timed = verifiedMaps.every(Boolean) ? episodeSentenceTimeMap(content, verifiedMaps) : null;
  const wordsOf = new Map(
    content.program.steps.flatMap(({ sentences }) =>
      sentences.map(({ id, text }) => [id, text] as const),
    ),
  );
  const normalize = (text: string) => text.replace(/\s+/gu, ' ').trim();
  const matchesAuthoredSpeech = timed?.runs.every(({ sentences }, index) => {
    const authored = sentences.map(({ sentenceId }) => wordsOf.get(sentenceId)!).join(' ');
    return normalize(authored) === normalize(speech[index]!.text);
  });
  return {
    audio: speech.map((action, index) => {
      const provenance = available[index] ? sanitizeAudioProvenance(action.audioProvenance) : null;
      return {
        actionId: action.id,
        actionIndex: actions.indexOf(action),
        text: action.text,
        // AU02's run fingerprint binds the actual sentence audio bytes.
        // Only its identity is reviewed. Media URLs and prepared text stay out.
        assetDigest: available[index] ? digest(action.audioId) : null,
        fingerprint: provenance?.fingerprint ?? null,
        measuredDurationMs: provenance?.measuredDurationMs ?? null,
        voice: provenance?.voice ?? action.voice ?? null,
        speed: provenance?.speed ?? action.speed ?? null,
      };
    }),
    questions: actions.flatMap((action, actionIndex) => {
      if (action.type !== 'activity') return [];
      const run = actions.slice(0, actionIndex).filter((a) => a.type === 'speech').length;
      const afterSentenceId = timed?.runs[run - 1]?.sentences.at(-1)?.sentenceId ?? null;
      return [{ actionIndex, afterSentenceId, action }];
    }),
    holds: actions.flatMap((action, actionIndex) =>
      action.type === 'pause'
        ? [
            {
              actionId: action.id,
              actionIndex,
              purpose: action.purpose,
              resume: action.resume,
              durationMs: action.durationMs ?? null,
            },
          ]
        : [],
    ),
    measuredSentences: matchesAuthoredSpeech ? timed : null,
    wordTiming: 'unqualified',
    operationTiming: 'unqualified',
  };
}

export function whiteboardAcademicProjection(
  scene: AppScene,
  content: WhiteboardEpisodeContent,
  scenes: readonly AppScene[],
  context?: WhiteboardAcademicReviewContext,
): WhiteboardAcademicProjection {
  const { program } = content;
  const scope = context?.stageId === scene.stageId ? context : undefined;
  const before = scenes
    .filter((candidate) => candidate.stageId === scene.stageId && candidate.order < scene.order)
    .sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const board = new Map<string, WhiteboardWriterBoardObject>();
  const predecessorScopes = new Map<string, PredecessorReviewScope>();
  const plans = new Map(
    scope?.outline?.outlines
      .filter((entry) => entry.type === 'whiteboard-episode')
      .map((entry) => [entry.id, entry]),
  );
  const declaredFor = (outlineId: string | undefined) =>
    (outlineId ? (plans.get(outlineId)?.predecessorEpisodeIds ?? []) : []).map(
      (episodeId) => predecessorScopes.get(episodeId) ?? { episodeId, authoredDigest: null },
    );
  const knownFigures = new Map<string, SourceVisualManifestEntry>();
  for (const earlier of before) {
    if (earlier.type !== 'whiteboard-episode' || !isWhiteboardEpisodeContent(earlier.content))
      continue;
    const { episodeId } = earlier.content.program;
    const declared = declaredFor(earlier.outlineId);
    // The same replay used by edit invalidation also captures implicit board reads.
    const reads = JSON.parse(boardEvidence(earlier.content, board)) as unknown[];
    const hasBoardContext = declared.length > 0 || reads.some((read) => read !== null);
    predecessorScopes.set(episodeId, {
      episodeId,
      authoredDigest: digest(earlier.content),
      ...(hasBoardContext ? { boardContextDigest: digest({ declared, reads }) } : {}),
    });
    for (const figure of approvedWhiteboardSourceFigures(earlier, scope))
      knownFigures.set(figure.servingPath, figure);
  }
  const rawReads = JSON.parse(boardEvidence(content, board)) as unknown[];
  const materialReads = rawReads.flatMap((read, operationIndex) =>
    read === null ? [] : [{ operationIndex, reads: reviewedBoardReference(read, knownFigures) }],
  );
  const ownFigures = approvedWhiteboardSourceFigures(scene, scope);
  const ownFigureRefs = new Map(ownFigures.map((figure) => [figure.servingPath, figure]));
  const runtimeSha256 = scope?.runtimeSha256 ?? null;
  const measured = runtimeSha256
    ? currentWhiteboardRenderedEvidence(scene.stageId, scene, scenes, runtimeSha256)
    : null;
  let rendered: NativeCapture = { state: 'unqualified' };
  if (measured) {
    const { captureStageRev: _stage, captureSceneRev: _scene, ...artifact } = measured;
    rendered = { state: 'current', artifact };
  }
  const declaredPredecessors = declaredFor(scene.outlineId);
  const prerequisiteQuizOutlineIds = scene.outlineId
    ? plans.get(scene.outlineId)?.prerequisiteQuizOutlineIds
    : undefined;
  const widgetKinds = new Set<string>(
    program.steps.flatMap(({ ops }) => ops.flatMap((op) => (op.op === 'widget' ? [op.kind] : []))),
  );
  if (rendered.state === 'current') {
    for (const step of rendered.artifact.snapshots) {
      for (const widget of step.widgets) widgetKinds.add(widget.kind);
    }
  }
  return {
    episodeId: program.episodeId,
    language: program.lang,
    authoredDigest: digest(content),
    runtimeSha256,
    steps: program.steps.map(({ id, title, sentences, ops }) => ({
      id,
      title,
      sentences,
      ops: ops.map((op) => reviewOperation(op, ownFigureRefs)),
    })),
    boardReferences: materialReads,
    boardReferenceDigest: digest(rawReads),
    declaredPredecessors,
    ...(prerequisiteQuizOutlineIds?.length ? { prerequisiteQuizOutlineIds } : {}),
    sourceFigures: ownFigures.map(({ id, sha256, contentRevisionId, sourceContentUnitIds }) => ({
      id,
      sha256,
      contentRevisionId: contentRevisionId ?? null,
      unitIds: (sourceContentUnitIds ?? []).filter((id) =>
        citedContentUnitIds(scene, scope?.outline).includes(id),
      ),
    })),
    widgets: [...widgetKinds]
      .sort()
      .map((kind) => ({ kind, runtimeSha256, definition: WIDGET_DEFINITIONS[kind] ?? null })),
    rendered,
    narration: narrationEvidence(scene, content),
  };
}

export const WHITEBOARD_REVIEW_INPUT_PARTIAL =
  'Review input is partial because additional rows exceeded its limit.';

function evidenceLines(rows: string[], maxChars: number): string[] {
  let size = 0;
  const lines: string[] = [];
  for (const row of rows) {
    if (size + row.length + 1 > maxChars) {
      lines.push(WHITEBOARD_REVIEW_INPUT_PARTIAL);
      break;
    }
    lines.push(row);
    size += row.length + 1;
  }
  return lines;
}

/** Use the existing model's board field, with separate budgets so captures cannot crowd out the authored sequence. */
export function whiteboardAcademicBoardLines(projection: WhiteboardAcademicProjection): string[] {
  const { steps, narration, rendered, boardReferences } = projection;
  const authoredSpeech = steps
    .flatMap(({ sentences }) => sentences.map(({ text }) => text))
    .join(' ');
  const storedSpeech = narration.audio.map(({ text }) => text).join(' ');
  return [
    'NATIVE WHITEBOARD EPISODE. The ordered operations and intermediate states below are learner-visible board evidence.',
    ...evidenceLines(
      steps.map((step) => JSON.stringify(step)),
      10_000,
    ),
    ...evidenceLines(
      [
        'Approved book figures: ' + JSON.stringify(projection.sourceFigures),
        'Widget definitions (kind and pinned runtime identity): ' +
          JSON.stringify(projection.widgets),
        'Earlier board objects consumed by these operations:',
        ...boardReferences.map((reference) => JSON.stringify(reference)),
      ],
      6_000,
    ),
    ...(narration.questions.length
      ? evidenceLines(
          [
            'Timed activities (private grading evidence, keys are never shown to learners):',
            ...narration.questions.map((question) => JSON.stringify(question)),
          ],
          10_000,
        )
      : []),
    'RENDERED STEP EVIDENCE: ' + rendered.state,
    ...(rendered.state === 'current'
      ? evidenceLines(
          rendered.artifact.snapshots.map((snapshot) => JSON.stringify(snapshot)),
          10_000,
        )
      : ['Only the authored program is available for visual review.']),
    ...evidenceLines(
      [
        'Stored narration audio identity: ' +
          JSON.stringify(narration.audio.map(({ text: _text, ...audio }) => audio)),
        ...(storedSpeech && storedSpeech !== authoredSpeech
          ? ['Stored speech actions: ' + JSON.stringify(storedSpeech)]
          : []),
        'Authored pauses and their action positions: ' + JSON.stringify(narration.holds),
        'Measured sentence windows: ' +
          (narration.measuredSentences
            ? JSON.stringify(narration.measuredSentences.runs.map(({ sentences }) => sentences))
            : 'unqualified'),
        'Word alignment and operation timing: unqualified.',
      ],
      6_000,
    ),
  ];
}
