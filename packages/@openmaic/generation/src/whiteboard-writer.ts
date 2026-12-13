import { learnerFirstNarrationVars } from './learner-first.js';
import { noopGenerationLogger } from './logger.js';
import type { SceneOutline } from './outline-types.js';
import type { WhiteboardWriterBoardObject } from './pipeline-types.js';
import { buildCourseContext } from './prompt-formatters.js';
import { buildPrompt, PROMPT_IDS } from './prompts/index.js';
import { withActionsCorrection, type SceneActionsOptions } from './scene-generator.js';
import type { SceneSourceContext } from './source-unit-context.js';
import { buildTeachingRuleVariables } from './teaching-rules.js';
import {
  parseWhiteboardEpisodeResponse,
  WhiteboardWriterError,
  type ParsedWhiteboardEpisode,
  type WhiteboardEpisodeParseOptions,
} from './whiteboard-episode-parser.js';

export type WhiteboardWriterModelCall = (
  stage: 'scene-actions',
  system: string,
  user: string,
) => Promise<string>;

export interface WhiteboardWriterOptions
  extends
    Pick<
      SceneActionsOptions,
      | 'ctx'
      | 'flowContext'
      | 'resolvedSkills'
      | 'sacredText'
      | 'spokenLanguagePolicy'
      | 'spokenScript'
      | 'logger'
      | 'scientificIssueReporting'
    >,
    Pick<
      WhiteboardEpisodeParseOptions,
      'episodeId' | 'language' | 'normalizeText' | 'normalizeLatex' | 'hasDeliveryLeak'
    > {
  readonly languageDirective?: string;
  readonly learnerFirst?: boolean;
  /** The scoped source context that the caller has admitted for this episode. */
  readonly sourceContext?: SceneSourceContext;
  readonly predecessorBoard?: readonly (Partial<WhiteboardWriterBoardObject> & { id: string })[];
  readonly approvedSourceAssets?: readonly { ref: string; alt?: string }[];
  readonly correctiveContext?: string;
}

// Preserve paint order and every occupied object, even when an episode never
// explicitly references it. Group only contiguous runs so appending new ink
// leaves earlier runs byte-identical for provider prefix caching.
export function compactWriterBoard(
  board: NonNullable<WhiteboardWriterOptions['predecessorBoard']>,
): string {
  const runs: { episodeId?: string; objects: unknown[] }[] = [];
  for (const { episodeId, id, drawing, ...state } of board) {
    let run = runs.at(-1);
    if (!run || run.episodeId !== episodeId) {
      run = { episodeId, objects: [] };
      runs.push(run);
    }
    // A drawing carries its own ID. Keep explicit IDs for partial / legacy snapshots.
    run.objects.push({ ...(drawing?.id === id ? {} : { id }), drawing, ...state });
  }
  return JSON.stringify(runs);
}

const NO_SOURCE = {
  hasSourceContext: false,
  sourceContextText: '',
  clippedUnitIds: [],
  shownUnitIds: [],
};

const numbered = (values: readonly string[]) =>
  values.map((value, index) => index + 1 + '. ' + value).join('\n');

function episodeGuidance(outline: SceneOutline): string {
  return [
    outline.teachingRole && 'Teaching purpose: ' + outline.teachingRole,
    outline.teachingObjective && 'Teaching objective: ' + outline.teachingObjective,
    outline.boardNeeds?.length && 'Board needs:\n' + numbered(outline.boardNeeds),
    outline.cameraNeeds?.length && 'Camera targets:\n' + numbered(outline.cameraNeeds),
    outline.transition && 'Transition: ' + outline.transition,
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** Build the already-approved prompt and invoke the routed model once for this attempt. */
export async function writeWhiteboardEpisode(
  outline: SceneOutline,
  call: WhiteboardWriterModelCall,
  options: WhiteboardWriterOptions,
): Promise<ParsedWhiteboardEpisode> {
  if (outline.type !== 'whiteboard-episode') {
    throw new WhiteboardWriterError(
      'WHITEBOARD_WRITER_WRONG_EPISODE',
      '',
      'Writer requires a whiteboard episode outline',
    );
  }
  const source = options.sourceContext ?? NO_SOURCE;
  const teachingOutline = { ...outline, contentRole: outline.teachingRole };
  const roleGuidance = [
    episodeGuidance(outline),
    // Concurrent siblings only have a planned transition, not a previous
    // transcript. Keep this hint separate from evidence about live ink.
    options.ctx?.previousPage && !options.ctx.previousSpeeches.length
      ? 'Previous planned topic (transition only): ' + options.ctx.previousPage.title
      : '',
    options.predecessorBoard?.some((object) => object.needsMeasurement)
      ? 'A region erase may have removed objects marked needsMeasurement. Do not use those objects as visual targets.'
      : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  const narrationPoints = [...(outline.narrationBeats ?? []), ...(outline.narrationPoints ?? [])];
  const learnerFirst = learnerFirstNarrationVars(options.learnerFirst, outline.teachingRole);
  if (typeof learnerFirst.learnerFirstNarrationRules === 'string') {
    learnerFirst.learnerFirstNarrationRules = learnerFirst.learnerFirstNarrationRules
      .replaceAll(
        'spotlighting its element id',
        'using a `spotlight` on its live board object at its narration cue',
      )
      .replaceAll('spotlight it', 'use `spotlight` on its live board object at its narration cue')
      .replace(/\bslide\b/g, 'episode');
  }
  const prompt = buildPrompt(PROMPT_IDS.WHITEBOARD_EPISODE, {
    ...buildTeachingRuleVariables(
      teachingOutline,
      options,
      source,
      options.logger ?? noopGenerationLogger,
    ),
    ...learnerFirst,
    episodeId: options.episodeId,
    title: outline.title,
    episodeLanguage: options.language,
    keyPoints: numbered(outline.keyPoints),
    description: outline.description,
    languageDirective: options.languageDirective ?? '',
    courseContext: buildCourseContext(options.ctx),
    hasRoleGuidance: Boolean(roleGuidance),
    roleGuidance,
    hasNarrationPoints: narrationPoints.length > 0,
    narrationPointsText: numbered(narrationPoints),
    hasPredecessorBoard: Boolean(options.predecessorBoard?.length),
    predecessorBoard: compactWriterBoard(options.predecessorBoard ?? []),
    hasApprovedSourceAssets: Boolean(options.approvedSourceAssets?.length),
    approvedSourceAssets: JSON.stringify(options.approvedSourceAssets ?? []),
    hasScientificIssueReporting: options.scientificIssueReporting === true,
  });
  if (!prompt) {
    throw new WhiteboardWriterError(
      'WHITEBOARD_WRITER_PROMPT_UNAVAILABLE',
      '',
      'Could not load the native Writer prompt',
    );
  }
  const response = await call(
    'scene-actions',
    prompt.system,
    options.correctiveContext
      ? withActionsCorrection(prompt.user, options.correctiveContext, 'JSON object')
      : prompt.user,
  );
  return parseWhiteboardEpisodeResponse(response, {
    ...options,
    predecessorObjectIds: options.predecessorBoard?.map(({ id }) => id),
    approvedSourceRefs: new Set(options.approvedSourceAssets?.map(({ ref }) => ref)),
    allowedReportUnitIds: new Set(source.shownUnitIds),
  });
}
