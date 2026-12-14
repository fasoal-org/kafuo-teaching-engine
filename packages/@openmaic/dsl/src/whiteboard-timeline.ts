/**
 * The episode audio, time map and timeline contract (C2) of the Whiteboard-Only teaching
 * format (FRD D18, D19, FR16, FR17; plan S5, S6).
 *
 * Three shapes. Each is checked against the board program of one `whiteboard-episode`
 * content (C1, `./whiteboard-episode.ts`) and takes its episode, step and sentence ids as
 * given:
 *
 * - the **segment map** ({@link WhiteboardSegmentMap}): the provider segments one audio
 *   asset was joined from, with the offsets the join computes (K-19), and the sentences
 *   each segment voices;
 * - the **time map** ({@link WhiteboardTimeMap}): the audio runs of the episode, each one
 *   asset with its segment map, and every sentence of the program, exactly once, with its
 *   window on the clock of its run and, where known, the windows of its words. Every window
 *   records where its timing came from;
 * - the **timeline** ({@link WhiteboardTimeline}): entries that place ops of the program
 *   inside sentence windows, without breaking the authored op order.
 *
 * Neutral on the open decisions:
 *
 * - TC-04 (audio and holds): an episode is voiced by any number of runs, in narration order.
 *   Assets that end at every hold boundary (route A) are several runs; one file per episode
 *   with range-level protection (route B) is one run. Every time is on its own run's clock.
 *   Nothing here knows where a hold is, how a run is bound to a speech action, or how a
 *   time window maps to bytes.
 * - PPD-04 (timestamp mechanism): every sentence window and every word window carries its
 *   {@link WhiteboardTimingSource}: provider timestamps (a), alignment of generated audio
 *   (b), measured segment boundaries or a flagged approximation (the parts of a hybrid, c).
 *   Sources may differ from sentence to sentence and from word to word. Word timing is
 *   optional: a sentence may carry none.
 * - PPD-02 (pauses): gaps between sentences, and between runs, are allowed. A timeline entry
 *   is a tagged union whose only kind today is `op`; any other kind is refused until it is
 *   added here, so a pause or activity entry can be added without changing the op entry.
 * - PPD-03 (voice delivery): no delivery field is read or written.
 *
 * One structural rule: a sentence is voiced inside one run. A sentence is the unit of
 * atomic recovery (FR07) and of cue resolution (C1), so it never straddles two assets.
 *
 * Times are milliseconds of decoded media at 1× on the run's clock (divide by the playback
 * rate for wall time): finite, non-negative, fractions allowed. Contiguity is checked by
 * equality of the stored numbers, never by adding them. Word positions are UTF-16 offsets
 * into the authored sentence `text`, the indexing C1's cue rule uses.
 *
 * Freshness against the narration text and the voice is the audio provenance's (its
 * fingerprint), not this contract's. Pure, dependency-free; never throws.
 */
import type { WhiteboardEpisodeContent, WhiteboardEpisodeIssue } from './whiteboard-episode.js';
import { whiteboardEpisodeIssues } from './whiteboard-episode.js';

/** The format of {@link WhiteboardTimeMap}. Any other value is refused. */
export const WHITEBOARD_TIME_MAP_FORMAT_VERSION = 1;

/** The format of {@link WhiteboardTimeline}. Any other value is refused. */
export const WHITEBOARD_TIMELINE_FORMAT_VERSION = 1;

// ---------------------------------------------------------------------------
// Vocabularies
// ---------------------------------------------------------------------------

/**
 * Where the timing of one window came from (PPD-04):
 *
 * - `provider`: timestamps returned by the speech provider with the audio (PPD-04 a);
 * - `alignment`: alignment of the already generated audio (PPD-04 b);
 * - `segment`: measured provider segment boundaries of the run's segment map. Both ends of
 *   the window are segment boundaries; the window may include the silence a provider
 *   leaves at a segment's edges;
 * - `approximate`: a deterministic approximation (for example proportional to the text).
 *   Its accuracy is not qualified and it is never evidence of word precision.
 *
 * A hybrid (PPD-04 c) records each window's own source.
 */
export type WhiteboardTimingSource = 'provider' | 'alignment' | 'segment' | 'approximate';

/** Every {@link WhiteboardTimingSource}. */
export const WHITEBOARD_TIMING_SOURCES = [
  'provider',
  'alignment',
  'segment',
  'approximate',
] as const satisfies readonly WhiteboardTimingSource[];

type _TimingSourcesExhaustive = [WhiteboardTimingSource] extends [
  (typeof WHITEBOARD_TIMING_SOURCES)[number],
]
  ? true
  : never;
const _timingSourcesExhaustive: _TimingSourcesExhaustive = true;
void _timingSourcesExhaustive;

// ---------------------------------------------------------------------------
// The segment map
// ---------------------------------------------------------------------------

/** One provider segment of an audio asset: its place in the joined asset and what it voices. */
export interface WhiteboardAudioSegment {
  /** End of spoken content before a rendered thinking pause, in run milliseconds. */
  speechEndMs?: number;
  /** Optional verified word offsets, on the joined run clock. */
  words?: WhiteboardWordTiming[];
  /** Where the segment starts in the asset; the first starts at 0, every other where the previous ends. */
  startMs: number;
  /** Where it ends; after its start. The last ends at the asset's `durationMs`. */
  endMs: number;
  /**
   * The sentences it voices, in spoken order. A sentence the segmenter cut (at a clause or
   * a word) is named by both neighbouring segments: last in one, first in the next.
   */
  sentenceIds: string[];
}

/**
 * The segment map of one audio asset: the per-segment offsets the join computes, persisted
 * (plan S6). One segment when the asset came from one provider call.
 */
export interface WhiteboardSegmentMap {
  /** The measured duration of the asset. */
  durationMs: number;
  /** At least one; together they cover the asset from 0 to `durationMs` without gap or overlap. */
  segments: WhiteboardAudioSegment[];
}

// ---------------------------------------------------------------------------
// The time map
// ---------------------------------------------------------------------------

/** The window of one word (or one spoken unit) of a sentence. */
export interface WhiteboardWordTiming {
  /** UTF-16 offset in the sentence `text` where the unit starts. */
  start: number;
  /** UTF-16 offset where it ends (exclusive); after `start`, within the text. */
  end: number;
  /** Inside the sentence window. */
  startMs: number;
  /** Not before `startMs`, inside the sentence window. */
  endMs: number;
  source: WhiteboardTimingSource;
}

/** The window of one sentence on the clock of its run. */
export interface WhiteboardSentenceTiming {
  /** End of spoken content before a rendered thinking pause, in run milliseconds. */
  speechEndMs?: number;
  /** A sentence id of the program. */
  sentenceId: string;
  startMs: number;
  /** After `startMs`, within the run. */
  endMs: number;
  source: WhiteboardTimingSource;
  /**
   * Its words, in text order, without overlap in the text or in time. Absent (or empty)
   * when the word timing is not known.
   */
  words?: WhiteboardWordTiming[];
}

/**
 * One audio run: one asset that plays uninterrupted on its own clock, with its segment map
 * and the sentences it voices, in narration order and without overlap.
 */
export interface WhiteboardAudioRun extends WhiteboardSegmentMap {
  /** At least one. */
  sentences: WhiteboardSentenceTiming[];
}

/**
 * The sentence and word time map of one episode: the runs in narration order. Together they
 * name every sentence of the program exactly once, in the program's order. A program with no
 * sentence (silent steps only) has no run.
 */
export interface WhiteboardTimeMap {
  formatVersion: typeof WHITEBOARD_TIME_MAP_FORMAT_VERSION;
  /** The program's `episodeId`. */
  episodeId: string;
  runs: WhiteboardAudioRun[];
}

// ---------------------------------------------------------------------------
// The timeline
// ---------------------------------------------------------------------------

/**
 * When one op plays: inside the window of a sentence of its own step (for an op with a cue,
 * the cue's sentence), on that sentence's run clock. Ops have no common id (an erase has
 * none; object ids repeat), so the op is named by its step and its index in `ops`. An op
 * without an entry keeps the upstream durations (U-F07).
 */
export interface WhiteboardOpTimelineEntry {
  kind: 'op';
  stepId: string;
  /** The op's index in its step's `ops`. */
  opIndex: number;
  sentenceId: string;
  /** Inside the sentence window. */
  startMs: number;
  /** Not before `startMs`, inside the sentence window. */
  endMs: number;
}

/** Every timeline entry. */
export type WhiteboardTimelineEntry = WhiteboardOpTimelineEntry;

/** The kinds of {@link WhiteboardTimelineEntry}. */
export type WhiteboardTimelineEntryKind = WhiteboardTimelineEntry['kind'];

/** Every {@link WhiteboardTimelineEntryKind}. */
export const WHITEBOARD_TIMELINE_ENTRY_KINDS = [
  'op',
] as const satisfies readonly WhiteboardTimelineEntryKind[];

type _EntryKindsExhaustive = [WhiteboardTimelineEntryKind] extends [
  (typeof WHITEBOARD_TIMELINE_ENTRY_KINDS)[number],
]
  ? true
  : never;
const _entryKindsExhaustive: _EntryKindsExhaustive = true;
void _entryKindsExhaustive;

/** An authored hold between measured narration runs. The Action owns its policy. */
export interface WhiteboardParticipationEntry {
  kind: 'pause' | 'activity';
  actionId: string;
  /** Count of completed runs. Zero is before the first run. */
  runBoundary: number;
  /** End of the preceding run on its own media clock, or zero at the initial boundary. */
  atMs: number;
  /** Host-only location of the exact widget the activity was authored to read. */
  widgetInput?: { stepId: string; widgetId: string; opIndex: number };
}

/**
 * The timeline of one episode. At most one entry per op, in any array order. Taken in
 * authored op order (steps, then `ops`), entries never start before, and never end before,
 * the entry of an earlier op: entries may overlap, but the ops finished at any moment are
 * always a prefix of the authored order. Times on different runs compare by run first.
 */
export interface WhiteboardTimeline {
  formatVersion: typeof WHITEBOARD_TIMELINE_FORMAT_VERSION;
  /** The program's `episodeId`. */
  episodeId: string;
  entries: WhiteboardTimelineEntry[];
  /** Host-only Action placement, in authored order, outside the C3 op timeline. */
  participation?: WhiteboardParticipationEntry[];
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/** One problem of a segment map, time map or timeline, at a path below it. */
export type WhiteboardTimelineIssue = WhiteboardEpisodeIssue;

type Fields = Record<string, unknown>;

function isPlainObject(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A time: a finite, non-negative number of milliseconds. */
function isMs(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

function isTimingSource(value: unknown): value is WhiteboardTimingSource {
  return (WHITEBOARD_TIMING_SOURCES as readonly unknown[]).includes(value);
}

/** A value as `JSON.stringify` writes it; never throws. */
function jsonOf(value: unknown): string {
  try {
    return String(JSON.stringify(value));
  } catch {
    try {
      return String(value);
    } catch {
      return Object.prototype.toString.call(value);
    }
  }
}

const SOURCE_MESSAGE = `source must be one of ${WHITEBOARD_TIMING_SOURCES.join('/')}`;

/** The one issue reported when the episode content itself has problems. */
function contentProblem(content: unknown, what: string): WhiteboardTimelineIssue | undefined {
  if (whiteboardEpisodeIssues(content).length === 0) return undefined;
  return {
    path: '',
    message: `the episode content has problems; a ${what} is checked only against valid content`,
  };
}

function checkFormatVersion(
  doc: Fields,
  expected: number,
  what: string,
  issues: WhiteboardTimelineIssue[],
): void {
  if (doc.formatVersion !== expected) {
    issues.push({
      path: '/formatVersion',
      message: `unsupported ${what} format: expected \`formatVersion\` ${expected}`,
    });
  }
}

function checkEpisodeId(doc: Fields, episodeId: string, issues: WhiteboardTimelineIssue[]): void {
  if (doc.episodeId !== episodeId) {
    issues.push({
      path: '/episodeId',
      message: `expected the program's episode id ${JSON.stringify(episodeId)}`,
    });
  }
}

/** What a valid segment map tells the sentence checks. */
interface SegmentSummary {
  /** The sentences the segments voice, in order, a cut sentence once. */
  sentenceIds: string[];
  /** Per sentence: from the start of the first to the end of the last segment voicing it. */
  spans: Map<string, { startMs: number; endMs: number }>;
  /** Every segment boundary. */
  boundaries: Set<number>;
}

/**
 * Checks the segment map fields of `map` (`durationMs`, `segments`); returns what they tell
 * when they have no problem.
 */
function checkSegmentMap(
  map: Fields,
  path: string,
  issues: WhiteboardTimelineIssue[],
): SegmentSummary | undefined {
  const before = issues.length;
  const durationMs = isMs(map.durationMs) && map.durationMs > 0 ? map.durationMs : undefined;
  if (durationMs === undefined) {
    issues.push({
      path: `${path}/durationMs`,
      message: 'expected a positive, finite `durationMs`',
    });
  }
  const segments = map.segments;
  if (!Array.isArray(segments) || segments.length === 0) {
    issues.push({ path: `${path}/segments`, message: 'expected a non-empty array `segments`' });
    return undefined;
  }

  const summary: SegmentSummary = { sentenceIds: [], spans: new Map(), boundaries: new Set() };
  const seen = new Set<string>();
  // The end of the previous segment and its last sentence, when they are well formed.
  let previousEnd: number | undefined;
  let previousLast: string | undefined;
  // By index, so that a hole of a sparse list is read (as `undefined`) and refused.
  for (let k = 0; k < segments.length; k += 1) {
    const segmentPath = `${path}/segments/${k}`;
    const segment: unknown = segments[k];
    if (!isPlainObject(segment)) {
      issues.push({ path: segmentPath, message: 'segment must be an object' });
      previousEnd = undefined;
      previousLast = undefined;
      continue;
    }
    const startMs = isMs(segment.startMs) ? segment.startMs : undefined;
    const endMs = isMs(segment.endMs) ? segment.endMs : undefined;
    if (startMs === undefined) {
      issues.push({
        path: `${segmentPath}/startMs`,
        message: 'expected a finite, non-negative `startMs`',
      });
    } else if (k === 0 && startMs !== 0) {
      issues.push({ path: `${segmentPath}/startMs`, message: 'the first segment starts at 0' });
    } else if (k > 0 && previousEnd !== undefined && startMs !== previousEnd) {
      issues.push({
        path: `${segmentPath}/startMs`,
        message: 'a segment starts where the previous segment ends',
      });
    }
    if (endMs === undefined) {
      issues.push({
        path: `${segmentPath}/endMs`,
        message: 'expected a finite, non-negative `endMs`',
      });
    } else if (startMs !== undefined && endMs <= startMs) {
      issues.push({ path: `${segmentPath}/endMs`, message: 'a segment ends after it starts' });
    } else if (k === segments.length - 1 && durationMs !== undefined && endMs !== durationMs) {
      issues.push({
        path: `${segmentPath}/endMs`,
        message: 'the last segment ends at `durationMs`',
      });
    }
    if (startMs !== undefined) summary.boundaries.add(startMs);
    if (
      segment.speechEndMs !== undefined &&
      (!isMs(segment.speechEndMs) ||
        startMs === undefined ||
        endMs === undefined ||
        segment.speechEndMs <= startMs ||
        segment.speechEndMs > endMs)
    ) {
      issues.push({
        path: segmentPath + '/speechEndMs',
        message: 'speech must end within its segment',
      });
    }
    if (endMs !== undefined) summary.boundaries.add(endMs);
    previousEnd = endMs;

    const ids = segment.sentenceIds;
    if (!Array.isArray(ids) || ids.length === 0) {
      issues.push({
        path: `${segmentPath}/sentenceIds`,
        message: 'expected a non-empty array of sentence ids',
      });
      previousLast = undefined;
      continue;
    }
    let last: string | undefined;
    for (let j = 0; j < ids.length; j += 1) {
      const id: unknown = ids[j];
      const idPath = `${segmentPath}/sentenceIds/${j}`;
      if (!isId(id)) {
        issues.push({ path: idPath, message: 'a sentence id is a non-empty string' });
        last = undefined;
        continue;
      }
      last = id;
      const cutFromPrevious = j === 0 && id === previousLast;
      if (seen.has(id) && !cutFromPrevious) {
        issues.push({
          path: idPath,
          message: `sentence id ${JSON.stringify(id)} repeats; only a sentence cut between two neighbouring segments is named by both`,
        });
        continue;
      }
      if (cutFromPrevious) {
        const span = summary.spans.get(id);
        if (span && endMs !== undefined) span.endMs = endMs;
        continue;
      }
      seen.add(id);
      summary.sentenceIds.push(id);
      if (startMs !== undefined && endMs !== undefined) {
        summary.spans.set(id, { startMs, endMs });
      }
    }
    previousLast = last;
  }
  return issues.length === before ? summary : undefined;
}

/**
 * Every problem of one segment map on its own: a positive measured duration, at least one
 * segment, segments contiguous from 0 to `durationMs`, and well-formed sentence ids (a
 * sentence named twice only when cut between neighbours). Which sentences they must be is
 * checked with the time map ({@link whiteboardTimeMapIssues}). Reports only; never repairs.
 */
export function whiteboardSegmentMapIssues(map: unknown): WhiteboardTimelineIssue[] {
  if (!isPlainObject(map)) return [{ path: '', message: 'a segment map must be an object' }];
  const issues: WhiteboardTimelineIssue[] = [];
  checkSegmentMap(map, '', issues);
  return issues;
}

/** Structural guard for {@link WhiteboardSegmentMap}: the map has no problem. */
export function isWhiteboardSegmentMap(value: unknown): value is WhiteboardSegmentMap {
  return whiteboardSegmentMapIssues(value).length === 0;
}

/** The sentences of a valid program, by id, in narration order. */
interface ProgramSentences {
  order: string[];
  byId: Map<string, { text: string; step: number }>;
}

function programSentences(content: WhiteboardEpisodeContent): ProgramSentences {
  const order: string[] = [];
  const byId = new Map<string, { text: string; step: number }>();
  content.program.steps.forEach((step, stepIndex) => {
    for (const sentence of step.sentences) {
      order.push(sentence.id);
      byId.set(sentence.id, { text: sentence.text, step: stepIndex });
    }
  });
  return { order, byId };
}

/** A window of the clock: `startMs` to `endMs`. */
interface Window {
  startMs: number;
  endMs: number;
}

function checkWords(
  words: unknown,
  path: string,
  text: string | undefined,
  window: Window | undefined,
  boundaries: Set<number> | undefined,
  issues: WhiteboardTimelineIssue[],
): void {
  if (!Array.isArray(words)) {
    issues.push({ path, message: '`words` must be an array when present' });
    return;
  }
  let previous: { end: number; endMs: number } | undefined;
  for (let k = 0; k < words.length; k += 1) {
    const wordPath = `${path}/${k}`;
    const word: unknown = words[k];
    if (!isPlainObject(word)) {
      issues.push({ path: wordPath, message: 'word must be an object' });
      previous = undefined;
      continue;
    }
    const { start, end, startMs, endMs } = word;
    const spanOk =
      Number.isInteger(start) &&
      Number.isInteger(end) &&
      (start as number) >= 0 &&
      (start as number) < (end as number) &&
      (text === undefined || (end as number) <= text.length);
    if (!spanOk) {
      issues.push({
        path: wordPath,
        message: 'a word spans integer `start` < `end` within its sentence text',
      });
    }
    const timeOk = isMs(startMs) && isMs(endMs) && startMs <= endMs;
    if (!timeOk) {
      issues.push({ path: wordPath, message: 'a word needs finite `startMs` <= `endMs`' });
    } else if (window && (startMs < window.startMs || endMs > window.endMs)) {
      issues.push({ path: wordPath, message: 'a word lies inside its sentence window' });
    }
    if (!isTimingSource(word.source)) {
      issues.push({ path: `${wordPath}/source`, message: SOURCE_MESSAGE });
    } else if (
      word.source === 'segment' &&
      timeOk &&
      boundaries &&
      !(boundaries.has(startMs) && boundaries.has(endMs))
    ) {
      issues.push({
        path: `${wordPath}/source`,
        message: 'a `segment` window starts and ends on segment boundaries',
      });
    }
    if (spanOk && timeOk) {
      if (previous && ((start as number) < previous.end || startMs < previous.endMs)) {
        issues.push({
          path: wordPath,
          message: 'a word starts after the previous word ends, in the text and in time',
        });
      }
      previous = { end: end as number, endMs };
    } else {
      previous = undefined;
    }
  }
}

/** The sentence ids the runs name, as the time map check collects them. */
interface SpokenSentences {
  /** Well-formed, known, first-named ids, in map order, with their path. */
  spoken: { id: string; path: string }[];
  seen: Set<string>;
  /** Whether an id was malformed, unknown or repeated. */
  idProblem: boolean;
}

function checkRun(
  run: unknown,
  path: string,
  sentences: ProgramSentences,
  spoken: SpokenSentences,
  issues: WhiteboardTimelineIssue[],
): void {
  if (!isPlainObject(run)) {
    issues.push({ path, message: 'run must be an object' });
    return;
  }
  const summary = checkSegmentMap(run, path, issues);
  const durationMs = isMs(run.durationMs) && run.durationMs > 0 ? run.durationMs : undefined;
  const list = run.sentences;
  if (!Array.isArray(list) || list.length === 0) {
    issues.push({
      path: `${path}/sentences`,
      message: 'a run voices a non-empty array `sentences`',
    });
    return;
  }

  const runIds: string[] = [];
  let previousEnd: number | undefined;
  for (let j = 0; j < list.length; j += 1) {
    const sentencePath = `${path}/sentences/${j}`;
    const timing: unknown = list[j];
    if (!isPlainObject(timing)) {
      issues.push({ path: sentencePath, message: 'sentence timing must be an object' });
      spoken.idProblem = true;
      previousEnd = undefined;
      continue;
    }

    const id = timing.sentenceId;
    const known = isId(id) ? sentences.byId.get(id) : undefined;
    if (!isId(id)) {
      issues.push({
        path: `${sentencePath}/sentenceId`,
        message: 'expected non-empty string `sentenceId`',
      });
      spoken.idProblem = true;
    } else {
      runIds.push(id);
      if (known === undefined) {
        issues.push({
          path: `${sentencePath}/sentenceId`,
          message: `unknown sentence id ${JSON.stringify(id)}`,
        });
        spoken.idProblem = true;
      } else if (spoken.seen.has(id)) {
        issues.push({
          path: `${sentencePath}/sentenceId`,
          message: `repeated sentence id ${JSON.stringify(id)}`,
        });
        spoken.idProblem = true;
      } else {
        spoken.seen.add(id);
        spoken.spoken.push({ id, path: `${sentencePath}/sentenceId` });
      }
    }

    const { startMs, endMs } = timing;
    let window: Window | undefined;
    if (!isMs(startMs)) {
      issues.push({
        path: `${sentencePath}/startMs`,
        message: 'expected a finite, non-negative `startMs`',
      });
    }
    if (!isMs(endMs)) {
      issues.push({
        path: `${sentencePath}/endMs`,
        message: 'expected a finite, non-negative `endMs`',
      });
    }
    if (isMs(startMs) && isMs(endMs)) {
      if (endMs <= startMs) {
        issues.push({
          path: `${sentencePath}/endMs`,
          message: 'a sentence window ends after it starts',
        });
      } else if (durationMs !== undefined && endMs > durationMs) {
        issues.push({
          path: `${sentencePath}/endMs`,
          message: 'a sentence window ends within its run (`durationMs`)',
        });
      } else {
        if (
          timing.speechEndMs !== undefined &&
          (!isMs(timing.speechEndMs) || timing.speechEndMs <= startMs || timing.speechEndMs > endMs)
        ) {
          issues.push({
            path: sentencePath + '/speechEndMs',
            message: 'speech must end within its sentence',
          });
        }
        window = { startMs, endMs };
      }
      if (previousEnd !== undefined && startMs < previousEnd) {
        issues.push({
          path: `${sentencePath}/startMs`,
          message: 'a sentence window starts after the previous sentence of its run ends',
        });
      }
    }

    if (!isTimingSource(timing.source)) {
      issues.push({ path: `${sentencePath}/source`, message: SOURCE_MESSAGE });
    }
    if (summary && window && isId(id)) {
      const span = summary.spans.get(id);
      if (span && (window.startMs < span.startMs || window.endMs > span.endMs)) {
        issues.push({
          path: sentencePath,
          message: 'a sentence window lies within the segments that voice it',
        });
      }
      if (
        timing.source === 'segment' &&
        !(summary.boundaries.has(window.startMs) && summary.boundaries.has(window.endMs))
      ) {
        issues.push({
          path: `${sentencePath}/source`,
          message: 'a `segment` window starts and ends on segment boundaries',
        });
      }
    }

    if (timing.words !== undefined) {
      checkWords(
        timing.words,
        `${sentencePath}/words`,
        known?.text,
        window && isMs(timing.speechEndMs) ? { ...window, endMs: timing.speechEndMs } : window,
        summary?.boundaries,
        issues,
      );
    }
    previousEnd = window ? window.endMs : undefined;
  }

  if (
    summary &&
    runIds.length === list.length &&
    (summary.sentenceIds.length !== runIds.length ||
      summary.sentenceIds.some((id, index) => id !== runIds[index]))
  ) {
    issues.push({
      path: `${path}/segments`,
      message: 'the segments voice exactly the sentences of their run, in order',
    });
  }
}

/**
 * Every problem of a time map against its episode content: the envelope, each run (its
 * segment map, its sentence windows and word windows, their sources), and the sentence ids:
 * every sentence of the program named exactly once (a missing, an unknown and a repeated id
 * are each refused), in the program's order. Content with problems is refused as a whole.
 * Reports only; never repairs. Unknown fields are ignored.
 */
export function whiteboardTimeMapIssues(
  timeMap: unknown,
  content: unknown,
): WhiteboardTimelineIssue[] {
  const problem = contentProblem(content, 'time map');
  if (problem) return [problem];
  const program = (content as WhiteboardEpisodeContent).program;
  if (!isPlainObject(timeMap)) return [{ path: '', message: 'a time map must be an object' }];

  const issues: WhiteboardTimelineIssue[] = [];
  checkFormatVersion(timeMap, WHITEBOARD_TIME_MAP_FORMAT_VERSION, 'time map', issues);
  checkEpisodeId(timeMap, program.episodeId, issues);
  const runs = timeMap.runs;
  if (!Array.isArray(runs)) {
    issues.push({ path: '/runs', message: 'expected array `runs`' });
    return issues;
  }

  const sentences = programSentences(content as WhiteboardEpisodeContent);
  const spoken: SpokenSentences = { spoken: [], seen: new Set(), idProblem: false };
  for (let i = 0; i < runs.length; i += 1) {
    checkRun(runs[i], `/runs/${i}`, sentences, spoken, issues);
  }

  let missing = false;
  for (const id of sentences.order) {
    if (spoken.seen.has(id)) continue;
    missing = true;
    issues.push({ path: '/runs', message: `missing sentence id ${JSON.stringify(id)}` });
  }
  if (!missing && !spoken.idProblem) {
    for (let k = 0; k < sentences.order.length; k += 1) {
      if (spoken.spoken[k].id === sentences.order[k]) continue;
      issues.push({
        path: spoken.spoken[k].path,
        message: `sentence out of narration order: expected ${JSON.stringify(sentences.order[k])}`,
      });
      break;
    }
  }
  return issues;
}

/** Structural guard for {@link WhiteboardTimeMap} against its episode content. */
export function isWhiteboardTimeMap(value: unknown, content: unknown): value is WhiteboardTimeMap {
  return whiteboardTimeMapIssues(value, content).length === 0;
}

/** A placed op, kept for the order check. */
interface PlacedOp {
  step: number;
  op: number;
  run: number;
  startMs: number;
  endMs: number;
  isEffect: boolean;
  path: string;
}

/** Whether `(runA, msA)` is earlier than `(runB, msB)`: by run first, then by time. */
function earlier(runA: number, msA: number, runB: number, msB: number): boolean {
  return runA < runB || (runA === runB && msA < msB);
}

/**
 * Checks one op entry; returns it for the order check when it has no problem.
 */
function checkOpEntry(
  entry: Fields,
  path: string,
  content: WhiteboardEpisodeContent,
  steps: Map<string, number>,
  sentenceSteps: Map<string, number>,
  windows: Map<string, Window & { run: number }>,
  placed: Set<string>,
  issues: WhiteboardTimelineIssue[],
): PlacedOp | undefined {
  const before = issues.length;

  const stepId = entry.stepId;
  const step = isId(stepId) ? steps.get(stepId) : undefined;
  if (!isId(stepId)) {
    issues.push({ path: `${path}/stepId`, message: 'expected non-empty string `stepId`' });
  } else if (step === undefined) {
    issues.push({ path: `${path}/stepId`, message: `unknown step id ${JSON.stringify(stepId)}` });
  }

  const opIndex = entry.opIndex;
  const ops = step === undefined ? undefined : content.program.steps[step].ops;
  const op =
    ops !== undefined && Number.isInteger(opIndex) && (opIndex as number) >= 0
      ? ops[opIndex as number]
      : undefined;
  if (!Number.isInteger(opIndex) || (opIndex as number) < 0) {
    issues.push({ path: `${path}/opIndex`, message: 'expected a non-negative integer `opIndex`' });
  } else if (ops !== undefined && op === undefined) {
    issues.push({
      path: `${path}/opIndex`,
      message: `unknown op: step ${JSON.stringify(stepId)} has ${ops.length} ops`,
    });
  } else if (op !== undefined) {
    const key = `${step}:${opIndex as number}`;
    if (placed.has(key)) {
      issues.push({ path: `${path}/opIndex`, message: 'repeated entry for one op' });
    }
    placed.add(key);
  }

  const sentenceId = entry.sentenceId;
  const window = isId(sentenceId) ? windows.get(sentenceId) : undefined;
  if (!isId(sentenceId)) {
    issues.push({ path: `${path}/sentenceId`, message: 'expected non-empty string `sentenceId`' });
  } else if (window === undefined) {
    issues.push({
      path: `${path}/sentenceId`,
      message: `unknown sentence id ${JSON.stringify(sentenceId)}`,
    });
  } else if (step !== undefined && sentenceSteps.get(sentenceId) !== step) {
    issues.push({
      path: `${path}/sentenceId`,
      message: 'an op is placed in a sentence of its own step',
    });
  } else if (op?.cue !== undefined && op.cue.sentenceId !== sentenceId) {
    issues.push({
      path: `${path}/sentenceId`,
      message: "an op with a cue is placed in its cue's sentence",
    });
  }

  const { startMs, endMs } = entry;
  if (!isMs(startMs)) {
    issues.push({ path: `${path}/startMs`, message: 'expected a finite, non-negative `startMs`' });
  }
  if (!isMs(endMs)) {
    issues.push({ path: `${path}/endMs`, message: 'expected a finite, non-negative `endMs`' });
  }
  if (isMs(startMs) && isMs(endMs)) {
    if (endMs < startMs) {
      issues.push({ path: `${path}/endMs`, message: 'an entry does not end before it starts' });
    } else if (window && (startMs < window.startMs || endMs > window.endMs)) {
      issues.push({ path, message: 'a timeline entry lies inside its sentence window' });
    }
  }

  if (issues.length !== before || step === undefined || window === undefined) return undefined;
  return {
    step,
    op: opIndex as number,
    run: window.run,
    startMs: startMs as number,
    endMs: endMs as number,
    isEffect: op?.op === 'spotlight' || op?.op === 'laser',
    path,
  };
}

function checkParticipationEntries(
  value: unknown,
  timeMap: WhiteboardTimeMap,
  content: WhiteboardEpisodeContent,
  issues: WhiteboardTimelineIssue[],
): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) {
    issues.push({ path: '/participation', message: 'expected array `participation`' });
    return;
  }
  const seen = new Set<string>();
  let previousBoundary = 0;
  for (const [index, entry] of value.entries()) {
    const path = `/participation/${index}`;
    if (!isPlainObject(entry)) {
      issues.push({ path, message: 'participation entry must be an object' });
      continue;
    }
    const { kind, actionId, runBoundary, atMs, widgetInput } = entry;
    if (kind !== 'pause' && kind !== 'activity') {
      issues.push({ path: `${path}/kind`, message: 'expected an authored pause or activity' });
    }
    if (!isId(actionId) || seen.has(actionId)) {
      issues.push({ path: `${path}/actionId`, message: 'expected a unique Action id' });
    } else {
      seen.add(actionId);
    }
    if (
      Object.keys(entry).some(
        (key) => !['kind', 'actionId', 'runBoundary', 'atMs', 'widgetInput'].includes(key),
      )
    ) {
      issues.push({ path, message: 'participation carries only Action identity and placement' });
    }
    if (widgetInput !== undefined) {
      const step = isPlainObject(widgetInput)
        ? content.program.steps.find(({ id }) => id === widgetInput.stepId)
        : undefined;
      const op =
        isPlainObject(widgetInput) &&
        typeof widgetInput.opIndex === 'number' &&
        Number.isSafeInteger(widgetInput.opIndex)
          ? step?.ops[widgetInput.opIndex]
          : undefined;
      if (
        kind !== 'activity' ||
        !isPlainObject(widgetInput) ||
        Object.keys(widgetInput).length !== 3 ||
        op?.op !== 'widget' ||
        op.kind !== 'supply-demand' ||
        op.id !== widgetInput.widgetId
      ) {
        issues.push({ path: `${path}/widgetInput`, message: 'expected the exact activity widget' });
      }
    }
    if (
      typeof runBoundary !== 'number' ||
      !Number.isSafeInteger(runBoundary) ||
      runBoundary < 0 ||
      runBoundary > timeMap.runs.length
    ) {
      issues.push({
        path: `${path}/runBoundary`,
        message: 'expected a measured narration run boundary',
      });
      continue;
    }
    if (runBoundary < previousBoundary) {
      issues.push({
        path: `${path}/runBoundary`,
        message: 'participation follows narration run order',
      });
    }
    previousBoundary = runBoundary;
    const expected = runBoundary === 0 ? 0 : timeMap.runs[runBoundary - 1]!.durationMs;
    if (atMs !== expected) {
      issues.push({ path: `${path}/atMs`, message: 'expected the exact measured run end' });
    }
  }
}

/**
 * Every problem of a timeline against its episode content and that content's time map: the
 * envelope; each entry's kind, its step, op and sentence ids (a step id, an op index or a
 * sentence id the program does not have is refused), its sentence (one of its own step; an
 * op with a cue, the cue's sentence), its window (inside the sentence window); at most one
 * entry per op; and the op order (see {@link WhiteboardTimeline}). Content with problems, or
 * a time map with problems, is refused as a whole. Reports only; never repairs.
 */
export function whiteboardTimelineIssues(
  timeline: unknown,
  content: unknown,
  timeMap: unknown,
): WhiteboardTimelineIssue[] {
  const problem = contentProblem(content, 'timeline');
  if (problem) return [problem];
  if (whiteboardTimeMapIssues(timeMap, content).length > 0) {
    return [
      {
        path: '',
        message: 'the time map has problems; a timeline is checked only against a valid time map',
      },
    ];
  }
  const episode = content as WhiteboardEpisodeContent;
  if (!isPlainObject(timeline)) return [{ path: '', message: 'a timeline must be an object' }];

  const issues: WhiteboardTimelineIssue[] = [];
  checkFormatVersion(timeline, WHITEBOARD_TIMELINE_FORMAT_VERSION, 'timeline', issues);
  checkEpisodeId(timeline, episode.program.episodeId, issues);
  checkParticipationEntries(timeline.participation, timeMap as WhiteboardTimeMap, episode, issues);
  const entries = timeline.entries;
  if (!Array.isArray(entries)) {
    issues.push({ path: '/entries', message: 'expected array `entries`' });
    return issues;
  }

  const steps = new Map<string, number>();
  const sentenceSteps = new Map<string, number>();
  episode.program.steps.forEach((step, index) => {
    steps.set(step.id, index);
    for (const sentence of step.sentences) sentenceSteps.set(sentence.id, index);
  });
  const windows = new Map<string, Window & { run: number }>();
  (timeMap as WhiteboardTimeMap).runs.forEach((run, runIndex) => {
    for (const sentence of run.sentences) {
      windows.set(sentence.sentenceId, {
        run: runIndex,
        startMs: sentence.startMs,
        endMs: sentence.speechEndMs ?? sentence.endMs,
      });
    }
  });

  const placed = new Set<string>();
  const ordered: PlacedOp[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const path = `/entries/${i}`;
    const entry: unknown = entries[i];
    if (!isPlainObject(entry)) {
      issues.push({ path, message: 'timeline entry must be an object' });
      continue;
    }
    if (!(WHITEBOARD_TIMELINE_ENTRY_KINDS as readonly unknown[]).includes(entry.kind)) {
      issues.push({
        path: `${path}/kind`,
        message: `unknown timeline entry kind ${jsonOf(entry.kind)}`,
      });
      continue;
    }
    const op = checkOpEntry(entry, path, episode, steps, sentenceSteps, windows, placed, issues);
    if (op) ordered.push(op);
  }

  ordered.sort((a, b) => a.step - b.step || a.op - b.op);
  let prior: PlacedOp | undefined;
  let priorBoardOp: PlacedOp | undefined;
  for (const current of ordered) {
    if (prior && earlier(current.run, current.startMs, prior.run, prior.startMs)) {
      issues.push({
        path: `${current.path}/startMs`,
        message: 'op order broken: this op starts before the op authored before it',
      });
    }
    // Temporary effects can overlap ordinary ink and can finish independently.
    if (!current.isEffect) {
      if (
        priorBoardOp &&
        earlier(current.run, current.endMs, priorBoardOp.run, priorBoardOp.endMs)
      ) {
        issues.push({
          path: `${current.path}/endMs`,
          message: 'op order broken: this op ends before the op authored before it ends',
        });
      }
      priorBoardOp = current;
    }
    prior = current;
  }
  return issues;
}

/** Structural guard for {@link WhiteboardTimeline} against its content and time map. */
export function isWhiteboardTimeline(
  value: unknown,
  content: unknown,
  timeMap: unknown,
): value is WhiteboardTimeline {
  return whiteboardTimelineIssues(value, content, timeMap).length === 0;
}
