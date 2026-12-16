/**
 * Observations only. No timers, abort signals, retries, or decisions about
 * accepting an answer. All offsets are UTF-16, all times relative to dispatch.
 */
const STALL_MS = 30_000;
const SPACE_RUN = 256;
const BLOCK = 96;
const MAX_PERIOD = 256;

// Linear prefix function on a bounded window. A periodic suffix is a prefix
// of the reversed window. Sample by character count, independent of SSE splits.
function repeatedSuffix(window: string) {
  const end = window.length - 1;
  const prefix = new Uint16Array(window.length);
  for (let i = 1; i <= end; i++) {
    let j = prefix[i - 1];
    while (j && window[end - i] !== window[end - j]) j = prefix[j - 1];
    if (window[end - i] === window[end - j]) j++;
    prefix[i] = j;
    const period = i + 1 - j;
    if (period <= MAX_PERIOD && i + 1 >= Math.max(BLOCK, 4 * period)) return period;
  }
  return 0;
}

export class WhiteboardStreamMonitor {
  private deltas = 0;
  private chars = 0;
  private spaces = 0;
  private spaceRun = 0;
  private maxSpaceRun = 0;
  private lastNonWhitespaceMs: number | null = null;
  private lastStructureMs: number | null = null;
  private maxStructureGapMs = 0;
  private firstTextMs: number | null = null;
  private depth = 0;
  private inString = false;
  private escaped = false;
  private rootStarted = false;
  private closedAt = 0;
  private closedMs: number | null = null;
  private trailingNonWhitespace = 0;
  private repeatWindow = '';
  private repeatPeriod = 0;
  private nonSpaceChars = 0;
  private repeatedChars = 0;

  observe(delta: string, ms: number) {
    if (!delta) return;
    this.deltas++;
    this.firstTextMs ??= ms;
    for (let i = 0; i < delta.length; i++) {
      const c = delta[i];
      this.chars++;
      const space = /\s/u.test(c);
      if (space) {
        this.spaces++;
        this.maxSpaceRun = Math.max(this.maxSpaceRun, ++this.spaceRun);
      } else {
        this.spaceRun = 0;
        this.lastNonWhitespaceMs = ms;
        this.repeatWindow += c;
        if (++this.nonSpaceChars % BLOCK === 0) {
          this.repeatWindow = this.repeatWindow.slice(-4 * MAX_PERIOD);
          const period = repeatedSuffix(this.repeatWindow);
          if (period) {
            this.repeatPeriod ||= period;
            this.repeatedChars += BLOCK;
          }
        }
      }
      if (this.closedAt) {
        if (!space) this.trailingNonWhitespace++;
        continue;
      }
      if (this.inString) {
        if (this.escaped) this.escaped = false;
        else if (c === '\\') this.escaped = true;
        else if (c === '"') this.inString = false;
        continue;
      }
      if (space) continue;
      if (c === '"') this.inString = true;
      if (!'{}[],:'.includes(c)) continue;
      this.maxStructureGapMs = Math.max(
        this.maxStructureGapMs,
        ms - (this.lastStructureMs ?? this.firstTextMs),
      );
      this.lastStructureMs = ms;
      if (c === '{' || c === '[') {
        this.rootStarted = true;
        this.depth++;
      } else if (this.rootStarted && (c === '}' || c === ']') && --this.depth === 0) {
        this.closedAt = this.chars;
        this.closedMs = ms;
      }
    }
  }

  summary(text: string, totalMs: number) {
    const tailPeriod = repeatedSuffix(this.repeatWindow);
    const repeatPeriod = this.repeatPeriod || tailPeriod;
    const repeated = this.repeatedChars + (tailPeriod ? this.nonSpaceChars % BLOCK : 0);
    const structureGapMs =
      this.firstTextMs === null
        ? 0
        : Math.max(
            this.maxStructureGapMs,
            (this.closedMs ?? totalMs) - (this.lastStructureMs ?? this.firstTextMs),
          );
    // Braces alone do not prove valid JSON. Verify at most one candidate,
    // only if more text arrived. Never hand this prefix to the writer.
    let afterJsonChars = 0;
    if (this.closedAt && this.closedAt < this.chars) {
      try {
        JSON.parse(text.slice(0, this.closedAt));
        afterJsonChars = this.chars - this.closedAt;
      } catch {
        /* malformed prefix */
      }
    }
    return {
      deltas: this.deltas,
      chars: this.chars,
      whitespaceChars: this.spaces,
      whitespaceRatio: this.chars ? this.spaces / this.chars : 0,
      maxWhitespaceRun: this.maxSpaceRun,
      trailingWhitespace: this.spaceRun,
      lastNonWhitespaceMs: this.lastNonWhitespaceMs,
      lastStructureMs: this.lastStructureMs,
      maxStructureGapMs: structureGapMs,
      rootClosedMs: this.closedMs,
      afterJsonChars,
      afterJsonNonWhitespace: afterJsonChars ? this.trailingNonWhitespace : 0,
      repeatPeriod: repeatPeriod || null,
      sampledRepetitionRatio: this.nonSpaceChars ? repeated / this.nonSpaceChars : 0,
      flags: {
        whitespace: this.maxSpaceRun >= SPACE_RUN,
        repetition: repeatPeriod > 0,
        structureStall: structureGapMs >= STALL_MS,
        afterJson:
          afterJsonChars > 0 && (this.trailingNonWhitespace > 0 || afterJsonChars >= SPACE_RUN),
      },
    };
  }
}
