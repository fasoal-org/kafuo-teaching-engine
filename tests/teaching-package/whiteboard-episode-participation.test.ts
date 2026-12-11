import { describe, expect, it } from 'vitest';
import { ACTIVITY_INPUT_TYPES, ACTIVITY_PATTERNS, whiteboardTimelineIssues } from '@openmaic/dsl';
import type {
  Action,
  ActivityAction,
  ActivityInputType,
  ActivityKey,
  ActivityOption,
  ActivityPattern,
  SpeechAction,
  WhiteboardEpisodeContent,
  WhiteboardOp,
  WhiteboardTimeMap,
} from '@openmaic/dsl';
import { ACK_ONLY_PATTERNS } from '@/lib/interaction/activity';
import {
  canExtend,
  expiryRelease,
  outcomeClassOf,
  persistableActivityState,
  reduceActivity,
  remainingMs,
  restoreActivityState,
  startActivity,
} from '@/lib/interaction/activity-runtime';
import { feedbackFor } from '@/lib/interaction/feedback';
import {
  parseWhiteboardHostMessage,
  whiteboardHostMessage,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import { createWhiteboardPreviewRunSequence } from '@/lib/playback/whiteboard-preview-run-sequence';
import type { BindableBankQuestion } from '@/lib/server/teaching-package/activity-key-authority';
import { gradeActivityInScenes } from '@/lib/server/teaching-package/learner-activity';
import { sha256Hex } from '@/lib/server/speech/delivery-instructions';
import {
  projectWhiteboardEpisodeParticipation,
  WHITEBOARD_PARTICIPATION_INVALID,
} from '@/lib/server/teaching-package/whiteboard-episode/participation';
import { buildWhiteboardEpisodeTimeline } from '@/lib/server/teaching-package/whiteboard-episode/timeline';

const content: WhiteboardEpisodeContent = {
  type: 'whiteboard-episode',
  formatVersion: 1,
  program: {
    episodeId: 'fixture-episode',
    title: 'Fixture',
    lang: 'en',
    steps: [
      {
        id: 'step',
        title: 'Explain',
        say: 'Start here. Read this. Move on.',
        sentences: [
          { id: 'start', text: 'Start here.' },
          { id: 'read', text: 'Read this.' },
          { id: 'move', text: 'Move on.' },
        ],
        ops: [],
      },
    ],
  },
};

const timeMap: WhiteboardTimeMap = {
  formatVersion: 1,
  episodeId: content.program.episodeId,
  runs: [
    {
      durationMs: 1100,
      segments: [
        { startMs: 0, endMs: 430, sentenceIds: ['start'] },
        { startMs: 430, endMs: 1100, sentenceIds: ['read'] },
      ],
      sentences: [
        { sentenceId: 'start', startMs: 50, endMs: 350, source: 'provider' },
        { sentenceId: 'read', startMs: 460, endMs: 950, source: 'provider' },
      ],
    },
    {
      durationMs: 730,
      segments: [{ startMs: 0, endMs: 730, sentenceIds: ['move'] }],
      sentences: [{ sentenceId: 'move', startMs: 50, endMs: 680, source: 'provider' }],
    },
  ],
};

function speech(id: string, text: string, index: number): SpeechAction {
  const { durationMs, segments } = timeMap.runs[index]!;
  return {
    type: 'speech',
    id,
    text,
    audioId: 'audio-' + id,
    audioProvenance: {
      fingerprint: 'fixture',
      policyVersion: null,
      originalDigest: sha256Hex(text),
      responseFormat: 'wav',
      providerId: 'local',
      modelId: 'recorded',
      voice: 'local',
      speed: 1,
      preparedDigest: 'fixture',
      segments: segments.length,
      preparedChars: text.length,
      originalChars: text.length,
      warningCount: 0,
      generatedAt: '2026-12-09T00:00:00.000Z',
      reason: 'initial',
      measuredDurationMs: durationMs,
      episodeSegmentMap: { durationMs, segments },
    },
  };
}

const first = speech('first', 'Start here. Read this.', 0);
const second = speech('second', 'Move on.', 1);
const pause: Action = {
  type: 'pause',
  id: 'observe',
  purpose: 'observation',
  resume: 'auto',
  durationMs: 1200,
};
const activity: ActivityAction = {
  type: 'activity',
  id: 'take-part',
  pattern: 'understanding_check',
  prompt: 'كم ناتج 15 ÷ 3؟',
  inputType: 'numeric',
  evaluation: 'deterministic',
  key: { kind: 'numeric', value: '5' },
  authority: { source: 'calculation' },
  timer: { durationMs: 10_000, extensionMs: 5_000, maxExtensions: 1 },
  help: { hint: 'USE_APPROVED_SOURCE', explanation: 'TEACHER_ONLY_EXPLANATION' },
};

type InputFixture = {
  prompt: string;
  response: string;
  key: ActivityKey;
  answer: BindableBankQuestion['answer'];
  options?: ActivityOption[];
};

const inputs: Record<ActivityInputType, InputFixture> = {
  choice: {
    prompt: 'اختر ناتج 6 × 7.',
    response: 'B',
    key: { kind: 'choice', values: ['B'] },
    answer: { type: 'choice', value: 'B' },
    options: [
      { label: '36', value: 'A' },
      { label: '42', value: 'B' },
    ],
  },
  true_false: {
    prompt: 'هل للمربع أربعة أضلاع متساوية؟',
    response: 'true',
    key: { kind: 'true_false', value: true },
    answer: { type: 'bool', value: true },
  },
  numeric: {
    prompt: 'كم ناتج 15 ÷ 3؟',
    response: '5',
    key: { kind: 'numeric', value: '5' },
    answer: { type: 'number', value: 5 },
  },
  math_expression: {
    prompt: 'اكتب عبارة تمثل مجموع ضعف عدد وواحد.',
    response: '2x + 1',
    key: { kind: 'math_expression', expression: '2x+1' },
    answer: { type: 'text', value: '2x+1' },
  },
  free_text: {
    prompt: 'ما اسم الشكل الذي له ثلاثة أضلاع؟',
    response: 'مثلث',
    key: { kind: 'text', accepted: ['مثلث'] },
    answer: { type: 'text', value: 'مثلث' },
  },
};

function participationFixture(pattern: ActivityPattern, inputType: ActivityInputType) {
  const { prompt, response, key, answer, options } = inputs[inputType];
  const acknowledged = ACK_ONLY_PATTERNS.has(pattern);
  const questionId = ACTIVITY_INPUT_TYPES.indexOf(inputType) + 1;
  const bankItem: BindableBankQuestion = {
    questionId,
    rowVersion: 1,
    prompt,
    kind: key.kind,
    answer,
    ...(options ? { options: options.map(({ value, label }) => ({ letter: value, label })) } : {}),
  };
  const task: ActivityAction = {
    id: `activity-${pattern}-${inputType}`,
    type: 'activity',
    pattern,
    inputType,
    prompt,
    timer: activity.timer,
    evaluation: acknowledged ? 'ack' : 'deterministic',
    ...(options ? { options } : {}),
    ...(acknowledged
      ? {}
      : { key, authority: { source: 'bank', questionId, rowVersion: bankItem.rowVersion } }),
  };
  return { task, response, acknowledged, evidence: { bankItems: [bankItem] } };
}

function project(...actions: Action[]) {
  return projectWhiteboardEpisodeParticipation(content, timeMap, actions);
}

const widget: WhiteboardOp = { op: 'widget', id: 'demand', kind: 'supply-demand' };
const widgetActivity: ActivityAction = {
  ...activity,
  prompt: 'أدخل مقدار تحرك منحنى الطلب.',
  key: { kind: 'numeric', value: '1' },
  whiteboardWidgetInput: { stepId: 'step', widgetId: 'demand' },
};

function contentWithOps(...ops: WhiteboardOp[]): WhiteboardEpisodeContent {
  return {
    ...content,
    program: { ...content.program, steps: [{ ...content.program.steps[0]!, ops }] },
  };
}

describe('Whiteboard-Only participation projection', () => {
  it('exposes only the authored widget position at its completed numeric hold', () => {
    const board = contentWithOps(widget);
    const options = { actions: [first, widgetActivity, second] };
    const { timeline } = buildWhiteboardEpisodeTimeline(board, timeMap, options);
    expect(timeline.participation).toEqual([
      {
        kind: 'activity',
        actionId: widgetActivity.id,
        runBoundary: 1,
        atMs: 1100,
        widgetInput: { stepId: 'step', widgetId: 'demand', opIndex: 0 },
      },
    ]);
    expect(
      projectWhiteboardEpisodeParticipation(board, timeMap, options.actions).participation,
    ).toEqual(timeline.participation);
    expect(whiteboardTimelineIssues(timeline, board, timeMap)).toEqual([]);
    const bridge = parseWhiteboardHostMessage(
      whiteboardHostMessage('load', {
        episodes: [{ episodeId: content.program.episodeId, program: board.program, timeline }],
      }),
    );
    expect(bridge).not.toBeNull();
    expect(JSON.stringify(bridge)).not.toMatch(/widgetInput|take-part|TEACHER_ONLY/);
  });

  it.each([
    { label: 'future widget', ops: [{ ...widget, cue: { sentenceId: 'move', text: 'Move' } }] },
    { label: 'duplicate widget', ops: [widget, { ...widget }] },
    { label: 'removed widget', ops: [widget, { op: 'erase', ids: ['demand.d'] }] },
    {
      label: 'unknown regional erasure',
      ops: [widget, { op: 'erase', region: { x: 0, y: 0, w: 50, h: 50 } }],
    },
    { label: 'wrong widget kind', ops: [{ ...widget, kind: 'seasons' }] },
    { label: 'hidden curve', ops: [{ ...widget, params: { show: ['axes'] } }] },
    { label: 'local grading widget', ops: [{ ...widget, params: { ask: 'equilibrium' } }] },
  ] satisfies { label: string; ops: WhiteboardOp[] }[])('refuses $label', ({ ops }) => {
    expect(() =>
      buildWhiteboardEpisodeTimeline(contentWithOps(...ops), timeMap, {
        actions: [first, widgetActivity, second],
      }),
    ).toThrow(expect.objectContaining({ code: WHITEBOARD_PARTICIPATION_INVALID }));
  });

  it('never guesses a widget or accepts a nonnumeric or unscored activity', () => {
    const board = contentWithOps(widget);
    for (const rejected of [
      { ...widgetActivity, whiteboardWidgetInput: { stepId: 'step', widgetId: 'another' } },
      {
        ...widgetActivity,
        inputType: 'free_text' as const,
        evaluation: 'graded' as const,
        key: undefined,
      },
      { ...widgetActivity, authority: undefined },
    ]) {
      expect(() =>
        buildWhiteboardEpisodeTimeline(board, timeMap, {
          actions: [first, rejected, second],
        }),
      ).toThrow(expect.objectContaining({ code: WHITEBOARD_PARTICIPATION_INVALID }));
    }
  });

  it('adds optional C2 participation from the Actions without changing op-only construction', () => {
    const unchanged = buildWhiteboardEpisodeTimeline(content, timeMap);
    const actions = [first, pause, activity, second];
    const enriched = buildWhiteboardEpisodeTimeline(content, timeMap, { actions });
    expect(unchanged.timeline).not.toHaveProperty('participation');
    expect(enriched.timeline).toEqual({
      ...unchanged.timeline,
      participation: project(...actions).participation,
    });
    expect(whiteboardTimelineIssues(enriched.timeline, content, timeMap)).toEqual([]);
    expect(() =>
      buildWhiteboardEpisodeTimeline(content, timeMap, {
        actions: [first, pause, { ...second, text: 'Unexpected narration.' }],
      }),
    ).toThrow(expect.objectContaining({ code: WHITEBOARD_PARTICIPATION_INVALID }));
  });

  it('refuses unmeasured, duplicate, out-of-order and payload-bearing C2 entries', () => {
    const { timeline } = buildWhiteboardEpisodeTimeline(content, timeMap);
    const valid = { kind: 'pause', actionId: 'observe', runBoundary: 1, atMs: 1100 };
    for (const participation of [
      [{ ...valid, atMs: 950 }],
      [{ ...valid, runBoundary: 3 }],
      [valid, valid],
      [valid, { ...valid, actionId: 'earlier', runBoundary: 0, atMs: 0 }],
      [{ ...valid, key: 'should-not-cross-the-boundary' }],
    ]) {
      expect(whiteboardTimelineIssues({ ...timeline, participation }, content, timeMap)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            path: expect.stringMatching(/^\/participation\//),
          }),
        ]),
      );
    }
  });

  it('preserves leading, adjacent, and final holds at exact measured asset boundaries', () => {
    const projection = project(
      { ...pause, id: 'before', resume: 'learner' },
      first,
      pause,
      activity,
      second,
      { ...pause, id: 'after' },
    );
    expect(projection).toEqual({
      participation: [
        { kind: 'pause', actionId: 'before', runBoundary: 0, atMs: 0 },
        { kind: 'pause', actionId: 'observe', runBoundary: 1, atMs: 1100 },
        { kind: 'activity', actionId: 'take-part', runBoundary: 1, atMs: 1100 },
        { kind: 'pause', actionId: 'after', runBoundary: 2, atMs: 730 },
      ],
      runs: [
        { actionId: 'first', audioId: 'audio-first', episodeOffsetMs: 0, durationMs: 1100 },
        { actionId: 'second', audioId: 'audio-second', episodeOffsetMs: 1100, durationMs: 730 },
      ],
    });
    const timeline = JSON.stringify(projection.participation);
    expect(timeline).not.toMatch(/key|authority|help|prompt|audio|inputType|EXPLANATION|SOURCE/);
  });

  it('supports a wholly silent episode without inventing a run', () => {
    const silent = {
      ...content,
      program: {
        ...content.program,
        steps: [{ ...content.program.steps[0]!, say: '', sentences: [] }],
      },
    };
    expect(
      projectWhiteboardEpisodeParticipation(silent, { ...timeMap, runs: [] }, [pause, activity]),
    ).toEqual({
      runs: [],
      participation: [
        { kind: 'pause', actionId: 'observe', runBoundary: 0, atMs: 0 },
        { kind: 'activity', actionId: 'take-part', runBoundary: 0, atMs: 0 },
      ],
    });
  });

  it('keeps activity and pause placement outside the existing runtime message', () => {
    const { participation } = project(first, pause, activity, second);
    const timeline = {
      formatVersion: 1 as const,
      episodeId: content.program.episodeId,
      entries: [],
      participation,
    };
    const delivered = parseWhiteboardHostMessage(
      whiteboardHostMessage('load', {
        episodes: [{ episodeId: content.program.episodeId, program: content.program, timeline }],
      }),
    );
    expect(delivered).toMatchObject({
      kind: 'load',
      episodes: [
        {
          timeline: { formatVersion: 1, episodeId: content.program.episodeId, entries: [] },
        },
      ],
    });
    expect(JSON.stringify(delivered)).not.toMatch(/participation|take-part|observe|EXPLANATION/);
  });

  it.each([
    ['a partial first sentence', [{ ...first, text: 'Start here.' }, pause, second]],
    [
      'stale narration provenance',
      [
        { ...first, audioProvenance: { ...first.audioProvenance!, originalDigest: 'stale' } },
        pause,
        second,
      ],
    ],
    [
      'swapped recorded segments',
      [{ ...first, audioProvenance: second.audioProvenance }, pause, second],
    ],
    ['separate runs without an authored hold', [first, second]],
    ['an extra speech Action', [first, pause, second, { ...second, id: 'extra' }]],
    ['a missing speech Action', [first, pause]],
    ['a duplicate Action ID', [first, pause, { ...activity, id: pause.id }, second]],
    [
      'a pause with a newly invented purpose',
      [first, { ...pause, purpose: 'invented' } as never, second],
    ],
    [
      'a recheck displaced from its source Action',
      [
        first,
        activity,
        pause,
        { ...activity, id: 'recheck', conditional: { after: activity.id, when: 'incorrect' } },
        second,
      ],
    ],
  ] as [string, Action[]][])('refuses %s rather than moving a hold', (_reason, actions) => {
    try {
      projectWhiteboardEpisodeParticipation(content, timeMap, actions);
      expect.unreachable('The participation projection should have been rejected');
    } catch (error) {
      expect(error).toMatchObject({ code: WHITEBOARD_PARTICIPATION_INVALID });
    }
  });

  it.each(
    ACTIVITY_PATTERNS.flatMap((pattern) =>
      ACTIVITY_INPUT_TYPES.map((inputType) => ({ pattern, inputType })),
    ),
  )('shares slide grading and feedback for $pattern with $inputType', ({ pattern, inputType }) => {
    const { task, response, acknowledged, evidence } = participationFixture(pattern, inputType);
    expect(project(first, task, second).participation).toEqual([
      { kind: 'activity', actionId: task.id, runBoundary: 1, atMs: 1100 },
    ]);
    const drafting = reduceActivity(startActivity(task, 0), { type: 'edit', draft: response });
    expect(drafting).toMatchObject({ phase: 'answering', response: null, evaluation: null });
    const pending = reduceActivity(drafting, { type: 'submit', now: 1 });
    expect(pending.response).toBe(response);

    const grade = (type: 'slide' | 'whiteboard-episode', authority = evidence) =>
      gradeActivityInScenes(
        [{ id: 'scene', type, actions: [{ ...task }] }],
        'scene',
        task.id,
        pending.response,
        false,
        {},
        authority,
      );
    const board = grade('whiteboard-episode');
    expect(board).toEqual(grade('slide'));
    expect(board.result).toMatchObject({
      status: acknowledged ? 'acknowledged' : 'correct',
      evidenceClass: 'formative',
    });
    if (!acknowledged) {
      const staleEvidence = {
        bankItems: evidence.bankItems.map((item) => ({ ...item, rowVersion: 2 })),
      };
      const stale = grade('whiteboard-episode', staleEvidence);
      expect(stale).toEqual(grade('slide', staleEvidence));
      expect(stale.result.status).toBe('not_gradable');
    }
    const feedback = feedbackFor('answered', board.result.status, pattern);
    expect(feedback.evidenceNoteKey).toBe('activity.evidence.formative');
    if (pattern === 'prediction') expect(feedback.showExplanation).toBe(false);

    const ended = reduceActivity(pending, { type: 'evaluated', result: board.result });
    expect(ended).toMatchObject({ activityId: task.id, phase: 'evaluated', response });
    expect(outcomeClassOf(ended)).toBe('answered');
    expect(reduceActivity(ended, { type: 'submit', now: 2 })).toBe(ended);
  });

  it('keeps a typed answer without verified authority ungraded', () => {
    const task = { ...activity, authority: undefined };
    const id = project(first, task, second).participation[0]!.actionId;
    const scene = { id: 'scene', type: 'whiteboard-episode', actions: [{ ...task }] };
    expect(gradeActivityInScenes([scene], 'scene', id, '5', true)).toMatchObject({
      result: { status: 'not_gradable', evidenceClass: 'formative' },
    });
    expect(gradeActivityInScenes([scene], 'scene', id, '5', true)).not.toHaveProperty(
      'explanation',
    );
  });

  it.each(ACTIVITY_INPUT_TYPES)(
    'extends, times out, resets and resumes the player for %s',
    async (inputType) => {
      const { task, response, evidence } = participationFixture('understanding_check', inputType);
      const identity = {
        stageId: 'stage',
        sceneId: 'scene',
        episodeId: content.program.episodeId,
        playbackAttemptId: 'preview',
      };
      const { timeline } = buildWhiteboardEpisodeTimeline(content, timeMap, {
        actions: [first, task, second],
      });
      type Options = Parameters<typeof createWhiteboardPreviewRunSequence>[0];
      const holds: Parameters<Options['onHold']>[0][] = [];
      const played: { runIndex: number; ended: () => void }[] = [];
      const opened: string[] = [];
      const player = createWhiteboardPreviewRunSequence({
        identity,
        currentIdentity: () => identity,
        content,
        timeMap,
        timeline,
        speechActionIds: [first.id, second.id],
        openRun: async ({ runIndex, speechActionId }) => {
          opened.push(speechActionId);
          return { identity, runIndex, speechActionId, audioId: 'audio-' + speechActionId };
        },
        playRun: ({ runIndex }, _audioId, { ended }) => {
          played.push({ runIndex, ended });
          return () => {};
        },
        onHold: (hold) => holds.push(hold),
      });

      try {
        player.start();
        await Promise.resolve();
        played[0]!.ended();
        await Promise.resolve();
        expect(player.state).toBe('held');
        expect(holds[0]?.entry).toEqual({
          kind: 'activity',
          actionId: task.id,
          runBoundary: 1,
          atMs: 1100,
        });

        let state = reduceActivity(startActivity(task, 0), { type: 'edit', draft: response });
        expect(canExtend(state)).toBe(true);
        state = reduceActivity(state, { type: 'extend', now: 4000 });
        expect(state.draft).toBe(response);
        expect(canExtend(state)).toBe(false);
        expect(remainingMs(state.timer!, 4000)).toBe(11_000);
        const saved = persistableActivityState(state, 5000);
        const restored = restoreActivityState(saved, task.id);
        expect(restored).toMatchObject({
          draft: response,
          phase: 'answering',
          timer: { since: null, remainingMs: 10_000 },
        });
        state = reduceActivity(state, { type: 'tick', now: 15_000 });
        expect(state).toMatchObject({ phase: 'timed_out', response: null, evaluation: null });
        expect(outcomeClassOf(state)).toBe('timed_out');
        expect(expiryRelease(['verified_attempt'])).toEqual({ autoRelease: false, offer: null });
        expect(opened).toEqual([first.id]);

        player.reset();
        expect(holds[0]!.resume()).toBe(false);
        await Promise.resolve();
        played[1]!.ended();
        await Promise.resolve();
        expect(player.state).toBe('held');
        expect(holds[1]?.entry).toEqual(holds[0]?.entry);
        const reset = startActivity(task, 15_000);
        expect(reset).toMatchObject({ phase: 'answering', draft: '', response: null });
        expect(canExtend(reset)).toBe(true);

        const drafted = reduceActivity(reset, { type: 'edit', draft: response });
        const pending = reduceActivity(drafted, { type: 'submit', now: 15_001 });
        expect(opened).toEqual([first.id, first.id]);
        const { result } = gradeActivityInScenes(
          [{ id: 'scene', type: 'whiteboard-episode', actions: [{ ...task }] }],
          'scene',
          task.id,
          pending.response,
          false,
          {},
          evidence,
        );
        expect(result.status).toBe('correct');
        const evaluated = reduceActivity(pending, { type: 'evaluated', result });
        expect(outcomeClassOf(evaluated)).toBe('answered');
        expect(holds[1]!.resume()).toBe(true);
        expect(holds[1]!.resume()).toBe(false);
        await Promise.resolve();
        expect(opened).toEqual([first.id, first.id, second.id]);
        expect(played.map(({ runIndex }) => runIndex)).toEqual([0, 0, 1]);
        played[2]!.ended();
        await Promise.resolve();
        expect(player.state).toBe('finished');
      } finally {
        player.destroy();
      }
    },
  );
});
