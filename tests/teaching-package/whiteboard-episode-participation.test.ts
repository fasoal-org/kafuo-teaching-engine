import { describe, expect, it } from 'vitest';
import { ACTIVITY_PATTERNS, whiteboardTimelineIssues } from '@openmaic/dsl';
import type {
  Action,
  ActivityAction,
  SpeechAction,
  WhiteboardEpisodeContent,
  WhiteboardOp,
  WhiteboardTimeMap,
} from '@openmaic/dsl';
import {
  canExtend,
  expiryRelease,
  reduceActivity,
  remainingMs,
  startActivity,
} from '@/lib/interaction/activity-runtime';
import { feedbackFor } from '@/lib/interaction/feedback';
import {
  parseWhiteboardHostMessage,
  whiteboardHostMessage,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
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

  it.each([
    [
      'choice',
      {
        pattern: 'prediction',
        options: [
          { label: 'Left', value: 'L' },
          { label: 'Right', value: 'R' },
        ],
      },
      'L',
    ],
    ['true_false', { pattern: 'prediction' }, 'true'],
    [
      'numeric',
      {
        pattern: 'understanding_check',
        evaluation: 'deterministic',
        key: { kind: 'numeric', value: '5' },
        authority: { source: 'calculation' },
      },
      '5',
    ],
    ['math_expression', { pattern: 'self_explanation' }, '2x + 1'],
    ['free_text', { pattern: 'reflection' }, 'My notes'],
  ] as [ActivityAction['inputType'], Partial<ActivityAction>, string][])(
    'uses existing formative authority and feedback for %s without giving the timeline a key',
    (inputType, overrides, response) => {
      const task: ActivityAction = {
        id: 'type-case',
        type: 'activity',
        inputType,
        evaluation: 'ack',
        prompt: 'كم ناتج 15 ÷ 3؟',
        pattern: 'understanding_check',
        ...overrides,
      };
      const { participation } = project(first, task, second);
      const id = participation[0]!.actionId;
      const existingScene = { id: 'scene', type: 'whiteboard-episode', actions: [{ ...task }] };
      const { result } = gradeActivityInScenes([existingScene], 'scene', id, response, false);
      const expected = task.evaluation === 'ack' ? 'acknowledged' : 'correct';
      expect(result).toMatchObject({ status: expected, evidenceClass: 'formative' });
      expect(feedbackFor('answered', result.status, task.pattern).evidenceNoteKey).toBe(
        'activity.evidence.formative',
      );
      expect(participation).toEqual([
        { kind: 'activity', actionId: id, runBoundary: 1, atMs: 1100 },
      ]);
    },
  );

  it.each(ACTIVITY_PATTERNS)(
    'binds %s to the same saved action and submit path in both teaching modes',
    (pattern) => {
      const acknowledged = ['prediction', 'self_explanation', 'reflection'].includes(pattern);
      const id = 'activity-' + pattern;
      const task: ActivityAction = acknowledged
        ? {
            id,
            type: 'activity',
            pattern,
            prompt: activity.prompt,
            inputType: 'free_text',
            evaluation: 'ack',
          }
        : { ...activity, id, pattern };
      const { participation } = project(first, task, second);
      expect(participation).toEqual([
        { kind: 'activity', actionId: task.id, runBoundary: 1, atMs: 1100 },
      ]);
      const answer = reduceActivity(startActivity(task, 0), { type: 'edit', draft: '5' });
      expect(answer).toMatchObject({ phase: 'answering', response: null, evaluation: null });
      const pending = reduceActivity(answer, { type: 'submit', now: 1 });
      const scene = { id: 'scene', actions: [{ ...task }] };
      const board = gradeActivityInScenes(
        [{ ...scene, type: 'whiteboard-episode' }],
        scene.id,
        task.id,
        pending.response,
        false,
      );
      const slide = gradeActivityInScenes(
        [{ ...scene, type: 'slide' }],
        scene.id,
        task.id,
        pending.response,
        false,
      );
      expect(board).toEqual(slide);
      expect(board.result).toMatchObject({
        status: acknowledged ? 'acknowledged' : 'correct',
        evidenceClass: 'formative',
      });
      const ended = reduceActivity(pending, { type: 'evaluated', result: board.result });
      expect(ended).toMatchObject({ activityId: task.id, phase: 'evaluated', response: '5' });
      expect(reduceActivity(ended, { type: 'submit', now: 2 })).toBe(ended);
    },
  );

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

  it('retains the existing more-time, timeout and reset behavior at an authored hold', () => {
    const hold = project(first, activity, second).participation[0]!;
    expect(hold.actionId).toBe(activity.id);
    let state = startActivity(activity, 0);
    state = reduceActivity(state, { type: 'edit', draft: '4' });
    expect(canExtend(state)).toBe(true);
    state = reduceActivity(state, { type: 'extend', now: 4000 });
    expect(state.draft).toBe('4');
    expect(canExtend(state)).toBe(false);
    expect(remainingMs(state.timer!, 4000)).toBe(11_000);
    state = reduceActivity(state, { type: 'tick', now: 15_000 });
    expect(state).toMatchObject({ phase: 'timed_out', response: null, evaluation: null });
    expect(expiryRelease(['verified_attempt'])).toEqual({ autoRelease: false, offer: null });
    expect(startActivity(activity, 15_000)).toMatchObject({ phase: 'answering', draft: '' });
    expect(project(first, activity, second).participation[0]).toEqual(hold);
  });
});
