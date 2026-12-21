// Mathematics teaching experience plan (20 Dec 2026): the board text of each
// instruction profile. Each revision is a separate approved file with its own digest.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as contextBoundaries from '../src/context-boundaries.js';
import { noopGenerationLogger } from '../src/logger.js';
import * as loader from '../src/prompts/loader.js';
import {
  whiteboardInstructionFeatures,
  whiteboardInstructionProfiles,
} from '../src/whiteboard-instruction-profile.js';
import { boardMathematicsMethod } from '../src/whiteboard-rule-projection.js';
import { whiteboardTeaching } from '../src/whiteboard-teaching.js';

const primary = { skillId: 'mathematics-academic-teaching', version: 'v6' };
const definition = readFileSync(
  new URL(
    '../../../../skills/agent-runtime/mathematics-academic-teaching/versions/v6/SKILL.md',
    import.meta.url,
  ),
  'utf8',
);
const asset = (name: string) =>
  readFileSync(new URL('../templates/whiteboard-episode/' + name, import.meta.url), 'utf8')
    .replace(/\r\n/g, '\n')
    .trim();
const baseline = asset('mathematics-v6.md');
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

// The approved digest of each profile's board text, over the bytes the loader ships.
const approved: Record<string, string> = {
  'mathematics-v6-math-board-1.md':
    'bb23b1e7068a87c5392c799c28bd00caa98d838aa63c456af9d52babe2f0077f',
  'mathematics-v6-math-board-2.md':
    '53e61cbeab63eeb62ca9d883eb93441ef6433c8a28ee8bab561e0fcd4dc93b78',
  'mathematics-v6-math-board-3.md':
    'b858691aff8c996010224ec0cbbf8c7c12dcac97831622ee4252dcdfa9bec1cb',
  'mathematics-v6-math-board-4.md':
    'b8e73947bf4ff992a3bca454a6c3538b32facc1308d831cab165e2de135889eb',
};

const profilesWithText = whiteboardInstructionProfiles().flatMap((profile) => {
  const file = whiteboardInstructionFeatures(profile)!.boardMethod;
  return file ? [[profile, file] as const] : [];
});

afterEach(() => vi.restoreAllMocks());

function teach(options: {
  profile?: string;
  recovery?: 'v2' | 'r2' | 'r3';
  role?: 'explanation' | 'worked_example' | 'check_understanding' | 'summary';
  warn?: (message: string, ...meta: unknown[]) => void;
}) {
  return whiteboardTeaching(
    {
      id: 'outline',
      title: 'المتباينات في المثلث',
      order: 2,
      description: 'Explains the idea',
      keyPoints: [],
      type: 'whiteboard-episode',
      teachingRole: options.role ?? 'explanation',
      teachingSkills: { classification: 'instructional', primary },
    },
    {
      episodeId: 'episode',
      language: 'ar-SA',
      subjectCode: 'MATH',
      logger: { ...noopGenerationLogger, ...(options.warn ? { warn: options.warn } : {}) },
      resolvedSkills: [{ ...primary, definition }],
      whiteboardInstructionProfile: options.profile,
      flowContext: {
        teachingModelKey: 'g5',
        teachingModelVersion: 'g5.v16',
        stageKey: 'outcome_visual_explanations',
        flowIndex: 1,
        instructions: 'Teach the concept.',
      },
    },
    options.recovery,
  );
}

it('math-board-7 never loads the method asset or falls back to the full mathematics skill', () => {
  const load = vi.spyOn(loader, 'loadPromptAsset');
  const result = teach({ profile: 'math-board-7' });
  expect(load.mock.calls.some(([name]) => name.includes('mathematics-v6'))).toBe(false);
  expect(result.boardMathMethod).toBe('');
  expect(result.hasSkillContext).toBe(false);
  expect(result.skillContextText).toBe('');
});

describe('the baseline board method', () => {
  it('is untouched and is what an attempt without a profile receives', () => {
    expect(sha256(baseline)).toBe(
      'ed15da4fac39987a5806835597bc3ec5e066b5e80093bee76cf52df9dfe48e7e',
    );
    expect(teach({}).boardMathMethod).toBe(
      boardMathematicsMethod({ ...primary, definition }, { teachingRole: 'explanation' } as never),
    );
    expect(teach({ profile: 'math-board-0' }).boardMathMethod).toBe(teach({}).boardMathMethod);
    expect(teach({ profile: 'math-board-999' }).boardMathMethod).toBe(teach({}).boardMathMethod);
  });
});

describe.each(profilesWithText)('the board text of %s (%s)', (profile, file) => {
  const text = asset(file);

  it('is exactly the approved bytes', () => {
    expect(sha256(text)).toBe(approved[file]);
  });

  it('keeps the structure role selection relies on', () => {
    const rows = text.split('\n');
    expect(rows[0]).toBe('## Mathematics method — HOW this episode teaches');
    expect(rows.filter((row) => row === '### Role')).toHaveLength(1);
    const role = rows.slice(rows.indexOf('### Role') + 1);
    expect(role.every((row) => !row.startsWith('## '))).toBe(true);
    expect(role.flatMap((row) => row.match(/^- \*\*(.+?):\*\*/)?.[1] ?? [])).toEqual([
      'Explanation',
      'Worked example',
      'Check understanding / practice',
      'Summary',
      'Transition',
    ]);
  });

  // Plan rule L34: the approved teaching behaviour is carried word for word.
  it('carries the written plan, justified transformations, proof order and the summary verbatim', () => {
    const lines = baseline.split('\n');
    const verbatim = [
      ...lines.filter((line) => line.startsWith('For independent attempts even inside examples')),
      ...lines.filter((line) => line.startsWith('- State the givens and the goal exactly')),
      ...lines.filter((line) => line.startsWith('- Before solving a new type')),
      ...lines.filter((line) => line.startsWith('- When using a formula, show it symbolically')),
      ...lines.filter((line) => line.startsWith('- Write each meaningful transformation')),
      ...lines.filter((line) => line.startsWith('- Align and visually link successive lines')),
      ...lines.filter((line) => line.startsWith('- Keep variables for a requested equation')),
      ...lines.filter((line) => line.startsWith('- Check the requested result')),
      ...lines.filter((line) => line.startsWith('- Proof and classification.')),
      ...lines.filter((line) => line.startsWith('- **Explanation:**')),
      ...lines.filter((line) => line.startsWith('- **Worked example:**')),
      ...lines.filter((line) => line.startsWith('- **Check understanding / practice:**')),
      ...lines.filter((line) => line.startsWith('- **Summary:**')),
    ];
    expect(verbatim).toHaveLength(13);
    for (const line of verbatim) expect(text.split('\n'), line.slice(0, 40)).toContain(line);
  });

  it('keeps the protections of the baseline method', () => {
    for (const phrase of [
      'withhold all solution guidance until the authorized reveal after all required stops',
      'Never invent misconceptions, claim frequency or attribute a mistake or reply to the learner.',
      'A worked example never replaces a definition.',
      'Respect definition-first order.',
      "An added diagram must be mathematically equivalent to the book's content and introduces no problem, data, method or claim.",
      'Never attribute your own example or diagram to the book.',
      'Keep all hypotheses, domain and equivalence conditions and special cases.',
    ])
      expect(text, phrase).toContain(phrase);
  });

  it('keeps the old humor timing rule only for earlier attempts', () => {
    expect(text.includes('keep a playful observation until the idea has landed')).toBe(
      !whiteboardInstructionFeatures(profile)!.naturalHumor,
    );
  });
  it('carries the teaching moves with every limit', () => {
    const shared = whiteboardInstructionFeatures(profile)!.naturalHumor;
    for (const phrase of [
      "why a construction or transformation helps, never before the learner's own attempt",
      'Address a real risk of error or doubt where it arises.',
      'Link each symbol to its meaning in the approved context',
      'an independent try only on a step that carries a hold',
      'Add no extra quiz',
    ])
      expect(text, phrase).toContain(phrase);
    for (const phrase of [
      'each only where it fits and never as a quota',
      'reassure before a long definition or proof without calling it easy',
      'call back only to a line that was said earlier',
      'No simulated learner reply, no praise of an unseen answer, no unnecessary disclaimer.',
      'Address the class without assuming who is listening.',
      'Avoid filler, forced questions, artificial transitions and mere recitation.',
    ])
      expect(text.includes(phrase), phrase).toBe(!shared);
    // No form of address that assumes the audience, and no quota of any kind.
    expect(text).not.toContain('يا شباب');
    expect(text).not.toMatch(/at least (?:one|two|\d+) (?:joke|playful|question)/i);
  });

  // Phase 5: drawing guidance belongs to a drawing profile only. Every rule names its
  // fallback, and no rule makes a drawing required.
  it('carries the drawing rules, the colour meanings and each fallback only when it draws', () => {
    const drawing = [
      'Figures: draw natively, one meaningful part at a time, only when the source text states every relationship, label and marking.',
      'or a drawing would not fit readably, use the approved image: point at the whole and name its parts aloud',
      'If an image is cut or carries foreign text, draw a schematic only when the text specifies it; otherwise use the image as it is and never guess a missing label.',
      'Unsure of geometry: no focus.',
      'A missing drawing is never an error.',
      'blue for the part under discussion, with its label',
      'green for an established result, with a box or a written «إذن»',
      'red only for a wrong line or a warning, with a written «خطأ» or «انتبه»',
      'gray for an auxiliary construction, dashed',
      'recolour by erasing and redrawing under a new id',
      'mark an angle with a short path arc and a label, equal sides with two short line ticks',
      'Write a statement box once and refer to it later.',
    ];
    const draws = whiteboardInstructionFeatures(profile)!.drawing;
    for (const phrase of drawing)
      if (draws) expect(text, phrase).toContain(phrase);
      else expect(text, phrase).not.toContain(phrase);
    // Only the five existing colours, and no count of drawings.
    expect(text).not.toMatch(/\b(?:orange|purple)\b/i);
    expect(text).not.toMatch(/at least (?:one|two|\d+) (?:drawing|figure|diagram)/i);
  });

  // Phase 6 (plan rule L20): only the sentence about extra stops is narrowed, and only
  // for a profile with thinking stops. The check role keeps its own prohibition.
  it('allows one optional thinking stop only when the profile has thinking stops', () => {
    const original = 'Add no extra quiz, stop or unvalidated guided practice.';
    // Owner decision (code review fix CR-02): the baseline sentence stays whole. The one
    // exception is named for an explanation without a learner task, and an episode with
    // an assigned task is told to keep that task's stops and add no prediction stop. The
    // earlier wording («no stop except…») also read as a limit on required stops.
    const exception =
      original +
      " One exception: an explanation with no learner task may hold one optional ungraded thinking stop at a real decision; the question ends its step and its result is neither said nor drawn before the stop. An episode with an assigned task keeps that task's stops and adds no prediction stop: the complete question, givens and figure come before the learner's turn, every hint, method and solution after it. On a protected item nothing goes beyond the book task.";
    expect(baseline.split(original)).toHaveLength(2);
    if (whiteboardInstructionFeatures(profile)!.thinkingStops) {
      expect(text.split(exception)).toHaveLength(2);
      expect(text.split(original)).toHaveLength(2);
      expect(text).not.toContain('and no stop except');
      // The paragraph is outside the role bullets, so every role reads both halves.
      const role = text.slice(text.indexOf('### Role'));
      expect(role.indexOf(exception)).toBeLessThan(role.indexOf('- **Explanation:**'));
    } else {
      expect(text.split(original)).toHaveLength(2);
      expect(text).not.toContain('optional thinking stop');
    }
    expect(text).toContain(
      'Where permitted, you may invite non-quiz participation, ask for a rhetorical prediction or phrase one natural pause before a reveal.',
    );
    expect(text).toContain('Add no extra question, pause or activity.');
    expect(text).not.toMatch(/at least (?:one|two|\d+) (?:stop|prediction)/i);
  });

  it('reaches the Writer for its own profile only, and never a recovery input', () => {
    const added = text.split('\n').filter((line) => !baseline.split('\n').includes(line));
    expect(added.length).toBeGreaterThan(0);
    const own = teach({ profile }).boardMathMethod;
    const marker = added.find((line) => own.includes(line));
    expect(marker).toBeDefined();
    for (const recovery of ['v2', 'r2', 'r3'] as const)
      expect(teach({ profile, recovery }).boardMathMethod).not.toContain(marker);
    expect(teach({}).boardMathMethod).not.toContain(marker);
  });

  it('selects one role bullet, as the baseline method does', () => {
    const own = teach({ profile, role: 'worked_example' }).boardMathMethod;
    expect(own).toContain('**Worked example:**');
    expect(own).not.toContain('**Explanation:**');
    expect(own).not.toContain('**Summary:**');
  });

  it.each(['missing', 'damaged'])(
    'falls back to the approved baseline method when its file is %s',
    (problem) => {
      const warn = vi.fn();
      const real = loader.loadPromptAsset;
      vi.spyOn(loader, 'loadPromptAsset').mockImplementation((path, ...rest) => {
        if (!path.endsWith(file)) return real(path, ...rest);
        if (problem === 'missing') throw new Error('ENOENT');
        return text + '\nAn unapproved line.';
      });
      const result = teach({ profile, warn });
      expect(warn).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledWith('WB_MATH_METHOD_UNAVAILABLE', {
        reason: problem === 'missing' ? 'missing' : 'digest_mismatch',
        asset: file,
      });
      expect(result.boardMathMethod).toBe(teach({}).boardMathMethod);
      expect(result.boardMathMethod).not.toContain('An unapproved line.');
    },
  );
});

// Code review fixes CR-05 and CR-09: one eligibility rule in the Writer, and every safe
// fallback is said once in the log, with a code and a reason only.
describe('a profile that cannot apply, and a fallback that is taken', () => {
  type Overrides = Partial<Parameters<typeof whiteboardTeaching>[1]>;
  const run = (
    profile: string | undefined,
    overrides: Overrides = {},
    scene: Record<string, unknown> = {},
  ) => {
    const warn = vi.fn();
    const result = whiteboardTeaching(
      {
        id: 'outline',
        title: 'المتباينات في المثلث',
        order: 2,
        description: 'Explains the idea',
        keyPoints: [],
        type: 'whiteboard-episode',
        teachingRole: 'explanation',
        teachingSkills: { classification: 'instructional', primary },
        ...scene,
      } as never,
      {
        episodeId: 'episode',
        language: 'ar-SA',
        subjectCode: 'MATH',
        logger: { ...noopGenerationLogger, warn },
        resolvedSkills: [{ ...primary, definition }],
        whiteboardInstructionProfile: profile,
        flowContext: {
          teachingModelKey: 'g5',
          teachingModelVersion: 'g5.v16',
          stageKey: 'outcome_visual_explanations',
          flowIndex: 1,
          instructions: 'Teach the concept.',
        },
        ...overrides,
      },
    );
    return { result, warn, codes: warn.mock.calls.map(([code]) => code as string) };
  };
  const teaching = (result: ReturnType<typeof whiteboardTeaching>) =>
    (result as unknown as Record<string, unknown>).mathBoardTeaching === true;

  it('applies to an eligible lesson quietly, and to its structural scenes too', () => {
    const own = run('math-board-3');
    expect(teaching(own.result)).toBe(true);
    expect(own.codes).toEqual([]);
    // An opener has no primary Skill of its own. The lesson's Skills still resolve.
    const opener = run(
      'math-board-3',
      {},
      { teachingRole: 'orientation', teachingSkills: undefined },
    );
    expect(teaching(opener.result)).toBe(true);
    expect(opener.codes).toEqual([]);
  });

  it.each([
    ['no resolved Skills', { resolvedSkills: [] }],
    ['Skills absent', { resolvedSkills: undefined }],
    ['another version', { resolvedSkills: [{ ...primary, version: 'v5', definition }] }],
    ['another body', { resolvedSkills: [{ ...primary, definition: definition + '\nEdited.' }] }],
  ] as [string, Overrides][])('reads the baseline and says so with %s', (_, overrides) => {
    const plain = run(undefined, overrides);
    const labelled = run('math-board-3', overrides);
    expect(teaching(labelled.result)).toBe(false);
    expect(labelled.result).toEqual(plain.result);
    expect(labelled.codes).toContain('WB_INSTRUCTION_PROFILE_INELIGIBLE');
    expect(labelled.warn).toHaveBeenCalledWith('WB_INSTRUCTION_PROFILE_INELIGIBLE', {
      reason: 'lesson_skill',
    });
  });

  it.each([
    ['another subject', { subjectCode: 'PHYSICS' }],
    ['a subject code not in its stored form', { subjectCode: 'math' }],
    ['an absent subject', { subjectCode: undefined }],
    [
      'another model version',
      {
        flowContext: {
          teachingModelKey: 'g5',
          teachingModelVersion: 'g5.v15',
          stageKey: 'outcome_visual_explanations',
          flowIndex: 1,
          instructions: 'Teach the concept.',
        },
      },
    ],
  ] as [string, Overrides][])('reads the baseline quietly on %s', (_, overrides) => {
    const plain = run(undefined, overrides);
    const labelled = run('math-board-3', overrides);
    expect(teaching(labelled.result)).toBe(false);
    expect(labelled.result).toEqual(plain.result);
    // A healthy lesson a profile was never meant for: nothing is logged about it.
    expect(labelled.codes.filter((code) => code.startsWith('WB_INSTRUCTION_PROFILE'))).toEqual([]);
  });

  it('says an unknown label once and reads the baseline', () => {
    const unknown = run('math-board-999');
    expect(unknown.result).toEqual(run(undefined).result);
    expect(unknown.warn).toHaveBeenCalledWith('WB_INSTRUCTION_PROFILE_UNKNOWN', {});
    expect(run(undefined).codes).toEqual([]);
    expect(run('math-board-0').codes).toEqual([]);
  });

  it('says when the pinned Skill resolved with another body, for any attempt', () => {
    const edited = { resolvedSkills: [{ ...primary, definition: definition + '\nEdited.' }] };
    const plain = run(undefined, edited);
    expect(plain.result.boardMathMethod).toBe('');
    expect(plain.warn).toHaveBeenCalledWith('WB_MATH_METHOD_UNAVAILABLE', { reason: 'skill_body' });
    // A healthy lesson says nothing.
    expect(run(undefined).codes).toEqual([]);
  });

  it('separates humor from role limits without removing academic or sacred text rules', () => {
    for (const teachingRole of [
      'explanation',
      'worked_example',
      'check_understanding',
      'summary',
    ]) {
      const { result, codes } = run('math-board-4', {}, { teachingRole });
      expect(result.unifiedTeacher).toBe(true);
      expect(result.v16ContextBoundariesText).not.toContain('Humor that is imagined');
      expect(result.teacherBehavior).toContain('Nothing playful or imagined beside');
      expect(result.v16ContextBoundariesText).toContain(
        'Never invent dialogue with a real scientist',
      );
      expect(codes).toEqual([]);
    }
  });

  describe('the analogy clause of the shared rule', () => {
    const literal = 'said as an analogy, with the point where it stops being true,';
    const narrowed =
      'said as an analogy, with the point where it stops being true when a real misunderstanding is likely,';
    const boundaries = (text: string) =>
      vi.spyOn(contextBoundaries, 'episodeContextBoundaries').mockReturnValue(text);

    it('is narrowed quietly when it is there exactly once', () => {
      const own = run('math-board-1');
      expect(own.result.v16ContextBoundariesText).toContain(narrowed);
      expect(own.codes).toEqual([]);
    });

    it('is said when it is missing with no word left to hint at it', () => {
      // The whole clause is gone: not even the word «analogy» remains.
      boundaries('After the definition one qualitative real use is allowed.');
      const own = run('math-board-1');
      expect(own.result.v16ContextBoundariesText).toBe(
        'After the definition one qualitative real use is allowed.',
      );
      expect(own.warn).toHaveBeenCalledOnce();
      expect(own.warn).toHaveBeenCalledWith('WB_PROFILE_LITERAL_SKIPPED', {
        rule: 'analogy',
        found: 0,
      });
    });

    it('is said when it is there twice, and the rule stays as dispatched', () => {
      const doubled = `One analogy ${literal} and another ${literal} are allowed.`;
      boundaries(doubled);
      const own = run('math-board-1');
      expect(own.result.v16ContextBoundariesText).toBe(doubled);
      expect(own.warn).toHaveBeenCalledWith('WB_PROFILE_LITERAL_SKIPPED', {
        rule: 'analogy',
        found: 2,
      });
    });

    it('stays quiet on a role that never had it', () => {
      for (const teachingRole of ['worked_example', 'check_understanding', 'summary']) {
        const own = run('math-board-1', {}, { teachingRole });
        expect(own.result.v16ContextBoundariesText).not.toContain(narrowed);
        expect(own.codes, teachingRole).toEqual([]);
      }
    });

    it('is never touched without a profile, so the baseline text and log are as before', () => {
      boundaries('After the definition one qualitative real use is allowed.');
      const plain = run(undefined);
      expect(plain.codes).toEqual([]);
    });
  });

  it('logs codes and short reasons only: no text, no path, no id of the lesson', () => {
    const real = loader.loadPromptAsset;
    vi.spyOn(loader, 'loadPromptAsset').mockImplementation((path, ...rest) => {
      if (path.endsWith('mathematics-v6-math-board-3.md'))
        throw new Error('ENOENT: /private/secret/path/mathematics-v6-math-board-3.md');
      return real(path, ...rest);
    });
    const { warn, result } = run('math-board-3');
    expect(result.boardMathMethod).toBe(run(undefined).result.boardMathMethod);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toBe(
      JSON.stringify([
        [
          'WB_MATH_METHOD_UNAVAILABLE',
          { reason: 'missing', asset: 'mathematics-v6-math-board-3.md' },
        ],
      ]),
    );
    expect(logged).not.toMatch(/secret|ENOENT|المتباينات|Teach the concept|outline|episode/);
  });
});
