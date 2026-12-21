// Per provider attempt, for both full episodes and field corrections.
// The executor applies the primary cap only when another route is eligible.
// A 60 s primary cap cut gpt-6.1-terra off mid-board on long exercise episodes
// (17 Dec 2026): first text after 11–23 s, then about 80–100 tokens per second.
export const WHITEBOARD_TIMEOUTS = {
  primaryTimeoutMs: 120_000,
  timeoutMs: 120_000,
} as const;

// Only the streamed primary with an eligible fallback has a text idle timer.
export const BOARD_TEXT_IDLE_MS = 30_000;

// With subject routing off, the writer has one attempt and no fallback.
export function singleBoardSignal(caller?: AbortSignal): AbortSignal {
  const deadline = AbortSignal.timeout(WHITEBOARD_TIMEOUTS.timeoutMs);
  return caller ? AbortSignal.any([caller, deadline]) : deadline;
}
