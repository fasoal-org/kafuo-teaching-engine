import { describe, expect, it } from 'vitest';

/**
 * GTP fix-plan V1.1 A4 (owner ruling d-22/d-27, contract K5): the release matrix, TE side.
 *
 * | Class (stored id)                | Math                                | non-Math                         |
 * | scored exercise (exercise_solution) | verified attempt                 | verified attempt                 |
 * | check (one_slide_check)          | show solution                       | verified attempt or show solution |
 * | try (slide_try)                  | verified attempt or show solution   | show solution, after the pause   |
 * | independent (independent_attempt) | verified attempt                   | verified attempt                 |
 *
 * An unknown subject is the most restrictive: checks and tries are show-solution only (the
 * try after its pause), independent and exercise verified only. Skip and timeout never
 * release. The backend writes every release; the TE only offers the button where the matrix
 * allows it and honours only the events the matrix lists.
 */
import {
  releaseEventsFor,
  releasedActivityIds,
  withholdScene,
  type HeldActivity,
} from '@/lib/server/teaching-package/attempt-release';
import {
  canOfferShowSolution,
  loadPauseEndedScenes,
  rememberPauseEndedScene,
  type HeldMarker,
} from '@/lib/playback/attempt-hold';
import { expiryRelease } from '@/lib/interaction/activity-runtime';

describe('A4: release events per class and subject (K5)', () => {
  it('Math', () => {
    expect(releaseEventsFor('exercise_solution', 'MATH')).toEqual(['verified_attempt']);
    expect(releaseEventsFor('one_slide_check', 'MATH')).toEqual(['show_solution']);
    expect(releaseEventsFor('slide_try', 'math')).toEqual(['verified_attempt', 'show_solution']);
    expect(releaseEventsFor('independent_attempt', 'MATH')).toEqual(['verified_attempt']);
  });

  it('non-Math', () => {
    expect(releaseEventsFor('exercise_solution', 'CHEMISTRY')).toEqual(['verified_attempt']);
    expect(releaseEventsFor('one_slide_check', 'CHEMISTRY')).toEqual([
      'verified_attempt',
      'show_solution',
    ]);
    expect(releaseEventsFor('slide_try', 'PHYSICS')).toEqual(['show_solution']);
    expect(releaseEventsFor('independent_attempt', 'BIOLOGY')).toEqual(['verified_attempt']);
  });

  it('unknown subject: the most restrictive events', () => {
    for (const subject of [null, undefined, '', '  ']) {
      expect(releaseEventsFor('exercise_solution', subject)).toEqual(['verified_attempt']);
      expect(releaseEventsFor('one_slide_check', subject)).toEqual(['show_solution']);
      expect(releaseEventsFor('slide_try', subject)).toEqual(['show_solution']);
      expect(releaseEventsFor('independent_attempt', subject)).toEqual(['verified_attempt']);
    }
  });
});

const activity = (activityClass: HeldActivity['activityClass'], sceneId = 's1'): HeldActivity =>
  ({
    sceneId,
    activityId: `${activityClass}:${sceneId}`,
    activityClass,
    detection: {
      sceneId,
      candidate: 'slide-try',
      boundaryClass: 'separable',
      preReleaseActionIds: ['sp-read', 'p-try'],
      fullyProtected: false,
      decorationElementIds: [],
      itemElementIds: [],
      checkUnitIds: [],
      reasons: [],
    },
  }) as unknown as HeldActivity;

describe('A4: only the matrix events release (anything else stays held)', () => {
  const release = (a: HeldActivity, reason: string) => ({
    sceneId: a.sceneId,
    activityId: a.activityId,
    reason,
  });

  it('a verified attempt opens a non-Math check, a Math try and an independent application', () => {
    const check = activity('one_slide_check', 'c');
    const tryIt = activity('slide_try', 't');
    const independent = activity('independent_attempt', 'i');
    expect([
      ...releasedActivityIds([check], [release(check, 'verified_attempt')], 'CHEMISTRY'),
    ]).toEqual([check.activityId]);
    expect([...releasedActivityIds([tryIt], [release(tryIt, 'verified_attempt')], 'MATH')]).toEqual(
      [tryIt.activityId],
    );
    expect([
      ...releasedActivityIds([independent], [release(independent, 'verified_attempt')], 'MATH'),
    ]).toEqual([independent.activityId]);
  });

  it('events outside the matrix are ignored (fail closed)', () => {
    const check = activity('one_slide_check', 'c');
    const tryIt = activity('slide_try', 't');
    const independent = activity('independent_attempt', 'i');
    const exercise = activity('exercise_solution', 'e');
    // A Math check opens only by "show solution"; a non-Math try only by "show solution";
    // independent application and the scored exercise are never opened by "show solution".
    expect(releasedActivityIds([check], [release(check, 'verified_attempt')], 'MATH').size).toBe(0);
    expect(releasedActivityIds([tryIt], [release(tryIt, 'verified_attempt')], 'PHYSICS').size).toBe(
      0,
    );
    expect(
      releasedActivityIds([independent], [release(independent, 'show_solution')], 'MATH').size,
    ).toBe(0);
    expect(releasedActivityIds([exercise], [release(exercise, 'show_solution')], 'MATH').size).toBe(
      0,
    );
    // Unknown subject: a verified attempt never opens a check or a try.
    expect(releasedActivityIds([check], [release(check, 'verified_attempt')], null).size).toBe(0);
    expect(releasedActivityIds([tryIt], [release(tryIt, 'verified_attempt')], null).size).toBe(0);
  });
});

describe('A4: non-Math pause-and-try offers "show solution" only after the pause ends', () => {
  const scene = {
    id: 's1',
    actions: [
      { id: 'sp-read', type: 'speech', text: 'جرّب.' },
      { id: 'p-try', type: 'pause', purpose: 'try', resume: 'learner' },
      { id: 's-sol', type: 'speech', text: 'الحل.' },
    ],
    content: { type: 'slide', canvas: { elements: [] } },
  };
  const markerOf = (subjectCode: string | null) =>
    (
      withholdScene(scene, activity('slide_try'), {
        itemsCard: null,
        releaseEvents: releaseEventsFor('slide_try', subjectCode),
        subjectCode,
      }) as unknown as { attemptBoundary: HeldMarker }
    ).attemptBoundary;

  it('the marker asks for the pause on a non-Math or unknown try, never on Math', () => {
    expect(markerOf('PHYSICS').showSolutionAfterPause).toBe(true);
    expect(markerOf(null).showSolutionAfterPause).toBe(true);
    expect(markerOf('MATH').showSolutionAfterPause).toBeUndefined();
  });

  // GTP fix-plan V1.1 B-review minor 5 (changed expectation): a try detected only from its
  // speech cue (no pause kept) is gated too: "show solution" waits until the scene's kept
  // narration (the cue) has ended (the player marks it at the scene's end). Was: not gated.
  it('a try whose delivered scene keeps no pause is gated on its cue narration ending', () => {
    const noPause = { ...scene, actions: scene.actions.filter((a) => a.type !== 'pause') };
    const marker = (
      withholdScene(noPause, activity('slide_try'), {
        itemsCard: null,
        releaseEvents: ['show_solution'],
        subjectCode: 'PHYSICS',
      }) as unknown as { attemptBoundary: HeldMarker }
    ).attemptBoundary;
    expect(marker.showSolutionAfterPause).toBe(true);
  });

  // B-review minor 5: the ended pause (or cue) of a scene survives a reload resume (the tab's
  // session storage, per Stage), so a resumed lesson past the pause still offers the button.
  it('B-review minor 5: the pause-ended scenes persist per Stage for the tab', () => {
    const data = new Map<string, string>();
    const store = {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
    } as unknown as Storage;
    expect(loadPauseEndedScenes('stage-1', store).has('s1')).toBe(false);
    rememberPauseEndedScene('stage-1', 's1', store);
    expect(loadPauseEndedScenes('stage-1', store).has('s1')).toBe(true);
    expect(loadPauseEndedScenes('stage-2', store).has('s1')).toBe(false);
  });

  it('the panel offers the button only where the marker allows it and the pause has ended', () => {
    const base: HeldMarker = {
      state: 'held',
      activityId: 'slide_try:s1',
      activityClass: 'slide_try',
      itemsCard: null,
      releaseEvents: ['show_solution'],
    };
    expect(canOfferShowSolution({ ...base, showSolutionAfterPause: true }, false)).toBe(false);
    expect(canOfferShowSolution({ ...base, showSolutionAfterPause: true }, true)).toBe(true);
    expect(canOfferShowSolution(base, false)).toBe(true);
    expect(canOfferShowSolution({ ...base, releaseEvents: ['verified_attempt'] }, true)).toBe(
      false,
    );
  });

  it('a timer expiry never releases by itself (skip and timeout never release)', () => {
    expect(expiryRelease(['show_solution'])).toEqual({
      autoRelease: false,
      offer: 'show_solution',
    });
    expect(expiryRelease(['verified_attempt'])).toEqual({ autoRelease: false, offer: null });
  });
});
