// The mathematics Planner V3 pair (22 Dec 2026): both packaged messages, the data bound to
// them, what is refused before a model call, and what never reaches either message.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  MATH_PLANNER_CORE_FLAGS,
  MATH_PLANNER_GUIDANCE_FLAGS,
  MATH_PLANNER_TOPIC_FLAGS,
  MATH_PLANNER_V3,
  MathPlannerInputError,
  attachedPlannerFigures,
  buildMathPlannerPrompt,
  buildOutlinePrompt,
  generateSceneOutlinesFromRequirements,
  loadPrompt,
  visiblePassageIds,
  type AICallFn,
  type MathPlannerV3Input,
} from '@openmaic/generation';
import {
  LEGACY_FLOW_PROSE,
  LEGACY_REQUIREMENT,
  V3_DIRECTIVE,
  guidance,
  v3Answer,
  v3Figures,
  v3Flow,
  v3Input,
  v3Options,
} from './fixtures/math-planner-v3.js';

const PACKAGE_ROOT = resolve(import.meta.dirname, '..');
const requirements = { requirement: LEGACY_REQUIREMENT };
const build = (input: MathPlannerV3Input, extra: object = {}) =>
  buildOutlinePrompt(requirements, {
    ...v3Options(input),
    pdfText: 'LEGACY-SOURCE',
    pdfImages: v3Figures,
    ...extra,
  });
const direct = (input: MathPlannerV3Input, extra: object = {}) =>
  buildMathPlannerPrompt(input, {
    authoritativeLanguageDirective: V3_DIRECTIVE,
    skillPolicyText: '0. stage="lesson_opener"',
    sacredText: undefined,
    attachedFigures: [],
    maxSourceChars: 50_000,
    ...extra,
  });
const occurrences = (haystack: string, needle: string) => haystack.split(needle).length - 1;
const refusal = (run: () => unknown): MathPlannerInputError => {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(MathPlannerInputError);
    return error as MathPlannerInputError;
  }
  throw new Error('the input was accepted');
};

describe('the packaged pair', () => {
  let directory: string | undefined;
  afterEach(() => {
    if (directory) rmSync(directory, { recursive: true, force: true });
    directory = undefined;
  });
  const copy = () => {
    directory = mkdtempSync(join(tmpdir(), 'math-planner-v3-'));
    cpSync(
      join(PACKAGE_ROOT, 'templates', MATH_PLANNER_V3),
      join(directory, 'templates', MATH_PLANNER_V3),
      { recursive: true },
    );
    for (const name of ['sacred-text-policy.md', 'sacred-text-short-line.md'])
      cpSync(join(PACKAGE_ROOT, 'snippets', name), join(directory, 'snippets', name));
    return directory;
  };

  test('loads both messages and resolves the two shared snippets', () => {
    const pair = loadPrompt(MATH_PLANNER_V3)!;
    expect(pair.systemPrompt.startsWith('# Kafuo Lesson Planner')).toBe(true);
    expect(pair.userPromptTemplate.startsWith('# Mathematics lesson request')).toBe(true);
    expect(pair.systemPrompt).not.toContain('{{snippet:');
    // Nothing but the loader's trim separates the loaded body from the packaged one.
    expect(
      readFileSync(join(PACKAGE_ROOT, 'templates', MATH_PLANNER_V3, 'user.md'), 'utf8').trim(),
    ).toBe(pair.userPromptTemplate);
  });

  test('refuses a missing or blank message, and a missing snippet', () => {
    const files = copy();
    expect(() => direct(v3Input(), { promptsDir: files })).not.toThrow();
    writeFileSync(join(files, 'templates', MATH_PLANNER_V3, 'user.md'), '  \n');
    expect(refusal(() => direct(v3Input(), { promptsDir: files })).binding).toBe('user.md');
    rmSync(join(files, 'templates', MATH_PLANNER_V3, 'user.md'));
    expect(refusal(() => direct(v3Input(), { promptsDir: files })).binding).toBe('user.md');
    rmSync(join(files, 'snippets', 'sacred-text-policy.md'));
    expect(() => direct(v3Input(), { promptsDir: files })).toThrow('Snippet not found');
    rmSync(join(files, 'templates', MATH_PLANNER_V3, 'system.md'));
    expect(refusal(() => direct(v3Input(), { promptsDir: files })).binding).toBe('system.md');
  });

  test('refuses a message that does not carry the checked passages', () => {
    const files = copy();
    const user = join(files, 'templates', MATH_PLANNER_V3, 'user.md');
    writeFileSync(user, readFileSync(user, 'utf8').replace('{{pdfContent}}', ''));
    expect(refusal(() => direct(v3Input(), { promptsDir: files })).binding).toBe('pdfContent');
  });

  test('refuses a template name nobody supplies', () => {
    const files = copy();
    const user = join(files, 'templates', MATH_PLANNER_V3, 'user.md');
    writeFileSync(user, `${readFileSync(user, 'utf8')}\n{{approvedAssessmentItems}}\n`);
    expect(refusal(() => direct(v3Input(), { promptsDir: files })).binding).toBe(
      'approvedAssessmentItems',
    );
  });
});

describe('the rendered request', () => {
  const input = v3Input({ guide: true, level: '  الصف الثاني  ' });
  const pair = build(input);

  test('is deterministic, complete and free of raw names', () => {
    expect(build(v3Input({ guide: true, level: '  الصف الثاني  ' }))).toEqual(pair);
    for (const body of [pair.system, pair.user]) expect(body).not.toMatch(/\{\{[#/\w]/);
  });

  test('math-board-37 assigns one time target including solutions and groups by method', () => {
    const old = build(input, { whiteboardInstructionProfile: 'math-board-36' });
    const next = build(input, { whiteboardInstructionProfile: 'math-board-37' });
    expect(build(input, { whiteboardInstructionProfile: 'math-board-38' })).toEqual(next);
    expect(next.user).toBe(old.user);
    expect(next.system).toContain('Target 25 minutes for the entire lesson');
    expect(next.system).toContain('every post-attempt solution');
    expect(next.system).toContain('plan only the first example in detail');
    expect(next.system).toContain('Keep separately printed examples');
    expect(next.system).toContain('Include pacing as a required common field');
    expect(next.system).toContain('exampleGroupId');
    expect(next.system).toContain('highlight is');
    expect(old.system).not.toContain('exampleGroupId');
    expect(next.system).not.toMatch(/30 minutes|fall outside that time reference|\{\{/);
    expect(old.system).toContain('Use about 30 minutes');
    expect(old.system).not.toContain('Target 25 minutes');
  });

  test('math-board-39 delegates timing, method reuse and main decisions to the Planner', () => {
    const prior = build(input, { whiteboardInstructionProfile: 'math-board-38' });
    const next = build(input, { whiteboardInstructionProfile: 'math-board-39' });
    expect(next.user).toEqual(prior.user);
    expect(next.system).toContain('1,500 seconds');
    expect(next.system).toContain('Reuse its exampleGroupId');
    expect(next.system).toContain('thinkingPauses');
    expect(next.system).toContain('simpleCalculation (10)');
    expect(next.system).not.toMatch(/Assume each idea is new|Leave optional turns to the Writer|30 minutes/);
    expect(prior.system).not.toContain('thinkingPauses');
  });

  test('math-board-42 preserves the math-board-41 planner messages', () => {
    const before = build(input, { whiteboardInstructionProfile: 'math-board-41' });
    const after = build(input, { whiteboardInstructionProfile: 'math-board-42' });
    expect(after.system).toBe(before.system);
    expect(after.user).toBe(before.user);
  });

  test('math-board-41 only adds the paper-activity rule to the pacing contract', () => {
    const prior = build(input, { whiteboardInstructionProfile: 'math-board-40' });
    const next = build(input, { whiteboardInstructionProfile: 'math-board-41' });
    const added = next.system.split('\n').filter((line) => !prior.system.includes(line));
    expect(next.user).toBe(prior.user);
    expect(added).toHaveLength(1);
    expect(added[0]).toContain('Never plan an instruction about a foldable');
  });

  test('math-board-40 ties choices to evidence and preserves protected tasks and pacing', () => {
    const prior = build(input, { whiteboardInstructionProfile: 'math-board-39' });
    const next = build(input, { whiteboardInstructionProfile: 'math-board-40' });
    expect(next.user).toBe(prior.user);
    expect(next.system).toContain('Reuse its exampleGroupId');
    expect(next.system).toContain('simpleCalculation (10)');
    expect(next.system).toContain('connect the decisive evidence to the first mathematical move');
    expect(next.system).toContain('"math" for one mathematical expression');
    expect(next.system).toContain('complete neutral request');
    expect(next.system).toContain('reserve its revealing emphasis for after the stop');
    expect(next.system).toContain('evidence available before its reveal');
    expect(next.system).toContain('Keep all protected cues neutral');
    expect(next.system).toContain('Never plan an additional prediction for them');
    for (const [removed, replacement] of [
      ["Use the book's own case first.", 'teach each rule with its own supplied case'],
      ['follow the box with a short episode', 'evidence that selects each rule'],
      ['compare them side by side', 'Revisit the comparison only when the distinction changes'],
      ['Restore full explanation wherever', 'explain only the new decision in depth'],
      ['Shorten routine arithmetic', 'Preserve every calculation and its reason'],
    ] as const) {
      expect(prior.system).toContain(removed);
      expect(next.system).not.toContain(removed);
      expect(next.system).toContain(replacement);
      expect(prior.system).not.toContain(replacement);
    }
  });

  test('math-board-33 changes only the two approved Arabic Planner passages', () => {
    const next = build(input, { whiteboardInstructionProfile: 'math-board-33' });
    expect(build(input, { whiteboardInstructionProfile: 'math-board-34' })).toEqual(next);
    expect(build(input, { whiteboardInstructionProfile: 'math-board-35' })).toEqual(next);
    expect(build(input, { whiteboardInstructionProfile: 'math-board-36' })).toEqual(next);
    const language = `Write short, natural, grammatically correct titles using established Saudi curriculum mathematical terminology. Never invent or abbreviate mathematical terms to shorten a title.

Ensure linguistic accuracy across titles, descriptions, key points and narration beats. Resolve apparent transcription errors only with clear source evidence.

Use formal academic Arabic for written board content.`;
    const review =
      'Proofread all authored titles and planning text for spelling, grammar and accurate mathematical terminology. Preserve protected wording and mandatory titles exactly as supplied.';
    expect(next.user).toBe(pair.user);
    expect(next.system).toContain(language);
    expect(next.system).toContain(review);
    expect(next.system).toBe(
      pair.system
        .replace(
          'Keep titles short and in the teaching language. Use formal academic Arabic for written Arabic on the board.',
          language,
        )
        .replace('Return only courseTitle', review + ' Return only courseTitle'),
    );
    const english = { ...input, lessonIdentity: { ...input.lessonIdentity, language: 'en' } };
    expect(build(english, { whiteboardInstructionProfile: 'math-board-33' })).toEqual(
      build(english),
    );
  });

  test('carries the directive once, in System only', () => {
    expect(occurrences(pair.system, V3_DIRECTIVE)).toBe(1);
    expect(pair.user).not.toContain(V3_DIRECTIVE);
  });

  test('sends no requirement, Flow prose, Skill body, teacher context or raw source text', () => {
    for (const legacy of [
      LEGACY_REQUIREMENT,
      LEGACY_FLOW_PROSE,
      'LEGACY-SKILL-BODY',
      'LEGACY-TEACHER-CONTEXT',
      'LEGACY-RESEARCH',
      'LEGACY-SOURCE',
    ])
      expect(`${pair.system}\n${pair.user}`).not.toContain(legacy);
  });

  test('projects the Skill policy of every position with its scopes', () => {
    expect(pair.system).toContain('0. stage="lesson_opener" | required: none');
    expect(pair.system).toContain(
      '3. stage="outcome_visual_explanations" | required: mathematics-academic-teaching@v6 (scope=every_instructional_scene, role=primary)',
    );
    expect(pair.system).not.toContain('NO POLICY PROJECTED');
  });

  test('places every data binding in User and none in System', () => {
    for (const value of [
      '"ref": "lo-2"',
      '"id": "check-1"',
      'حل التمرين ١',
      '"status": "approved"',
      'q1-1-abc123',
      'الفكرة 1: نص المفهوم.',
      'الصف الثاني',
    ]) {
      expect(pair.user, value).toContain(value);
      expect(pair.system, value).not.toContain(value);
    }
    expect(pair.user).toContain(JSON.stringify(['summary', 'groups'], null, 2));
  });

  test('omits the level and the guide sections when there is neither', () => {
    const plain = build(v3Input());
    expect(plain.user).not.toContain('### Learner level');
    expect(plain.user).not.toContain('## Teacher guide for this lesson');
    // An existing guide with no matching record still says so.
    expect(build({ ...v3Input(), teacherGuideRecords: [] }).user).toContain(
      '## Teacher guide for this lesson\n\n[]',
    );
  });

  test('keeps grouping permission separate from the assigned exercise solutions', () => {
    const teaching = pair.user.split('## Applications eligible for grouping during teaching')[1]!;
    expect(teaching.split('## Selected exercise groups in order')[0]!.trim()).toMatch(/\[\]$/);
    expect(teaching).toContain(JSON.stringify(input.exerciseGroups, null, 2));
    expect(pair.system).toContain('The rule on separate worked examples does not split a group.');
  });

  test('plans a mathematical decision without revealing the method during an attempt', () => {
    expect(pair.system).toContain('explain which evidence satisfies the relevant condition');
    expect(pair.system).toContain('Until the authorized reveal, add no annotation or emphasis');
    expect(pair.system).toContain('For exercise solution groups, section 7 takes precedence');
  });

  test('selects direct applications alongside required facts without authoring quiz content', () => {
    expect(pair.system).toContain(
      'If eligible unsolved applications directly test the objective’s main skill, include at least one. Keep all required facts.',
    );
    expect(pair.system).toContain('Among equally ranked items for the same skill');
    expect(pair.system).toContain(
      'State what the item actually tests without revealing the answer',
    );
    expect(pair.system).toContain('Exclude question text, options, feedback, answers');
  });

  test('keeps an empty exercise assignment explicit', () => {
    const none = build(v3Input({ groups: 0 }));
    expect(none.user).toContain('## Selected exercise groups in order\n\n[]');
    expect(none.user).toContain(JSON.stringify(['summary'], null, 2));
  });

  test('keeps braces and replacement patterns of the book text as data', () => {
    const odd = v3Input();
    const text = 'المجموعة {{A}} و {{#if B}} ثم $& و $1 {{learnerLevel}}';
    odd.sourceText = odd.sourceText.replace('الفكرة 1: نص المفهوم.', () => text);
    expect(build(odd).user).toContain(text);
  });

  test('names a figure that is not attached without offering it', () => {
    // The mapping holds src-1 only, so src-2 is approved and cannot be seen.
    const figures = pair.user.slice(pair.user.indexOf('## Approved source figures'));
    expect(figures).toContain('"id": "src-1"');
    expect(figures).not.toContain('src-2');
    expect(figures).toContain('"contentUnitId": "idea-1"');
    expect(pair.user).not.toContain('src-2');
    expect(pair.user).toContain('"figuresNotAttached": 1');
  });

  test('adds the correction after User and leaves System untouched', () => {
    const corrected = build(input, { correctiveContext: 'ISSUE-CODE only' });
    expect(corrected.system).toBe(pair.system);
    expect(corrected.user.startsWith(pair.user)).toBe(true);
    expect(corrected.user.slice(pair.user.length)).toContain('ISSUE-CODE only');
  });
});

describe('sacred text', () => {
  const quotes = [{ kind: 'quran' as const, text: '﴿نص﴾', reference: 'مرجع' }];
  const full = readFileSync(join(PACKAGE_ROOT, 'snippets', 'sacred-text-policy.md'), 'utf8').trim();
  const short = readFileSync(
    join(PACKAGE_ROOT, 'snippets', 'sacred-text-short-line.md'),
    'utf8',
  ).trim();

  test('renders the full rule, the short line or neither, and never both', () => {
    const none = build(v3Input());
    expect(none.system).not.toContain(full);
    expect(none.system).not.toContain(short);
    const withRule = build(v3Input(), { sacredText: { quotes, mode: 'full' } });
    expect(withRule.system).toContain(full);
    expect(withRule.system).not.toContain(short);
    expect(withRule.user).toContain('﴿نص﴾');
    expect(withRule.system).not.toContain('﴿نص﴾');
    const withLine = build(v3Input(), { sacredText: { quotes, mode: 'short' } });
    expect(withLine.system).toContain(`sacred quotation.\n${short}\n`);
    expect(withLine.system).not.toContain(full);
    expect(withLine.user).not.toContain('## Protected quotes');
  });
});

describe('content-specific guidance', () => {
  const template = loadPrompt(MATH_PLANNER_V3)!.systemPrompt;
  const blockOf = (flag: string) =>
    new RegExp(`\\{\\{#if ${flag}\\}\\}([\\s\\S]*?)\\{\\{/if\\}\\}`).exec(template)![1]!.trim();

  test('has one block for each of the seventeen tags and one topic header', () => {
    for (const flag of MATH_PLANNER_GUIDANCE_FLAGS)
      expect(blockOf(flag).length).toBeGreaterThan(40);
    expect(blockOf('hasTopicRules')).toContain('### Topic rules');
  });

  test.each(MATH_PLANNER_GUIDANCE_FLAGS)('shows exactly the selected block for %s', (flag) => {
    const core = (MATH_PLANNER_CORE_FLAGS as readonly string[]).includes(flag);
    const on = core ? [flag] : ['useFormulas', flag];
    const { system } = direct({ ...v3Input(), guidance: guidance(...on) });
    for (const other of MATH_PLANNER_GUIDANCE_FLAGS)
      expect(system.includes(blockOf(other)), other).toBe(on.includes(other));
    expect(system.includes('### Topic rules')).toBe(!core);
  });

  test('refuses an undecided flag and an empty core', () => {
    const { useProof: _undecided, ...rest } = guidance('useFormulas');
    expect(refusal(() => direct({ ...v3Input(), guidance: rest as never })).binding).toBe(
      'guidance',
    );
    expect(
      refusal(() => direct({ ...v3Input(), guidance: guidance('useClockTimes') })).binding,
    ).toBe('guidance');
  });

  // The 1,331 synthetic renderings of the earlier document check, now on the packaged pair.
  test('renders every topic subset, core subset and input combination cleanly', () => {
    const base = v3Input();
    const seen = new Set<string>();
    const clean = (system: string, user = '') => {
      expect(/\{\{[#/\w]/.test(system) || /\{\{[#/\w]/.test(user)).toBe(false);
      seen.add(system + user);
    };
    for (let mask = 0; mask < 1024; mask += 1) {
      const topics = MATH_PLANNER_TOPIC_FLAGS.filter((_, bit) => mask & (1 << bit));
      const { system } = direct({ ...base, guidance: guidance('useDefinitions', ...topics) });
      if (system.includes('### Topic rules') !== topics.length > 0) throw new Error(`${mask}`);
      clean(system);
    }
    for (let mask = 1; mask < 128; mask += 1) {
      const core = MATH_PLANNER_CORE_FLAGS.filter((_, bit) => mask & (1 << bit));
      clean(direct({ ...base, guidance: guidance(...core) }).system);
    }
    const sacredModes = [undefined, { quotes: [], mode: 'short' }, { quotes: [], mode: 'full' }];
    const closings = [
      { groups: 0 },
      { groups: 1, tail: ['summary', 'groups'] },
      { groups: 1, tail: ['groups', 'summary'] },
      { groups: 2, tail: ['summary', 'groups'] },
      { groups: 2, tail: ['groups', 'summary'] },
    ] as const;
    let combinations = 0;
    for (const sacredText of sacredModes)
      for (const level of [undefined, 'الصف الأول'])
        for (const guide of [false, true])
          for (const objectives of [1, 2, 3])
            for (const closing of closings) {
              const shaped = v3Input({ ...closing, level, guide, objectives });
              const { system, user } = direct(shaped, { sacredText });
              clean(system, user);
              combinations += 1;
            }
    expect(combinations).toBe(180);
    // One core subset repeats the all-topics-off case.
    expect(seen.size).toBe(1024 + 127 - 1 + 180);
  });
});

describe('what is refused before a model call', () => {
  const cases: Array<[string, (input: MathPlannerV3Input) => void, string]> = [
    ['no title', (i) => void (i.lessonIdentity.title = ' '), 'lessonIdentity'],
    ['no objective', (i) => void (i.objectiveMap = []), 'objectiveMap'],
    [
      'an objective out of place',
      (i) => void (i.objectiveMap[1]!.teachingPosition = 1),
      'objectiveMap',
    ],
    ['no unit map', (i) => void (i.unitMap = undefined as never), 'unitMap'],
    ['a repeated unit', (i) => void i.unitMap.push(i.unitMap[0]!), 'unitMap'],
    ['no explicit groups', (i) => void (i.exerciseGroups = undefined as never), 'exerciseGroups'],
    [
      'a closing order for groups that do not exist',
      (i) => void (i.exerciseGroups = []),
      'tailOrder',
    ],
    ['a missing pool', (i) => void i.assessmentRecords.pop(), 'assessmentRecords'],
    ['an empty pool', (i) => void (i.assessmentRecords[0]!.records = []), 'assessmentRecords'],
    [
      'a computed item (tier 2)',
      (i) => void (i.assessmentRecords[0]!.records[0]!.priority = 2 as never),
      'assessmentRecords',
    ],
    [
      'a reference used twice',
      (i) =>
        void (i.assessmentRecords[1]!.records[0]!.ref = i.assessmentRecords[0]!.records[0]!.ref),
      'assessmentRecords',
    ],
    [
      'a fallback beside other evidence',
      (i) =>
        void i.assessmentRecords[0]!.records.push({
          ...i.assessmentRecords[0]!.records[0]!,
          ref: 'q1-5-zzz',
          priority: 5,
        }),
      'assessmentRecords',
    ],
    [
      'a required passage with no text',
      (i) => void i.requiredPassageIds.push('ghost'),
      'pdfContent',
    ],
    [
      'a mapped unit whose marker is not in the text at all',
      (i) =>
        void (i.sourceText = i.sourceText.replace(
          /\[\[CONTENT_UNIT id=check-1 [\s\S]*?\[\[\/CONTENT_UNIT\]\]\n/,
          '',
        )),
      'pdfContent',
    ],
    // Round 2, finding 3: the passage has to be whole, not only its opening marker.
    [
      'a passage that lost its end and runs into the next one',
      (i) => void (i.sourceText = i.sourceText.replace('نص المفهوم.\n[[/CONTENT_UNIT]]', 'نص')),
      'pdfContent',
    ],
    [
      'a passage with nothing under its title',
      (i) => void (i.sourceText = i.sourceText.replace('ملخص الدرس.', 'TITLE: ملخص الدرس')),
      'pdfContent',
    ],
    [
      'a passage of marks nobody can read',
      (i) => void (i.sourceText = i.sourceText.replace('ملخص الدرس.', '\u200f …')),
      'pdfContent',
    ],
    [
      'a passage printed twice, once cut',
      (i) => void (i.sourceText += '\n[[CONTENT_UNIT id=summary order=99]]\nملخص'),
      'pdfContent',
    ],
    [
      'a passage that lost a line inside',
      (i) => void (i.passageTexts = { 'idea-1': 'الفكرة 1: نص المفهوم.\nوالميل ثابت.' }),
      'pdfContent',
    ],
    [
      'a passage whose lines changed their order',
      (i) => {
        i.sourceText = i.sourceText.replace('ملخص الدرس.', 'ثانيا\nأولا');
        i.passageTexts = { summary: 'أولا\nثانيا' };
      },
      'pdfContent',
    ],
    [
      'a task whose figure is not proved',
      (i) => void (i.unprovenFigureTasks = [{ unitId: 'check-1', reason: 'no_figure' }]),
      'unprovenFigureTasks',
    ],
    ...[[], [''], ['idea-1'], ['check-1', 'ghost']].map(
      (unitIds): [string, (input: MathPlannerV3Input) => void, string] => [
        `a record over the units ${JSON.stringify(unitIds)}`,
        (i) => void (i.assessmentRecords[0]!.records[0]!.unitIds = unitIds),
        'assessmentRecords',
      ],
    ),
    [
      'a required figure that is not attached',
      (i) => void (i.requiredFigureIds = ['src-1', 'src-2']),
      'requiredFigureIds',
    ],
    [
      'no list of required figures',
      (i) => void (i.requiredFigureIds = undefined as never),
      'requiredFigureIds',
    ],
    [
      'no list of required roles',
      (i) => void (i.requiredRoles = undefined as never),
      'requiredRoles',
    ],
    ['an opening with no required role', (i) => void i.requiredRoles.shift(), 'requiredRoles'],
    ['a teaching position left out', (i) => void i.requiredRoles.pop(), 'requiredRoles'],
    [
      'a teaching position with no role',
      (i) => void (i.requiredRoles[1]!.roles = []),
      'requiredRoles',
    ],
    [
      'a position listed twice',
      (i) => void i.requiredRoles.push(i.requiredRoles[1]!),
      'requiredRoles',
    ],
    [
      'a role asked of an assessment',
      (i) => void i.requiredRoles.push({ position: 2, roles: ['explanation'] }),
      'requiredRoles',
    ],
    [
      'a position the flow does not have',
      (i) => void i.requiredRoles.push({ position: 5, roles: ['summary'] }),
      'requiredRoles',
    ],
    [
      'a required role no policy hosts',
      (i) => void i.requiredRoles[1]!.roles.push('practice'),
      'requiredRoles',
    ],
  ];
  test.each(cases)('%s', async (_name, breakIt, binding) => {
    const input = v3Input();
    breakIt(input);
    const aiCall = vi.fn<AICallFn>(async () => v3Answer(v3Input()));
    const failure = generateSceneOutlinesFromRequirements(
      requirements,
      'LEGACY-SOURCE',
      v3Figures,
      aiCall,
      { ...v3Options(v3Input()), mathPlannerV3: input },
    );
    await expect(failure).rejects.toMatchObject({
      code: 'MATH_PLANNER_INPUT_INVALID',
      retryable: false,
      binding,
    });
    expect(aiCall).not.toHaveBeenCalled();
  });

  test.each([
    ['slide mode', { teachingMode: 'slide' }, 'teachingMode'],
    [
      'no server directive',
      { authoritativeLanguageDirective: undefined },
      'authoritativeLanguageDirective',
    ],
    [
      'a blank directive',
      { authoritativeLanguageDirective: ' ' },
      'authoritativeLanguageDirective',
    ],
    ['no stage assignment', { assignPlanFields: undefined }, 'teachingStage'],
    ['an ungoverned run', { skillPolicy: false }, 'skillPolicyText'],
    ['a flow of another length', { teachingFlow: v3Flow(3) }, 'objectiveMap'],
    [
      'a position without its policy',
      { teachingFlow: v3Flow(2).map((e, i) => (i === 3 ? { ...e, skillPolicy: undefined } : e)) },
      'skillPolicyText',
    ],
    [
      'a second position the server cannot stamp',
      {
        teachingFlow: v3Flow(2).map((e, i) =>
          i === 2 ? { ...e, skillPolicy: { ...e.skillPolicy!, preferred: [] } } : e,
        ),
      },
      'skillPolicyText',
    ],
    [
      'a teaching position that forbids a needed role',
      {
        teachingFlow: v3Flow(2).map((e, i) =>
          i === 1 ? { ...e, scenePolicy: { ...e.scenePolicy!, contentRoles: ['explanation'] } } : e,
        ),
      },
      'objectiveMap',
    ],
  ])('an incompatible run: %s', (_name, change, binding) => {
    expect(refusal(() => build(v3Input(), change)).binding).toBe(binding);
  });

  test('a policy that lost a role cannot confirm itself through the objective map', () => {
    for (const contentRoles of [['explanation', 'activity', 'summary'], undefined]) {
      const flow = v3Flow(2).map((entry, index) =>
        index === 1
          ? { ...entry, scenePolicy: { ...entry.scenePolicy!, contentRoles } as never }
          : entry,
      );
      const input = v3Input();
      // The map repeats what the policy offers, as a map derived from it would.
      input.objectiveMap[0]!.teachingRoles = ['explanation'];
      const error = refusal(() => build(input, { teachingFlow: flow }));
      expect(error.binding).toBe('requiredRoles');
      expect(error.reason).toBe('flow position 1 does not permit a role the assigned work needs');
    }
  });

  test('checks the required roles and figures without showing either to the model', () => {
    const plain = build(v3Input());
    const input = v3Input();
    input.requiredFigureIds = ['src-1'];
    input.requiredRoles[1]!.roles = ['activity'];
    expect(build(input)).toEqual(plain);
    expect(plain.system + plain.user).not.toMatch(/requiredRoles|requiredFigureIds/);
  });

  test('refuses each task whose figure is not proved, by its ids and codes alone', () => {
    const input = v3Input();
    input.unprovenFigureTasks = [
      { unitId: 'check-1', reason: 'no_figure' },
      { unitId: 'idea-2', taskId: 'idea-2-check-1', reason: 'SECRET الشكل المجاور' },
    ];
    // Every figure the lesson does name is attached: that proves nothing for these two.
    input.requiredFigureIds = ['src-1'];
    expect(refusal(() => build(input)).message).toBe(
      'MATH_PLANNER_INPUT_INVALID: unprovenFigureTasks: task(s) whose figure is not proved: check-1 (no_figure), idea-2-check-1',
    );
    // None, or a lesson that has none to state, is the same request.
    input.unprovenFigureTasks = [];
    expect(build(input)).toEqual(build(v3Input()));
    expect(build(input).user).not.toContain('unprovenFigureTasks');
  });

  test('sends every required passage whole, and compares it with the text the lesson holds', () => {
    const input = v3Input();
    // What the source adds, a title line or other spacing, is no loss.
    input.sourceText = input.sourceText.replace(
      'الفكرة 1: نص المفهوم.',
      'TITLE: الفكرة\nالفكرة 1:   نص المفهوم.\n\nسطر من المصدر\nوالميل ثابت.',
    );
    input.passageTexts = {
      'idea-1': 'الفكرة 1: نص المفهوم.\n  والميل ثابت.  ',
      // Not required, so its text is not compared.
      ghost: 'نص',
    };
    const { system, user } = build(input);
    expect(user).toContain(input.sourceText);
    for (const id of input.requiredPassageIds)
      expect(user).toMatch(
        new RegExp(`\\[\\[CONTENT_UNIT id=${id} [^\\]]*\\]\\]\\n[^[]+\\[\\[/CONTENT_UNIT\\]\\]`),
      );
    expect(system + user).not.toContain('passageTexts');
    const named = v3Input();
    named.passageTexts = { 'idea-1': 'SECRET' };
    expect(refusal(() => build(named)).message).toBe(
      'MATH_PLANNER_INPUT_INVALID: pdfContent: required passage(s) not fully sent: idea-1',
    );
  });

  test('refuses a blank gate and says nothing of one the request does not state', () => {
    const blank = v3Input();
    blank.objectiveMap[0]!.submissionGate = ' ';
    expect(refusal(() => build(blank)).binding).toBe('objectiveMap');
    const { user } = build(v3Input());
    expect(user).not.toMatch(/submissionGate|prerequisite|prior ?knowledge/i);
    const stated = v3Input();
    stated.objectiveMap[0]!.submissionGate = 'تسليم تقييم الهدف الأول';
    expect(build(stated).user).toContain('"submissionGate": "تسليم تقييم الهدف الأول"');
  });

  test('shows the wider scope of a record as data', () => {
    const input = v3Input();
    input.assessmentRecords[0]!.records[0]!.unitIds = ['idea-1', 'check-1'];
    const { user } = build(input);
    expect(user).toContain(JSON.stringify(input.assessmentRecords, null, 2));
    expect(build(v3Input()).user).not.toContain('"unitIds"');
  });

  test('names the binding and never its value', () => {
    const input = v3Input();
    input.lessonIdentity.title = '';
    input.objectiveMap[0]!.statement = 'SECRET-STATEMENT';
    expect(refusal(() => direct(input)).message).toBe(
      'MATH_PLANNER_INPUT_INVALID: lessonIdentity: the title, subject or language is missing',
    );
    const cut = v3Input();
    const error = refusal(() => direct(cut, { maxSourceChars: cut.sourceText.length - 30 }));
    expect(error.message).toBe(
      'MATH_PLANNER_INPUT_INVALID: pdfContent: required passage(s) not fully sent: summary',
    );
  });

  test('refuses a cut only when it reaches a required passage', () => {
    const input = v3Input();
    const kept = input.sourceText.length;
    input.sourceText += `\n[[CONTENT_UNIT id=aside order=99]]\n${'x'.repeat(200)}\n[[/CONTENT_UNIT]]`;
    expect(direct(input, { maxSourceChars: kept + 60 }).user).toContain('ملخص الدرس.');
    expect(visiblePassageIds(input.sourceText, kept + 60).has('aside')).toBe(false);
  });
});

describe('attachedPlannerFigures', () => {
  const figure = (id: string, pageNumber: number, extra: object = {}) => ({
    id,
    src: '',
    pageNumber,
    ...extra,
  });

  test('is the selection the call itself attaches', async () => {
    const million = 'x'.repeat(1_000_000);
    // In vision order: a 12 MB page 2, a 9 MB page 3 that no longer fits, a small page 4.
    const mapping = {
      small: 'data:s',
      big: million.repeat(12),
      over: million.repeat(9),
      first: 'data:f',
    };
    const figures = [
      figure('small', 4),
      figure('over', 3),
      figure('big', 2),
      figure('unmapped', 1),
      figure('first', 9, { visionPriority: 1 }),
    ];
    const chosen = attachedPlannerFigures(figures, mapping).map(({ id }) => id);
    expect(chosen).toEqual(['first', 'big', 'small']);

    const input = v3Input();
    let sent: string[] = [];
    await generateSceneOutlinesFromRequirements(
      requirements,
      'LEGACY-SOURCE',
      figures,
      async (_system, _user, images) => {
        sent = (images ?? []).map((image) => image.id);
        return v3Answer(input);
      },
      { ...v3Options(input), imageMapping: mapping },
    );
    expect(sent).toEqual(chosen);
    // A required figure the budget leaves out stops the run before that call.
    input.requiredFigureIds = ['big', 'over'];
    const error = refusal(() => build(input, { pdfImages: figures, imageMapping: mapping }));
    expect(error.message).toBe(
      'MATH_PLANNER_INPUT_INVALID: requiredFigureIds: required figure(s) not attached: over',
    );
  });

  test('attaches nothing without figures or their images', () => {
    expect(attachedPlannerFigures(undefined, { a: 'data:a' })).toEqual([]);
    expect(attachedPlannerFigures([figure('a', 1)], undefined)).toEqual([]);
    expect(attachedPlannerFigures([figure('a', 1)], { a: '' })).toEqual([]);
  });
});

describe('math-board-37 private pacing contract', () => {
  const input = v3Input();
  function answer() {
    const plan = JSON.parse(v3Answer(input));
    let first = true;
    for (const o of plan.outlines) {
      const quiz = o.type === 'quiz';
      const cue = { focusOn: 'الحد المتغير', highlight: { kind: 'math', target: 'س' } };
      const group = o.id.startsWith('group-');
      const n = group ? 1 : o.teachingRole === 'worked_example' ? 2 : 0;
      o.pacing = {
        targetDurationSeconds: quiz ? 8 : 100,
        explanationDepth: quiz ? 'concise' : 'detailed',
        ...(quiz ? { focusOn: '', highlight: null } : cue),
        examples: Array.from({ length: n }, (_, i) => {
          const detail = first;
          first = false;
          return {
            ...cue,
            sourceContentUnitId: o.sourceContentUnitIds[0],
            exampleIndex: i + 1,
            exampleGroupId: 'g1',
            targetDurationSeconds: detail ? 70 : 20,
            explanationDepth: detail ? 'detailed' : 'concise',
          };
        }),
        ...(group ? { attempt: { targetDurationSeconds: 6, explanationDepth: 'concise' } } : {}),
      };
    }
    return plan;
  }
  const parse = (plan: ReturnType<typeof answer>, profile = 'math-board-37') =>
    generateSceneOutlinesFromRequirements(
      requirements,
      undefined,
      v3Figures,
      async () => JSON.stringify(plan),
      {
        ...v3Options(input),
        whiteboardInstructionProfile: profile,
        collectCorrectableIssues: true,
      },
    );
  function planned() {
    const plan = answer();
    for (const scene of plan.outlines) {
      if (scene.type === 'quiz') continue;
      scene.pacing.thinkingPauses = [];
      for (const item of scene.pacing.examples) item.thinkingPauses = [];
    }
    plan.outlines[1].pacing.thinkingPauses = [{ kind: 'relationship', decision: 'ما العلاقة؟' }];
    return plan;
  }
  test('math-board-39 resolves same-scene and remote first uses without changing the answer', async () => {
    const plan = planned();
    const group = plan.outlines.find((o: { id: string }) => o.id.startsWith('group-'));
    group.pacing.examples[0].postAttemptRecall = 'تذكير بالعلاقة السابقة';
    const result = await parse(plan, 'math-board-39');
    expect(result.error).toBeUndefined();
    const items = result.data!.outlines.flatMap((o) => o.pacing!.examples);
    expect(items[0]!.firstUse).toBeUndefined();
    expect(items.length).toBeGreaterThan(2);
    for (const item of items.slice(1)) {
      expect(item.firstUse).toEqual({
        outlineId: plan.outlines[2].id, exampleIndex: 1, focusOn: 'الحد المتغير',
      });
    }
    expect(plan.outlines[2].pacing.examples[1].firstUse).toBeUndefined();
  });
  test.each(['quiz', 'attempt', 'duration', 'kind', 'forged link', 'premature recall'])(
    'math-board-39 protects the pacing boundary for %s', async (scenario) => {
      const plan = planned();
      const turn = plan.outlines[1].pacing.thinkingPauses;
      if (scenario === 'quiz') plan.outlines[3].pacing.thinkingPauses = turn;
      if (scenario === 'attempt') plan.outlines.find((o: { id: string }) =>
        o.id.startsWith('group-')).pacing.examples[0].thinkingPauses = turn;
      if (scenario === 'duration') plan.outlines[1].pacing.targetDurationSeconds = 5;
      if (scenario === 'kind') turn[0].kind = 'custom';
      if (scenario === 'premature recall') plan.outlines[2].pacing.examples[1].postAttemptRecall = 'x';
      if (scenario === 'forged link') plan.outlines[2].pacing.examples[0].firstUse = { answer: 'x' };
      expect((await parse(plan, 'math-board-39')).success).toBe(false);
    },
  );
  test('math-board-39 separates a worked demonstration from a check printed in the same unit', async () => {
    const { readMathPlannerAnswer } = await import('@openmaic/generation');
    const mixed = structuredClone(input);
    const unit = mixed.unitMap.find((u) => u.id === 'check-1')!;
    unit.element = 'worked_example';
    unit.participation = 'none';
    delete unit.items;
    unit.embeddedChecks = [{
      taskId: 'check', participation: 'required_attempt',
      range: { startsWith: 'تحقق', endsWith: 'القيمة' }, items: ['1'],
    }];
    const plan = planned();
    const pacing = plan.outlines[2].pacing;
    const turn = [{ kind: 'relationship', decision: 'اختيار الجزأين' }];
    const problems = () => readMathPlannerAnswer(plan, mixed, true, true).problems;
    pacing.examples[0].thinkingPauses = turn;
    expect(problems()).toEqual([]);
    pacing.examples[1].thinkingPauses = turn;
    expect(problems().join()).toContain('unauthorized thinking pauses');
    pacing.examples[1].thinkingPauses = [];
    pacing.thinkingPauses = turn;
    expect(problems().join()).toContain('unauthorized thinking pauses');
    pacing.thinkingPauses = [];
    unit.participation = 'required_attempt';
    expect(problems().join()).toContain('unauthorized thinking pauses');
  });

  test('keeps ordered shares, targets, and the separate invitation budget', async () => {
    const plan = answer();
    const result = await parse(plan);
    expect(result.error).toBeUndefined();
    expect(result.data!.outlines.map((o) => o.pacing)).toEqual(
      plan.outlines.map((o: { pacing: unknown }) => o.pacing),
    );
  });
  test.each([
    [
      'missing pacing',
      (p: ReturnType<typeof answer>): void => {
        delete p.outlines[0].pacing;
      },
    ],
    [
      'invalid duration',
      (p: ReturnType<typeof answer>): void => {
        p.outlines[1].pacing.targetDurationSeconds = -1;
      },
    ],
    [
      'unsafe mark',
      (p: ReturnType<typeof answer>): void => {
        p.outlines[1].pacing.highlight.x = 9;
      },
    ],
    [
      'missing item',
      (p: ReturnType<typeof answer>): void => {
        p.outlines[2].pacing.examples.pop();
      },
    ],
    [
      'invalid group depth',
      (p: ReturnType<typeof answer>): void => {
        p.outlines[2].pacing.examples[1].explanationDepth = 'detailed';
      },
    ],
    [
      'source drift',
      (p: ReturnType<typeof answer>): void => {
        p.outlines[2].pacing.examples[0].sourceContentUnitId = 'other';
      },
    ],
    [
      'double budget',
      (p: ReturnType<typeof answer>): void => {
        p.outlines[2].pacing.targetDurationSeconds = 70;
      },
    ],
    [
      'quiz hint',
      (p: ReturnType<typeof answer>): void => {
        p.outlines[3].pacing.highlight = { kind: 'text', target: 'answer' };
      },
    ],
  ] as const)('rejects %s before dispatch', async (_, change) => {
    const plan = answer();
    change(plan);
    expect((await parse(plan)).badAnswer).toBeDefined();
  });
});

describe('the one planning call', () => {
  test('sends the pair, attaches the listed figures and reads the two-key answer', async () => {
    const input = v3Input();
    const calls: Array<{ system: string; user: string; images: string[] }> = [];
    const aiCall: AICallFn = async (system, user, images) => {
      calls.push({ system, user, images: (images ?? []).map((image) => image.id) });
      return v3Answer(input);
    };
    const result = await generateSceneOutlinesFromRequirements(
      requirements,
      'LEGACY-SOURCE',
      v3Figures,
      aiCall,
      { ...v3Options(input), collectCorrectableIssues: true, rejectMalformedAnswer: true },
    );
    expect(calls).toHaveLength(1);
    expect({ system: calls[0]!.system, user: calls[0]!.user }).toEqual(build(input));
    expect(calls[0]!.images).toEqual(['src-1']);
    expect(result.success).toBe(true);
    expect(result.data!.languageDirective).toBe(V3_DIRECTIVE);
    expect(
      result.data!.diagnostics.filter((entry) => entry.disposition === 'admin_correctable'),
    ).toEqual([]);
    // One opening, then each objective's teaching followed by its one assessment.
    expect(result.data!.outlines.map((outline) => outline.teachingStage!.flowIndex)).toEqual([
      0, 1, 1, 2, 3, 3, 3, 3, 4,
    ]);
    expect(result.data!.outlines[0]!.teachingSkills!.primary!.skillId).toBe(
      'understanding-by-design',
    );
    expect(result.data!.outlines[1]!.teachingSkills!.primary!.skillId).toBe(
      'mathematics-academic-teaching',
    );
  });

  test('changes nothing for a caller that supplies no V3 data', () => {
    const { mathPlannerV3: _absent, ...options } = v3Options(v3Input());
    const context = { ...options, pdfText: 'LEGACY-SOURCE', pdfImages: v3Figures };
    const legacy = buildOutlinePrompt(requirements, context);
    expect(legacy).toEqual(
      buildOutlinePrompt(requirements, { ...context, mathPlannerV3: undefined }),
    );
    expect(legacy.user).toContain(LEGACY_REQUIREMENT);
    expect(legacy.system).not.toContain('# Kafuo Lesson Planner');
  });
});

test('math-board-39 counts separate invitations once and reports excess without counting nested shares twice', async () => {
  const { plannedLessonTime } = await import('../src/math-pacing.js');
  const cue = {
    targetDurationSeconds: 1498, explanationDepth: 'detailed' as const, focusOn: 'العلاقة',
    highlight: null, thinkingPauses: [{ kind: 'prediction' as const, decision: 'توقع' }],
  };
  const result = plannedLessonTime([{
    id: 's1', type: 'whiteboard-episode', title: 'المثال', description: 'الدرس', keyPoints: [], order: 1,
    pacing: {
      ...cue, attempt: { targetDurationSeconds: 7, explanationDepth: 'concise' },
      examples: [{ ...cue, targetDurationSeconds: 100, sourceContentUnitId: 's', exampleGroupId: 'g1',
        exampleIndex: 1, thinkingPauses: [{ kind: 'deeperReasoning', decision: 'برّر' }] }],
    },
  }]);
  expect(result).toEqual({
    targetSeconds: 1500, totalSeconds: 1505, excessSeconds: 5,
    invitationSeconds: 7, includedExampleSeconds: 100, includedPauseSeconds: 20,
  });
});
