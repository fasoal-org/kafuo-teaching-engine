import {
  boardMathematicsMethod,
  consolidateFlow,
  consolidateSkill,
  hasApprovedBody,
  MathMethodDigestMismatch,
} from './whiteboard-rule-projection.js';
import { mathTeachingStyle, minimalMathTeacher, teacherBehavior } from './whiteboard-teacher.js';
import {
  ARABIC_MATH_BOARD_LANGUAGE,
  ARABIC_MATH_REVIEW,
  NAJDI_MATH_READINGS,
  NAJDI_MATH_EXPLANATIONS,
  NAJDI_MATH_BOARD_LANGUAGE,
  whiteboardLanguagePolicy,
} from './whiteboard-language.js';
import { episodeContextBoundaries } from './context-boundaries.js';
import { flowInstructionsForRole } from './flow-role-instructions.js';
import { CHEMICAL_READINGS, classifySceneTransition } from './narration-script.js';
import type { SceneOutline } from './outline-types.js';
import { buildSceneSkillContext, type ResolvedSkillDefinition } from './teaching-rules.js';
import { whiteboardBoardFeatures } from './whiteboard-board-capability.js';
import { whiteboardInstructionFeatures } from './whiteboard-instruction-profile.js';
import type { WhiteboardWriterOptions } from './whiteboard-writer.js';

const mathV6 = (skill: { skillId: string; version: string } | undefined) =>
  skill?.skillId === 'mathematics-academic-teaching' && skill.version === 'v6';

// Keep the canonical Skill intact. Omit only the planning and slide-specific
// clauses from the Writer copy, retaining the final instruction in §9.
const omitted = [
  ' When you plan the lesson, follow section 9 to decide where depth goes, including when an idea, a solution plan, a foundation, a decision map, or a contrast needs a scene of its own.',
  '- Treat the scene and duration numbers the Teaching Model Flow gives as planning references and warnings: never compress teaching, drop a needed step, or merge separate ideas to meet them, and never pad a lesson to reach them.\n',
  ' with the term in bold',
  ', and spread dense content across scenes rather than crowding one slide',
  'Give a map its own scene when its complexity needs it; ',
  ' Do not require unsupported annotations, interactive graphs, or Whiteboard actions.',
];

function forBoard(skill: ResolvedSkillDefinition): ResolvedSkillDefinition {
  if (!mathV6(skill)) return skill;
  let definition = skill.definition.replace(/\r\n/g, '\n').replace(/^---\n[\s\S]*?\n---\n\n/, '');
  for (const clause of omitted) {
    if (definition.split(clause).length !== 2)
      throw new Error('Unexpected mathematics v6 clause: ' + clause);
    definition = definition.replace(clause, '');
  }
  // Removing the preceding clause in §7 leaves a new sentence boundary.
  definition = definition.replace(
    "in the book's names. a map never replaces",
    "in the book's names. A map never replaces",
  );
  const start = definition.indexOf('## 9. Depth across the lesson (when planning)');
  const end = definition.indexOf('When you write one scene, follow what the plan assigned', start);
  if (start < 0 || end < start) throw new Error('Unexpected mathematics v6 planning section');
  return { ...skill, definition: definition.slice(0, start) + definition.slice(end) };
}

// A lesson opener and subjects without a compact projection still need the
// detailed teaching prose. Drop known g5.v16 planning spans only, preserving
// subject-specific clauses (including the physics preamble) and custom Flows.
function detailedFlow(
  flow: WhiteboardWriterOptions['flowContext'],
  role: SceneOutline['teachingRole'],
) {
  if (!flow) return '';
  let text = flowInstructionsForRole(flow.instructions, role);
  if (flow.teachingModelVersion === 'g5.v16') {
    text = text
      .replace(
        'Create exactly one short intro slide, the way a teacher opens the lesson; the explanation starts on the next slide. It holds:',
        'Open the lesson briefly. Include:',
      )
      .replace(', citing its unit', '')
      .replace(', citing that unit.', '.')
      .replace('Plan one simple visual for the slide.', 'Use one simple visual.')
      .replace(
        /This objective is one part of the lesson\.[\s\S]*?Give each objective a share that fits its content\. ?/,
        '',
      )
      .replace(
        /Plan one teaching slide per concept:[\s\S]*?(?=Once per concept, on its first slide)/,
        '',
      )
      .replace(
        "one short slide after them says when to use which, in at most two steps; it cites only the last of those rules' unit.",
        'explain when to use each in at most two steps.',
      )
      .replace('; every worked example the book prints as its own still gets its own slide.', '.')
      .replace(
        'For each worked example: its own slide (role worked_example), solved as the book solves it; never merge two examples.',
        'Solve the assigned example as the book solves it.',
      )
      .replace(
        /CHECKS: plan the book's checks[\s\S]*?the check's solution slide states/,
        'CHECKS: the authorized solution states',
      )
      .replace(
        'Only keep a separate check slide when the check needs a figure the attempt quiz cannot show. ',
        '',
      )
      .replace(
        /a supporting unit with its own task, questions or problem gets its own slide[\s\S]*?That slide states/,
        'for an assigned task, state',
      )
      .replace(
        /The slide that carries a side note or a supporting unit cites[\s\S]*?plan no such slide to open a part or a key concept\. ?/,
        '',
      )
      .replace(
        /EXERCISES: only in the lesson's last objective,[\s\S]*?Each exercise slide states/,
        'EXERCISES: the authorized solution states',
      )
      .replace(
        "Only in the lesson's last objective, end with one closing slide (role summary) that gathers",
        'The summary gathers',
      )
      .replace('The book decides the slide count: no padding. ', '');
  }
  return text
    .replace(
      '; after a worked example the narration may invite the learner to pause and try the next item.',
      '.',
    )
    .replace(
      'the narration invites the learner to pause and try before revealing any answer',
      'the learner gets an independent attempt before any answer is revealed',
    )
    .trim();
}

// Keep role-specific solution and closing rules that do not appear in the
// reviewed explanation. Never bring across adjacent quiz or planning clauses.
function mathRoleRequirements(text: string, role: SceneOutline['teachingRole']) {
  if (role === 'summary') return text.match(/CLOSING: [^.]+\./)?.[0] ?? '';
  if (!['worked_example', 'example', 'check_understanding', 'practice'].includes(role ?? ''))
    return '';
  return [
    text.match(/WORKED EXAMPLES: A part with no key concept[^.]+\./)?.[0],
    text.match(/CHECKS: for an item that asks to guess or predict[^.]+\./)?.[0],
    ...Array.from(text.matchAll(/VISIBLE WORKING: ([\s\S]+?)(?=LESSON CONTENT RULES:)/g), (m) =>
      m[0].trim(),
    ),
  ]
    .filter(Boolean)
    .join('\n')
    .replaceAll('slide', 'episode');
}

// Mirror the classifier behind the unchanged user message. A missing
// position, incomplete title history or absent spoken script means all cases.
function sceneRules(
  outline: SceneOutline,
  options: WhiteboardWriterOptions,
  saudi: boolean,
  arabic: boolean,
  reviewed: boolean,
) {
  const { ctx, spokenScript } = options;
  const reliable =
    ctx &&
    spokenScript &&
    Number.isInteger(ctx.totalPages) &&
    ctx.pageIndex <= ctx.totalPages &&
    (ctx.pageIndex === 1 || (ctx.allTitles[ctx.pageIndex - 2]?.trim() && outline.title.trim()));
  const kind = reliable
    ? classifySceneTransition({ ...outline, contentRole: outline.teachingRole }, ctx)?.kind
    : undefined;
  const all = !kind;
  // A title comparison is a hint, not a reliable new-topic boundary.
  const both =
    all ||
    (reviewed &&
      (kind === 'new-topic' || (kind === 'continuation' && outline.slideType !== 'contents')));
  const subject = options.subjectCode?.toUpperCase();
  // Keep the mathematics opener's original shared wording, even without page context.
  const mathLessonOpener =
    options.flowContext?.stageKey === 'lesson_opener' &&
    (subject === 'MATH' || mathV6(outline.teachingSkills?.primary));
  const physicsExamples =
    arabic && !['MATH', 'ARABIC', 'BIOLOGY', 'CHEMISTRY'].includes(subject ?? '');
  return {
    physicsExamples,
    listRealLifeLink: reviewed && !mathLessonOpener,
    // Incomplete context shows every line, even for a known non-topic role.
    topicException:
      reviewed &&
      !mathLessonOpener &&
      both &&
      !['example', 'worked_example', 'practice', 'check_understanding', 'summary'].includes(
        outline.teachingRole ?? '',
      ),
    postOpening: all || kind === 'opening',
    postNewTopic: both || kind === 'new-topic',
    postContinuation: both || kind === 'continuation',
    postWorked: all || kind === 'worked-example',
    postPractice: all || kind === 'practice',
    postSummary: all || kind === 'summary',
    postExamples: saudi && kind !== 'opening',
    sampleNewTopic: saudi && (both || kind === 'new-topic'),
    sampleContinuation: saudi && (both || kind === 'continuation'),
    sampleWorked: saudi && (all || kind === 'worked-example'),
    samplePractice: saudi && (all || kind === 'practice'),
    sampleSummary: saudi && (all || kind === 'summary'),
  };
}

// Profile only (decision D07): the limit of an analogy is said where a real
// misunderstanding is likely, and an exact representation is not an analogy. One exact
// literal. If the shared rule no longer holds it exactly once, the rule stays as it is.
const ANALOGY_LIMIT = 'said as an analogy, with the point where it stops being true,';
function analogyLimitWhenNeeded(
  text: string,
  logger: WhiteboardWriterOptions['logger'],
  /** The role whose shared rule holds the sentence: there it is expected. */
  expected: boolean,
) {
  const parts = text.split(ANALOGY_LIMIT);
  if (parts.length !== 2) {
    // Missing or repeated where it is expected, or present in another wording: the rule
    // stays as dispatched and that is said once. A role that never had it stays quiet.
    if (expected || text.includes('analogy'))
      logger?.warn('WB_PROFILE_LITERAL_SKIPPED', { rule: 'analogy', found: parts.length - 1 });
    return text;
  }
  return parts.join(
    'said as an analogy, with the point where it stops being true when a real misunderstanding is likely,',
  );
}

export function whiteboardTeaching(
  outline: SceneOutline,
  options: WhiteboardWriterOptions,
  recovery?: 'v2' | 'r2' | 'r3',
) {
  const legacy = recovery === 'v2';
  const { flowContext: flow, spokenScript, subjectCode, resolvedSkills } = options;
  const primary = outline.teachingSkills?.primary;
  const math =
    mathV6(primary) &&
    !!resolvedSkills?.some(mathV6) &&
    (!subjectCode || subjectCode.toUpperCase() === 'MATH');
  const compactMathFlow =
    math &&
    flow?.teachingModelVersion === 'g5.v16' &&
    flow.stageKey === 'outcome_visual_explanations';
  const subject = subjectCode?.toUpperCase();
  const reviewedBoardRules =
    !recovery &&
    flow?.teachingModelKey === 'g5' &&
    flow.teachingModelVersion === 'g5.v16' &&
    (math || ['MATH', 'PHYSICS', 'CHEMISTRY', 'BIOLOGY', 'ARABIC'].includes(subject ?? ''));
  const selected = recovery === 'r3' || !recovery;
  // A profile is the attempt's own instruction text. A recovery input is a stored
  // text and never takes one. Without a known label the variables below stay
  // absent, and the template defaults render the standard wording byte for byte.
  //
  // ONE eligibility rule, the same the server applies before it hands the label over
  // (code review fix CR-05): the development model, the mathematics subject in its stored
  // form, and the lesson's own resolved mathematics Skill v6 with the approved body. The
  // scene's own primary Skill is not asked: an opener or a transition of such a lesson is
  // still part of it. A lesson without that Skill reads the baseline, and says so.
  const labelled = !recovery ? options.whiteboardInstructionProfile : undefined;
  const known = whiteboardInstructionFeatures(labelled);
  if (labelled && !known) options.logger?.warn('WB_INSTRUCTION_PROFILE_UNKNOWN', {});
  const lessonSkill = resolvedSkills?.find((skill) => mathV6(skill) && hasApprovedBody(skill));
  const eligible =
    flow?.teachingModelKey === 'g5' &&
    flow.teachingModelVersion === 'g5.v16' &&
    subjectCode === 'MATH';
  if (known && eligible && !lessonSkill)
    options.logger?.warn('WB_INSTRUCTION_PROFILE_INELIGIBLE', { reason: 'lesson_skill' });
  // The board capability adds board mechanics and the approved board wording only. The
  // server checks the teaching model and the board mode before it passes the label on.
  const profile = recovery
    ? undefined
    : whiteboardBoardFeatures(
        eligible && lessonSkill ? known : undefined,
        options.whiteboardBoardCapability,
        subjectCode,
      );
  const teaching = profile?.teaching === true;
  const drawing = profile?.drawing === true;
  const unifiedBoardRules = profile?.unifiedBoardRules === true;
  // Keep the resolved subject skill for eligibility, flow selection and replay.
  // Only the live Writer omits its instructions, including outside compact flows.
  const omitMathSkill = profile?.boardMethod === null;
  const sceneSkills =
    omitMathSkill && outline.teachingSkills
      ? {
          ...outline.teachingSkills,
          primary: mathV6(primary) ? undefined : primary,
          supporting: outline.teachingSkills.supporting?.filter((ref) => !mathV6(ref)),
        }
      : outline.teachingSkills;
  const roleOutline = selected && !options.independentAttempt ? outline : undefined;
  const canonical =
    reviewedBoardRules && compactMathFlow ? resolvedSkills?.find(mathV6) : undefined;
  let boardMathMethod = '';
  if (canonical && !omitMathSkill) {
    // A profile's own board text comes first. When it is missing or is not the approved
    // bytes, fall back to the last approved method, never to unapproved text.
    let said = false;
    for (const asset of profile?.boardMethod ? [profile.boardMethod, undefined] : [undefined]) {
      try {
        boardMathMethod = boardMathematicsMethod(canonical, roleOutline, asset);
        // Only the verified profile asset has a duplicate figure policy. Leave the
        // baseline fallback, supporting skills and saved prompt versions untouched.
        if (asset && unifiedBoardRules)
          boardMathMethod = boardMathMethod.replace(/^- Figures: draw natively, .+\n/m, '');
        break;
      } catch (error) {
        // Never log the underlying error: file paths and prompt contents are private.
        const reason = error instanceof MathMethodDigestMismatch ? 'digest_mismatch' : 'missing';
        options.logger?.warn('WB_MATH_METHOD_UNAVAILABLE', asset ? { reason, asset } : { reason });
        said = true;
      }
    }
    // The pinned Skill resolved with another body: no method is sent, as before, and now
    // that is said too (code review fix CR-09). The prompt is unchanged.
    if (!boardMathMethod && !said && !hasApprovedBody(canonical))
      options.logger?.warn('WB_MATH_METHOD_UNAVAILABLE', { reason: 'skill_body' });
  }
  const useBoardContext = !!boardMathMethod || (omitMathSkill && mathV6(primary));
  if (useBoardContext && sceneSkills?.supporting?.length) {
    const supporting = buildSceneSkillContext(
      {
        teachingSkills: { ...sceneSkills, primary: undefined },
      },
      resolvedSkills,
    );
    if (supporting.hasSkillContext) {
      boardMathMethod +=
        (boardMathMethod ? '\n\n---\n\n' : '') +
        'Read “slide” or “scene” as episode, “on the slide” as on the board and “slide elements” as live board objects. ' +
        'Use only native drawing, attention and assessment tools. “R1–R11” is an internal rubric requiring no extra action.\n\n' +
        supporting.skillContextText;
    }
  }
  const skill = useBoardContext
    ? { hasSkillContext: false, skillContextText: '' }
    : buildSceneSkillContext(
        { teachingSkills: sceneSkills },
        resolvedSkills?.map((entry) => {
          if (
            !legacy &&
            entry.skillId === primary?.skillId &&
            entry.version === primary.version &&
            (!mathV6(entry) || math)
          ) {
            // Mixed example/attempt scenes have more than one applicable role.
            const projected = consolidateSkill(entry, roleOutline);
            if (projected !== entry) return projected;
          }
          return math ? forBoard(entry) : entry;
        }),
      );
  const detailed = compactMathFlow ? '' : detailedFlow(flow, outline.teachingRole);
  const arabic = spokenScript
    ? spokenScript.language === 'arabic'
    : /^ar(?:[-_]|$)/i.test(options.language);
  const chemistry = subjectCode?.toUpperCase() === 'CHEMISTRY';
  const useSaudi = !!options.whiteboardSaudiPolicy && arabic && !chemistry;
  const earlierTeacherProfile = teaching && !profile?.naturalHumor;
  const current = !recovery && !earlierTeacherProfile;
  const unifiedTeacher = current && flow?.teachingModelVersion === 'g5.v16';
  const register =
    current && arabic
      ? (options.whiteboardRegister ??
        (unifiedTeacher ? spokenScript?.register : undefined) ??
        (useSaudi ? 'saudi-white-spoken' : undefined))
      : undefined;
  const boardLanguage = whiteboardLanguagePolicy(register);
  const najdiWhiteboard = register === 'saudi-white-spoken';
  const minimalTeacher =
    profile?.minimalPersona && najdiWhiteboard
      ? [
          minimalMathTeacher(options.learnerLevel, profile.guidedMathClarity),
          profile.conversationalTeaching && !options.episodeContract?.workedExampleTurns
            ? mathTeachingStyle(profile.guidedMathClarity)
            : '',
        ].filter(Boolean).join('\n\n')
      : '';
  // The approved linked board wording fits the concise board text, with either teacher.
  const arabicProofreading = !!minimalTeacher && profile?.arabicProofreading === true;
  const najdiExplanations = !!minimalTeacher && profile?.najdiExplanations === true;
  const compactBoard = !!minimalTeacher || profile?.boardLinks === true;
  const historicalSaudiPolicy = useSaudi && !boardLanguage;
  const saudiExamples =
    !boardLanguage && (useSaudi || spokenScript?.register === 'saudi-white-spoken');
  const role = options.independentAttempt ? 'practice' : outline.teachingRole;
  // An incomplete classification must never suppress the book's supporting notes.
  const types = new Map(options.readingSources?.map((u) => [u.id, u.subtype]));
  const cited = outline.sourceContentUnitIds?.map((id) => types.get(id)?.trim().toUpperCase());
  const needs = (...names: string[]) =>
    compactMathFlow && (!cited?.length || cited.some((t) => !t || names.includes(t)));

  return {
    ...skill,
    ...(math && { skillContextText: skill.skillContextText.trimEnd() }),
    boardMathMethod,
    reviewedBoardRules,
    unifiedBoardRules,
    originalBoardActions: !unifiedBoardRules,
    stepContext: profile?.stepContext === true && !unifiedBoardRules,
    originalBoardComparison: reviewedBoardRules && !unifiedBoardRules,
    reviewGivens: reviewedBoardRules && math,
    ...(reviewedBoardRules && { decimalExample: arabic }),
    mathReview: math,
    minimalTeacher,
    omitSpokenSections: !!minimalTeacher && profile?.omitSpokenSections === true,
    najdiExplanations,
    spokenBookPolicy: najdiExplanations
      ? NAJDI_MATH_EXPLANATIONS
      : minimalTeacher && profile?.separateBookReadings ? NAJDI_MATH_READINGS : '',
    omitTopicSignposting: !!minimalTeacher && profile?.omitTopicSignposting === true,
    compactTeachingNarration: !!minimalTeacher && profile?.compactTeachingNarration === true,
    compactPlacementRules: compactBoard && profile?.compactPlacementRules === true,
    compactCaptionRule: compactBoard && profile?.compactCaptionRule === true,
    compactBelowRule: compactBoard && profile?.compactBelowRule === true,
    compactInsideRule: compactBoard && profile?.compactInsideRule === true,
    compactTargetRule: compactBoard && profile?.compactTargetRule === true,
    compactRoleRule: compactBoard && profile?.compactRoleRule === true,
    compactSubstitutionExample: compactBoard && profile?.compactSubstitutionExample === true,
    shapeBeforeCoordinateLabels: compactBoard && profile?.shapeBeforeCoordinateLabels === true,
    clarifyPointLabelAnchor: compactBoard && profile?.clarifyPointLabelAnchor === true,
    preferFigureLabelSizes: compactBoard && profile?.preferFigureLabelSizes === true,
    compactFigureLabelSpacing: compactBoard && profile?.compactFigureLabelSpacing === true,
    compactOperationNotes: compactBoard && profile?.compactOperationNotes === true,
    scopedMathTeaching: !!minimalTeacher && profile?.scopedMathTeaching === true,
    pacedMathExamples: !!minimalTeacher && profile?.pacedMathExamples === true,
    explainEveryCalculation: !!minimalTeacher && profile?.explainEveryCalculation === true,
    plannedMathTeaching: !!minimalTeacher && profile?.plannedMathTeaching === true,
    guidedMathClarity: !!minimalTeacher && profile?.guidedMathClarity === true,
    lessonClarity: !!minimalTeacher && profile?.lessonClarity === true,
    compactSceneMathFlow: !!minimalTeacher && compactMathFlow && profile?.compactSceneMathFlow === true,
    compactEpisodeContract: !!minimalTeacher && profile?.compactEpisodeContract === true,
    unifiedTeacher: unifiedTeacher && !minimalTeacher,
    reviewNajdiSpeech: unifiedTeacher && najdiWhiteboard && !minimalTeacher,
    teacherBehavior:
      unifiedTeacher && !minimalTeacher ? teacherBehavior(options.language, register) : '',
    historicalNarrator: !unifiedTeacher,
    historicalIdentity: !unifiedTeacher && flow?.teachingModelVersion === 'g5.v16',
    arabicProofreading,
    arabicMathReview: arabicProofreading ? ARABIC_MATH_REVIEW + '\n' : '',
    boardLanguage: arabicProofreading
      ? (najdiExplanations ? NAJDI_MATH_BOARD_LANGUAGE : ARABIC_MATH_BOARD_LANGUAGE)
      : minimalTeacher
        ? 'Use formal academic Arabic for all written whiteboard content. Read official definitions and protected quotations verbatim. Keep humor away from sensitive or sacred passages. Give no clues before an authorized reveal.'
        : boardLanguage,
    najdiWhiteboard,
    allowEnglishTerms: najdiWhiteboard && subject === 'ENGLISH',
    allowChemicalReadings: najdiWhiteboard && chemistry && !!spokenScript?.chemicalSymbolsByName,
    // Old profiles and exact recovery keys preserve the pre-consolidation wording.
    whiteboardSaudiPolicy: useSaudi,
    historicalSaudiPolicy,
    historicalClassroomExamples: historicalSaudiPolicy && !teaching,
    saudiClassroomStandard: historicalSaudiPolicy && !teaching,
    saudiClassroomTeaching: historicalSaudiPolicy && teaching,
    earlierTeacherProfile,
    earlierTeacherHumor: historicalSaudiPolicy && earlierTeacherProfile,
    hasSpokenLanguagePolicy: !boardLanguage && !useSaudi && !!options.spokenLanguagePolicy,
    legacyArabicRegisterRule:
      arabic &&
      !unifiedTeacher &&
      !boardLanguage &&
      !useSaudi &&
      !options.spokenLanguagePolicy &&
      !spokenScript,
    arabicNarration: arabic,
    saudiExamples,
    ...(selected && sceneRules(outline, options, saudiExamples, arabic, reviewedBoardRules)),
    chemicalReadings:
      arabic && chemistry && spokenScript?.chemicalSymbolsByName ? CHEMICAL_READINGS : '',
    // Older non-compact inputs include the voice suffix in their full directive.
    hasVoiceGuidance:
      !!options.voiceGuidance &&
      !boardLanguage &&
      (!recovery || useSaudi || !options.whiteboardRegister),
    spokenVoiceGuidance: !!options.voiceGuidance && !!boardLanguage,
    voiceGuidance: options.voiceGuidance,
    hasLearnerChecks: options.learnerChecks,
    // The older math method carried the exception to the empty-checks rule.
    standaloneThinkingStops: options.learnerChecks && omitMathSkill && profile.thinkingStops,
    compactMathFlow,
    flowContextText:
      !legacy && flow?.teachingModelVersion === 'g5.v16'
        ? consolidateFlow(detailed, role === 'explanation')
        : detailed,
    mathRoleRequirements: compactMathFlow
      ? mathRoleRequirements(flow.instructions, outline.teachingRole)
      : '',
    v16ContextBoundariesText: teaching
      ? analogyLimitWhenNeeded(
          episodeContextBoundaries(role, math, legacy, unifiedTeacher),
          options.logger,
          !legacy && role === 'explanation',
        )
      : episodeContextBoundaries(role, math, legacy, unifiedTeacher),
    mathReadingNotes: needs(
      'MATH_READING',
      'VOCABULARY_LINK',
      'STUDY_GUIDANCE',
      'CAUTION',
      'WARNING',
    ),
    mathHistoryNotes: needs('HISTORY_NOTE', 'REAL_WORLD_LINK'),
    mathOpener: needs('LESSON_OPENER') && !(profile?.scopedMathTeaching &&
      options.episodeContract?.workedExampleTurns &&
      options.sourceContext?.bookSections?.every(({text}) =>
        !/[؟?]/u.test(text.replace(/^\s*لماذا\s*[؟?]\s*$/gmu, '')))),
    // Paired flat conditionals: the loader cannot nest and has no else, so each changed
    // sentence is two adjacent blocks. Exactly one of a pair is true wherever its parent
    // block renders. Without a profile, and for every recovery input, it is the standard one.
    ...(teaching && { mathBoardTeaching: true, mathBoardStandard: false, listRealLifeLink: false }),
    // Relational board (math-board-8): placed writes and equations carry place and role.
    // Every other input keeps the coordinate wording through the template default.
    ...(profile?.relationalLayout === true && { coordinateBoard: false, placedBoard: true }),
    blockBoard: profile?.blockLayout === true,
    semanticFigures: profile?.semanticFigures === true,
    semanticMarks: profile?.semanticMarks === true,
    guidedBoard: profile?.guidedBoard === true,
    boardLinks: profile?.boardLinks === true,
    boardOnly: profile?.boardOnly === true,
    legacyFormulaParts: profile?.guidedBoard !== true,
    legacyEffects: profile?.semanticMarks !== true,
    ...(profile?.semanticMarks && {
      boardImagePointing:
        'Name its parts aloud. Target a specific part only by its approved region.',
    }),
    placedSampleEffect:
      profile?.semanticMarks === true
        ? '{"op":"laser","target":"slope_title","part":null}'
        : '{"op":"spotlight","target":"slope_title"}',
    coordinateBlocks: profile?.blockLayout !== true,
    reviewedBoardStandard: reviewedBoardRules && !teaching,
    reviewedBoardTeaching: reviewedBoardRules && teaching,
    compactMathStandard: compactMathFlow && !teaching,
    compactMathTeaching: compactMathFlow && teaching,
    // Older profiles placed the figure policy inside the teaching flow.
    boardFigureRules: compactMathFlow && unifiedBoardRules,
    compactMathFigureStandard: compactMathFlow && !drawing,
    compactMathFigureDrawing: compactMathFlow && drawing && !unifiedBoardRules,
    compactMathFigureFallback: compactMathFlow && !unifiedBoardRules,
    mathRealWorldNotes: needs('REAL_WORLD_LINK') && !teaching,
    mathRealWorldOptional: needs('REAL_WORLD_LINK') && teaching,
  };
}
