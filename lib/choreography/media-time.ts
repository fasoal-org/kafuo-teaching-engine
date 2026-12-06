/**
 * GTP Fix Plan V1.1 E2 (FR-DG1-03, WB01/WB03/WB04): the media time an action holds the
 * playback cursor, for the rules that need it without playing (a seek restoring a capped
 * effect, a formed board step fitted to its clip).
 *
 * - A speech holds its clip: the measured clip duration it carries
 *   (`audioProvenance.measuredDurationMs`, GT-10 / E4 writers) where present, else the
 *   deterministic text estimate at 1× (`estimateSpeechDurationMs`), exactly what the
 *   reading timer dwells.
 * - An automatic authored pause holds its interval, which is wall clock (DG5-WP1); at
 *   playback speed `s` that wall interval spans `interval · s` of media time.
 * - Everything else is treated as instant here (effects, marks, the drawings that land
 *   while the speech plays).
 *
 * Pure (imports only `@openmaic/dsl` types and sibling modules).
 */
import type { Action, PauseAction, SpeechAction } from '@openmaic/dsl';
import { estimateSpeechDurationMs } from './timing';
import { authoredPauseMs } from './pause';

/** The media ms of one speech's clip: measured where known, else the text estimate. */
export function speechClipMediaMs(speech: Pick<SpeechAction, 'text' | 'audioProvenance'>): number {
  const measured = speech.audioProvenance?.measuredDurationMs;
  if (typeof measured === 'number' && Number.isFinite(measured) && measured > 0) return measured;
  return estimateSpeechDurationMs(speech.text ?? '');
}

/** The media ms `action` holds the cursor (see the module comment). */
export function actionMediaMs(action: Action, speed = 1): number {
  if (action.type === 'speech') return speechClipMediaMs(action as SpeechAction);
  if (action.type === 'pause') {
    const s = speed > 0 && Number.isFinite(speed) ? speed : 1;
    return authoredPauseMs(action as PauseAction) * s;
  }
  return 0;
}
