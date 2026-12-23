import type { Action, SpeechAction, WhiteboardEpisodeContent } from '@openmaic/dsl';
import { describe, expect, it } from 'vitest';

import { sha256Hex } from '@/lib/server/speech/delivery-instructions';
import { canonicalJson } from '@/lib/server/teaching-package/package-review-input';
import {
  deriveNativeEpisodeProgressMetadata,
  verifyNativeSentenceCursor,
} from '@/lib/server/teaching-package/whiteboard-episode/progress-metadata';
import type { AppScene } from '@/lib/types/stage';

const pin = { stageId: 'native-progress', stageRevision: 8, submittedStageRevision: 8 };
const observation: Action = {
  type: 'pause',
  id: 'hold',
  purpose: 'observation',
  resume: 'auto',
  durationMs: 1000,
};
const first = { id: 'say-first', text: 'AUTHORED_FIRST' };
const second = { id: 'say-second', text: 'AUTHORED_SECOND' };

function speech(id: string, ...sentences: { id: string; text: string }[]): SpeechAction {
  const text = sentences.map((sentence) => sentence.text).join(' ');
  const durationMs = 400 * sentences.length;
  const digest = sha256Hex(text);
  return {
    id,
    type: 'speech',
    text,
    audioId: `PRIVATE_AUDIO_${id}`,
    audioProvenance: {
      fingerprint: 'fixture',
      policyVersion: null,
      originalDigest: digest,
      providerId: 'local',
      modelId: 'recorded',
      voice: 'local',
      speed: 1,
      preparedDigest: digest,
      segments: sentences.length,
      originalChars: text.length,
      preparedChars: text.length,
      responseFormat: 'wav',
      warningCount: 0,
      generatedAt: '2026-12-09T00:00:00.000Z',
      reason: 'initial',
      measuredDurationMs: durationMs,
      episodeSegmentMap: {
        durationMs,
        segments: sentences.map((sentence, index) => ({
          startMs: 400 * index,
          endMs: 400 * (index + 1),
          sentenceIds: [sentence.id],
        })),
      },
    },
  };
}

function scene(
  actions: Action[] = [speech('narration', first, second)],
  sentences = [[first], [second]],
): Extract<AppScene, { type: 'whiteboard-episode' }> {
  const content: WhiteboardEpisodeContent = {
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: {
      episodeId: 'episode',
      title: 'PRIVATE_PROGRAM_TITLE',
      lang: 'en',
      steps: sentences.map((rows, index) => ({
        id: `step-${index + 1}`,
        title: 'PRIVATE_STEP_TITLE',
        say: rows.map(({ text }) => text).join(' '),
        sentences: rows,
        ops: [{ op: 'write', id: `object-${index}`, x: 10, y: 20, text: 'PRIVATE_BOARD' }],
      })),
    },
  };
  return {
    id: 'scene',
    stageId: pin.stageId,
    order: 0,
    title: 'Scene',
    outlineId: 'episode',
    type: 'whiteboard-episode',
    content,
    actions,
  };
}

describe('immutable native episode progression metadata', () => {
  it('emits only the exact authored program digest and ordered step identifiers for an unheld episode', () => {
    const input = scene();
    const metadata = deriveNativeEpisodeProgressMetadata(input, pin);
    expect(metadata).toEqual({
      episodeId: 'episode',
      stageRevision: 8,
      programDigest: sha256Hex(canonicalJson(input.content.program)),
      stepIds: ['step-1', 'step-2'],
      firstUnverifiedStepId: null,
    });
    expect(JSON.stringify(metadata)).not.toMatch(/PRIVATE_|AUTHORED_|say-first|object-0/);
    const altered = structuredClone(input);
    altered.content.program.steps[0]!.title = 'Another authored title';
    expect(deriveNativeEpisodeProgressMetadata(altered, pin)?.programDigest).not.toBe(
      metadata?.programDigest,
    );
  });

  it('drops metadata on unknown or foreign revisions, a mismatched authored identity, or invalid step IDs', () => {
    const input = scene();
    for (const revision of [
      { ...pin, stageId: 'foreign' },
      { ...pin, stageRevision: 9 },
      { ...pin, submittedStageRevision: null },
      { ...pin, stageRevision: -1, submittedStageRevision: -1 },
    ])
      expect(deriveNativeEpisodeProgressMetadata(input, revision)).toBeNull();
    expect(
      deriveNativeEpisodeProgressMetadata({ ...input, outlineId: 'forged-episode' }, pin),
    ).toBeNull();
    input.content.program.steps[1]!.id = input.content.program.steps[0]!.id;
    expect(deriveNativeEpisodeProgressMetadata(input, pin)).toBeNull();
    const tooMany = scene(
      [],
      Array.from({ length: 257 }, () => []),
    );
    expect(deriveNativeEpisodeProgressMetadata(tooMany, pin)).toBeNull();
    for (const rejectedId of [
      ' step',
      'step ',
      'step\u0000x',
      'step\u0085x',
      'step\ufeffx',
      'x'.repeat(201),
      '𐩠'.repeat(57) + 'x'.repeat(143),
    ]) {
      const invalid = scene();
      invalid.content.program.steps[0]!.id = rejectedId;
      expect(deriveNativeEpisodeProgressMetadata(invalid, pin)).toBeNull();
    }
    const longest = scene();
    const boundedId = '𐩠'.repeat(56) + 'x'.repeat(144);
    longest.content.program.steps[0]!.id = boundedId;
    expect(deriveNativeEpisodeProgressMetadata(longest, pin)?.stepIds[0]).toBe(boundedId);
  });

  it('allows early release only for optional thinking while protecting the next sentence', () => {
    const hold = {
      ...observation,
      purpose: 'thinking',
      durationMs: 5000,
      allowContinue: true,
    } as const;
    const input = (action: Action) =>
      deriveNativeEpisodeProgressMetadata(
        scene([speech('lead', first), action, speech('tail', second)]),
        pin,
      );
    expect(input(hold)?.sentenceHolds).toEqual([
      { actionId: hold.id, kind: 'pause', resume: 'learner', afterSentenceId: first.id },
    ]);
    expect(input(hold)?.firstUnverifiedStepId).toBe('step-2');
    expect(input({ ...hold, allowContinue: false })?.sentenceHolds).toMatchObject([
      { resume: 'auto', durationMs: 5000 },
    ]);
    expect(input({ ...observation, allowContinue: true })?.sentenceHolds).toMatchObject([
      { resume: 'auto', durationMs: 1000 },
    ]);
  });

  it('matches independent speech to a measured learner hold and keeps the solution protected', () => {
    const ask = { ...first, text: 'جرّب تحل بنفسك قبل ما نشوف الحل.' };
    const hold = { type: 'pause', purpose: 'thinking', resume: 'learner', id: 'try' } as const;
    const layer = [speech('lead', ask), hold, speech('tail', second)];
    const measured = deriveNativeEpisodeProgressMetadata(scene(layer, [[ask], [second]]), pin);
    expect(measured?.firstUnverifiedStepId).toBe('step-2');
    expect(measured?.sentenceHolds).toMatchObject([{ actionId: 'try', afterSentenceId: ask.id }]);
    const unpaired = scene([speech('all', ask, second)], [[ask], [second]]);
    expect(deriveNativeEpisodeProgressMetadata(unpaired, pin)?.firstUnverifiedStepId).toBe(
      'step-1',
    );
    const guided = { ...first, text: 'قبل ما نحلّل البيانات، وش نلاحظ؟' };
    expect(
      deriveNativeEpisodeProgressMetadata(
        scene([speech('all', guided, second)], [[guided], [second]]),
        pin,
      )?.firstUnverifiedStepId,
    ).toBeNull();
  });
  describe('a spoken attempt with a thinking stop after it', () => {
    const ask = { ...first, text: 'خذ خمس ثوانٍ وفكّر، ثم جرّبها بنفسك.' };
    const optional = {
      type: 'pause',
      id: 'think',
      purpose: 'thinking',
      resume: 'auto',
      durationMs: 5000,
      allowContinue: true,
    } as const;
    const derive = (...between: Action[]) =>
      deriveNativeEpisodeProgressMetadata(
        scene([speech('lead', ask), ...between, speech('tail', second)], [[ask], [second]]),
        pin,
      )!;
    const at = (
      metadata: ReturnType<typeof derive>,
      sentence: { id: string },
      activeHoldActionId: string | null = null,
    ) =>
      verifyNativeSentenceCursor(metadata, {
        episodeId: metadata.episodeId,
        stageRevision: metadata.stageRevision,
        programDigest: metadata.programDigest,
        lastVisibleStepId: sentence.id === ask.id ? 'step-1' : 'step-2',
        lastVisibleSentenceId: sentence.id,
        activeHoldActionId,
        cursorVersion: 2,
      });

    it('opens the rest of the board after a stop saved as optional', () => {
      const metadata = derive(optional);
      // The learner releases it, by the countdown or by Continue. No wait is imposed.
      expect(metadata.sentenceHolds).toEqual([
        { actionId: 'think', kind: 'pause', resume: 'learner', afterSentenceId: ask.id },
      ]);
      expect(metadata.firstUnverifiedStepId).toBe('step-2');
      expect(metadata.firstUnverifiedSentenceId).toBeNull();
      expect(at(metadata, ask, 'think')).toMatchObject({ activeHoldActionId: 'think' });
      expect(at(metadata, second)).toMatchObject({ lastVisibleSentenceId: second.id });
      // The stop belongs to its own sentence only.
      expect(at(metadata, second, 'think')).toBeNull();
    });

    it.each([
      ['no mark at all', { allowContinue: undefined }],
      ['a mark set to false', { allowContinue: false }],
      ['another purpose', { purpose: 'observation' as const }],
      ['no time', { durationMs: undefined }],
      ['more time than a stop may have', { durationMs: 30_001 }],
    ])('stays closed when the words sound optional but the saved stop has %s', (_, change) => {
      const metadata = derive({ ...optional, ...change } as Action);
      expect(metadata.firstUnverifiedStepId).toBe('step-1');
      expect(metadata.firstUnverifiedSentenceId ?? ask.id).toBe(ask.id);
      expect(at(metadata, ask)).toBeNull();
      expect(at(metadata, second)).toBeNull();
    });

    it('keeps a mandatory stop mandatory, also beside an optional one', () => {
      const wait = { type: 'pause', id: 'wait', purpose: 'thinking', resume: 'learner' } as const;
      expect(derive(wait)).toMatchObject({
        sentenceHolds: [{ actionId: 'wait', resume: 'learner' }],
        firstUnverifiedSentenceId: null,
      });
      const both = derive(optional, wait);
      expect(both.sentenceHolds?.map(({ actionId }) => actionId)).toEqual(['think', 'wait']);
      const answer = {
        type: 'activity',
        id: 'answer',
        pattern: 'independent_application',
        prompt: '3 + 4',
        inputType: 'numeric',
        evaluation: 'deterministic',
        key: { kind: 'numeric', value: '7' },
        authority: { source: 'calculation' },
      } as Action;
      expect(derive(optional, answer).sentenceHolds).toMatchObject([
        { actionId: 'think', resume: 'learner' },
        { actionId: 'answer', kind: 'activity', release: 'verified_attempt' },
      ]);
      // An activity the server cannot verify still closes the board at its own place.
      const unverified = derive(optional, { ...answer, practice: true } as unknown as Action);
      expect(unverified.sentenceHolds?.map(({ actionId }) => actionId)).toEqual(['think']);
      expect(unverified.firstUnverifiedSentenceId).toBe(second.id);
      expect(at(unverified, second)).toBeNull();
    });
  });

  it('places the first fully unprovable step after the measured pre-hold run', () => {
    const input = scene([speech('lead', first), observation, speech('tail', second)]);
    expect(deriveNativeEpisodeProgressMetadata(input, pin)?.firstUnverifiedStepId).toBe('step-2');
  });

  it('withholds an entire step if the measured hold falls between its sentences', () => {
    const input = scene(
      [speech('lead', first), observation, speech('tail', second)],
      [[first, second]],
    );
    expect(deriveNativeEpisodeProgressMetadata(input, pin)?.firstUnverifiedStepId).toBe('step-1');
  });

  it('withholds the first step when saved hold evidence or its action binding is missing or stale', () => {
    const lead = speech('lead', first);
    const tail = speech('tail', second);
    for (const bad of [
      { ...lead, audioProvenance: undefined },
      { ...lead, audioInvalidated: true },
      { ...lead, audioProvenance: { ...lead.audioProvenance!, measuredDurationMs: 401 } },
      { ...lead, audioProvenance: { ...lead.audioProvenance!, originalDigest: 'stale' } },
    ]) {
      expect(
        deriveNativeEpisodeProgressMetadata(scene([bad, observation, tail]), pin)
          ?.firstUnverifiedStepId,
      ).toBe('step-1');
    }
    const noActions = { ...scene(), actions: undefined };
    expect(deriveNativeEpisodeProgressMetadata(noActions, pin)?.firstUnverifiedStepId).toBe(
      'step-1',
    );
  });

  it('keeps initial and terminal holds conservative and recognizes a measured sentence cue', () => {
    const narration = speech('all', first, second);
    expect(
      deriveNativeEpisodeProgressMetadata(scene([observation, narration]), pin)
        ?.firstUnverifiedStepId,
    ).toBe('step-1');
    expect(
      deriveNativeEpisodeProgressMetadata(scene([narration, observation]), pin)
        ?.firstUnverifiedStepId,
    ).toBe('step-2');
    const cued = scene([speech('lead', first), observation, speech('tail', second)]);
    cued.content.program.steps[0]!.ops[0]!.cue = { sentenceId: first.id, text: first.text };
    expect(deriveNativeEpisodeProgressMetadata(cued, pin)?.firstUnverifiedStepId).toBe('step-2');
  });
});
