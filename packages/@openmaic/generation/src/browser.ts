/** Generation utilities used in the classroom and authoring browser bundles. */
export {
  isAbortError,
  isRetryableGenerationError,
  withGenerationRetry,
} from './generation-retry.js';
export type { GenerationRetryEvent, GenerationRetryOptions } from './generation-retry.js';
export { parseJsonResponse } from './json-repair.js';
export { validateOutlineSlideSemantics } from './outline-semantics.js';
export { changeOutlineType } from './outline-type.js';
export { kafuoTeacherIdentityFor } from './teacher-identity.js';
export { hasIntentTags, stripIntentTags } from './teaching-intent.js';
export * from './pbl/operations/kernel/engagement.js';
export * from './pbl/operations/kernel/proficiency.js';
export * from './pbl/operations/kernel/progress.js';
export * from './pbl/operations/kernel/runtime-events.js';
export * from './pbl/operations/kernel/task-completion.js';
