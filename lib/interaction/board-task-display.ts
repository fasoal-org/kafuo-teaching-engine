// Only activities compiled by checkedQuestions, with the independent problem
// already on the board. The scoring expression is not the student's task.
type BoardTask = {
  id?: unknown;
  inputType?: unknown;
  pattern?: unknown;
  prompt?: unknown;
  entryPrompt?: unknown;
  authority?: unknown;
  evaluation?: unknown;
};

export function independentBoardNumber(action: BoardTask) {
  return (
    typeof action.id === 'string' &&
    /^wb-check-[0-9a-f]{24}-\d+$/u.test(action.id) &&
    action.inputType === 'numeric' &&
    action.pattern === 'independent_application'
  );
}

export function boardTaskDisplay(action: BoardTask) {
  const { prompt } = action;
  if (typeof prompt !== 'string') return undefined;
  if (!independentBoardNumber(action)) return prompt;
  // Authored text is never a public prompt override. A bound paper task can
  // opt into the fixed entry instruction. Rebuild it even for older drafts
  // which copied free-form speech into entryPrompt.
  const authority = action.authority;
  if (
    action.evaluation === 'deterministic' &&
    typeof action.entryPrompt === 'string' &&
    action.entryPrompt.trim() &&
    authority &&
    typeof authority === 'object' &&
    'source' in authority &&
    (authority.source === 'calculation' || authority.source === 'guide_item')
  )
    return entryRequest(action.entryPrompt, /\p{Script=Arabic}/u.test(prompt));
  const note = 'حلّ سؤال السبورة كاملًا وبرّر خطواتك. التصحيح الآلي للعدد المطلوب في الشرح فقط.';
  if (prompt.endsWith(note)) return prompt;
  if (/^\s*احسب\s+[\d٠-٩۰-۹.٫+−*/×÷()\s-]+[؟?]?\s*$/u.test(prompt)) return note;
  if (/^\s*calculate\s+[\d.+−*/×÷()\s-]+[?]?\s*$/iu.test(prompt))
    return 'Solve the board problem and justify your steps. Only the number requested in the narration is graded.';
  return /برّر|برر|فسّر|وضح|علّل/u.test(prompt) ? prompt + ' ' + note : prompt;
}

// Fixed copy never names an operation, answer or unverified unit.
// Keep the two-argument authoring API. Speech is never safe display copy.
export function entryRequest(_spoken: string, arabic: boolean) {
  return arabic
    ? 'اكتب العدد المطلوب في السؤال فقط، وقارن باقي حلّك بالشرح.'
    : 'Enter only the number the question asks for, then compare your work with the solution.';
}
