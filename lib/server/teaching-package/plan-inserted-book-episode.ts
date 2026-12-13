import {
  generateSceneOutlinesFromRequirements,
  stampableSkillRefs,
  type PdfImage,
} from '@openmaic/generation';

import {
  renderPlannerUnits,
  untrustedText,
  type PlanInsertedSlideInput,
  type PlanInsertedSlideResult,
} from '@/lib/server/teaching-package/plan-inserted-slide';
import { sacredTextPolicyFor } from '@/lib/server/teaching-package/sacred-text-policy';

/** Plan one native coverage repair with the existing Planner and one corrective re-ask. */
export async function planInsertedBookEpisode(
  input: PlanInsertedSlideInput,
): Promise<PlanInsertedSlideResult> {
  const images: PdfImage[] = input.eligibleVisuals.map((visual) => ({
    ...visual,
    src: '',
    pageNumber: 0,
    sourceContentUnitIds: [...input.unitIds],
  }));
  const vision = new Map(input.visionImages?.map((image) => [image.id, image.src]));
  // Match the main planner. A required supporting skill still needs explicit selection.
  const primary = input.allowedSkills ? stampableSkillRefs([input.flowEntry]).get(0) : undefined;
  const requirement = [
    'Plan exactly one whiteboard teaching episode for the specified book gap.',
    'Use free board space and make its board work self-contained. Return empty predecessorEpisodeIds.',
    'Keep a learner task and its authorized reveal in their designated teaching periods.',
    `Flow position ${input.teachingStage.flowIndex} (${input.teachingStage.key}): ${input.flowEntry.instructions}`,
    input.previousTitle ? `Previous scene title: ${untrustedText(input.previousTitle)}` : '',
    input.nextTitle ? `Next scene title: ${untrustedText(input.nextTitle)}` : '',
    `Approved Content Unit IDs for this episode: ${input.unitIds.join(', ')}`,
    ...(primary
      ? ['The server assigns teachingSkills for this position. Omit all skill fields.']
      : input.allowedSkills
        ? [
            'Teaching Skills available at this position:',
            ...input.allowedSkills.map(
              (skill) => `- ${skill.skillId}@${skill.version} (${skill.standing})`,
            ),
            'Return teachingSkills with classification "instructional", primary {skillId, version} and supporting [{skillId, version}]. Honor the required Skills.',
          ]
        : []),
    input.instruction,
  ]
    .filter(Boolean)
    .join('\n');
  let messages: string[] = [];
  for (let calls = 1; calls <= 2; calls += 1) {
    const response = await generateSceneOutlinesFromRequirements(
      { requirement },
      renderPlannerUnits(input.units),
      images,
      (system, user, visionImages) =>
        input.aiCall(
          `${system}\n\n${sacredTextPolicyFor(input.sacredMode ?? 'full')}`,
          user,
          visionImages,
        ),
      {
        teachingMode: 'whiteboard',
        authoritativeLanguageDirective: input.languageDirective,
        normalizedGrounding: true,
        language: input.language,
        visionEnabled: vision.size > 0,
        imageMapping: Object.fromEntries(vision),
        ...(messages.length > 0 ? { correctiveContext: messages.join('\n') } : {}),
      },
    );
    if (!response.success) {
      messages = [response.error ?? 'the episode plan could not be read'];
      continue;
    }
    const outlines = response.data?.outlines;
    const episode = outlines?.[0];
    if (outlines?.length !== 1 || episode?.type !== 'whiteboard-episode') {
      messages = ['return exactly one whiteboard episode'];
      continue;
    }
    if (episode.predecessorEpisodeIds?.length !== 0) {
      messages = ['return empty predecessorEpisodeIds for this self-contained episode'];
      continue;
    }
    const checked = input.check({
      ...episode,
      ...(primary ? { teachingSkills: { classification: 'instructional' as const, primary } } : {}),
      id: input.outlineId,
      order: input.order,
      teachingStage: { ...input.teachingStage },
      sourceContentUnitIds: [...input.unitIds],
    });
    if (checked.ok) return { ...checked, calls };
    if (!checked.fixable) return { ...checked, calls };
    messages = checked.messages;
  }
  return {
    ok: false,
    code: 'INSERTION_PLAN_INVALID',
    message: 'the whiteboard episode plan failed after one corrective re-ask',
    details: { messages },
    calls: 2,
  };
}
