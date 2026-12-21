import { recordNarrationRejectionCodes } from '@/lib/persistence/teaching-model-attempts';
import { boardPlannerDirective } from '@/lib/server/speech/whiteboard-saudi';
import { buildOutlinePrompt, WhiteboardWriterError } from '@openmaic/generation';
import { z } from 'zod';
import { createHash } from 'node:crypto';
import fs, { readFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { checkWhiteboardEpisode } from '@/lib/server/teaching-package/whiteboard-episode/checker';
import { formalPassages } from '@/lib/server/speech/whiteboard-saudi';
import {
  bindEpisodeAnchors,
  describeRejection,
  saudiSpeechPatch,
} from '@/lib/server/teaching-package/whiteboard-episode/writer-repair';
import { whiteboardRegisterDrift } from '@/lib/server/speech/whiteboard-saudi';
import { describe, expect, it, vi } from 'vitest';
import {
  boardSpeechReviews,
  generateClassroomWhiteboardEpisode,
  whiteboardPlannerImages,
  whiteboardFigureInputs,
  type ClassroomWhiteboardWriterOptions,
} from '@/lib/server/classroom-generation';
import { resolveSpeechRegisterPolicy } from '@/lib/server/speech/register-policy';
import { boardContract } from '@/lib/server/teaching-package/whiteboard-episode/writer-output';
import type { SceneOutline } from '@/lib/types/generation';

const outline: SceneOutline = {
  id: 'outline',
  type: 'whiteboard-episode',
  order: 1,
  title: 'تكوين غاز الأوزون',
  teachingRole: 'explanation',
  description: 'Explains the process',
  keyPoints: [],
};
const opts: ClassroomWhiteboardWriterOptions = {
  episodeId: 'episode',
  language: 'ar-SA',
  digitStyle: 'arabic-indic',
  registerPolicy: null,
};

function reply(text: string, label = '12.5 H2O', report?: string) {
  return JSON.stringify({
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: {
      episodeId: 'episode',
      lang: 'ar-SA',
      title: outline.title,
      steps: [
        {
          title: 'نوضح العملية',
          say: text,
          sentences: [{ id: 'voice', text }],
          ops: [{ op: 'write', x: 20, y: 40, text: label }],
        },
      ],
    },
    ...(report
      ? {
          scientificIssueReports: [
            {
              type: 'scientific_issue_report',
              category: 'scientific_inaccuracy',
              suspectedContent: report,
              proposedCorrection: 'The supported value.',
              explanation: 'The text states it.',
            },
          ],
        }
      : {}),
  });
}

describe('whiteboard episode system prompt', () => {
  const sacredLine = 'لا تؤلّف آياتٍ قرآنية أو أحاديث نبوية، ولا تنسبها لغير مصدرها.';
  const primary = { skillId: 'mathematics-academic-teaching', version: 'v6' };
  const definition = readFileSync(
    'skills/agent-runtime/mathematics-academic-teaching/versions/v6/SKILL.md',
    'utf8',
  );
  const math: SceneOutline = {
    ...outline,
    title: 'ميل المستقيم',
    sourceContentUnitIds: ['line'],
    teachingSkills: { classification: 'instructional', primary },
  };
  const registerPolicy = resolveSpeechRegisterPolicy({
    language: 'ar',
    subjectCode: 'MATH',
    teachingModelVersion: 'g5.v16',
  })!;
  const config: ClassroomWhiteboardWriterOptions = {
    ...opts,
    registerPolicy,
    languageDirective: registerPolicy.directive,
    spokenLanguagePolicy: registerPolicy.directive,
    spokenScript: {
      language: 'arabic',
      register: 'saudi-white-spoken',
      oneSlideCheckPauseRule: true,
      chemicalSymbolsByName: true,
    },
    scientificIssueReporting: true,
    questions: { required: false, items: [], subject: 'MATH' },
    sacredText: { mode: 'short', quotes: [] },
    resolvedSkills: [{ ...primary, definition }],
    flowContext: {
      teachingModelKey: 'g5',
      teachingModelVersion: 'g5.v16',
      stageKey: 'outcome_visual_explanations',
      flowIndex: 1,
      instructions: 'Plan 30 scenes. Allocate time across objectives.',
    },
  };

  async function capture(episode: SceneOutline, options: ClassroomWhiteboardWriterOptions) {
    const fixture = JSON.parse(reply('الحين نرسم الخط.', 'الميل'));
    fixture.program.lang = options.language;
    const call = vi.fn().mockResolvedValue(
      JSON.stringify({
        ...fixture,
        ...(options.questions && { checks: [] }),
      }),
    );
    await generateClassroomWhiteboardEpisode(episode, call, options);
    const [, system, user, format] = call.mock.calls[0]! as [string, string, string, string];
    return { system, user, format };
  }

  it('uses the exact Najdi brief once and keeps persona, humor, voice and notation separate', async () => {
    const brief = `Speak naturally throughout the lesson in modern Najdi Saudi Arabic (اللهجة النجدية المعاصرة). Use authentic Najdi grammar, vocabulary and sentence structure, even in technical explanations. Adding Saudi words to formal Arabic is insufficient. Speak directly to students in clear, conversational language understood across Saudi Arabia. Avoid heavy regional slang. Preserve scientific terminology, mathematical expressions and units. Read official textbook definitions and authorized quotations verbatim, then immediately resume Najdi.

Use formal academic Arabic for all written whiteboard content.`;
    const guidance = 'Use natural punctuation to invite a prediction.';
    const { system, user } = await capture(math, {
      ...config,
      whiteboardInstructionProfile: 'math-board-4',
      spokenLanguagePolicy: registerPolicy.directive + '\n' + guidance,
    });
    expect(
      system.split('Use formal academic Arabic for all written whiteboard content.'),
    ).toHaveLength(2);
    expect(system.split(brief)).toHaveLength(2);
    expect(system.indexOf('## Teacher Persona')).toBeLessThan(
      system.indexOf('## Teacher Behavior and Humor'),
    );
    expect(system.indexOf('## Teacher Behavior and Humor')).toBeLessThan(system.indexOf(brief));
    expect(system).toContain('Actively notice and create funny moments in what you teach');
    expect(system).toContain('عطوني فرصة أدخل أول!');
    const review = system.split('## Before returning')[1]!;
    expect(review).toContain('Revise flat delivery');
    expect(review).toContain('Rewrite any unintended formal phrasing in natural Najdi');
    expect(system.split(guidance)).toHaveLength(2);
    expect(system.indexOf(guidance)).toBeGreaterThan(system.indexOf('## Spoken Script'));
    const planner = buildOutlinePrompt(
      { requirement: 'Plan an explanation.' },
      {
        teachingMode: 'whiteboard',
        lessonBudget: true,
        whiteboardInstructionProfile: 'math-board-4',
        authoritativeLanguageDirective: boardPlannerDirective(registerPolicy, 'math-board-4'),
      },
    );
    expect(planner.system.split(brief)).toHaveLength(2);
    expect(planner.system + planner.user).not.toMatch(
      /white.? Saudi|Teacher Behavior and Humor|units\.\./i,
    );
    expect(boardPlannerDirective(registerPolicy, 'math-board-3')).toBe(registerPolicy.directive);
    expect(system).toContain('x² → «إكس تربيع»');
    expect(system).toContain('except for required definitions and authorized quotations');
    expect(system + user).not.toMatch(
      /white.? Saudi|spoken expressions such as|textbook expressions|نقوم بطرح ثلاثة|A phrase like|A lesson may have none/i,
    );
    expect(user).not.toContain(registerPolicy.directive);
  });

  it('keeps English teaching words when the Saudi policy permits Latin content', async () => {
    const english = resolveSpeechRegisterPolicy({
      language: 'ar',
      subjectCode: 'ENGLISH',
      teachingModelVersion: 'g5.v16',
    })!;
    const { system, user } = await capture(outline, {
      ...config,
      subjectCode: 'ENGLISH',
      questions: undefined,
      registerPolicy: english,
      spokenLanguagePolicy: english.directive,
      languageDirective: english.directive,
    });
    expect(system).toContain('اللهجة النجدية المعاصرة');
    expect(system).toContain('English words being taught may appear in Latin script.');
    expect(system + user).not.toContain(english.directive);
  });

  it('uses one teacher and localized delivery without a Saudi register on English lessons', async () => {
    const { system, user } = await capture(outline, {
      ...opts,
      subjectCode: 'ENGLISH',
      language: 'en-US',
      flowContext: config.flowContext,
      spokenScript: { language: 'other' },
      languageDirective: 'Teach in English.',
    });
    expect(system.split('## Teacher Behavior and Humor')).toHaveLength(2);
    expect(system).toContain('Let me get inside first!');
    expect(system).not.toContain('natural Najdi');
    expect(system).toContain('You specialize in English and English Language Education,');
    expect(system).not.toMatch(/عطوني فرصة أدخل أول|اللهجة النجدية|white.? Saudi/i);
    expect(user).toContain('Teach in English.');
  });

  it('retains exact Saudi control and compact instructions for recovery', async () => {
    const reuse = vi.fn().mockResolvedValue(null);
    const {
      system: sent,
      user,
      format,
    } = await capture(math, {
      ...config,
      recoveryScene: { reuse, record: vi.fn(), commit: vi.fn(), replayQuizCall: vi.fn() },
    });
    const [system] = reuse.mock.calls.at(-5)![0] as [string, string];
    const [compact, priorUser] = reuse.mock.calls.at(-4)![0] as [string, string];
    expect(priorUser).toBe(user);
    expect(reuse.mock.calls[0]![0]).toEqual([sent, user]);
    expect(sent.length).toBeLessThan(compact.length);
    expect(createHash('sha256').update(system).digest('hex')).toBe(
      '47bdb4271ffec217dbc24fe79a58daf336f0ce4bcf831c4952e8017c49117f8d',
    );
    expect(system.split('## Board operations')[0]).toEqual(compact.split('## Board operations')[0]);
    const guidance = (text: string) =>
      text.split('### Transforms')[1]?.split('## Scientific issue reports')[0];
    expect(guidance(system)).toEqual(guidance(compact));
    expect(system).toContain('Omit the array when there is no supported issue.');
    expect(system).toContain('| op | fields | notes |');
    expect(system).toContain('Preserve punctuation and never split a word');
    expect(system).toContain('Show later mathematical transformations');
    expect(system).toContain('Never reveal an answer early.');
    expect(system).toContain('{"text":"الحين نكتب"}');
    expect(system.length - compact.length).toBe(1621);
    // Synthetic request only. Keep instruction sizes separate from schema bytes
    // and avoid logging prompt content or estimating billed/cached tokens.
    const size = (input: string) => ({
      chars: Array.from(input).length,
      bytes: Buffer.byteLength(input),
    });
    // Count the preamble first. Include each level-two heading in its own
    // section and leave the preceding separator with the preceding section.
    const sections = system.split(/(?=^## )/m).map((part, index) => ({
      section: index + 1,
      chars: Array.from(part).length,
    }));
    expect(sections.reduce((sum, part) => sum + part.chars, 0)).toBe(size(system).chars);
    expect(format).toBe('episode_checks_reports');
    expect(size(system)).toEqual({ chars: 52393, bytes: 54166 });
    console.info(
      'Board prompt inventory',
      JSON.stringify({ format, system: size(system), user: size(user), sections }),
    );
    expect(system).not.toMatch(
      /Plan 30 scenes|When you plan the lesson|## 9\. Depth|with the term in bold|Chemical formulas and symbols|One-slide check|Never invent Quran|upstream_protocol|\{\{/,
    );
    expect(system).toContain('Rhetorical predictions, a single authored pause');
    expect(system).toContain('When you write one scene, follow what the plan assigned');
    expect(system).toContain('Always use "middle" for Arabic text');
    expect(system).toContain('at most two short, source-grounded sentences in total');
    expect(system).not.toContain(sacredLine);
    expect(system).toContain('## Learner checks');
    expect(system).toContain('For an independent attempt, attach a check to the question step.');
    expect(system).toContain('## Scientific issue reports');
    expect(system.endsWith('Return only the JSON object, with no review notes.')).toBe(true);
    expect(user).toContain('Native interaction contract');
    expect(user).not.toMatch(
      /REJECTED|Use a later occurrence|English chemical symbol|Plan 30 scenes/,
    );
    expect(createHash('sha256').update(compact).digest('hex')).toBe(
      'c7292f8c150552661ea926698fa6b82ebfce006b798cb7c699d42acaf40a12d2',
    );
  });

  it.each(['episode', 'episode_checks', 'episode_reports', 'episode_checks_reports'] as const)(
    'retains exact full %s envelope and keeps its compact recovery example schema-valid',
    async (format) => {
      const questions = format.includes('checks') ? config.questions : undefined;
      const reports = format.includes('reports');
      const reuse = vi.fn().mockResolvedValue(null);
      const prompt = await capture(math, {
        ...config,
        questions,
        scientificIssueReporting: reports,
        recoveryScene: { reuse, record: vi.fn(), commit: vi.fn(), replayQuizCall: vi.fn() },
      });
      expect(prompt.format).toBe(format);
      const [full] = reuse.mock.calls.at(-5)![0] as [string, string];
      expect(full).toContain('dx, dy or both');
      expect(prompt.system).toContain('Example episode:');
      expect(full).toContain('A part has non-empty text and optional ops');
      const [compact] = reuse.mock.calls.at(-4)![0] as [string, string];
      expect(compact).toContain('dx and dy (zero if unchanged)');
      const example = {
        type: 'whiteboard-episode',
        formatVersion: 1,
        program: JSON.parse(compact.match(/^Example program: (.+)$/m)![1]!),
        ...(questions ? { checks: [] } : {}),
        ...(reports ? { scientificIssueReports: null } : {}),
      };
      const wire = await boardContract(format).output.responseFormat;
      if (wire?.type !== 'json' || !wire.schema) throw new Error('Missing schema');
      expect(z.fromJSONSchema(wire.schema as z.core.JSONSchema.JSONSchema).parse(example)).toEqual(
        example,
      );
      expect(prompt.system.includes('## Learner checks')).toBe(Boolean(questions));
      expect(prompt.system.includes('## Scientific issue reports')).toBe(reports);
      expect(compact.includes('Use null when there is no supported issue.')).toBe(reports);
      expect(prompt.system).toContain('A silent step has "sentences": []');
      expect(compact).toContain('Use non-empty text and ops:[]');
      for (const op of [
        'write',
        'rect',
        'line',
        'ellipse',
        'path',
        'erase',
        'equation',
        'table',
        'connector',
        'transform',
        'image',
        'refer',
        'spotlight',
        'laser',
      ]) {
        expect(full).toContain('\n| ' + op + ' |');
        expect(compact).toContain('\n- ' + op + ': ');
      }
    },
  );

  it('accepts a summary referring to the previous definition without another writer call', async () => {
    const response = JSON.parse(reply('الحين نرجع لتعريف الميل.'));
    const reference = { op: 'refer', ids: ['slope-definition'] };
    response.program.steps[0].ops = [reference];
    const call = vi.fn().mockResolvedValue(JSON.stringify({ ...response, checks: [] }));
    const result = await generateClassroomWhiteboardEpisode(
      { ...math, teachingRole: 'summary' },
      call,
      { ...config, predecessorBoard: [{ id: 'slope-definition', episodeId: 'previous' }] },
    );
    expect(call).toHaveBeenCalledOnce();
    expect(call.mock.calls[0]![1]).toContain('This counts as gathering it.');
    expect(result.content.program.steps[0]!.ops).toContainEqual(expect.objectContaining(reference));
  });

  it('reports the existing live-reference failure for a summary targeting an absent box', async () => {
    const response = JSON.parse(reply('الحين نرجع لتعريف الميل.'));
    response.program.steps[0].ops = [{ op: 'refer', ids: ['missing-definition'] }];
    const call = vi.fn().mockResolvedValue(JSON.stringify({ ...response, checks: [] }));
    const result = await generateClassroomWhiteboardEpisode(
      { ...math, teachingRole: 'summary' },
      call,
      { ...config, predecessorBoard: [] },
    );
    expect(call).toHaveBeenCalledOnce();
    expect(checkWhiteboardEpisode(result.content)).toMatchObject({
      verdict: 'fail',
      findings: [{ code: 'WHITEBOARD_REFERENCE_NOT_LIVE', objectIds: ['missing-definition'] }],
    });
  });

  it('warns once and still offers R3 and calls the writer with v6 when the math asset is missing', async () => {
    const original = fs.readFileSync;
    const read = vi.spyOn(fs, 'readFileSync').mockImplementation((...args) => {
      if (String(args[0]).endsWith('/whiteboard-episode/mathematics-v6.md'))
        throw new Error('ENOENT');
      return original(...args);
    });
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const reuse = vi.fn().mockResolvedValue(null);
    const call = vi.fn().mockResolvedValue(
      JSON.stringify({
        ...JSON.parse(reply('الحين نرسم الخط.', 'الميل')),
        checks: [],
      }),
    );
    try {
      // The compiled generation package imports the named node:fs binding.
      syncBuiltinESMExports();
      await generateClassroomWhiteboardEpisode(math, call, {
        ...config,
        logger,
        recoveryScene: { reuse, record: vi.fn(), commit: vi.fn(), replayQuizCall: vi.fn() },
      });
    } finally {
      read.mockRestore();
      syncBuiltinESMExports();
    }
    expect(call).toHaveBeenCalledOnce();
    expect(logger.warn.mock.calls).toEqual([['WB_MATH_METHOD_UNAVAILABLE', { reason: 'missing' }]]);
    const [, system, user] = call.mock.calls[0]!;
    expect(system).toContain('## 8. By scene role');
    expect(system).toContain('Teach every assigned caution, study tip, real-life link,');
    expect(system).not.toContain('## Mathematics method');
    const [prior, priorUser] = reuse.mock.calls[1]![0];
    expect(prior).toContain('## 8. By scene role');
    expect(prior).toContain('**Explanation:**');
    expect(prior).not.toContain('**Worked example:**');
    expect(prior).not.toContain('Teach every assigned caution');
    expect(priorUser).toBe(user);
  });

  it('resumes the exact R3 math writer input without spending another call', async () => {
    const raw = JSON.stringify({ ...JSON.parse(reply('الحين نرسم الخط.', 'الميل')), checks: [] });
    const reuse = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(raw);
    const call = vi.fn();
    const record = vi.fn();
    const result = await generateClassroomWhiteboardEpisode(math, call, {
      ...config,
      recoveryScene: { reuse, record, commit: vi.fn(), replayQuizCall: vi.fn() },
    });
    expect(call).not.toHaveBeenCalled();
    expect(reuse).toHaveBeenCalledTimes(2);
    const [current, prior] = reuse.mock.calls.map(([input]) => input as [string, string]);
    expect(current![0]).toContain('## Mathematics method');
    expect(prior![0]).toContain('## 8. By scene role');
    expect(prior![1]).toBe(current![1]);
    expect(result.content.program.episodeId).toBe('episode');
    expect(record.mock.calls[0]![0]).toEqual(prior);
  });

  it('protects the attempt and keeps the continuity, framing and decision map rules consistent', async () => {
    const reuse = vi.fn().mockResolvedValue(null);
    const { system } = await capture(math, {
      ...config,
      recoveryScene: { reuse, record: vi.fn(), commit: vi.fn(), replayQuizCall: vi.fn() },
    });
    const [r3] = reuse.mock.calls[1]![0] as [string, string];
    expect(system).toContain('do not name the method or the result before the attempt.');
    expect(system).toContain('Build only on what the live board and any earlier narration');
    expect(system).not.toMatch(/^- First episode:|^### Transforms and erasing/m);
    expect(system).toContain('- Opening episode: greet once');
    expect(system).toContain('A map never replaces required summary content.');
    expect(system).toMatch(/### Role[\s\S]+## Before returning[\s\S]+Mathematics: check/);
    expect(r3).toContain("in the book's names. A map never replaces");
    expect(r3).toMatch(/## 8\. By scene role[\s\S]+## Before returning[\s\S]+Mathematics: check/);
    expect(system).toMatch(
      /### Imagined Framing and Real-World Context\n\n[^\n]+\n\n### Additional Textbook Requirements/,
    );
    expect(system).toContain('Recognise a textbook unit by its printed heading');
    expect(system).toContain('keep the complete rendered bounds');
    expect(system).not.toContain('dash and underline are booleans.');
    expect(system).toContain('arrow defaults to false');
  });

  it('keeps the Skill prefix stable and scopes textbook rules to the cited units', async () => {
    const { system } = await capture(math, config);
    const other = await capture(
      { ...math, teachingRole: 'worked_example' },
      {
        ...config,
        scientificIssueReporting: false,
        readingSources: [
          { id: 'line', text: '...', subtype: 'HISTORY_NOTE' },
          { id: 'uncited', text: '...', subtype: 'LESSON_OPENER' },
        ],
      },
    );
    const beforeRole = (text: string) => text.split('### Role')[0];
    // The only permitted difference before the role is the exact F1 exception.
    const exception =
      "Follow the case in the user message. One exception: it separates a new topic from a continuation by comparing titles. If it says continuation but this episode's content starts a topic the lesson has not taught yet, follow the New topic line. Never treat a new topic as a continuation.";
    expect(system).toContain(exception);
    expect(other.system).not.toContain(exception);
    expect(beforeRole(other.system)).toBe(
      beforeRole(system.replace(exception, 'Follow the case in the user message.')),
    );
    expect(other.system).toContain('On a worked example:');
    expect(other.system).not.toMatch(/HISTORY_NOTE|REAL_WORLD_LINK/);
    expect(other.system).not.toMatch(
      /\(LESSON_OPENER\)|\(MATH_READING\)|## Scientific issue reports/,
    );
    expect(other.system).toContain('## Learner checks');
  });

  it('keeps the supported solution rules and drops quiz planning in a worked example', async () => {
    const instructions =
      'Plan 30 scenes. WORKED EXAMPLES: A part with no key concept states its decision rule. ' +
      'CHECKS: for an item that asks to guess or predict, explain the estimate. Choose quiz units. ' +
      'VISIBLE WORKING: Write out the reasoning. LESSON CONTENT RULES: Only assigned units.';
    const { system } = await capture(
      { ...math, teachingRole: 'worked_example' },
      { ...config, flowContext: { ...config.flowContext!, instructions } },
    );
    expect(system).toContain('Write out the reasoning.');
    expect(system).toContain('explain the estimate.');
    expect(system).not.toMatch(/Plan 30 scenes|Choose quiz units/);
  });

  it('keeps every multiline working block up to its own content boundary', async () => {
    const instructions = [
      'VISIBLE WORKING: Start with the givens.\nShow the substitution.',
      'LESSON CONTENT RULES: Planner-only detail.',
      'VISIBLE WORKING: Check the units.\r\nCompare the results.',
      'LESSON CONTENT RULES: Another planner-only detail.',
    ].join('\n');
    const { system } = await capture(
      { ...math, teachingRole: 'worked_example' },
      { ...config, flowContext: { ...config.flowContext!, instructions } },
    );
    expect(system).toContain('Start with the givens.');
    expect(system).toContain('Show the substitution.');
    expect(system).toContain('Check the units.');
    expect(system).toContain('Compare the results.');
    expect(system).not.toMatch(/planner-only detail/i);
  });

  it('removes multiline planning spans without losing the adjacent teaching instructions', async () => {
    const instructions = [
      'This objective is one part of the lesson.\nBudget only. Give each objective a share that fits its content.',
      'Plan one teaching slide per concept:\r\nAllocate slides. Once per concept, on its first slide, define the term.',
      "CHECKS: plan the book's checks\nPick a quiz. The text on the check's solution slide states the method.",
      'a supporting unit with its own task, questions or problem gets its own slide.\nAssign a slide. That slide states the task.',
      'The slide that carries a side note or a supporting unit cites\nUnit metadata. Do not plan such a slide. Instead, plan no such slide to open a part or a key concept.',
      "EXERCISES: only in the lesson's last objective,\nSet a budget. Each exercise slide states the result.",
    ].join('\n');
    const { system } = await capture(
      { ...outline, teachingRole: undefined },
      { ...config, flowContext: { ...config.flowContext!, instructions } },
    );
    expect(system).toContain('Once per concept, on its first slide, define the term.');
    expect(system).toContain('CHECKS: the authorized solution states the method.');
    expect(system).toContain('for an assigned task, state the task.');
    expect(system).toContain('EXERCISES: the authorized solution states the result.');
    expect(system).not.toMatch(
      /Budget only|Allocate slides|Pick a quiz|Assign a slide|Unit metadata|Set a budget/,
    );
  });

  it('keeps chemistry readings and teaching depth without passing the planning budget or a manual stop', async () => {
    const chemistry = resolveSpeechRegisterPolicy({
      language: 'ar',
      subjectCode: 'CHEMISTRY',
      teachingModelVersion: 'g5.v16',
    })!;
    const instructions =
      'This objective is one part of the lesson. The whole lesson has at most 20 scenes. Give each objective a share that fits its content. ' +
      'For each key concept, explain the chemical reaction; after a worked example the narration may invite the learner to pause and try the next item.';
    const { system } = await capture(outline, {
      ...config,
      registerPolicy: chemistry,
      questions: undefined,
      spokenLanguagePolicy: chemistry.directive,
      languageDirective: chemistry.directive,
      flowContext: { ...config.flowContext!, instructions },
    });
    expect(system).toContain('اللهجة النجدية المعاصرة');
    expect(system).not.toContain(chemistry.directive);
    expect(system).toContain('Chemical formulas and symbols');
    expect(system).toContain('explain the chemical reaction.');
    expect(system).not.toMatch(/20 scenes|pause and try|One-slide check narration/);
  });

  it('preserves other subjects and the authoritative Flow when there is no mathematics Skill', async () => {
    const msa = resolveSpeechRegisterPolicy({
      language: 'ar',
      subjectCode: 'ARABIC',
      teachingModelVersion: 'g5.v16',
    })!;
    const { system } = await capture(outline, {
      ...config,
      registerPolicy: msa,
      questions: undefined,
      spokenLanguagePolicy: msa.directive,
      spokenScript: { language: 'arabic', register: 'msa' },
      languageDirective: msa.directive,
      flowContext: { ...config.flowContext!, instructions: 'Use the supplied grammar passage.' },
      sacredText: { mode: 'full', quotes: [] },
    });
    expect(system).toContain('Use clear Modern Standard Arabic');
    expect(system).not.toContain('Najdi');
    expect(system).toContain('never write new example sentences for the grammar point');
    expect(system).not.toContain('Delivery examples only');
    expect(system).not.toContain(msa.directive);
    expect(system).not.toContain('اللهجة النجدية المعاصرة');
    expect(system).toContain('## Quran and hadith');
    expect(system.split(sacredLine)).toHaveLength(2);
    expect(system.indexOf(sacredLine)).toBeLessThan(system.indexOf('## Spoken Language'));
    expect(system).toContain('Use the supplied grammar passage.');
    expect(system).toContain('## Scientific issue reports');
    expect(system).not.toMatch(
      /Additional Textbook Requirements — Mathematics|Educated White Saudi Dialect|## Learner checks|PRIMARY SKILL/,
    );
  });
});

describe('classroom whiteboard Writer', () => {
  it('repairs polygon congruence on exact replay without rewriting the lesson or calling the model', async () => {
    const raw = JSON.parse(reply('نقرأ التطابق.'));
    raw.program.steps[0].ops.push({
      op: 'equation',
      id: 'pair',
      x: 120,
      y: 180,
      latex: '\\polygon ZYXA \\cong \\polygon BCDM',
    });
    const call = vi.fn();
    const result = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      recoveryScene: {
        reuse: vi.fn().mockResolvedValue(JSON.stringify(raw)),
        record: vi.fn(),
        commit: vi.fn(),
        replayQuizCall: vi.fn(),
      },
    });
    expect(call).not.toHaveBeenCalled();
    expect(result.content.program.steps[0]).toMatchObject({
      say: 'نقرأ التطابق.',
      ops: [
        { op: 'write' },
        { op: 'equation', id: 'pair', x: 120, y: 180, latex: 'ZYXA \\cong BCDM' },
      ],
    });
  });

  it('reports a field and form on rewrite without introducing a coordinate patch or logging the value', async () => {
    const bad = JSON.parse(reply('شرح.'));
    bad.program.steps[0].ops.push({
      op: 'write',
      x: 1,
      y: 2,
      text: 'label',
      color: 'secret-value',
    });
    const call = vi
      .fn()
      .mockResolvedValueOnce(JSON.stringify(bad))
      .mockResolvedValueOnce(reply('شرح.'));
    const onAttemptIssues = vi.fn();
    await generateClassroomWhiteboardEpisode(outline, call, { ...opts, onAttemptIssues });
    expect(call).toHaveBeenCalledTimes(2);
    const [codes, diagnostic] = onAttemptIssues.mock.calls[0]!;
    expect(diagnostic).toMatchObject({
      code: 'WHITEBOARD_WRITER_INVALID_PROGRAM',
      subReason: 'COLOR_INVALID',
      field: 'color',
      stage: 'parser',
      operation: 'write',
      path: '/program/steps/0/ops/1',
      next: 'rewrite',
    });
    const query = vi.fn();
    await recordNarrationRejectionCodes({ query }, 'test', codes, diagnostic);
    const payload = query.mock.calls[0]![1][2];
    expect(JSON.parse(payload)).toMatchObject({ subReason: 'COLOR_INVALID', field: 'color' });
    expect(payload).not.toContain('secret-value');
    expect(call.mock.calls[1]![2]).toContain('write · color · Use one of ink');
    expect(call.mock.calls[1]![2]).not.toContain('secret-value');
  });

  it.each([
    [
      { op: 'laser', target: 'label', groupId: 'opaque-secret' },
      'GROUP_ID_NOT_ALLOWED',
      'Omit groupId',
    ],
    [
      {
        op: 'image',
        src: 'opaque-secret',
        x: 1,
        y: 2,
        w: 30,
        h: 10,
        crop: { x: 0.7, y: 0, w: 0.4, h: 1 },
      },
      'CROP_OUT_OF_RANGE',
      'x+w <= 1',
    ],
    [
      { op: 'write', x: 1, y: 2, text: 'label', groupId: 'opaque-secret' },
      'GROUP_ID_FORMAT',
      'wbg_ followed by digits',
    ],
  ] as const)(
    'gives the expected form on a complete retry for %s',
    async (bad, subReason, form) => {
      const input = JSON.parse(reply('شرح.'));
      input.program.steps[0].ops.push(bad);
      const call = vi
        .fn()
        .mockResolvedValueOnce(JSON.stringify(input))
        .mockResolvedValueOnce(reply('شرح.'));
      const onAttemptIssues = vi.fn();
      await generateClassroomWhiteboardEpisode(outline, call, { ...opts, onAttemptIssues });
      expect(onAttemptIssues.mock.calls[0]![1]).toMatchObject({
        subReason,
        next: 'rewrite',
        path: '/program/steps/0/ops/1',
      });
      expect(call.mock.calls[1]![2]).toContain(form);
      expect(call.mock.calls[1]![2]).not.toContain('opaque-secret');
    },
  );

  it('keeps distinct previously generic failures eligible and stops on the identical one', async () => {
    const invalid = (color: string) => {
      const input = JSON.parse(reply('شرح.'));
      input.program.steps[0].ops[0].color = color;
      return JSON.stringify(input);
    };
    for (const second of ['first', 'second']) {
      const call = vi
        .fn()
        .mockResolvedValueOnce(invalid('first'))
        .mockResolvedValueOnce(invalid(second))
        .mockResolvedValue(reply('شرح.'));
      const onAttemptIssues = vi.fn();
      const result = generateClassroomWhiteboardEpisode(outline, call, {
        ...opts,
        onAttemptIssues,
      });
      if (second === 'first')
        await expect(result).rejects.toMatchObject({ code: 'WHITEBOARD_WRITER_INVALID_PROGRAM' });
      else await result;
      expect(call).toHaveBeenCalledTimes(second === 'first' ? 2 : 3);
      expect(onAttemptIssues.mock.calls[1]![1].next).toBe(second === 'first' ? 'stop' : 'rewrite');
    }
  });
  it('uses a bounded unknown bucket for an unclassified error', () => {
    const issue = describeRejection(
      new WhiteboardWriterError(
        'WHITEBOARD_WRITER_INVALID_PROGRAM',
        '/program/steps/2/ops/1/private',
        'private',
      ),
    );
    expect(issue).toMatchObject({
      path: '/program/steps/2/ops/1/?',
      stage: 'unknown',
      subReason: 'UNKNOWN_FIELD_FAILURE',
    });
    expect(JSON.stringify(issue)).not.toContain('private');
  });

  it('keeps duplicate sentence values out of diagnostics and correction instructions', async () => {
    const bad = JSON.parse(reply('شرح.'));
    const step = bad.program.steps[0];
    step.sentences = [
      { id: 'private-text', text: 'شرح.' },
      { id: 'private-text', text: 'تابع.' },
    ];
    delete step.say;
    const call = vi
      .fn()
      .mockResolvedValueOnce(JSON.stringify(bad))
      .mockResolvedValueOnce(reply('شرح.'));
    const onAttemptIssues = vi.fn();
    await generateClassroomWhiteboardEpisode(outline, call, { ...opts, onAttemptIssues });
    expect(onAttemptIssues.mock.calls[0][1]).toMatchObject({
      reason: 'duplicate sentence id',
      path: '/program/steps/0/sentences/1/id',
      next: 'rewrite',
    });
    expect(JSON.stringify(onAttemptIssues.mock.calls)).not.toContain('private-text');
    expect(call.mock.calls[1][2]).not.toContain('private-text');
  });
  it('repairs just one coordinate without changing narration or source evidence', async () => {
    const bad = JSON.parse(reply('نقرأ القيمة.', undefined, 'original'));
    bad.program.steps[0].ops[0].x = 'bad';
    const call = vi
      .fn()
      .mockResolvedValueOnce(JSON.stringify(bad))
      .mockResolvedValueOnce('{"value":21}');
    const onAttemptIssues = vi.fn();
    const result = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      scientificIssueReporting: true,
      onAttemptIssues,
    });
    expect(call).toHaveBeenCalledTimes(2);
    expect(call.mock.calls.map((args) => args[3])).toEqual(['episode_reports', 'coordinate']);
    expect(call.mock.calls[1][2]).not.toContain('original');
    expect(call.mock.calls[1][2]).not.toContain('"bad"');
    expect(call.mock.calls[1][2]).toContain('Correct only x');
    expect(result.content.program.steps[0]).toMatchObject({
      say: 'نقرأ القيمة.',
      ops: [{ x: 21, y: 40 }],
    });
    expect(result.scientificIssueReports).toMatchObject([{ suspectedContent: 'original' }]);
    expect(onAttemptIssues.mock.calls[0][1]).toMatchObject({
      field: 'x',
      path: '/program/steps/0/ops/0',
      next: 'patch',
    });
  });
  it('rejects broad edits from the patch and keeps one full retry', async () => {
    const clean = reply('نقرأ القيمة.');
    const call = vi
      .fn()
      .mockResolvedValueOnce(clean.replace('"x":20', '"x":null'))
      .mockResolvedValueOnce('{"value":12,"say":"injected"}')
      .mockResolvedValueOnce(clean);
    const onAttemptIssues = vi.fn();
    const result = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      onAttemptIssues,
    });
    expect(call).toHaveBeenCalledTimes(3);
    expect(onAttemptIssues.mock.calls[1][1]).toMatchObject({
      mode: 'patch',
      next: 'rewrite',
      stage: 'field_patch',
    });
    expect(result.content.program.steps[0]).toMatchObject({
      say: 'نقرأ القيمة.',
      ops: [{ x: 20 }],
    });
  });
  it('runs one scene-actions call and uses the existing source digit rule only on visible notation', async () => {
    const call = vi.fn().mockResolvedValue(reply('نقرأ القيمة.'));
    const output = await generateClassroomWhiteboardEpisode(outline, call, opts);
    expect(call).toHaveBeenCalledOnce();
    expect(call.mock.calls[0]![0]).toBe('scene-actions');
    expect(output.content.program.steps[0]).toMatchObject({
      say: 'نقرأ القيمة.',
      sentences: [{ text: 'نقرأ القيمة.' }],
      ops: [{ text: '١٢٫٥ H2O' }],
    });
  });

  it('avoids a provider retry for derived narration and a forced repeated anchor', async () => {
    const text = 'نرسم المستقيم ثم نحدد الميل ونرسم نقطة ثانية.';
    const payload = JSON.parse(reply(text, 'الميل'));
    const step = payload.program.steps[0];
    delete step.say;
    step.ops[0].id = 'label';
    step.ops[0].cue = { sentenceId: 'voice', text: 'الميل' };
    step.ops.push({ op: 'laser', target: 'label', cue: { sentenceId: 'voice', text: 'نرسم' } });
    const call = vi.fn().mockResolvedValue(JSON.stringify(payload));
    const output = await generateClassroomWhiteboardEpisode(outline, call, opts);
    expect(call).toHaveBeenCalledOnce();
    expect(output.content.program.steps[0]?.say).toBe(text);
    expect(output.content.program.steps[0]?.ops[1]?.cue?.occurrence).toBe(2);
  });

  it('retains the final timing fallback when a transport retry used the last slot', async () => {
    const { reserveWriterRetry } = await import('@/lib/server/teaching-model/whiteboard-dispatch');
    const draft = JSON.parse(reply('نرسم المثلث.'));
    draft.program.steps[0].ops[0].cue = { sentenceId: 'voice', text: 'الدائرة' };
    const call = vi
      .fn()
      .mockImplementationOnce(async () => {
        expect(await reserveWriterRetry()).toBe(true);
        return '{"type":"whiteboard-episode","formatVersion":0}';
      })
      .mockResolvedValueOnce('{}')
      .mockResolvedValueOnce(JSON.stringify(draft));
    const provisional = await generateClassroomWhiteboardEpisode(outline, call, opts);
    expect(provisional.timingReview).toEqual([{ step: 1, operations: [1] }]);
    expect(provisional.content.program.steps[0]?.say).toBe('نرسم المثلث.');
    expect(call).toHaveBeenCalledTimes(3);
  });

  it('repairs a missing anchor on the final rewrite once and rechecks the complete episode', async () => {
    const draft = JSON.parse(reply('نرسم المثلث.'));
    draft.program.steps[0].ops[0].cue = { sentenceId: 'voice', text: 'الدائرة' };
    const model = (text: string) =>
      vi
        .fn()
        .mockResolvedValueOnce('{"type":"whiteboard-episode","formatVersion":0}')
        .mockResolvedValueOnce('{}')
        .mockResolvedValueOnce(JSON.stringify(draft))
        .mockResolvedValue(JSON.stringify({ cue: { sentenceId: 'voice', text } }));
    const call = model('المثلث');
    const result = await generateClassroomWhiteboardEpisode(outline, call, opts);
    expect(call).toHaveBeenCalledTimes(4);
    expect(result.content.program.steps[0]?.say).toBe('نرسم المثلث.');
    const bad = model('المربع');
    const provisional = await generateClassroomWhiteboardEpisode(outline, bad, opts);
    expect(provisional.timingReview).toEqual([{ step: 1, operations: [1] }]);
    expect(provisional.content.program.steps[0]!.ops[0]!.cue?.text).toBe('المثلث');
    expect(bad.mock.calls.at(-1)?.[2]).toContain('Final repair');
    expect(bad).toHaveBeenCalledTimes(4);
  });

  it('rerolls malformed and leaking replies in the shared allowance, retaining only the accepted report', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce('{"type":"whiteboard-episode"')
      .mockResolvedValueOnce(reply('نقرأ القيمة. <break time="1s"/>', undefined, 'discarded'))
      .mockResolvedValueOnce(reply('نقرأ القيمة.', undefined, 'accepted'));
    const onAttemptIssues = vi.fn();
    const output = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      scientificIssueReporting: true,
      onAttemptIssues,
    });
    expect(call.mock.calls.map(([stage]) => stage)).toEqual(Array(3).fill('scene-actions'));
    expect(call.mock.calls[1]![2]).toContain('WHITEBOARD_WRITER_INVALID_JSON');
    expect(call.mock.calls[2]![2]).toContain('WHITEBOARD_WRITER_INTERNAL_LEAK');
    expect(onAttemptIssues.mock.calls).toEqual([
      [
        ['WHITEBOARD_WRITER_INVALID_JSON'],
        expect.objectContaining({ attempt: 1, next: 'rewrite' }),
      ],
      [
        ['WHITEBOARD_WRITER_INTERNAL_LEAK'],
        expect.objectContaining({ attempt: 2, next: 'rewrite' }),
      ],
    ]);
    expect(output.scientificIssueReports).toMatchObject([{ suspectedContent: 'accepted' }]);
    expect(output.content).not.toHaveProperty('scientificIssueReports');
  });

  it('never falls back to slides or exceeds the shared allowance for invalid content', async () => {
    const call = vi.fn().mockResolvedValue(reply('[[CONTENT_UNIT u-1]]'));
    await expect(generateClassroomWhiteboardEpisode(outline, call, opts)).rejects.toMatchObject({
      code: 'WHITEBOARD_WRITER_INTERNAL_LEAK',
    });
    expect(call).toHaveBeenCalledTimes(2);
    expect(call.mock.calls.every(([stage]) => stage === 'scene-actions')).toBe(true);
  });

  it('does not spend another model call on a route failure', async () => {
    const failure = new Error('route interrupted');
    const call = vi.fn().mockRejectedValue(failure);
    await expect(generateClassroomWhiteboardEpisode(outline, call, opts)).rejects.toBe(failure);
    expect(call).toHaveBeenCalledOnce();
  });

  it('recognizes a delivery tag split across the sentences that form a clip', async () => {
    const response = JSON.parse(reply('نقرأ القيمة.'));
    response.program.steps[0].sentences = [
      { id: 'first', text: 'نقرأ القيمة. <break' },
      { id: 'second', text: 'time="1s"/>' },
    ];
    response.program.steps[0].say = 'نقرأ القيمة. <break time="1s"/>';
    const call = vi.fn().mockResolvedValue(JSON.stringify(response));
    await expect(generateClassroomWhiteboardEpisode(outline, call, opts)).rejects.toMatchObject({
      code: 'WHITEBOARD_WRITER_INTERNAL_LEAK',
      path: '/program/steps/0/say',
    });
  });

  it('feeds the accepted program through the existing learner-first validator', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(reply('فيصبح سين يساوي أربعة.', 'x = 4'))
      .mockResolvedValueOnce(reply('فيصبح إكس يساوي أربعة.', 'x = 4'));
    const onAttemptIssues = vi.fn();
    const output = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      learnerFirst: true,
      onAttemptIssues,
    });
    expect(call).toHaveBeenCalledTimes(2);
    expect(call.mock.calls[1]![2]).toContain('SYMBOL_READING_ARABIC_NAME');
    expect(output.content.program.steps[0]?.say).toBe('فيصبح إكس يساوي أربعة.');
  });

  it('uses the shared register and signposting check for episode narration', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(
        reply('السلام عليكم، اليوم بنشرح كيف يتكوّن غاز الأوزون في الجو بشكل مبسط.'),
      )
      .mockResolvedValueOnce(
        reply('كيف يتكوّن غاز الأوزون؟ الأشعة فوق البنفسجية تفكك الأكسجين عشان يتحد من جديد.'),
      );
    const onAttemptIssues = vi.fn();
    const output = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      registerPolicy: resolveSpeechRegisterPolicy({ language: 'ar-SA', subjectCode: 'CHEMISTRY' }),
      signposting: {
        outline,
        ctx: {
          pageIndex: 2,
          totalPages: 3,
          allTitles: ['قصة مادتين', outline.title, 'قياس الأوزون'],
        },
      },
      onAttemptIssues,
    });
    expect(call).toHaveBeenCalledTimes(2);
    expect(onAttemptIssues.mock.calls[0]![0]).toContain('REPEATED_GREETING');
    expect(output.content.program.steps[0]?.say).toContain('تفكك الأكسجين');
  });
});

describe('Saudi whiteboard explanations', () => {
  const passage = [
    'الحين شوفوا الرسم اللي قدامكم.',
    'معادلة المستقيم الأفقي هي واي يساوي بي، حيث بي مقطع المحور واي له.',
    'يعني العدد بي هو قيمة واي عند تقاطع المستقيم مع محور واي، وقيمة واي ثابتة على المستقيم بينما تتغير إكس.',
  ];
  function multi() {
    const result = JSON.parse(reply(passage.join(' '), 'المستقيم الأفقي'));
    result.program.steps[0].sentences = passage.map((text, i) => ({ id: 'voice' + i, text }));
    return JSON.stringify(result);
  }
  const saudi = resolveSpeechRegisterPolicy({ language: 'ar', subjectCode: 'MATH' });
  const development = resolveSpeechRegisterPolicy({
    language: 'ar',
    subjectCode: 'MATH',
    teachingModelVersion: 'g5.v16',
  })!;
  it('does not rewrite Najdi board speech to satisfy legacy vocabulary counts', async () => {
    expect(whiteboardRegisterDrift(passage)?.code).toBe('FORMAL_NARRATION');
    const call = vi.fn().mockResolvedValue(multi());
    const onDialectReview = vi.fn();
    const result = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      registerPolicy: development,
      onDialectReview,
    });
    expect(call).toHaveBeenCalledTimes(1);
    expect(onDialectReview).not.toHaveBeenCalled();
    expect(result.content.program.steps[0]?.sentences.map((s) => s.text)).toEqual(passage);
  });

  it('corrects unsafe notation without appending the old dialect on retry', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(reply('قيمة المتغيّر x² + 5 = 14.'))
      .mockResolvedValueOnce(reply('إكس تربيع زائد خمسة يساوي أربعة عشر.'));
    const onAttemptIssues = vi.fn();
    await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      registerPolicy: development,
      onAttemptIssues,
    });
    expect(onAttemptIssues.mock.calls[0]?.[0]).toContain('RAW_SPOKEN_NOTATION');
    expect(call).toHaveBeenCalledTimes(2);
    const [, system, user] = call.mock.calls[1]!;
    expect(system).toContain('اللهجة النجدية المعاصرة');
    expect(system + user).not.toMatch(/white.? Saudi|Saudi whiteboard classroom speech/i);
    expect(user).toContain('raw notation');
  });

  const good =
    'يعني العدد بي وش يمثّل؟ هو قيمة واي عند تقاطع المستقيم مع محور واي، وشوفوا كيف قيمة واي ثابتة على المستقيم حتى لو تغيّرت إكس.';
  const repaired = JSON.stringify({ edits: [{ index: 2, text: good }] });
  it.each([
    ['script', [{ index: 2, text: good + ' 提交' }], ['CJK_SCRIPT']],
    ['mixed', [{ index: 2, text: passage[2] + ' 提交' }], ['CJK_SCRIPT', 'FORMAL_NARRATION']],
    ['still formal', [{ index: 2, text: 'لذلك ' + passage[2] }], ['FORMAL_NARRATION']],
    [
      'greeting',
      [
        { index: 0, text: 'السلام عليكم، ' + passage[0] },
        { index: 2, text: good },
      ],
      ['REPEATED_GREETING'],
    ],
  ] as const)(
    'keeps the original board after a parsed optional edit fails the %s check',
    async (_, edits, codes) => {
      const input = JSON.parse(multi());
      const step = input.program.steps[0];
      step.ops[0].text = 'x = 4';
      step.ops[0].cue = { sentenceId: 'voice0', text: 'شوفوا' };
      step.sentences.push({ id: 'symbol', text: 'فيصبح سين يساوي أربعة.' });
      step.say += ' فيصبح سين يساوي أربعة.';
      const call = vi
        .fn()
        .mockResolvedValueOnce(JSON.stringify(input))
        .mockResolvedValueOnce(JSON.stringify({ edits }))
        .mockRejectedValue(new Error('Unexpected full rewrite'));
      const onAttemptIssues = vi.fn();
      const onDialectReview = vi.fn();
      const onLearnerFirstUnresolved = vi.fn();
      const record = vi.fn();
      const kept = await generateClassroomWhiteboardEpisode(outline, call, {
        ...opts,
        registerPolicy: saudi,
        signposting: {
          outline,
          ctx: { pageIndex: 2, totalPages: 3, allTitles: ['الدرس', outline.title, 'الملخص'] },
        },
        learnerFirst: true,
        onAttemptIssues,
        onDialectReview,
        onLearnerFirstUnresolved,
        recoveryScene: {
          reuse: async () => null,
          record,
          commit: vi.fn(),
          replayQuizCall: vi.fn(),
        },
      });
      expect(call.mock.calls.map((args) => args[3])).toEqual(['episode', 'speech']);
      expect(onAttemptIssues.mock.lastCall?.[0]).toEqual(
        expect.arrayContaining([...codes, 'WHITEBOARD_SPEECH_EDIT_REJECTED']),
      );
      if (codes.some((code) => code === 'FORMAL_NARRATION'))
        expect(onAttemptIssues.mock.lastCall?.[1]).toMatchObject({
          next: 'review',
          speechOnly: true,
        });
      expect(onDialectReview).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'WHITEBOARD_DIALECT_NOTE' }),
      );
      expect(onLearnerFirstUnresolved).toHaveBeenCalledWith(
        expect.arrayContaining([expect.objectContaining({ code: 'SYMBOL_READING_ARABIC_NAME' })]),
      );
      expect(kept.content.program.steps[0]).toMatchObject({
        say: step.say,
        ops: [{ text: 'x = ٤', cue: step.ops[0].cue }],
      });
      expect(JSON.parse(record.mock.calls[0]![1]).program.steps[0].sentences).toEqual(
        step.sentences,
      );
    },
  );
  it('locates existing dialect and symbol warnings on saved sentences without changing the chosen board', async () => {
    const raw = JSON.parse(multi());
    const step = raw.program.steps[0];
    step.ops[0].text = 'x = 4';
    step.ops[0].cue = { sentenceId: 'voice0', text: 'شوفوا' };
    const text = 'فيصبح سين يساوي أربعة.';
    step.sentences.push({ id: 'symbol', text }, { id: 'again', text });
    step.say += ' ' + text + ' ' + text;
    raw.program.steps.push({
      id: 'another',
      title: 'مراجعة',
      sentences: [{ id: 'last', text }],
      say: text,
      ops: [],
    });
    const call = vi
      .fn()
      .mockResolvedValueOnce(JSON.stringify(raw))
      .mockResolvedValueOnce('{"edits":[]}');
    const reviews = boardSpeechReviews();
    const kept = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      learnerFirst: true,
      registerPolicy: saudi,
      ...reviews.callbacks,
    });
    const first = kept.content.program.steps[0]!.id;
    const before = JSON.stringify(kept);
    const marks = reviews.forBoard(kept);
    expect(marks.find((i) => i.code === 'WHITEBOARD_DIALECT_NOTE')?.boardTargets).toEqual([
      { stepId: first, message: expect.stringContaining('الجملة 2') },
      { stepId: first, message: expect.stringContaining('الجملة 3') },
    ]);
    expect(marks.find((i) => i.code === 'SYMBOL_READING_ARABIC_NAME')?.boardTargets).toEqual([
      { stepId: first, message: expect.stringContaining('الجملة 4') },
      { stepId: first, message: expect.stringContaining('الجملة 5') },
      { stepId: 'another', message: expect.stringContaining('الجملة 1') },
    ]);
    expect(JSON.stringify(marks)).not.toContain('learner-first');
    expect(boardSpeechReviews().forBoard(kept)).toEqual([]);
    const quoted = boardSpeechReviews([
      { id: 'definition', text: passage[1]!, subtype: 'DEFINITION' },
    ]);
    quoted.callbacks.onDialectReview({ code: 'WHITEBOARD_DIALECT_NOTE', message: 'راجع اللهجة' });
    expect(quoted.forBoard(kept)[0]?.boardTargets).toBeUndefined();
    expect(JSON.stringify(kept)).toBe(before);
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('never downgrades an initial script failure to an optional dialect review', async () => {
    const onDialectReview = vi.fn();
    const call = vi.fn().mockResolvedValue(reply('الحين شوفوا الرسم 提交'));
    await expect(
      generateClassroomWhiteboardEpisode(outline, call, {
        ...opts,
        registerPolicy: saudi,
        onDialectReview,
      }),
    ).rejects.toMatchObject({ code: 'SPEECH_REGISTER_NONCOMPLIANT' });
    expect(onDialectReview).not.toHaveBeenCalled();
  });
  it('keeps a corrected edit with only a topic advisory after an initial script failure', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(reply('الحين شوفوا الرسم 提交'))
      .mockResolvedValueOnce(multi())
      .mockResolvedValueOnce(repaired);
    const onDialectReview = vi.fn();
    const onTopicReview = vi.fn();
    const kept = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      registerPolicy: saudi,
      signposting: {
        outline,
        ctx: { pageIndex: 2, totalPages: 3, allTitles: ['الدرس', outline.title, 'الملخص'] },
      },
      onDialectReview,
      onTopicReview,
    });
    expect(call.mock.calls.map((args) => args[3])).toEqual(['episode', 'episode', 'speech']);
    expect(kept.content.program.steps[0]?.say).toBe([...passage.slice(0, 2), good].join(' '));
    expect(onDialectReview).not.toHaveBeenCalled();
    expect(onTopicReview).toHaveBeenCalledOnce();
  });
  it('stops after a checked Saudi edit when only symbol pronunciation needs review', async () => {
    const raw = JSON.parse(multi());
    const step = raw.program.steps[0];
    step.ops[0].text = 'x = 4';
    step.sentences.push({ id: 'symbol', text: 'فيصبح سين يساوي أربعة.' });
    step.say += ' فيصبح سين يساوي أربعة.';
    const onLearnerFirstUnresolved = vi.fn();
    const call = vi.fn().mockResolvedValueOnce(JSON.stringify(raw)).mockResolvedValueOnce(repaired);
    const onDialectReview = vi.fn();
    const kept = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      learnerFirst: true,
      registerPolicy: saudi,
      onDialectReview,
      onLearnerFirstUnresolved,
    });
    expect(kept.content.program.steps[0]?.say).toContain(good);
    expect(kept.content.program.steps[0]?.ops[0]).toMatchObject({ text: 'x = ٤' });
    expect(onDialectReview).not.toHaveBeenCalled();
    expect(onLearnerFirstUnresolved).toHaveBeenCalledTimes(1);
    expect(onLearnerFirstUnresolved).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ code: 'SYMBOL_READING_ARABIC_NAME' })]),
    );
    expect(call).toHaveBeenCalledTimes(2);
  });
  it('keeps the checked Arabic explanation and its ink when an optional speech edit times out', async () => {
    const { TeachingModelUnavailableError } = await import('@/lib/server/teaching-model/execute');
    const error = new TeachingModelUnavailableError('private', {
      attemptIds: ['first'],
      outcomes: [{ role: 'primary', outcome: 'timeout' }],
      retryable: true,
    });
    const note = vi.fn();
    const call = vi.fn().mockResolvedValueOnce(multi()).mockRejectedValueOnce(error);
    const kept = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      registerPolicy: saudi,
      onDialectReview: note,
    });
    expect(note).toHaveBeenCalledWith(expect.objectContaining({ code: 'WHITEBOARD_DIALECT_NOTE' }));
    expect(call).toHaveBeenCalledTimes(2);
    expect(kept.content.program.steps[0]!.sentences.map((t) => t.text)).toEqual(passage);
    expect(kept.content.program.steps[0]!.ops[0]).toMatchObject({ text: 'المستقيم الأفقي' });
    expect(JSON.stringify(kept)).not.toContain('private');
  });
  it('retains valid ink for review when a dialect-only patch is corrupt', async () => {
    const note = vi.fn();
    const onAttemptIssues = vi.fn();
    const call = vi.fn().mockResolvedValueOnce(multi()).mockResolvedValue('{"edits":[]}');
    const kept = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      registerPolicy: saudi,
      onDialectReview: note,
      onAttemptIssues,
    });
    expect(onAttemptIssues).toHaveBeenLastCalledWith(
      ['WHITEBOARD_SPEECH_EDIT_REJECTED'],
      expect.objectContaining({ next: 'review', speechOnly: true }),
    );
    expect(note).toHaveBeenCalledWith(expect.objectContaining({ code: 'WHITEBOARD_DIALECT_NOTE' }));
    expect(call).toHaveBeenCalledTimes(2);
    expect(kept.content.program.steps[0]!.sentences.map((t) => t.text)).toEqual(passage);
  });
  it('never accepts an unreadable program as a dialect note', async () => {
    const note = vi.fn();
    await expect(
      generateClassroomWhiteboardEpisode(outline, vi.fn().mockResolvedValue('{}'), {
        ...opts,
        registerPolicy: saudi,
        onDialectReview: note,
      }),
    ).rejects.toThrow();
    expect(note).not.toHaveBeenCalled();
  });
  it('repairs a short formal passage after a Saudi opener without replacing the board', async () => {
    const call = vi.fn().mockResolvedValueOnce(multi()).mockResolvedValueOnce(repaired);
    const onAttemptIssues = vi.fn();
    const accepted = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      registerPolicy: saudi,
      onAttemptIssues,
    });
    expect(call.mock.calls[0]![1]).toContain('Saudi whiteboard classroom speech');
    expect(onAttemptIssues.mock.calls[0]![0]).toContain('FORMAL_NARRATION');
    expect(call.mock.calls[1]![3]).toBe('speech');
    expect(call.mock.calls[1]![2]).toContain('حيث بي');
    expect(call.mock.calls[1]![1]).toContain('Whiteboard field correction');
    expect(accepted.content.program.steps[0]?.say).toBe([...passage.slice(0, 2), good].join(' '));
    expect(accepted.content.program.steps[0]?.ops[0]).toMatchObject({ text: 'المستقيم الأفقي' });
  });
  it.each([
    '{}',
    JSON.stringify({ edits: [{ index: 2, text: good + ' ثلاثة' }] }),
    reply('حذف الشرح'),
  ])('keeps register evidence and retries only speech after bad patch %#', async (bad) => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(multi())
      .mockResolvedValueOnce(bad)
      .mockResolvedValueOnce(repaired);
    const captureRejected = vi.fn();
    const result = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      registerPolicy: saudi,
      recoveryScene: {
        captureRejected,
        reuse: async () => null,
        record: vi.fn(),
        commit: vi.fn(),
        replayQuizCall: vi.fn(),
      },
    });
    expect(call).toHaveBeenCalledTimes(3);
    for (const [, system, user] of call.mock.calls.slice(1)) {
      expect(system).toContain('Whiteboard field correction');
      expect(user).toContain('حيث بي');
      expect(user).not.toContain('"ops"');
    }
    expect(captureRejected.mock.calls.map(([, response]) => response)).toEqual([multi(), bad]);
    expect(result.content.program.steps[0]?.sentences[2]?.text).toBe(good);
  });
  it('retains all four failed replies only as private diagnostics, including repeated formal edits', async () => {
    const { sceneRecovery } =
      await import('@/lib/server/teaching-package/whiteboard-episode/recovery');
    const parts = new Map<string, string>();
    const scene = sceneRecovery(
      {
        read: async (k) => parts.get(k) ?? null,
        save: async (k, v) => {
          parts.set(k, v);
        },
        discard: async (k) => {
          parts.delete(k);
        },
      },
      17,
      'local-stage',
    ).section(3);
    const call = vi
      .fn()
      .mockResolvedValueOnce(multi())
      .mockResolvedValue(JSON.stringify({ edits: [{ index: 1, text: passage[1] }] }));
    await expect(
      generateClassroomWhiteboardEpisode(outline, call, {
        ...opts,
        registerPolicy: saudi,
        recoveryScene: scene,
      }),
    ).rejects.toMatchObject({ code: 'SPEECH_REGISTER_NONCOMPLIANT' });
    await scene.commit();
    expect(call).toHaveBeenCalledTimes(4);
    expect(Array.from(parts.keys()).every((k) => k.startsWith('rejected:17:3:'))).toBe(true);
    const records = Array.from(parts.values(), (s) => JSON.parse(s));
    expect(records.map((r) => r.diagnostic.next)).toEqual(['patch', 'patch', 'patch', 'stop']);
    expect(records[3].candidate).toContain('المستقيم الأفقي');
    expect(await scene.reuse('any')).toBeNull();
  });
  it('handles MSA-only narration without a five-sentence window', async () => {
    const raw = reply(
      'المستقيم الأفقي يمر بجميع النقاط التي لها الارتفاع نفسه على الرسم، وقيمة واي لا تتغير على هذا المستقيم مهما تغيرت قيمة إكس. إذا بدأنا من أي نقطة عليه ثم انتقلنا إلى نقطة أخرى عليه نلاحظ أن الارتفاع يبقى كما هو طوال الوقت.',
    );
    const spoken =
      'وش نلاحظ لو تحركنا على المستقيم الأفقي؟ كل النقاط اللي عليه لها نفس الارتفاع على الرسم، وقيمة واي ثابتة مهما تغيرت قيمة إكس. خلونا نبدأ من نقطة عليه وننتقل لنقطة ثانية عليه، وش صار للارتفاع؟ بقى مثل ما هو طول الوقت.';
    const call = vi
      .fn()
      .mockResolvedValueOnce(raw)
      .mockResolvedValueOnce(JSON.stringify({ edits: [{ index: 0, text: spoken }] }));
    const onAttemptIssues = vi.fn();
    const result = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      registerPolicy: saudi,
      onAttemptIssues,
    });
    expect(onAttemptIssues.mock.calls[0]?.[0]).toContain('MSA_ONLY_NARRATION');
    expect(call.mock.calls[1]?.[1]).toContain('Whiteboard field correction');
    expect(result.content.program.steps[0]?.say).toBe(spoken);
  });
  it.each([
    [[2, 2], 'PATCH_DUPLICATE_INDEX', 2],
    [[9999999], 'PATCH_INDEX_NOT_EDITABLE', undefined],
  ] as const)(
    'identifies speech index errors without retaining unbounded indexes %s',
    (indexes, subReason, row) => {
      const repair = saudiSpeechPatch(multi(), [], false, true)!;
      const edits = indexes.map((index) => ({ index, text: good }));
      expect(() => repair.apply(JSON.stringify({ edits }))).toThrowError(
        expect.objectContaining({ failure: { subReason, field: 'index', row } }),
      );
    },
  );

  it('diagnoses the failed row inside five edits without exposing the rejected anchor', () => {
    const input = JSON.parse(multi());
    const step = input.program.steps[0];
    step.sentences = Array.from({ length: 5 }, (_, index) => ({
      id: 'row' + index,
      text: passage[1],
    }));
    step.ops[0].cue = { sentenceId: 'row3', text: 'المستقيم' };
    const repair = saudiSpeechPatch(JSON.stringify(input), [], false, true)!;
    const edits = step.sentences.map(({ text }: { text: string }, index: number) => ({
      index,
      text: index === 3 ? text.replace('المستقيم', 'الخط') : text,
    }));
    expect(() => repair.apply(JSON.stringify({ edits }))).toThrowError(
      expect.objectContaining({
        failure: { subReason: 'PATCH_ANCHOR_COUNT_CHANGED', field: 'text', row: 3 },
      }),
    );
  });

  it('names a protected value failure on a speech-only retry', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(multi())
      .mockResolvedValueOnce(JSON.stringify({ edits: [{ index: 2, text: good + ' 7654321' }] }))
      .mockResolvedValueOnce(repaired);
    const onAttemptIssues = vi.fn();
    await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      registerPolicy: saudi,
      onAttemptIssues,
    });
    const issue = onAttemptIssues.mock.calls[1]![1];
    expect(issue).toMatchObject({
      code: 'WHITEBOARD_SPEECH_EDIT_REJECTED',
      subReason: 'PATCH_PROTECTED_VALUE_CHANGED',
      stage: 'speech_patch',
      field: 'text',
      row: 2,
      next: 'patch',
    });
    expect(call.mock.calls[2]![2]).toContain('text · row 2 · Preserve all protected values');
    expect(JSON.stringify([issue, call.mock.calls[2]![2]])).not.toContain('7654321');
  });

  it('does not edit formula readings or quotations, or duplicate a timing anchor', () => {
    const input = JSON.parse(multi());
    const step = input.program.steps[0];
    step.sentences.push(
      { id: 'pure', text: 'واي يساوي ثلاثة إكس زائد خمسة على اثنين.' },
      { id: 'book', text: '«نص الكتاب هنا يظل كما هو.»' },
    );
    step.ops[0].cue = { sentenceId: 'voice0', text: 'شوفوا', occurrence: 1 };
    const repair = saudiSpeechPatch(JSON.stringify(input), [], false, true)!;
    for (const [index, text] of [
      [3, 'الحين واي يساوي ثلاثة إكس زائد خمسة على اثنين.'],
      [4, 'شوفوا «نص الكتاب هنا يظل كما هو.»'],
      [0, 'شوفوا الرسم، شوفوا النقطة.'],
    ]) {
      expect(() => repair.apply(JSON.stringify({ edits: [{ index, text }] }))).toThrow();
    }
  });
  it('protects verified unquoted questions during a whole-register repair', () => {
    const input = JSON.parse(multi());
    const text = 'قارن بين الظاهرتين ثم وضح سبب الاختلاف';
    input.program.steps[0].sentences.push({ id: 'book', text });
    const patch = saudiSpeechPatch(JSON.stringify(input), [], false, true, [{ id: 'unit', text }])!;
    expect(() =>
      patch.apply(JSON.stringify({ edits: [{ index: 3, text: 'وش الفرق بين الظاهرتين؟' }] })),
    ).toThrow();
  });
  it('does not push Saudi speech into an Arabic language lesson', async () => {
    const call = vi.fn().mockResolvedValue(multi());
    await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      registerPolicy: resolveSpeechRegisterPolicy({ language: 'ar', subjectCode: 'ARABIC' }),
    });
    expect(call).toHaveBeenCalledOnce();
    expect(call.mock.calls[0]![1]).not.toContain('Saudi whiteboard classroom speech');
  });
  it('preserves accurate formula readings and quotations while checking later prose', () => {
    const reading = 'واي يساوي ثلاثة إكس زائد خمسة على اثنين.';
    expect(
      whiteboardRegisterDrift([...Array(6).fill(reading), ...passage.map((t) => '«' + t + '»')]),
    ).toBeUndefined();
    expect(
      whiteboardRegisterDrift([
        'طيب الحين نقدر نشوف هذي النقطة.',
        ...Array(5).fill('المستقيم الأفقي يقطع المحور الرأسي عند نقطة واحدة فقط.'),
      ])?.code,
    ).toBe('FORMAL_NARRATION');
  });
});

it('prioritizes checks without changing source data and scopes writer pixels by selection and unit', () => {
  const images = ['a', 'b', 'c'].map((id, i) => ({
    id,
    src: 'pixels-' + id,
    pageNumber: 1,
    visionPriority: i,
    sourceRole: i === 0 ? 'UNDERSTANDING_CHECK' : 'OTHER',
    sourceContentUnitIds: [i === 2 ? 'other' : 'check'],
  }));
  const units = [{ id: 'other' }, { id: 'check' }];
  expect(
    whiteboardPlannerImages(images, units, true).map(({ id, visionPriority }) => [
      id,
      visionPriority,
    ]),
  ).toEqual([
    ['a', 3],
    ['c', 2],
    ['b', 1],
  ]);
  expect(whiteboardPlannerImages(images, units, false).map(({ id }) => id)).toEqual([
    'c',
    'a',
    'b',
  ]);
  expect(images[0]?.visionPriority).toBe(0);
  const figures = ['a', 'c', 'guide'].map((id) => ({ id, servingPath: '/' + id }));
  expect(whiteboardFigureInputs(images, figures, ['check'])).toEqual([
    { id: '/a', src: 'pixels-a' },
  ]);
  expect(whiteboardFigureInputs(images, figures, [])).toEqual([]);
});

it('removes stale figure requests from resumed board prompts and resolves selected IDs to serving refs', async () => {
  const calls = vi.fn(async (_stage: string, _system: string, _user: string) =>
    reply('نلاحظ الرسم معًا.'),
  );
  await generateClassroomWhiteboardEpisode(
    {
      ...outline,
      sourceFigureIds: ['src-10'],
      boardNeeds: [
        'اعرض نموذج المثلثين من src-1، وأثبت بجانبه تعريف الكتاب كاملًا داخل صندوق تعريف.',
        'اعرض src-10',
      ],
      cameraNeeds: ['Focus on src-1.'],
      narrationBeats: ['Explain src-1.'],
    },
    calls,
    {
      ...opts,
      sectionAssets: new Map([['src-10', '/approved/ten']]),
      approvedSourceAssets: [{ ref: '/approved/ten' }],
    },
  );
  const user = calls.mock.calls[0]![2];
  expect(user).not.toContain('src-1');
  expect(user).toContain('اعرض /approved/ten');
  expect(user).toContain('تعريف الكتاب كاملًا داخل صندوق تعريف');
  expect(user).toContain('دون استخدام صورة');
  expect(calls).toHaveBeenCalledTimes(1);
});

it('repairs a long spoken explanation while preserving the original board, cue and values', async () => {
  const lines = Array(5).fill('المستقيم الأفقي يقطع المحور الرأسي عند نقطة واحدة فقط.');
  expect(Array.from(formalPassages([...lines, ...lines])).map((p) => p.indices.at(-1))).toEqual([
    4, 5, 6, 7, 8, 9,
  ]);
  lines.push('القيمة ثلاثة.');
  const data = JSON.parse(reply(lines.join(' '), 'المستقيم'));
  const step = data.program.steps[0];
  step.sentences = lines.map((text, i) => ({ id: 's' + i, text }));
  step.ops[0].cue = { sentenceId: 's0', text: 'المستقيم' };
  const raw = JSON.stringify(data);
  const fix = saudiSpeechPatch(raw, [])!;
  for (const changed of [raw.replace('المستقيم', 'الخط'), raw.replace('ثلاثة', 'خمسة')]) {
    const sentences = JSON.parse(changed)
      .program.steps[0].say.split('. ')
      .map((s: string) => s + '.');
    expect(() => fix.apply(JSON.stringify({ sentences }))).toThrow();
  }
  for (const [original, changed] of [
    ['سالب ثلاثة', 'موجب ثلاثة'],
    ['إكس ناقص ثلاثة', 'واي ناقص ثلاثة'],
    ['x − ٣', 'x + ٣'],
    ['١٫٥', '١٥'],
  ] as const) {
    const candidate = JSON.parse(raw);
    candidate.program.steps[0].sentences[2].text += ' ' + original;
    const patch = saudiSpeechPatch(JSON.stringify(candidate), [])!;
    const edited = [...lines];
    edited[2] += ' ' + changed;
    expect(() => patch.apply(JSON.stringify({ sentences: edited }))).toThrow();
    edited[2] = lines[2] + ' ' + original;
    expect(() => patch.apply(JSON.stringify({ sentences: edited }))).not.toThrow();
  }
  const sentences = [...lines];
  sentences[2] = 'شوفوا المستقيم الأفقي، وين يقطع المحور الرأسي؟ عند نقطة واحدة بس.';
  const edit = { index: 2, text: sentences[2] };
  for (const edits of [
    [edit, edit],
    [{ ...edit, index: 100 }],
    [{ ...edit, index: 0, text: 'وش نشوف هنا؟' }],
    [{ ...edit, text: 'شوفوا خمسة.' }],
    [{ ...edit, ops: [] }],
  ]) {
    expect(() => saudiSpeechPatch(raw, [])!.apply(JSON.stringify({ edits }))).toThrow();
  }
  const call = vi
    .fn()
    .mockResolvedValueOnce(raw)
    .mockResolvedValueOnce(JSON.stringify({ edits: [edit] }));
  const result = await generateClassroomWhiteboardEpisode(outline, call, {
    ...opts,
    registerPolicy: resolveSpeechRegisterPolicy({ language: 'ar', subjectCode: 'MATH' }),
  });
  expect(call).toHaveBeenCalledTimes(2);
  expect(result.content.program.steps[0]?.say).toBe(sentences.join(' '));
  expect(result.content.program.steps[0]?.ops[0]?.cue).toEqual(step.ops[0].cue);
});

it('omits historical trivia without retrying and retains the exact legacy instruction for recovery', async () => {
  const note = 'ولد كارل فريدريش جاوس عام 1777 وتوفي عام 1855.';
  const reuse = vi.fn().mockResolvedValue(null);
  const call = vi.fn().mockResolvedValue(reply('نوضّح السبب.'));
  await generateClassroomWhiteboardEpisode(outline, call, {
    ...opts,
    sourceNotes: [note],
    recoveryScene: { reuse, record: vi.fn(), commit: vi.fn(), replayQuizCall: vi.fn() },
  });
  expect(call).toHaveBeenCalledTimes(1);
  expect(call.mock.calls[0]![1]).toContain(
    'Even in mixed units teach only the curricular material',
  );
  expect(call.mock.calls[0]![2]).not.toContain(note);
  expect(reuse.mock.calls[0]![0][1]).toBe(call.mock.calls[0]![2]);
  for (const [input] of reuse.mock.calls.filter(([key]) =>
    key[0].includes('Never reveal an answer early.'),
  )) {
    expect(input[1]).toContain('Include these complete printed historical notes verbatim');
    expect(input[1]).toContain(note);
  }
  expect(reuse.mock.calls.at(-1)![0][1]).toContain(note);
});

describe('native timed interaction contract', () => {
  const questions = { items: [], required: true, subject: 'MATH' };
  const check = { afterStepId: 'ask', seconds: 45, prompt: 'احسب 12 + 7', answer: '19' };
  function response(checks: unknown, words = 'كم يكون المجموع؟') {
    const input = JSON.parse(reply(words, '12 + 7'));
    input.program.steps[0].id = 'ask';
    input.program.steps.push({
      id: 'answer',
      title: 'الحل',
      sentences: [{ id: 'solution', text: 'الناتج تسعة عشر.' }],
      ops: [],
    });
    return JSON.stringify({ ...input, checks });
  }
  it('delegates playback commands and protects early disclosures in non-prose ink', async () => {
    const { checkedQuestions } =
      await import('@/lib/server/teaching-package/whiteboard-episode/questions');
    const program = JSON.parse(response([check])).program;
    const ask = program.steps[0];
    ask.say = 'كم يكون المجموع؟';
    expect(checkedQuestions(program, [check], questions).checks.size).toBe(1);
    for (const ink of [
      { op: 'table', rows: [['الجواب', '19']] },
      { op: 'transform', latex: 'x = 19' },
      { op: 'image', alt: 'الجواب 19' },
      { op: 'connector', label: 'الجواب 19' },
    ]) {
      ask.ops = [ink];
      const result = checkedQuestions(program, [check], questions);
      expect(result.initialPause?.type).toBe('pause');
      expect(result.checks.size).toBe(0);
      expect(result.questionWarning?.message).toContain('انقل الإجابة');
    }
    ask.ops = [];
    for (const text of ['وقفوا المقطع الحين', 'Pause this recording']) {
      ask.say = text;
      expect(
        checkedQuestions(program, [], { items: [], required: false }).questionWarning?.message,
      ).toContain('إيقاف التشغيل');
    }
  });
  it('splits measured speech runs and delivers the timer without a key', async () => {
    const call = vi.fn().mockResolvedValue(response([check]));
    const episode = await generateClassroomWhiteboardEpisode(outline, call, { ...opts, questions });
    expect(call).toHaveBeenCalledTimes(1);
    const { episodeActions } =
      await import('@/lib/server/teaching-package/whiteboard-episode/questions');
    const { learnerActivityAction } = await import('@/lib/delivery/interactive-compatibility');
    const actions = episodeActions('scene', episode);
    expect(actions).toMatchObject([
      { type: 'speech', text: 'كم يكون المجموع؟' },
      { type: 'activity', authority: { source: 'calculation' }, key: { value: '19' } },
      { type: 'speech', text: 'الناتج تسعة عشر.' },
    ]);
    const delivered = learnerActivityAction({ ...actions[1] });
    expect(delivered.timer).toEqual({ durationMs: 45000, extensionMs: 23000, maxExtensions: 1 });
    expect(delivered).not.toHaveProperty('key');
    expect(delivered).not.toHaveProperty('authority');
    expect(episode.content).not.toHaveProperty('checks');
  });
  it.each([
    'خلونا نتأكد قبل ما نحل المسألة.',
    'قبل ما نحلّل البيانات، وش نلاحظ؟',
    'جرّب تقرأ الرسم معاي.',
    'جرّبوا تغيير قيمة الميل معي.',
    'جرّب الخيار الأول. تلاحظ الفرق؟',
    'وش تتوقعون يصير لو زاد الميل؟',
  ])('preserves guided speech without requiring a check: %s', async (words) => {
    const call = vi.fn().mockResolvedValue(response([], words));
    const episode = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      questions: { ...questions, required: false },
    });
    expect(call).toHaveBeenCalledOnce();
    expect(episode.content.program.steps[0]!.say).toBe(words);
    expect(episode.checks?.size).toBe(0);
    expect(episode.questionWarning).toBeUndefined();
  });
  it('pairs independent invitations only with their own step and keeps the original speech', async () => {
    const words = 'كم يكون المجموع؟ جرّب تحل بنفسك قبل ما نشوف الحل.';
    for (const rows of [[check], []]) {
      const call = vi.fn().mockResolvedValue(response(rows, words));
      const episode = await generateClassroomWhiteboardEpisode(outline, call, {
        ...opts,
        questions: { ...questions, required: false },
      });
      expect(call).toHaveBeenCalledOnce();
      expect(episode.content.program.steps[0]!.say).toBe(words);
      expect(episode.checks?.get('ask')?.type).toBe(rows.length ? 'activity' : 'pause');
      expect(!!episode.questionWarning).toBe(!rows.length);
    }
  });
  it.each([
    { rows: [], initial: true },
    { rows: [check, check], initial: false },
    { rows: [{ ...check, seconds: 0 }], initial: false },
    { rows: [{ ...check, afterStepId: 'missing' }], initial: true },
    { rows: [null], initial: true },
    { rows: 'PRIVATE', initial: true },
    { rows: [{ ...check, labels: ['a', 'a'], answer: 1 }], initial: false },
  ])('delegates invalid checks without retries or exposing a key %#', async ({ rows, initial }) => {
    const { episodeActions } =
      await import('@/lib/server/teaching-package/whiteboard-episode/questions');
    const call = vi.fn().mockResolvedValue(response(rows));
    const episode = await generateClassroomWhiteboardEpisode(outline, call, { ...opts, questions });
    expect(call).toHaveBeenCalledOnce();
    const actions = episodeActions('scene', episode);
    expect(actions[initial ? 0 : 1]).toMatchObject({
      type: 'pause',
      purpose: 'thinking',
      resume: 'learner',
    });
    expect(episode.questionWarning?.code).toBe('WHITEBOARD_UNGRADED_CHECK');
    expect(episode.questionWarning?.message).toContain(initial ? 'بداية المشهد' : 'الخطوة 1');
    expect(JSON.stringify([episode.questionWarning, actions])).not.toMatch(
      /PRIVATE|"key"|"authority"|"activity"/,
    );
    expect(episode.content).not.toHaveProperty('checks');
  });
  it('protects the leaked step even if the timer also needs review', async () => {
    const { checkedQuestions } =
      await import('@/lib/server/teaching-package/whiteboard-episode/questions');
    const data = JSON.parse(response([check]));
    data.program.steps[0].ops[0].text = '12 + 7 = 19';
    const result = checkedQuestions(data.program, [{ ...check, seconds: 0 }], questions);
    expect(result.initialPause?.type).toBe('pause');
    expect(result.questionWarning?.message).toContain('انقل الإجابة');
  });
  it('cleans the plan without aborting or stripping a pen cue', async () => {
    const { preflightHolds } =
      await import('@/lib/server/teaching-package/whiteboard-episode/questions');
    const { cleanHoldSpeech } =
      await import('@/lib/server/teaching-package/whiteboard-episode/writer-repair');
    const plan = {
      ...outline,
      type: 'whiteboard-episode' as const,
      narrationBeats: [
        'أوجدوا قيمة كل من إكس وواي. أوقفوا المقطع وجربوا.',
        'اكتبوا البرهان. أوقفوا المقطع وحاولوا قبل ما نكشف الحل.',
      ],
    };
    expect(preflightHolds([plan])[0]!.narrationBeats).toEqual([
      'أوجدوا قيمة كل من إكس وواي.',
      'اكتبوا البرهان.',
    ]);
    expect(
      preflightHolds([{ ...plan, narrationBeats: ['أوقفوا المقطع وجربوا.'] }])[0]?.narrationBeats,
    ).toEqual([]);
    const raw = JSON.parse(response([check], 'كم الناتج؟ أوقفوا المقطع وجربوا.'));
    raw.program.steps[0].ops[0].cue = { sentenceId: 'voice', text: 'المقطع' };
    expect(cleanHoldSpeech(JSON.stringify(raw))).toBe(JSON.stringify(raw));
  });
  it('keeps an anchored question and drops only the separate untimed video instruction', async () => {
    const draft = JSON.parse(response([check]));
    const ask = draft.program.steps[0];
    ask.sentences.push({ id: 'pause', text: 'أوقفوا المقطع وحاولوا.' });
    ask.say += ' أوقفوا المقطع وحاولوا.';
    ask.ops[0].cue = { sentenceId: 'voice', text: 'المجموع' };
    const call = vi.fn().mockResolvedValue(JSON.stringify(draft));
    const episode = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      questions: { ...questions, requireAnswer: true },
    });
    expect(call).toHaveBeenCalledOnce();
    expect(episode.content.program.steps[0]!.sentences).toEqual([ask.sentences[0]]);
    expect(episode.checks?.get('ask')?.type).toBe('activity');
  });
  it('keeps the correspondence task and replaces video directions with a native hold', async () => {
    const { nativeHoldOutline, nativeQuestionScope, questionInstructions, checkedQuestions } =
      await import('@/lib/server/teaching-package/whiteboard-episode/questions');
    const task = 'عيّنوا العناصر المتناظرة، ثم اكتبوا عبارة التطابق.';
    const plan = {
      ...outline,
      teachingRole: 'check_understanding' as const,
      sourceContentUnitIds: ['6682'],
      narrationBeats: [task + ' أوقفوا المقطع وجربوا قبل ما نكشف الحل.', 'نطابق الزوايا.'],
    };
    const scope = nativeQuestionScope(
      plan,
      undefined,
      [{ id: '6682', subtype: 'CHECK_UNDERSTANDING', text: task }],
      'MATH',
    );
    expect(nativeHoldOutline(plan).narrationBeats).toEqual([task, 'نطابق الزوايا.']);
    expect(plan.narrationBeats[0]).toContain('أوقفوا');
    expect(questionInstructions(scope)).not.toContain('12 + 7');
    const hold = [{ afterStepId: 'ask', think: true }];
    expect(
      checkedQuestions(JSON.parse(response([], task)).program, hold, scope).checks.get('ask')?.type,
    ).toBe('pause');
    expect(
      checkedQuestions(JSON.parse(response([], plan.narrationBeats[0])).program, hold, scope)
        .questionWarning?.message,
    ).toContain('إيقاف التشغيل');
  });
  it('deterministically removes only the spoken stop while keeping the question and the solution separate', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(
        response(
          [{ afterStepId: 'ask', think: true }],
          'كم يكون المجموع؟ أوقفوا المقطع وجربوا قبل ما نكشف الحل.',
        ),
      );
    const episode = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      questions,
      registerPolicy: resolveSpeechRegisterPolicy({ language: 'ar', subjectCode: 'MATH' }),
    });
    expect(call).toHaveBeenCalledTimes(1);
    expect(episode.checks?.get('ask')?.type).toBe('pause');
    expect(episode.content.program.steps.map((s) => s.say)).toEqual([
      'كم يكون المجموع؟',
      'الناتج تسعة عشر.',
    ]);
  });
  it('flags a missing grade and withholds early answer ink', async () => {
    const { nativeQuestionScope, checkedQuestions } =
      await import('@/lib/server/teaching-package/whiteboard-episode/questions');
    const scope = nativeQuestionScope(
      { ...outline, teachingRole: 'worked_example', sourceContentUnitIds: ['one'] },
      undefined,
      [{ id: 'one', subtype: 'CHECK_UNDERSTANDING', text: 'أوجد قيمة الزاوية' }],
      'MATH',
    );
    const program = JSON.parse(response([])).program;
    expect(
      checkedQuestions(program, [{ afterStepId: 'ask', think: true }], scope).questionWarning?.code,
    ).toBe('WHITEBOARD_UNGRADED_CHECK');
    program.steps[0].ops[0].text = '12 + 7 = 19';
    expect(checkedQuestions(program, [check], scope).initialPause?.type).toBe('pause');
  });
  it('builds a timed question from a later calculation, protecting the full multi-value solution', async () => {
    const scope = {
      ...questions,
      requireAnswer: true,
      items: [
        {
          number: 2,
          letter: null,
          display: '2',
          contentUnitId: '6685',
          questionText: 'أوجد قيمة كل من x و y',
          answer: { type: 'text' as const, value: 'x = 12, y = 12.5' },
        },
      ],
    };
    const ref = { afterStepId: 'ask', seconds: 45, equationId: 'work' };
    const data = JSON.parse(response([ref], 'أوجدوا قيمة كل من إكس وواي. أوقفوا المقطع وجربوا.'));
    data.program.steps[0].ops[0].text = 'x, y';
    data.program.steps[1].sentences[0].text = 'الحين نحسب الزاوية، ثم نوجد طول الضلع.';
    data.program.steps[1].ops = [
      { op: 'equation', id: 'work', latex: '180-90-78=12', x: 80, y: 100 },
    ];
    const call = vi.fn().mockResolvedValue(JSON.stringify(data));
    const result = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      questions: scope,
    });
    expect(call).toHaveBeenCalledOnce();
    expect(call.mock.calls[0][2]).toContain('equationId');
    expect(call.mock.calls[0][2]).toContain('ask for every value and reason on paper');
    expect(result.checks?.get('ask')).toMatchObject({
      prompt: 'احسب 180-90-78',
      key: { value: '12' },
      authority: { source: 'calculation' },
    });
    expect(result.content.program.steps[0]!.say).toBe('أوجدوا قيمة كل من إكس وواي.');
    expect(result.content).not.toHaveProperty('checks');
    const { checkedQuestions } =
      await import('@/lib/server/teaching-package/whiteboard-episode/questions');
    data.program = structuredClone(result.content.program);
    data.program.steps[1].ops[0].latex = '١٨٠−٩٠−٧٨';
    expect(checkedQuestions(data.program, [ref], scope).checks.get('ask')).toMatchObject({
      key: { value: '12' },
    });
    const { cleanHoldSpeech } =
      await import('@/lib/server/teaching-package/whiteboard-episode/writer-repair');
    const spoken = response([check], 'كم يكون المجموع؟ جربوا بأنفسكم.');
    expect(cleanHoldSpeech(spoken)).toBe(spoken);
    const academic = response([check], 'جربوا تحديد الرؤوس المتناظرة بأنفسكم.');
    expect(cleanHoldSpeech(academic)).toBe(academic);
    for (const latex of [
      '180-90-78=13',
      '180-90-78=12.0000000000000001',
      '6/2(1+2)=9',
      '2/0=1',
      '2/0',
    ]) {
      data.program.steps[1].ops[0].latex = latex;
      const result = checkedQuestions(data.program, [ref], scope);
      expect(result.checks.get('ask')).toMatchObject({ type: 'pause', resume: 'learner' });
      expect(result.questionWarning).toMatchObject({
        code: 'WHITEBOARD_UNGRADED_CHECK',
        message: expect.stringContaining('المعادلة في الخطوة 2'),
      });
      expect(data.program.steps[1].ops[0].latex).toBe(latex);
    }
    for (const latex of ['12=12', 'x+1=12']) {
      data.program.steps[1].ops[0].latex = latex;
      expect(checkedQuestions(data.program, [ref], scope).questionWarning?.message).toContain(
        'عملية عددية',
      );
    }
    data.program.steps[1].ops[0].latex = '180-90-78=12';
    for (const [row, reason] of [
      [{ ...ref, answer: '12' }, 'مرجع العملية'],
      [{ ...ref, afterStepId: 'answer' }, 'خطوة لاحقة'],
      [{ ...ref, equationId: 'missing' }, 'غير موجودة'],
    ] as const) {
      const reviewed = checkedQuestions(data.program, [row], scope);
      expect(reviewed.questionWarning?.message).toContain(reason);
      const boundary = row.afterStepId === 'answer' ? 'ask' : row.afterStepId;
      expect(reviewed.checks.get(boundary)?.type).toBe('pause');
    }
    data.program.steps[0].ops = data.program.steps[1].ops;
    data.program.steps[1].ops = [];
    const premature = checkedQuestions(data.program, [{ ...ref, afterStepId: 'answer' }], scope);
    expect(premature.initialPause?.type).toBe('pause');
    expect(premature.checks.size).toBe(0);
    expect(premature.questionWarning?.message).toContain('معادلة الحل من الخطوة 1');
  });
  it('keeps a wrong displayed calculation editable on the final writer attempt', async () => {
    const data = JSON.parse(response([{ afterStepId: 'ask', seconds: 45, equationId: 'work' }]));
    data.program.steps[1].ops = [{ op: 'equation', id: 'work', latex: '12+7=20', x: 80, y: 100 }];
    const call = vi
      .fn()
      .mockResolvedValueOnce('invalid')
      .mockResolvedValueOnce(
        JSON.stringify({ ...data, program: { ...data.program, steps: ['invalid'] } }),
      )
      .mockResolvedValue(JSON.stringify(data));
    const result = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      questions: { ...questions, requireAnswer: true },
    });
    expect(call).toHaveBeenCalledTimes(3);
    expect(result.questionWarning?.code).toBe('WHITEBOARD_UNGRADED_CHECK');
    expect(result.content.program.steps[1]?.ops[0]).toMatchObject({ latex: '12+7=20' });
    expect(result.checks?.get('ask')?.type).toBe('pause');
  });
  it('separates a full attempt from grading one number before the worked solution', async () => {
    const { episodeActions } =
      await import('@/lib/server/teaching-package/whiteboard-episode/questions');
    const data = JSON.parse(
      response(
        [
          { afterStepId: 'ask', think: true },
          { afterStepId: 'number', seconds: 45, equationId: 'width' },
        ],
        'أوجدوا العرض والمحيط، وفسّروا إجابتكم.',
      ),
    );
    data.program.steps[0].ops[0].text = 'الطول ٨، المساحة ٤٠';
    data.program.steps.splice(1, 0, {
      id: 'number',
      title: 'العرض',
      sentences: [{ id: 'partial', text: 'هنا نتحقق من العرض فقط.' }],
      ops: [],
    });
    data.program.steps[2].sentences[0].text = 'العرض خمسة، ومجموع أطوال الأضلاع ستة وعشرون.';
    data.program.steps[2].ops = [{ op: 'equation', id: 'width', latex: '40÷8=5', x: 80, y: 100 }];
    const call = vi.fn().mockResolvedValue(JSON.stringify(data));
    const episode = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      questions: { ...questions, requireAnswer: true },
      approvedSourceAssets: [{ ref: 'figure' }],
    });
    expect(call).toHaveBeenCalledOnce();
    expect(call.mock.calls[0][2]).toContain('only when clearly visible');
    expect(episode.questionWarning).toBeUndefined();
    expect(episodeActions('scene', episode)).toMatchObject([
      { type: 'speech', text: data.program.steps[0].say },
      { type: 'pause', purpose: 'thinking' },
      { type: 'speech', text: 'هنا نتحقق من العرض فقط.' },
      { type: 'activity', key: { value: '5' }, authority: { source: 'calculation' } },
      { type: 'speech', text: data.program.steps[2].sentences[0].text },
    ]);
  });
  it.each(['١٢ + ٧ = ١٩.', 'الجواب ١٩.', 'الجواب ١٩٫٠٠.'])(
    'moves a leaking full attempt before its first step without retrying the numeric check %#',
    async (leak) => {
      const data = JSON.parse(
        response(
          [
            { afterStepId: 'number', seconds: 45, equationId: 'sum' },
            { afterStepId: 'ask', think: true },
          ],
          'أوجد المجموع وفسّر إجابتك.',
        ),
      );
      data.program.steps[0].ops[0].text = leak;
      data.program.steps.splice(1, 0, {
        id: 'number',
        title: 'المجموع',
        sentences: [{ id: 'partial', text: 'أدخل العدد فقط.' }],
        ops: [],
      });
      data.program.steps[2].ops = [{ op: 'equation', id: 'sum', latex: '12+7=19', x: 80, y: 100 }];
      const call = vi.fn().mockResolvedValue(JSON.stringify(data));
      const episode = await generateClassroomWhiteboardEpisode(outline, call, {
        ...opts,
        questions: { ...questions, requireAnswer: true },
      });
      expect(call).toHaveBeenCalledOnce();
      expect(episode.initialPause?.type).toBe('pause');
      expect(episode.checks?.size).toBe(0);
      expect(episode.questionWarning).toMatchObject({
        code: 'WHITEBOARD_UNGRADED_CHECK',
        boardTargets: [{ stepId: 'ask' }],
      });
      expect(episode.questionWarning?.message).not.toMatch(/19|١٩/);
    },
  );
  it('keeps an operand in a continuing equation distinct from a stated numeric answer', async () => {
    const { checkedQuestions } =
      await import('@/lib/server/teaching-package/whiteboard-episode/questions');
    const program = JSON.parse(response([check])).program;
    const numeric = { ...check, afterStepId: 'answer' };
    const rows = [{ afterStepId: 'ask', think: true }, numeric];
    for (const given of ['x = 19+3', 'y = ١٩ / ٢', 'z = 19.5']) {
      program.steps[0].ops[0].text = given;
      expect(checkedQuestions(program, rows, questions).checks.get('answer')?.type).toBe(
        'activity',
      );
    }
    program.steps[0].ops[0].text = 'x = 19+3، الجواب 19.';
    expect(checkedQuestions(program, rows, questions).initialPause?.type).toBe('pause');
    for (const latex of ['m\\angle A=43^\\circ+43^\\circ=86^\\circ', 'm\\angle A=86^{\\circ}']) {
      program.steps[0].ops = [{ op: 'equation', latex }];
      const angle = (value: string) =>
        checkedQuestions(
          program,
          [
            rows[0],
            { ...numeric, answer: value, prompt: value === '86' ? 'احسب 83 + 3' : 'احسب 40 + 3' },
          ],
          questions,
        );
      expect(angle('86').initialPause?.type).toBe('pause');
      expect(angle('43').checks.get('answer')?.type).toBe('activity');
    }
  });
  it('isolates a spoken guide leak from a graded sibling and ignores longer givens', async () => {
    const { checkedQuestions } =
      await import('@/lib/server/teaching-package/whiteboard-episode/questions');
    const item = {
      number: 8,
      letter: null,
      display: '8',
      contentUnitId: 'parts',
      questionText: 'أوجد عدد القطع وفسّر إجابتك.',
      answer: { type: 'number' as const, value: 110 },
    };
    const scope = { ...questions, requireAnswer: true, items: [item] };
    const rows = [
      check,
      { afterStepId: 'full', think: true },
      { afterStepId: 'number', seconds: 45, item: 0 },
    ];
    const program = JSON.parse(response(rows)).program;
    const full = {
      id: 'full',
      say: 'احسب عدد القطع.',
      sentences: [{ id: 'q', text: 'احسب عدد القطع.' }],
      ops: [
        { op: 'write', text: 'الطول = ١١٠٠، طول القطعة = ١٠' },
        { op: 'write', text: 'x = 3 + 110' },
      ],
    };
    program.steps.splice(1, 0, full, {
      id: 'number',
      say: 'أدخل العدد فقط.',
      sentences: [{ id: 'n', text: 'أدخل العدد فقط.' }],
      ops: [],
    });
    const accepted = checkedQuestions(program, rows, scope);
    expect(accepted.questionWarning).toBeUndefined();
    expect(accepted.checks.get('number')?.type).toBe('activity');
    full.sentences[0]!.text = full.say = 'الجواب ١١٠٫٠.';
    for (const ordered of [rows, [...rows].reverse()]) {
      const leaked = checkedQuestions(program, ordered, scope);
      expect(leaked.questionWarning?.boardTargets).toMatchObject([{ stepId: 'full' }]);
      expect(leaked.initialPause).toMatchObject({ type: 'pause', purpose: 'thinking' });
      expect([...leaked.checks.keys()]).toEqual(['ask']);
      expect(leaked.checks.get('ask')).toMatchObject({ type: 'activity', key: { value: '19' } });
    }
    const independent = checkedQuestions(program, [check, rows[2]!], scope);
    expect(independent.checks.get('number')?.type).toBe('activity');
  });
  it('retains the exact timed guide prompt after a separate attempt at the justification', async () => {
    const { episodeActions } =
      await import('@/lib/server/teaching-package/whiteboard-episode/questions');
    const task = 'ما قياس الزاوية المكملة لزاوية قياسها ٧٠ درجة؟ فسّر إجابتك.';
    const item = {
      number: 8,
      letter: null,
      display: '8',
      contentUnitId: 'supplementary',
      questionText: task,
      answer: { type: 'number' as const, value: 110, unit: '°' },
    };
    const data = JSON.parse(
      response(
        [
          { afterStepId: 'ask', think: true },
          { afterStepId: 'number', seconds: 60, item: 0 },
        ],
        task,
      ),
    );
    data.program.steps[0].ops[0].text = 'الزاوية المكملة';
    data.program.steps.splice(1, 0, {
      id: 'number',
      title: 'القياس',
      sentences: [{ id: 'partial', text: 'أدخل القياس فقط واحتفظ بتبريرك للمقارنة.' }],
      ops: [],
    });
    data.program.steps[2].sentences[0].text =
      'القياس مئة وعشر درجات لأن مجموع الزاويتين مئة وثمانون درجة.';
    const call = vi.fn().mockResolvedValue(JSON.stringify(data));
    const episode = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      questions: { ...questions, requireAnswer: true, items: [item] },
    });
    expect(call).toHaveBeenCalledOnce();
    expect(call.mock.calls[0][2]).toContain('one number without justification');
    expect(episode.questionWarning).toBeUndefined();
    expect(episodeActions('scene', episode)).toMatchObject([
      { type: 'speech', text: task },
      { type: 'pause', purpose: 'thinking' },
      { type: 'speech', text: data.program.steps[1].sentences[0].text },
      {
        type: 'activity',
        prompt: '8: ' + task,
        key: { value: '110', unit: '°' },
        timer: { durationMs: 60000 },
        authority: { source: 'guide_item' },
      },
      { type: 'speech', text: data.program.steps[2].sentences[0].text },
    ]);
  });
  it('constructs the numeric prompt and unit from a verified guide reference only', async () => {
    const { checkedQuestions, questionInstructions } =
      await import('@/lib/server/teaching-package/whiteboard-episode/questions');
    const task =
      'في الشكل أعلاه، إذا كانت ∠WNX ≅ ∠WRX، وكان WX منصفًا لـ ∠NXR، وكان m∠NXW = 49°، m∠WNX = 88°، فأوجد m∠NWR. وفسّر إجابتك.';
    const item = {
      number: 3,
      letter: null,
      display: '3',
      contentUnitId: '6690',
      questionText: task,
      answer: { type: 'number' as const, value: 86, unit: '°' },
    };
    const scope = { ...questions, requireAnswer: true, items: [item] };
    const ref = { afterStepId: 'ask', seconds: 60, item: 0 };
    const data = JSON.parse(response([ref], 'أوجدوا قياس الزاوية وفسّروا إجابتكم.'));
    const hold = checkedQuestions(data.program, [ref], scope).checks.get('ask');
    expect(hold).toMatchObject({
      prompt: '3: ' + task,
      key: { value: '86', unit: '°' },
      authority: { source: 'guide_item' },
    });
    expect(questionInstructions(scope)).not.toContain('86');
    expect(questionInstructions(scope)).toContain('requested justification');
    expect(questionInstructions(scope)).toContain('which single number is graded');
    for (const invalid of [
      checkedQuestions(data.program, [ref], { ...scope, items: [] }),
      checkedQuestions(data.program, [{ ...ref, seconds: 0 }], scope),
      checkedQuestions(data.program, [ref], { ...scope, items: [{ ...item, ownQuestion: false }] }),
    ]) {
      expect(invalid.checks.get('ask')?.type).toBe('pause');
      expect(invalid.questionWarning?.code).toBe('WHITEBOARD_UNGRADED_CHECK');
    }
  });
  it('keeps an unverifiable required check for the teacher without a retry or grade', async () => {
    const call = vi.fn().mockResolvedValue(response([{ ...check, answer: '20' }]));
    const onAttemptIssues = vi.fn();
    const result = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      questions: { ...questions, requireAnswer: true },
      onAttemptIssues,
    });
    expect(result.questionWarning).toMatchObject({ code: 'WHITEBOARD_UNGRADED_CHECK' });
    expect(result.checks?.get('ask')).toEqual({
      id: expect.any(String),
      type: 'pause',
      purpose: 'thinking',
      resume: 'learner',
    });
    expect(call).toHaveBeenCalledOnce();
    expect(onAttemptIssues).not.toHaveBeenCalled();
    expect(result.content).not.toHaveProperty('checks');
  });
  it('preserves verified siblings, flags duplicate boundaries and pauses before leaks', async () => {
    const { checkedQuestions } =
      await import('@/lib/server/teaching-package/whiteboard-episode/questions');
    const program = JSON.parse(response([])).program;
    const wrong = { ...check, afterStepId: 'answer', answer: '20' };
    const result = checkedQuestions(program, [check, wrong], questions);
    expect(result.checks.get('ask')?.type).toBe('activity');
    expect(result.checks.get('answer')?.type).toBe('pause');
    const duplicate = checkedQuestions(program, [check, wrong, wrong], questions);
    expect(duplicate.checks.get('ask')?.type).toBe('activity');
    expect(duplicate.checks.get('answer')?.type).toBe('pause');
    expect(duplicate.questionWarning?.message).toContain('أكثر من سؤال');
    program.steps[1].say = 'الجواب 20';
    const leaked = checkedQuestions(program, [wrong], questions);
    expect(leaked.checks.get('ask')?.type).toBe('pause');
    expect(leaked.checks.has('answer')).toBe(false);
    expect(leaked.questionWarning?.message).toContain('الخطوة 2');
  });
  it('supports a choice bound to the exact approved guide item', async () => {
    const { checkedQuestions } =
      await import('@/lib/server/teaching-package/whiteboard-episode/questions');
    const program = JSON.parse(response([])).program;
    const item = {
      contentUnitId: 'u-1',
      number: 1,
      letter: 'A',
      display: '1A',
      answer: { type: 'number' as const, value: 12, unit: 'سم' },
      questionText: 'أوجد طول ضلع المربع الذي محيطه 48 سم',
    };
    const rows = [
      {
        afterStepId: 'ask',
        prompt: 'حل السؤال 1A: ما طول الضلع؟',
        item: 0,
        seconds: 60,
        labels: ['12 سم', '24 سم'],
        answer: 0,
      },
    ];
    expect(
      checkedQuestions(program, rows, { ...questions, items: [item] }).checks.get('ask'),
    ).toMatchObject({
      inputType: 'choice',
      authority: { source: 'guide_item' },
      key: { values: ['A'] },
    });
    const disputed = checkedQuestions(program, [{ ...rows[0], answer: 1 }], {
      ...questions,
      items: [item],
    });
    expect(disputed.checks.get('ask')?.type).toBe('pause');
    expect(disputed.questionWarning?.code).toBe('WHITEBOARD_UNGRADED_CHECK');
  });
  it('replaces a verbal-only stop with a learner-controlled proof boundary', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(response([], 'وقفوا المقطع الحين وجرّبوا.'))
      .mockResolvedValue(response([{ afterStepId: 'ask', think: true }]));
    const episode = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      questions: { ...questions, required: false },
    });
    expect(episode.checks?.get('ask')).toMatchObject({ type: 'pause', resume: 'learner' });
    expect(episode.questionWarning?.message).toContain('إيقاف التشغيل');
    expect(call).toHaveBeenCalledOnce();
  });
});

it('asks for distinct live targets for opposite lines on one raster, preserving overview cues', async () => {
  const text = 'الخط الأفقي ثم الخط الرأسي';
  const data = JSON.parse(reply(text));
  const step = data.program.steps[0];
  const image = { op: 'image', id: 'graph', x: 100, y: 100, w: 500, h: 500, src: 'figure' };
  const cue = (target: string, text: string) => ({
    op: 'spotlight',
    target,
    cue: { sentenceId: 'voice', text },
  });
  step.ops = [image, cue('graph', 'الخط الأفقي'), cue('graph', 'الخط الرأسي')];
  const wrong = JSON.stringify(data);
  step.ops = [
    image,
    { op: 'line', id: 'h', x1: 100, y1: 350, x2: 600, y2: 350 },
    cue('h', 'الخط الأفقي'),
    { op: 'line', id: 'v', x1: 270, y1: 100, x2: 270, y2: 600 },
    cue('v', 'الخط الرأسي'),
  ];
  const call = vi.fn().mockResolvedValueOnce(wrong).mockResolvedValue(JSON.stringify(data));
  const accepted = await generateClassroomWhiteboardEpisode(outline, call, {
    ...opts,
    approvedSourceAssets: [{ ref: 'figure' }],
  });
  expect(call).toHaveBeenCalledTimes(2);
  expect(
    accepted.content.program.steps[0]!.ops.filter((op) => op.op === 'spotlight'),
  ).toMatchObject([{ target: 'h' }, { target: 'v' }]);
});

describe('step-wide correction of backwards pen cues', () => {
  const cue = (text: string) => ({ sentenceId: 'voice', text });
  function backwards() {
    const data = JSON.parse(reply('نرسم الرأس ثم الضلع ثم الزاوية.'));
    const step = data.program.steps[0];
    step.ops = ['الرأس', 'الضلع', 'الزاوية'].map((text, i) => ({
      ...step.ops[0],
      id: 'part' + i,
      y: 40 + i * 60,
      text,
      cue: cue(['الزاوية', 'الضلع', 'الرأس'][i]!),
    }));
    step.ops.push({ op: 'laser', target: 'part2', cue: 'same' });
    return JSON.stringify(data);
  }
  it('keeps the third reply with provisional timing after a repair and a second order failure', async () => {
    const rewrite = backwards().replaceAll('نرسم', 'هنرسم');
    const call = vi
      .fn()
      .mockResolvedValueOnce(backwards())
      .mockResolvedValueOnce('{"edits":[]}')
      .mockResolvedValueOnce(rewrite);
    const onAttemptIssues = vi.fn();
    const scene = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      onAttemptIssues,
    });
    expect(call).toHaveBeenCalledTimes(3);
    expect(call.mock.calls[1]![1]).toContain('Kafuo Whiteboard Timing Correction');
    expect(call.mock.calls[2]![1]).not.toContain('Kafuo Whiteboard Timing Correction');
    expect(scene.content.program.steps[0]!.say).toBe('هنرسم الرأس ثم الضلع ثم الزاوية.');
    expect(scene.timingReview).toEqual([{ step: 1, operations: [2, 3, 4] }]);
    expect(onAttemptIssues.mock.calls.at(-1)?.[1]).toMatchObject({
      attempt: 3,
      code: 'WHITEBOARD_NARRATION_ORDER',
      next: 'review',
    });
  });

  it.each(['field', 'timeout', 'refused', 'empty', 'timing', 'success'] as const)(
    'preserves the best validated explanation on fourth rewrite %s',
    async (kind) => {
      const { TeachingModelUnavailableError } = await import('@/lib/server/teaching-model/execute');
      const { WriterLimit } = await import('@/lib/server/teaching-model/whiteboard-dispatch');
      const call = vi
        .fn()
        .mockResolvedValueOnce('{}')
        .mockResolvedValueOnce(backwards())
        .mockResolvedValueOnce('{"edits":[]}');
      if (kind === 'timeout' || kind === 'refused')
        call.mockRejectedValueOnce(
          new TeachingModelUnavailableError('private', {
            attemptIds: ['rewrite'],
            retryable: kind === 'timeout',
            outcomes: [
              { role: 'primary', outcome: kind === 'timeout' ? 'timeout' : 'safety_refused' },
            ],
          }),
        );
      else if (kind === 'empty') call.mockRejectedValueOnce(new WriterLimit('WB_WRITER_EMPTY'));
      else if (kind === 'success') call.mockResolvedValueOnce(reply('الشرح الجديد.'));
      else if (kind === 'timing')
        call.mockResolvedValueOnce(backwards().replaceAll('نرسم', 'هنرسم'));
      else {
        const broken = JSON.parse(reply('نص مرفوض.'));
        broken.program.steps[0].ops[0].x = 'bad';
        call.mockResolvedValueOnce(JSON.stringify(broken));
      }
      const onAttemptIssues = vi.fn();
      const record = vi.fn();
      const scene = await generateClassroomWhiteboardEpisode(outline, call, {
        ...opts,
        onAttemptIssues,
        recoveryScene: {
          reuse: async () => null,
          record,
          commit: vi.fn(),
          replayQuizCall: vi.fn(),
        },
      });
      expect(call).toHaveBeenCalledTimes(4);
      expect(call.mock.calls[2][1]).toContain('Kafuo Whiteboard Timing Correction');
      expect(call.mock.calls[3][1]).not.toContain('Kafuo Whiteboard Timing Correction');
      const say =
        kind === 'success'
          ? 'الشرح الجديد.'
          : kind === 'timing'
            ? 'هنرسم الرأس ثم الضلع ثم الزاوية.'
            : 'نرسم الرأس ثم الضلع ثم الزاوية.';
      expect(scene.content.program.steps[0]!.say).toBe(say);
      expect(scene.timingReview).toEqual(
        kind === 'success' ? undefined : [{ step: 1, operations: [2, 3, 4] }],
      );
      expect(record).toHaveBeenCalledOnce();
      expect(record.mock.calls[0][1]).toContain(say);
      expect(record.mock.calls[0][2]).toEqual(scene.timingReview);
      const cause = {
        timeout: 'WB_WRITER_TIMEOUT',
        refused: 'WB_WRITER_REFUSAL',
        empty: 'WB_WRITER_EMPTY',
        field: 'WHITEBOARD_WRITER_INVALID_PROGRAM',
        timing: 'WHITEBOARD_NARRATION_ORDER',
        success: undefined,
      }[kind];
      if (cause)
        expect(onAttemptIssues.mock.calls.slice(3).flatMap(([codes]) => codes)).toContain(cause);
    },
  );

  it('rejects a retained explanation that fails a non-timing check after the fourth rewrite', async () => {
    const data = JSON.parse(backwards());
    data.program.steps[0].ops[2].text = 'التكلفة بالجنيه المصري';
    const call = vi
      .fn()
      .mockResolvedValueOnce('{}')
      .mockResolvedValueOnce(JSON.stringify(data))
      .mockResolvedValueOnce('{"edits":[]}')
      .mockResolvedValueOnce('{}');
    await expect(
      generateClassroomWhiteboardEpisode(
        { ...outline, keyPoints: ['التكلفة بالريال'] },
        call,
        opts,
      ),
    ).rejects.toMatchObject({
      code: 'SCENE_RUNTIME_UNAVAILABLE',
      message: 'The whiteboard currency contradicts the cited lesson text',
    });
    expect(call).toHaveBeenCalledTimes(4);
  });

  it.each(['WB_WRITER_TIME', 'WB_WRITER_UNAVAILABLE', 'WB_WRITER_COST'] as const)(
    'does not recover over a fourth rewrite stop %s',
    async (code) => {
      const { WriterLimit } = await import('@/lib/server/teaching-model/whiteboard-dispatch');
      const stop = new WriterLimit(code);
      const call = vi
        .fn()
        .mockResolvedValueOnce('{}')
        .mockResolvedValueOnce(backwards())
        .mockResolvedValueOnce('{"edits":[]}')
        .mockRejectedValueOnce(stop);
      await expect(generateClassroomWhiteboardEpisode(outline, call, opts)).rejects.toBe(stop);
      expect(call).toHaveBeenCalledTimes(4);
    },
  );

  it('treats empty standard timing edits as a rewrite request and keeps a clean rewrite', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(backwards())
      .mockResolvedValueOnce('{"edits":[]}')
      .mockResolvedValueOnce(reply('شرح صحيح.'));
    const onAttemptIssues = vi.fn();
    const result = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      onAttemptIssues,
    });
    expect(call.mock.calls[1]![1]).toContain('Kafuo Whiteboard Timing Correction');
    expect(call.mock.calls[1]![2]).toContain('Standard repair');
    expect(call.mock.calls[1]![2]).not.toContain('Final repair');
    expect(onAttemptIssues.mock.calls[1][1]).toMatchObject({
      code: 'WHITEBOARD_TIMING_REWRITE_REQUESTED',
      next: 'rewrite',
    });
    expect(result.timingReview).toBeUndefined();
    expect(call).toHaveBeenCalledTimes(3);
  });

  it.each([
    '{"edits":[]}',
    '{"edits":[{"operation":1,"words":[55,56]}]}',
    '{"edits":[{"operation":2,"words":[4,4]}]}',
  ])(
    'rewrites on the fourth request when the third timing patch cannot resolve the sequence %s',
    async (response) => {
      const call = vi
        .fn()
        .mockResolvedValueOnce('{}')
        .mockResolvedValueOnce(backwards())
        .mockResolvedValueOnce(response)
        .mockResolvedValueOnce(reply('شرح صحيح.'));
      const result = await generateClassroomWhiteboardEpisode(outline, call, opts);
      expect(call).toHaveBeenCalledTimes(4);
      expect(call.mock.calls[2][2]).toContain('Standard repair');
      expect(call.mock.calls[3][1]).not.toContain('Kafuo Whiteboard Timing Correction');
      expect(result.timingReview).toBeUndefined();
      expect(result.content.program.steps[0]!.say).toBe('شرح صحيح.');
    },
  );

  it.each([
    '{"edits":[]}',
    '{"edits":[{"operation":1,"words":[55,56]}]}',
    '{"edits":[{"operation":2,"words":[4,4]}]}',
  ])(
    'uses provisional timing when the last scheduled patch cannot resolve the sequence %s',
    async (response) => {
      const call = vi
        .fn()
        .mockResolvedValueOnce('{}')
        .mockResolvedValueOnce('{"type":"whiteboard-episode","formatVersion":0}')
        .mockResolvedValueOnce(backwards())
        .mockResolvedValueOnce(response);
      const onAttemptIssues = vi.fn();
      const result = await generateClassroomWhiteboardEpisode(outline, call, {
        ...opts,
        onAttemptIssues,
      });
      expect(call).toHaveBeenCalledTimes(4);
      expect(call.mock.calls[3][2]).toContain('Final repair');
      expect(call.mock.calls[3][2]).not.toContain('Standard repair');
      expect(result.timingReview).toEqual([{ step: 1, operations: [2, 3, 4] }]);
      const step = result.content.program.steps[0]!;
      expect(step.say).toBe('نرسم الرأس ثم الضلع ثم الزاوية.');
      expect(step.ops.map((o) => o.op)).toEqual(['write', 'write', 'write', 'laser']);
      expect(step.ops[3]!.cue).toEqual(step.ops[2]!.cue);
      expect(onAttemptIssues.mock.calls.at(-1)![1]).toMatchObject({
        next: 'review',
        mode: 'patch',
      });
      if (response === '{"edits":[]}')
        expect(onAttemptIssues.mock.calls.at(-1)![0]).toEqual([
          'WHITEBOARD_TIMING_REPAIR_UNRESOLVED',
        ]);
    },
  );

  it('repairs multiple steps after the last narrow timing call without losing a learner boundary', async () => {
    const data = JSON.parse(backwards());
    const step = data.program.steps[0];
    step.id = 'ask';
    step.ops[0].cue.text = 'غائب';
    data.program.steps.push({
      id: 'answer',
      title: 'الحل',
      sentences: [{ id: 'after', text: 'نشوف الحل ثم الحل.' }],
      ops: [
        { op: 'laser', target: 'part0', cue: { sentenceId: 'after', text: 'ثم' } },
        {
          op: 'write',
          id: 'solution',
          text: 'الحل',
          x: 80,
          y: 400,
          cue: { sentenceId: 'after', text: 'الحل', occurrence: 1 },
        },
      ],
    });
    data.checks = [{ afterStepId: 'ask', think: true }];
    const call = vi
      .fn()
      .mockResolvedValueOnce('{}')
      .mockResolvedValueOnce('{"type":"whiteboard-episode","formatVersion":0}')
      .mockResolvedValueOnce(JSON.stringify(data))
      .mockResolvedValueOnce('{"edits":[]}');
    const result = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      questions: { required: true, items: [] },
    });
    expect(result.timingReview?.map((r) => r.step)).toEqual([1, 2]);
    expect(result.checks?.get('ask')).toMatchObject({ type: 'pause' });
    expect(result.content.program.steps[1]!.ops[1]!.cue).toMatchObject({
      sentenceId: 'after',
      text: 'الحل',
      occurrence: 2,
    });
    expect(call).toHaveBeenCalledTimes(4);
  });

  it.each(['missing sentence', 'missing pointer cue', 'orphan same'])(
    'uses provisional timing for a final %s while preserving other anchors',
    async (kind) => {
      const data = JSON.parse(backwards());
      const step = data.program.steps[0];
      step.ops.slice(0, 3).forEach((op: { text: string; cue: unknown }) => {
        op.cue = cue(op.text);
      });
      if (kind === 'missing sentence') step.ops[0].cue.sentenceId = 'unknown';
      if (kind === 'missing pointer cue') delete step.ops[3].cue;
      if (kind === 'orphan same') step.ops[0].cue = 'same';
      const call = vi
        .fn()
        .mockResolvedValueOnce('{}')
        .mockResolvedValueOnce('{"type":"whiteboard-episode","formatVersion":0}')
        .mockResolvedValueOnce(JSON.stringify(data));
      const result = await generateClassroomWhiteboardEpisode(outline, call, opts);
      expect(result.timingReview).toEqual([
        { step: 1, operations: [kind === 'missing pointer cue' ? 4 : 1] },
      ]);
      expect(result.content.program.steps[0]!.ops.map((op) => op.cue?.text)).toEqual([
        'الرأس',
        'الضلع',
        'الزاوية',
        'الزاوية',
      ]);
      expect(call).toHaveBeenCalledTimes(3);
    },
  );
  it('keeps unrelated invalid operations blocking even on the last timing fallback', async () => {
    const data = JSON.parse(backwards());
    data.program.steps[0].ops[0].cue.text = 'غائب';
    data.program.steps[0].ops[2].x = 'bad';
    const call = vi
      .fn()
      .mockResolvedValueOnce('{}')
      .mockResolvedValueOnce('{"type":"whiteboard-episode","formatVersion":0}')
      .mockResolvedValueOnce(JSON.stringify(data))
      .mockResolvedValueOnce('{"edits":[]}');
    await expect(generateClassroomWhiteboardEpisode(outline, call, opts)).rejects.toMatchObject({
      code: 'WHITEBOARD_WRITER_INVALID_PROGRAM',
      path: '/program/steps/0/ops/2',
    });
    expect(call).toHaveBeenCalledTimes(4);
  });

  it('fixes multiple inversions in one patch and preserves speech, positions and shared references', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(backwards())
      .mockResolvedValueOnce(
        JSON.stringify({
          edits: [
            { operation: 1, cue: cue('الرأس') },
            { operation: 3, cue: cue('الزاوية') },
          ],
        }),
      );
    const output = await generateClassroomWhiteboardEpisode(outline, call, opts);
    expect(call).toHaveBeenCalledTimes(2);
    expect(call.mock.calls[1]?.[2]).toContain('all cue inversions');
    const step = output.content.program.steps[0]!;
    expect(step.say).toBe('نرسم الرأس ثم الضلع ثم الزاوية.');
    expect(step.ops).toMatchObject([
      { id: 'part0', y: 40, cue: cue('الرأس') },
      { id: 'part1', y: 100, cue: cue('الضلع') },
      { id: 'part2', y: 160, cue: cue('الزاوية') },
      { target: 'part2', cue: cue('الزاوية') },
    ]);
  });
  it.each(
    [
      [{ operation: 1, cue: cue('الرأس'), x: 0 }],
      [
        { operation: 1, cue: cue('الرأس') },
        { operation: 1, cue: cue('الرأس') },
      ],
      [{ operation: 4, cue: cue('الرأس') }],
      [{ operation: 2, cue: cue('الزاوية') }],
      [{ operation: 3, cue: cue('غائبة') }],
    ].map((edits) => ({ edits })),
  )('revalidates and rewrites instead of accepting unsafe edits %#', async (patch) => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(backwards())
      .mockResolvedValueOnce(JSON.stringify(patch))
      .mockResolvedValueOnce(reply('شرح صحيح.'));
    const result = await generateClassroomWhiteboardEpisode(outline, call, opts);
    expect(call).toHaveBeenCalledTimes(3);
    expect(result.content.program.steps[0]?.say).toBe('شرح صحيح.');
  });
});

describe('writer word binding before strict validation', () => {
  function draft(text: string, cues: unknown[]) {
    const data = JSON.parse(reply(text));
    const step = data.program.steps[0];
    step.ops = cues.map((cue, i) => ({ ...step.ops[0], id: 'ink' + i, y: 40 + 50 * i, cue }));
    return JSON.stringify(data);
  }
  it('uses both neighbours to bind a unique middle mention and its followers locally', async () => {
    const text = 'ضلع ثم رأس ثم ضلع ثم زاوية ثم ضلع';
    const raw = draft(text, [
      { text: 'رأس' },
      { text: 'ضلع', occurrence: 4 },
      'same',
      { text: 'زاوية' },
    ]);
    const call = vi.fn().mockResolvedValue(raw);
    const step = (await generateClassroomWhiteboardEpisode(outline, call, opts)).content.program
      .steps[0]!;
    expect(call).toHaveBeenCalledOnce();
    expect(step.say).toBe(text);
    expect(step.ops.map((o) => o.cue?.occurrence)).toEqual([undefined, 2, 2, undefined]);
    expect(step.ops.map((o) => 'id' in o && o.id)).toEqual(['ink0', 'ink1', 'ink2', 'ink3']);
  });
  it('repairs an impossible ordinal for a single exact match without another call', async () => {
    const call = vi
      .fn()
      .mockResolvedValue(draft('نحدد الزاوية.', [{ text: 'الزاوية', occurrence: 9 }]));
    const output = await generateClassroomWhiteboardEpisode(outline, call, opts);
    expect(call).toHaveBeenCalledOnce();
    expect(output.content.program.steps[0]?.ops[0]?.cue).toMatchObject({
      text: 'الزاوية',
      occurrence: 1,
    });
  });
  it('requires a choice for ambiguous mentions and derives the occurrence from the chosen word', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(draft('ضلع ثم ضلع', [{ text: 'ضلع', occurrence: 3 }]))
      .mockResolvedValueOnce(JSON.stringify({ edits: [{ operation: 1, words: [3, 3] }] }));
    const result = await generateClassroomWhiteboardEpisode(outline, call, opts);
    expect(call).toHaveBeenCalledTimes(2);
    expect(result.content.program.steps[0]?.ops[0]?.cue).toEqual({
      sentenceId: 'voice',
      text: 'ضلع',
      occurrence: 2,
    });
  });
  it('resolves a backwards pair with exact inclusive word ranges, keeping operation order', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(
        draft('نرسم الضلع ثم الزاوية', [{ text: 'الزاوية' }, { text: 'الضلع' }]),
      )
      .mockResolvedValueOnce(
        JSON.stringify({
          edits: [
            { operation: 1, words: [1, 2] },
            { operation: 2, words: [4, 4] },
          ],
        }),
      );
    const result = await generateClassroomWhiteboardEpisode(outline, call, opts);
    expect(result.content.program.steps[0]?.ops).toMatchObject([
      { id: 'ink0', cue: { text: 'نرسم الضلع' } },
      { id: 'ink1', cue: { text: 'الزاوية' } },
    ]);
  });
  it.each([
    [0, 1],
    [2, 1],
    [1, 9],
    [1, 1.5],
  ])('rejects unsafe word selections %i to %i', async (a, b) => {
    const call = vi
      .fn()
      .mockResolvedValueOnce(draft('نحدد الزاوية', [{ text: 'الضلع' }]))
      .mockResolvedValueOnce(JSON.stringify({ edits: [{ operation: 1, words: [a, b] }] }))
      .mockResolvedValueOnce(reply('نحدد الزاوية'));
    await generateClassroomWhiteboardEpisode(outline, call, opts);
    expect(call).toHaveBeenCalledTimes(3);
  });
});

describe('late order failures and pointer scheduling', () => {
  const laser = { op: 'laser', target: 'left', cue: { text: 'اليسار' } };
  const focus = { op: 'spotlight', target: 'right', cue: { text: 'اليمين' } };
  function board(extra: unknown[]) {
    const data = JSON.parse(reply('اليمين ثم اليسار'));
    const step = data.program.steps[0];
    step.ops = [
      { ...step.ops[0], text: 'اليمين', id: 'right' },
      { ...step.ops[0], text: 'اليسار', id: 'left', y: 100 },
      ...extra,
    ];
    return JSON.stringify(data);
  }
  it('schedules adjacent pointers at their own spoken targets without changing ink', async () => {
    const call = vi.fn().mockResolvedValue(board([laser, focus]));
    const result = await generateClassroomWhiteboardEpisode(outline, call, opts);
    expect(call).toHaveBeenCalledOnce();
    expect(result.content.program.steps[0]?.ops).toMatchObject([
      { id: 'right' },
      { id: 'left' },
      focus,
      laser,
    ]);
  });
  it('never moves pointers across a reveal or separates same followers', () => {
    for (const block of [
      [laser, focus, { op: 'laser', target: 'left', cue: 'same' }],
      [laser, { op: 'write', id: 'result' }, focus],
    ]) {
      const raw = board(block);
      expect(JSON.parse(bindEpisodeAnchors(raw))).toEqual(JSON.parse(raw));
    }
  });
  it.each([1, 2])('can select words after %i unrelated failures', async (count) => {
    const data = JSON.parse(board([]));
    const ops = data.program.steps[0].ops;
    ops[0].cue = laser.cue;
    ops[1].cue = focus.cue;
    const call = vi.fn();
    for (let i = 0; i < count; i++)
      call.mockResolvedValueOnce(i ? '{"type":"whiteboard-episode","formatVersion":0}' : '{}');
    call.mockResolvedValueOnce(JSON.stringify(data)).mockResolvedValueOnce(
      JSON.stringify({
        edits: [
          { operation: 1, words: [1, 1] },
          { operation: 2, words: [3, 3] },
        ],
      }),
    );
    const result = await generateClassroomWhiteboardEpisode(outline, call, opts);
    expect(call).toHaveBeenCalledTimes(count + 2);
    expect(call.mock.calls.at(-1)?.[2]).toContain('numberedWords');
    expect(result.content.program.steps[0]?.ops).toMatchObject([
      { id: 'right', cue: focus.cue },
      { id: 'left', cue: laser.cue },
    ]);
  });
});

describe('speech and ink authored together', () => {
  function spoken() {
    const data = JSON.parse(reply('unused'));
    const step = data.program.steps[0];
    const [op] = step.ops;
    delete step.ops;
    delete step.say;
    step.sentences = [
      {
        id: 'voice',
        parts: [
          { text: 'نشوف' },
          { text: 'المُثلّث،', ops: [{ ...op, id: 'first', text: 'المثلث' }] },
          { text: 'ثم نشوف' },
          { text: 'المُثلّث مرّة ثانية.', ops: [{ op: 'laser', target: 'first' }] },
        ],
      },
    ];
    return data;
  }
  it('logs extra fields once without exposing values or changing ink, speech or replay data', async () => {
    const draft = spoken();
    const expected = bindEpisodeAnchors(JSON.stringify(draft));
    const step = draft.program.steps[0];
    const sentence = step.sentences[0];
    const part = sentence.parts[1];
    draft.trace = 'private-value';
    draft.program['private key\nmessage'] = 'private-value';
    step.details = 'private-value';
    sentence.description = 'private-value';
    sentence.ops = [];
    sentence.parts[0].voice = 'private-value';
    part.voice = 'private-value';
    Object.assign(part.ops[0], { size: null, color: null, styleHint: 'private-value' });
    sentence.parts[3].ops[0].duration = 500;
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const onAttemptIssues = vi.fn();
    const record = vi.fn();
    const call = vi.fn().mockResolvedValue(JSON.stringify(draft));
    const result = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      logger,
      onAttemptIssues,
      recoveryScene: {
        reuse: vi.fn().mockResolvedValue(null),
        record,
        commit: vi.fn(),
        replayQuizCall: vi.fn(),
      },
    });
    expect(call).toHaveBeenCalledOnce();
    expect(onAttemptIssues).not.toHaveBeenCalled();
    expect(record.mock.calls[0]![1]).toBe(expected);
    expect(result.content.program.steps[0]!.ops.map((op) => op.cue?.occurrence)).toEqual([1, 2]);
    expect(logger.warn).toHaveBeenCalledOnce();
    const warning = logger.warn.mock.calls[0]![0];
    expect(warning).not.toMatch(/private|styleHint|trace|duration/);
    const fingerprint = (key: string) =>
      createHash('sha256').update(key).digest('hex').slice(0, 16);
    expect(JSON.parse(warning)).toMatchObject({
      event: 'whiteboard.writer.ignored_fields',
      scene: 1,
      attempt: 1,
      count: 9,
      fields: expect.arrayContaining([
        { path: '/', field: fingerprint('trace') },
        { path: '/program', field: fingerprint('private key\nmessage') },
        {
          path: '/program/steps/0/sentences/0/parts/1/ops/0',
          field: fingerprint('styleHint'),
          op: 'write',
        },
        {
          path: '/program/steps/0/sentences/0/parts/3/ops/0',
          field: fingerprint('duration'),
          op: 'laser',
        },
      ]),
    });
    expect(JSON.parse(warning).fields).toHaveLength(8);
  });

  it('isolates a malformed second coordinate even when the first drawing has transport nulls', async () => {
    const draft = spoken();
    const parts = draft.program.steps[0].sentences[0].parts;
    const first = parts[1].ops[0];
    Object.assign(first, {
      groupId: null,
      size: null,
      color: null,
      underline: null,
      anchor: 'middle',
    });
    parts[3].ops = [{ ...first, id: 'second', x: '20', y: 140 }];
    parts[0].ops = parts[2].ops = [];
    const normalized = boardContract('episode').normalize(draft);
    const call = vi
      .fn()
      .mockResolvedValueOnce(JSON.stringify(normalized))
      .mockResolvedValueOnce('{"value":20}');
    const onAttemptIssues = vi.fn();
    const result = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      onAttemptIssues,
    });
    expect(call.mock.calls.map((args) => args[3])).toEqual(['episode', 'coordinate']);
    expect(onAttemptIssues.mock.calls[0]![1]).toMatchObject({
      path: '/program/steps/0/ops/1',
      field: 'x',
      next: 'patch',
    });
    expect(result.content.program.steps[0]).toMatchObject({
      say: 'نشوف المُثلّث، ثم نشوف المُثلّث مرّة ثانية.',
      ops: [
        { id: 'first', x: 20, y: 40, cue: { occurrence: 1 } },
        { id: 'second', x: 20, y: 140, cue: { occurrence: 2 } },
      ],
    });
  });

  it('keeps legacy operations and private sidecars intact while ignoring new metadata', async () => {
    const data = JSON.parse(reply('نرسم المثلث.', 'المثلث', 'original'));
    const step = data.program.steps[0];
    step.id = 's';
    step.ops[0].color = null;
    step.ops[0].styleHint = 'private-value';
    data.checks = [{ afterStepId: 's', think: true }];
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const call = vi.fn().mockResolvedValue(JSON.stringify(data));
    const result = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      logger,
      scientificIssueReporting: true,
      questions: { required: false, items: [], subject: 'MATH' },
    });
    expect(call).toHaveBeenCalledOnce();
    expect(result.scientificIssueReports).toMatchObject([{ suspectedContent: 'original' }]);
    expect(result.content.program.steps[0]!.ops[0]).not.toHaveProperty('color');
    expect(result.checks?.size).toBe(1);
    expect(result.questionWarning).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain('private-value');
    expect(JSON.parse(logger.warn.mock.calls[0]![0]).count).toBe(1);
  });

  it('removes a null crop but still rejects an unapproved image', async () => {
    const data = JSON.parse(reply('شرح.'));
    data.program.steps[0].ops.push({
      op: 'image',
      src: 'unapproved',
      x: 1,
      y: 2,
      w: 30,
      h: 10,
      crop: null,
    });
    const call = vi
      .fn()
      .mockResolvedValueOnce(JSON.stringify(data))
      .mockResolvedValueOnce(reply('شرح.'));
    const onAttemptIssues = vi.fn();
    await generateClassroomWhiteboardEpisode(outline, call, { ...opts, onAttemptIssues });
    expect(onAttemptIssues.mock.calls[0]![1]).toMatchObject({
      code: 'WHITEBOARD_WRITER_UNAPPROVED_IMAGE',
    });
  });

  it.each(['same', 'invalid'])('keeps the native cue %s on legacy operations', (cue) => {
    const data = JSON.parse(reply('شرح.'));
    data.program.steps[0].ops.push({ op: 'laser', target: 'first', cue, extra: true });
    expect(JSON.parse(bindEpisodeAnchors(JSON.stringify(data))).program.steps[0].ops[1]).toEqual({
      op: 'laser',
      target: 'first',
      cue,
    });
  });

  it('keeps private checks, reports, conflicting operations and patches strict', () => {
    const data = JSON.parse(reply('نرسم المثلث.', 'المثلث', 'original'));
    data.checks = [{ afterStepId: 's', think: true, extra: 'invalid' }];
    data.scientificIssueReports[0].extra = 'invalid';
    const op = data.program.steps[0].ops[0];
    Object.assign(op, { target: 'other', metadata: { answer: 'hidden' }, hint: 'extra' });
    const raw = JSON.stringify(data);
    const safe = JSON.parse(bindEpisodeAnchors(raw));
    expect(safe.checks).toEqual(data.checks);
    expect(safe.scientificIssueReports).toEqual(data.scientificIssueReports);
    expect(safe.program.steps[0].ops[0]).toMatchObject({
      target: 'other',
      metadata: { answer: 'hidden' },
    });
    expect(safe.program.steps[0].ops[0]).not.toHaveProperty('hint');
    expect(JSON.parse(bindEpisodeAnchors(raw, 'patch')).program.steps[0].ops[0].hint).toBe('extra');
  });

  it('still rejects a malformed group on the offending drawing after removing optional nulls', async () => {
    const draft = spoken();
    const parts = draft.program.steps[0].sentences[0].parts;
    const first = parts[1].ops[0];
    Object.assign(first, { groupId: null, size: null, color: null });
    parts[3].ops = [{ ...first, id: 'second', groupId: 'bad' }];
    const call = vi
      .fn()
      .mockResolvedValueOnce(JSON.stringify(draft))
      .mockResolvedValueOnce(JSON.stringify(spoken()));
    const onAttemptIssues = vi.fn();
    await generateClassroomWhiteboardEpisode(outline, call, { ...opts, onAttemptIssues });
    expect(onAttemptIssues.mock.calls[0]![1]).toMatchObject({
      path: '/program/steps/0/ops/1',
      reason: expect.stringContaining('groupId'),
    });
  });

  it('compiles Arabic words once and binds repeats without model ordinals or extra requests', async () => {
    const call = vi.fn().mockResolvedValue(JSON.stringify(spoken()));
    const result = await generateClassroomWhiteboardEpisode(outline, call, opts);
    expect(call).toHaveBeenCalledOnce();
    const [, system, user] = call.mock.calls[0]!;
    expect(system).toContain('sentence is');
    expect(system).toContain('### Board continuity');
    expect(system).toContain('Choose a visual strategy');
    expect(system).not.toContain('For a word-anchored operation');
    expect(system).not.toContain('short title of this step');
    expect(system).not.toContain('Demand slopes down');
    expect(user).not.toContain('Use a later occurrence for repeated words');
    const step = result.content.program.steps[0]!;
    expect(step.say).toBe('نشوف المُثلّث، ثم نشوف المُثلّث مرّة ثانية.');
    expect(step.sentences).toEqual([{ id: 'voice', text: step.say }]);
    expect(step.ops).toMatchObject([
      { id: 'first', cue: { sentenceId: 'voice', text: 'المُثلّث', occurrence: 1 } },
      { target: 'first', cue: { sentenceId: 'voice', text: 'المُثلّث', occurrence: 2 } },
    ]);
  });
  it('keeps shared actions and separate sentence owners across repeated Arabic particles', () => {
    const data = spoken();
    const step = data.program.steps[0];
    step.sentences[0].parts[1].text = 'والمُثلّث،';
    step.sentences[0].parts[3].ops.push({ op: 'spotlight', target: 'first' });
    step.sentences.push({
      id: 'again',
      parts: [{ text: 'المُثلّث', ops: [{ op: 'laser', target: 'first' }] }],
    });
    const compiled = JSON.parse(bindEpisodeAnchors(JSON.stringify(data))).program.steps[0];
    expect(compiled.ops.map((o: { cue: { occurrence: number } }) => o.cue.occurrence)).toEqual([
      1, 2, 2, 1,
    ]);
    expect(compiled.ops[3].cue.sentenceId).toBe('again');
  });
  it('requires the private teacher instruction on every native and legacy replay lookup', async () => {
    const reuse = vi.fn().mockResolvedValue(null);
    const call = vi.fn().mockResolvedValue(reply('نوضّح السبب.'));
    const revisionInstruction = 'Explain the reason, keeping the example.';
    await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      revisionInstruction,
      recoveryScene: { reuse, record: vi.fn(), commit: vi.fn(), replayQuizCall: vi.fn() },
    });
    expect(reuse.mock.calls.length).toBeGreaterThan(1);
    for (const [input] of reuse.mock.calls)
      expect(input.join('').split(revisionInstruction)).toHaveLength(2);
    expect(call).toHaveBeenCalledTimes(1);
  });
  it('still matches pre-parts checkpoints after both native input versions miss', async () => {
    const reuse = vi.fn(async ([system]: string[]) =>
      system?.includes('<upstream_protocol_v1>') ? reply('الشرح المحفوظ.') : null,
    );
    const call = vi.fn(),
      record = vi.fn();
    const result = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      recoveryScene: { reuse, record, commit: vi.fn(), replayQuizCall: vi.fn() },
    });
    expect(call).not.toHaveBeenCalled();
    expect(result.content.program.steps[0]?.say).toBe('الشرح المحفوظ.');
    expect(record.mock.calls[0]?.[0]).toEqual(reuse.mock.calls.at(-1)?.[0]);
  });
  it('does not replace an accepted native checkpoint or send its data to the writer', async () => {
    const record = vi.fn();
    const reuse = vi.fn(async ([system]: string[]) =>
      system?.includes('Example program:') ? reply('المشهد المحفوظ.') : null,
    );
    const call = vi.fn();
    const result = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      recoveryScene: { reuse, record, commit: vi.fn(), replayQuizCall: vi.fn() },
    });
    expect(result.content.program.steps[0]?.say).toBe('المشهد المحفوظ.');
    expect(call).not.toHaveBeenCalled();
    expect(record.mock.calls[0]?.[0]).toEqual(reuse.mock.calls.at(-1)?.[0]);
    expect(reuse.mock.calls[0]![0][0]).not.toContain('<upstream_protocol');
    expect(reuse.mock.calls.at(-2)![0][0]).toContain('| op | fields | notes |');
    expect(reuse.mock.calls.at(-1)![0][0]).not.toContain('| op | fields | notes |');
  });
  it('normalizes text-only fallback parts without inventing or removing ink anchors', () => {
    const draft = spoken();
    const parts = draft.program.steps[0].sentences[0].parts;
    parts[0] = 'نشوف';
    parts[2] = { speech: 'ثم نشوف' };
    parts.push({ text: ' ', ops: [] });
    expect(JSON.parse(bindEpisodeAnchors(JSON.stringify(draft)))).toEqual(
      JSON.parse(bindEpisodeAnchors(JSON.stringify(spoken()))),
    );
    parts[1].text = '';
    expect(() => bindEpisodeAnchors(JSON.stringify(draft))).toThrow();
  });
  it('keeps the same parts contract after malformed parts and captures the rejected response separately', async () => {
    const draft = spoken();
    draft.program.steps[0].sentences[0].parts[1].text = '';
    const original = JSON.stringify(draft);
    const call = vi
      .fn()
      .mockResolvedValueOnce(original)
      .mockResolvedValueOnce(reply('نرسم المثلث.'));
    const captureRejected = vi.fn(),
      record = vi.fn();
    await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      recoveryScene: {
        reuse: vi.fn(),
        record,
        captureRejected,
        commit: vi.fn(),
        replayQuizCall: vi.fn(),
      },
    });
    expect(captureRejected.mock.calls[0]?.[1]).toBe(original);
    expect(call.mock.calls[1][1]).toEqual(call.mock.calls[0][1]);
    expect(call.mock.calls[1][1]).toContain('### Spoken parts');
    expect(call.mock.calls[1][2]).toContain('REJECTED');
    expect(record).toHaveBeenCalledOnce();
    expect(record.mock.calls[0][1]).not.toBe(original);
  });
  it('uses the spoken part for redundant cues without retrying or requesting timing review', async () => {
    const data = spoken();
    const parts = data.program.steps[0].sentences[0].parts;
    parts[1].ops[0].cue = { text: 'spoof' };
    parts[3].ops[0].cue = { sentenceId: 'voice', text: 'المُثلّث', occurrence: 1 };
    const call = vi.fn().mockResolvedValue(JSON.stringify(data));
    const onAttemptIssues = vi.fn();
    const result = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      onAttemptIssues,
    });
    expect(call).toHaveBeenCalledOnce();
    expect(onAttemptIssues).not.toHaveBeenCalled();
    expect(result.timingReview).toBeUndefined();
    expect(result.content.program.steps[0]).toMatchObject({
      say: 'نشوف المُثلّث، ثم نشوف المُثلّث مرّة ثانية.',
      ops: [
        { id: 'first', cue: { sentenceId: 'voice', text: 'المُثلّث', occurrence: 1 } },
        { target: 'first', cue: { sentenceId: 'voice', text: 'المُثلّث', occurrence: 2 } },
      ],
    });
  });
  it('rejects competing operations and misplaced answers', () => {
    const mixed = spoken();
    mixed.program.steps[0].ops = [{ op: 'erase', all: true }];
    expect(() => bindEpisodeAnchors(JSON.stringify(mixed))).toThrow();
    const data = spoken();
    data.program.steps[0].sentences[0].parts[0].answer = 'no';
    expect(() => bindEpisodeAnchors(JSON.stringify(data))).toThrow();
  });
});

describe('local recovery of accepted ink', () => {
  it('replays an accepted advisory without spending the rewrite budget again and retains the review flag', async () => {
    const raw = reply('فيصبح سين يساوي أربعة.', 'x = 4');
    const call = vi.fn(),
      onLearnerFirstUnresolved = vi.fn();
    const result = await generateClassroomWhiteboardEpisode(outline, call, {
      ...opts,
      learnerFirst: true,
      onLearnerFirstUnresolved,
      recoveryScene: {
        reuse: vi.fn().mockResolvedValue(raw),
        record: vi.fn(),
        commit: vi.fn(),
        replayQuizCall: vi.fn(),
      },
    });
    expect(result.content.program.steps[0]?.say).toBe('فيصبح سين يساوي أربعة.');
    expect(call).not.toHaveBeenCalled();
    expect(onLearnerFirstUnresolved).toHaveBeenCalledWith([
      expect.objectContaining({ code: 'SYMBOL_READING_ARABIC_NAME' }),
    ]);
  });
  it('derives missing local ids without colliding or rewriting speech', async () => {
    const data = JSON.parse(reply('نحدد الميل. ثم نرسم.'));
    const step = data.program.steps[0];
    step.sentences = [
      { parts: [{ text: 'نحدد الميل.', ops: step.ops }] },
      { id: 'spoken-1-1', text: 'ثم نرسم.', parts: [] },
    ];
    delete step.ops;
    const call = vi.fn().mockResolvedValue(JSON.stringify(data));
    const result = await generateClassroomWhiteboardEpisode(outline, call, opts);
    expect(call).toHaveBeenCalledOnce();
    const output = result.content.program.steps[0]!;
    expect(output.sentences[0]?.id).not.toBe('spoken-1-1');
    expect(output.ops[0]?.cue?.sentenceId).toBe(output.sentences[0]?.id);
  });
  it('validates a single separate operation list but never accepts a stale external anchor', async () => {
    const data = JSON.parse(reply('نرسم المثلث.'));
    const step = data.program.steps[0];
    step.sentences = [{ id: 's', parts: [{ text: 'نرسم المثلث.' }] }];
    step.ops[0].cue = { sentenceId: 's', text: 'المثلث' };
    const correct = JSON.stringify(data);
    step.ops[0].cue.text = 'الدائرة';
    const bad = JSON.stringify(data);
    const call = vi
      .fn()
      .mockResolvedValueOnce(bad)
      .mockResolvedValueOnce('{}')
      .mockResolvedValueOnce(correct);
    const result = await generateClassroomWhiteboardEpisode(outline, call, opts);
    expect(result.content.program.steps[0]?.ops[0]?.cue?.text).toBe('المثلث');
    expect(call).toHaveBeenCalledTimes(3);
  });
});
