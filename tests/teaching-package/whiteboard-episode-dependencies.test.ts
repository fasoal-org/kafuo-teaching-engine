import { describe, expect, it } from 'vitest';
import {
  buildEpisodeDependencyGraph,
  readyWhiteboardWave,
  downstreamEpisodeIds,
  WHITEBOARD_EPISODE_DEPENDENCY_INVALID,
  WhiteboardEpisodeDependencyError,
} from '@/lib/server/teaching-package/whiteboard-episode/dependencies';

function episode(id: string, ...predecessorEpisodeIds: string[]) {
  return { id, type: 'whiteboard-episode' as const, predecessorEpisodeIds };
}

describe('whiteboard episode dependencies', () => {
  it('orders dependencies and batches deterministically and excludes assessment scenes', () => {
    const summary = episode('summary', 'practice', 'example', 'opener');
    const outlines = [
      episode('opener'),
      { id: 'quiz', type: 'quiz' as const },
      episode('example', 'opener'),
      episode('definition'),
      episode('practice', 'definition'),
      summary,
    ];
    const graph = buildEpisodeDependencyGraph(outlines);

    expect(graph.authoredEpisodeIds).toEqual([
      'opener',
      'example',
      'definition',
      'practice',
      'summary',
    ]);
    expect([...graph.predecessorsByEpisodeId]).toEqual([
      ['opener', []],
      ['example', ['opener']],
      ['definition', []],
      ['practice', ['definition']],
      ['summary', ['opener', 'example', 'practice']],
    ]);
    expect(graph.eligibleBatches).toEqual([
      ['opener', 'definition'],
      ['example', 'practice'],
      ['summary'],
    ]);
    expect(buildEpisodeDependencyGraph(outlines)).toEqual(graph);
    expect(summary.predecessorEpisodeIds).toEqual(['practice', 'example', 'opener']);
  });

  it('returns each downstream episode once and in authored order for partial regeneration', () => {
    const graph = buildEpisodeDependencyGraph([
      episode('a'),
      episode('b', 'a'),
      episode('unrelated'),
      episode('c', 'a'),
      episode('d', 'b', 'c'),
      episode('e', 'd'),
    ]);

    expect(downstreamEpisodeIds(graph, ['a'])).toEqual(['b', 'c', 'd', 'e']);
    expect(downstreamEpisodeIds(graph, ['c', 'b'])).toEqual(['d', 'e']);
    expect(downstreamEpisodeIds(graph, ['e'])).toEqual([]);
    expect(downstreamEpisodeIds(graph, [])).toEqual([]);
  });

  it('uses exact opaque outline IDs and treats non-episode IDs as unknown references', () => {
    const outlines = [
      episode('episode-A'),
      { id: 'objective-quiz', type: 'quiz' as const },
      episode('episode-B', 'episode-a'),
    ];
    expect(() => buildEpisodeDependencyGraph(outlines)).toThrow(
      expect.objectContaining({ issue: 'unknown_predecessor', predecessorId: 'episode-a' }),
    );
    expect(() =>
      buildEpisodeDependencyGraph([
        ...outlines.slice(0, 2),
        episode('episode-B', 'objective-quiz'),
      ]),
    ).toThrow(
      expect.objectContaining({ issue: 'unknown_predecessor', predecessorId: 'objective-quiz' }),
    );
  });

  it.each([
    { issue: 'missing_episode_id', outlines: [episode(' ')] },
    { issue: 'duplicate_episode_id', outlines: [episode('a'), episode('a')] },
    {
      issue: 'duplicate_episode_id',
      outlines: [episode('a'), { id: 'a', type: 'quiz' as const }],
    },
    {
      issue: 'invalid_predecessor_ids',
      outlines: [{ id: 'a', type: 'whiteboard-episode' as const }],
    },
    { issue: 'invalid_predecessor_ids', outlines: [episode('a'), episode('b', '')] },
    { issue: 'duplicate_predecessor', outlines: [episode('a'), episode('b', 'a', 'a')] },
    { issue: 'self_predecessor', outlines: [episode('a', 'a')] },
    { issue: 'forward_predecessor', outlines: [episode('a', 'b'), episode('b')] },
  ])('refuses $issue', ({ issue, outlines }) => {
    expect(() => buildEpisodeDependencyGraph(outlines)).toThrow(WhiteboardEpisodeDependencyError);
    expect(() => buildEpisodeDependencyGraph(outlines)).toThrow(
      expect.objectContaining({ code: WHITEBOARD_EPISODE_DEPENDENCY_INVALID, issue }),
    );
  });

  it('returns no native episodes for a slide and quiz plan', () => {
    expect(
      buildEpisodeDependencyGraph([
        { id: 'same', type: 'slide' },
        { id: 'same', type: 'quiz' },
      ]),
    ).toEqual({ authoredEpisodeIds: [], predecessorsByEpisodeId: new Map(), eligibleBatches: [] });
  });

  it('rejects a stale changed episode ID before computing downstream dependencies', () => {
    const graph = buildEpisodeDependencyGraph([episode('a')]);
    expect(() => downstreamEpisodeIds(graph, ['replaced-episode'])).toThrow(
      expect.objectContaining({ issue: 'unknown_changed_episode', episodeId: 'replaced-episode' }),
    );
  });
});

it('schedules ready siblings and roots only until a missing prerequisite, quiz or retained episode', () => {
  const outlines = [
    episode('base'),
    episode('a', 'base'),
    episode('b', 'base'),
    episode('c'),
    episode('d', 'a', 'b'),
    { id: 'check', type: 'quiz' as const },
    episode('after'),
  ];
  const graph = buildEpisodeDependencyGraph(outlines);
  const wave = (start: number, done: string[], kept: string[] = []) =>
    readyWhiteboardWave(
      graph,
      outlines,
      start,
      new Set(done),
      new Map(kept.map((id) => [id, true])),
    );
  expect(wave(0, [])).toEqual([0]);
  expect(wave(1, ['base'])).toEqual([1, 2, 3]);
  expect(wave(1, ['base'], ['b'])).toEqual([1]);
  expect(wave(4, ['base', 'a'])).toEqual([]);
  expect(wave(4, ['base', 'a', 'b', 'c'])).toEqual([4]);
});
