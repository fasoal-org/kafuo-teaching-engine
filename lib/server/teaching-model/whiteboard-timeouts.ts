// Per provider attempt, for both full episodes and field corrections.
// The executor applies the shorter cap only when another route is eligible.
export const WHITEBOARD_TIMEOUTS = {
  primaryTimeoutMs: 60_000,
  timeoutMs: 120_000,
} as const;

// Only the streamed primary with an eligible fallback has a text idle timer.
export const BOARD_TEXT_IDLE_MS = 30_000;

// With subject routing off, the writer has one attempt and no fallback.
export function singleBoardSignal(caller?: AbortSignal): AbortSignal {
  const deadline = AbortSignal.timeout(WHITEBOARD_TIMEOUTS.timeoutMs);
  return caller ? AbortSignal.any([caller, deadline]) : deadline;
}
