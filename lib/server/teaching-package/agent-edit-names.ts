export const AGENT_EDIT_OPS = [
  'quiz-item-edit',
  'quiz-item-delete',
  'narration-line',
  'text-element',
  'alignment-confirm',
] as const;
export type AgentEditOp = (typeof AGENT_EDIT_OPS)[number];
