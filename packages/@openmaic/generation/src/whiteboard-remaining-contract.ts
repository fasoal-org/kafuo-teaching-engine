import { loadPromptAsset } from './prompts/loader.js';
import { ARABIC_MATH_REVIEW, najdiDefinitionReview } from './whiteboard-language.js';

/** Replace the three reviewed fixed sections of the final strict Writer prompt. */
export function compactRemainingEpisodeSections(system: string, checksEnabled: boolean): string {
  const previous = loadPromptAsset(
    'templates/whiteboard-episode/remaining-current-math-board-31.md',
  ).split(/\n\n(?=## )/);
  const approved = loadPromptAsset(
    'templates/whiteboard-episode/remaining-proposal-math-board-31.md',
  ).split(/\n\n(?=## )/);

  // The structural variant has no scene-level mathematics Skill review. Omit
  // the corresponding line on both sides of the approved replacement.
  const mathematicsReview = /^- Mathematics: check .+\n/m;
  const compactMathematicsReview = /^- Check givens, notation, .+\n/m;
  let updated = system;
  for (let index = 0; index < previous.length; index += 1) {
    const oldSection = previous[index]!;
    const newSection = approved[index]!;
    const heading = oldSection.split('\n')[0]!;
    if (heading === '## Learner checks' && !checksEnabled) continue;

    // Only the fixed sections before the episode contract are eligible.
    const episode = updated.lastIndexOf('\n## Episode contract\n');
    const marker = '\n' + heading + '\n';
    const start =
      (heading === '## Teaching Mission'
        ? updated.indexOf(marker)
        : updated.lastIndexOf(marker, episode)) + 1;
    if (episode < 0 || start <= 0 || start >= episode) continue;
    let from = oldSection;
    let to = newSection;
    if (heading === '## Before returning') {
      // Preserve the profile's extra line through both exact compact variants.
      const review = ARABIC_MATH_REVIEW + '\n';
      // Match the Writer's Najdi variant only at the fixed review heading.
      const najdi = najdiDefinitionReview(from);
      if (najdi !== from && updated.startsWith(najdi.split('\n- Mathematics:')[0]!, start)) {
        from = najdi;
        to = to.replace(
          'Check exact definitions are shown, spoken and explained where introduced.',
          'Check each exact definition is displayed and fully explained in Najdi where introduced.',
        );
      }
      const full = from.replace('- Verify live targets', review + '- Verify live targets');
      if (
        updated.startsWith(full, start) ||
        updated.startsWith(full.replace(mathematicsReview, ''), start)
      ) {
        from = full;
        to = to.replace('- Verify each operation', review + '- Verify each operation');
      }
    }
    if (heading === '## Before returning' && !updated.startsWith(from, start)) {
      from = from.replace(mathematicsReview, '');
      to = to.replace(compactMathematicsReview, '');
    }
    if (updated.startsWith(from, start)) {
      updated = updated.slice(0, start) + to + updated.slice(start + from.length);
    }
  }
  return updated;
}
