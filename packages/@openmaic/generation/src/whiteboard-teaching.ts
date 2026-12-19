import {
  boardMathematicsMethod,
  consolidateFlow,
  consolidateSkill,
  MathMethodDigestMismatch,
} from './whiteboard-rule-projection.js';
import { episodeContextBoundaries } from './context-boundaries.js';
import { flowInstructionsForRole } from './flow-role-instructions.js';
import { CHEMICAL_READINGS, classifySceneTransition } from './narration-script.js';
import type { SceneOutline } from './outline-types.js';
import { buildSceneSkillContext, type ResolvedSkillDefinition } from './teaching-rules.js';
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
function analogyLimitWhenNeeded(text: string, logger: WhiteboardWriterOptions['logger']) {
  const parts = text.split(ANALOGY_LIMIT);
  if (parts.length !== 2) {
    if (text.includes('analogy')) logger?.warn('WB_PROFILE_LITERAL_SKIPPED', { rule: 'analogy' });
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
  const profile =
    !recovery &&
    flow?.teachingModelKey === 'g5' &&
    flow.teachingModelVersion === 'g5.v16' &&
    (math || subject === 'MATH')
      ? whiteboardInstructionFeatures(options.whiteboardInstructionProfile)
      : undefined;
  const teaching = profile?.teaching === true;
  const drawing = profile?.drawing === true;
  const roleOutline = selected && !options.independentAttempt ? outline : undefined;
  const canonical =
    reviewedBoardRules && compactMathFlow ? resolvedSkills?.find(mathV6) : undefined;
  let boardMathMethod = '';
  if (canonical) {
    // A profile's own board text comes first. When it is missing or is not the approved
    // bytes, fall back to the last approved method, never to unapproved text.
    for (const asset of profile?.boardMethod ? [profile.boardMethod, undefined] : [undefined]) {
      try {
        boardMathMethod = boardMathematicsMethod(canonical, roleOutline, asset);
        break;
      } catch (error) {
        // Never log the underlying error: file paths and prompt contents are private.
        const reason = error instanceof MathMethodDigestMismatch ? 'digest_mismatch' : 'missing';
        options.logger?.warn('WB_MATH_METHOD_UNAVAILABLE', asset ? { reason, asset } : { reason });
      }
    }
  }
  if (boardMathMethod && outline.teachingSkills?.supporting?.length) {
    const supporting = buildSceneSkillContext(
      {
        teachingSkills: { ...outline.teachingSkills, primary: undefined },
      },
      resolvedSkills,
    );
    if (supporting.hasSkillContext) {
      boardMathMethod +=
        '\n\n---\n\n' +
        'Read “slide” or “scene” as episode, “on the slide” as on the board and “slide elements” as live board objects. ' +
        'Use only native drawing, attention and assessment tools. “R1–R11” is an internal rubric requiring no extra action.\n\n' +
        supporting.skillContextText;
    }
  }
  const skill = boardMathMethod
    ? { hasSkillContext: false, skillContextText: '' }
    : buildSceneSkillContext(
        outline,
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
  const saudiExamples = useSaudi || spokenScript?.register === 'saudi-white-spoken';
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
    reviewGivens: reviewedBoardRules && math,
    ...(reviewedBoardRules && { decimalExample: arabic }),
    mathReview: math,
    whiteboardSaudiPolicy: useSaudi,
    // The humor paragraph and classroom examples of the Saudi policy, as a pair.
    saudiClassroomStandard: useSaudi && !teaching,
    saudiClassroomTeaching: useSaudi && teaching,
    hasSpokenLanguagePolicy: !useSaudi && !!options.spokenLanguagePolicy,
    legacyArabicRegisterRule: arabic && !useSaudi && !options.spokenLanguagePolicy && !spokenScript,
    arabicNarration: arabic,
    saudiExamples,
    ...(selected && sceneRules(outline, options, saudiExamples, arabic, reviewedBoardRules)),
    chemicalReadings:
      arabic && chemistry && spokenScript?.chemicalSymbolsByName ? CHEMICAL_READINGS : '',
    hasVoiceGuidance: !!options.voiceGuidance,
    voiceGuidance: options.voiceGuidance,
    hasLearnerChecks: options.learnerChecks,
    compactMathFlow,
    flowContextText:
      !legacy && flow?.teachingModelVersion === 'g5.v16'
        ? consolidateFlow(detailed, role === 'explanation')
        : detailed,
    mathRoleRequirements: compactMathFlow
      ? mathRoleRequirements(flow.instructions, outline.teachingRole)
      : '',
    v16ContextBoundariesText: teaching
      ? analogyLimitWhenNeeded(episodeContextBoundaries(role, math, legacy), options.logger)
      : episodeContextBoundaries(role, math, legacy),
    mathReadingNotes: needs(
      'MATH_READING',
      'VOCABULARY_LINK',
      'STUDY_GUIDANCE',
      'CAUTION',
      'WARNING',
    ),
    mathHistoryNotes: needs('HISTORY_NOTE', 'REAL_WORLD_LINK'),
    mathOpener: needs('LESSON_OPENER'),
    // Paired flat conditionals: the loader cannot nest and has no else, so each changed
    // sentence is two adjacent blocks. Exactly one of a pair is true wherever its parent
    // block renders. Without a profile, and for every recovery input, it is the standard one.
    ...(teaching && { mathBoardTeaching: true, mathBoardStandard: false, listRealLifeLink: false }),
    reviewedBoardStandard: reviewedBoardRules && !teaching,
    reviewedBoardTeaching: reviewedBoardRules && teaching,
    compactMathStandard: compactMathFlow && !teaching,
    compactMathTeaching: compactMathFlow && teaching,
    // The preference for the book's figure, and its narrower form for a drawing profile.
    compactMathFigureStandard: compactMathFlow && !drawing,
    compactMathFigureDrawing: compactMathFlow && drawing,
    mathRealWorldNotes: needs('REAL_WORLD_LINK') && !teaching,
    mathRealWorldOptional: needs('REAL_WORLD_LINK') && teaching,
  };
}
