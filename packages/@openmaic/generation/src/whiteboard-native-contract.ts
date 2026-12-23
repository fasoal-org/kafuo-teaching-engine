import { loadPromptAsset } from './prompts/loader.js';

/**
 * The compact Native Kafuo contract assumes the external strict wire schema.
 * Apply only to the final strict-compacted Writer system; the original native
 * template and generated JSON example remain available to the projection.
 */
export function compactNativeKafuoContract(system: string): string {
  const heading = '## Native Kafuo contract\n';
  const finalLine = '- When shifting an origin, distinguish a fixed physical point from its new coordinate.\n\n';
  const start = system.indexOf(heading);
  const end = system.indexOf(finalLine, start);
  if (start < 0 || end < start) {
    throw new Error('Cannot locate strict Native Kafuo contract');
  }
  const oldContract = system.slice(start, end + finalLine.length);
  const selectors = oldContract.match(/^Source-verified mark selectors for this episode: .+$/m)?.[0];
  const contract = loadPromptAsset('templates/whiteboard-episode/native-contract-math-board-28.md');
  const replacement = contract + (selectors ? '\n' + selectors : '') + '\n\n';
  return system.slice(0, start) + replacement + system.slice(end + finalLine.length);
}
