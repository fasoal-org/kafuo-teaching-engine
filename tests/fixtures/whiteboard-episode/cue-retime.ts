import { createHash } from 'node:crypto';
import type { SpeechAction, WhiteboardOp, WhiteboardSegmentMap } from '@openmaic/dsl';
import type { AppScene } from '@/lib/types/stage';

type NativeScene = Extract<AppScene, { type: 'whiteboard-episode' }>;

const sentences = [
  { id: 'first', text: 'Draw the marked line.' },
  { id: 'second', text: 'Compare the marked line.' },
  { id: 'held', text: 'Discuss the marked line.' },
];

function measuredSpeech(
  id: string,
  text: string,
  segments: WhiteboardSegmentMap['segments'],
): SpeechAction {
  const durationMs = segments.at(-1)!.endMs;
  return {
    type: 'speech',
    id,
    text,
    audioId: 'existing-audio-' + id,
    audioProvenance: {
      fingerprint: 'recorded-fixture-' + id,
      policyVersion: null,
      originalDigest: createHash('sha256').update(text).digest('hex'),
      responseFormat: 'wav',
      providerId: 'fixture',
      modelId: 'recorded',
      voice: 'fixture',
      speed: 1,
      preparedDigest: 'stored-fixture',
      segments: segments.length,
      preparedChars: text.length,
      originalChars: text.length,
      warningCount: 0,
      generatedAt: '2026-12-01T00:00:00Z',
      reason: 'initial',
      measuredDurationMs: durationMs,
      episodeSegmentMap: { durationMs, segments },
    },
  };
}

/** Two measured sentences in one run and a separate saved asset after a hold. */
export function cueRetimeScene(
  base: NativeScene,
  drawingId = 'target',
  options: { neighbor?: boolean; retainedFigures?: readonly WhiteboardOp[] } = {},
): NativeScene {
  const firstSpeech = measuredSpeech(
    'first-run',
    sentences
      .slice(0, 2)
      .map(({ text }) => text)
      .join(' '),
    [
      { startMs: 0, endMs: 420, sentenceIds: ['first'] },
      { startMs: 420, endMs: 1100, sentenceIds: ['second'] },
    ],
  );
  const heldSpeech = measuredSpeech('held-run', sentences[2]!.text, [
    { startMs: 0, endMs: 780, sentenceIds: ['held'] },
  ]);
  const ops: WhiteboardOp[] = [
    {
      op: 'rect',
      id: drawingId,
      x: 100,
      y: 200,
      w: 50,
      h: 40,
      cue: { sentenceId: 'first', text: 'marked' },
    },
    {
      op: 'line',
      id: 'held-stroke',
      x1: 320,
      y1: 300,
      x2: 420,
      y2: 300,
      cue: { sentenceId: 'held', text: 'marked' },
    },
  ];
  if (options.neighbor) {
    ops.unshift({ op: 'line', id: 'neighbor', x1: 300, y1: 120, x2: 420, y2: 120 });
  }
  return {
    ...base,
    content: {
      ...base.content,
      program: {
        ...base.content.program,
        lang: 'en',
        steps: [
          {
            id: 'cue-step',
            title: 'Inspect the line',
            say: sentences.map(({ text }) => text).join(' '),
            sentences,
            ops,
          },
          ...(options.retainedFigures?.length
            ? [
                {
                  id: 'protected-figures',
                  title: 'Source',
                  say: '',
                  sentences: [],
                  ops: [...options.retainedFigures],
                },
              ]
            : []),
        ],
      },
    },
    actions: [
      firstSpeech,
      { id: 'hold', type: 'pause', purpose: 'observation', resume: 'auto', durationMs: 1200 },
      heldSpeech,
    ],
  };
}

export function moveFixtureCue(scene: NativeScene, sentenceId = 'second'): NativeScene {
  const candidate = structuredClone(scene);
  const op = candidate.content.program.steps[0]!.ops.find((item) => item.op === 'rect')!;
  op.cue!.sentenceId = sentenceId;
  return candidate;
}
