// Mathematics teaching experience plan (20 Dec 2026): the board text of each
// instruction profile. Each revision is a separate approved file with its own digest.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
    'eb2d6a140dfe28070f8887378b8725373d4d6055362d76326b5dccd1526cc9f2',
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

  // Phase 4: the moves are optional, and each carries its limit.
  it('carries the teaching moves with every limit', () => {
    for (const phrase of [
      'each only where it fits and never as a quota',
      'reassure before a long definition or proof without calling it easy',
      "say why a construction or transformation helps, never before the learner's own attempt",
      'Address a real risk of error or doubt where it arises.',
      'Link each symbol to its meaning in the approved context',
      'keep a playful observation until the idea has landed, never during a hard step or before a reveal',
      'call back only to a line that was said earlier',
      'invite an independent try only on a step that carries a hold',
      'No simulated learner reply, no praise of an unseen answer, no unnecessary disclaimer.',
      'Address the class without assuming who is listening.',
      'Avoid filler, forced questions, artificial transitions and mere recitation.',
      'Add no extra quiz',
    ])
      expect(text, phrase).toContain(phrase);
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
    const narrowed =
      'Add no extra quiz or unvalidated guided practice, and no stop except one optional thinking stop in an explanation where a prediction helps: the question ends its step, its result is neither said nor drawn before the stop, and on a protected item nothing goes beyond the book task.';
    expect(baseline.split(original)).toHaveLength(2);
    if (whiteboardInstructionFeatures(profile)!.thinkingStops) {
      expect(text.split(narrowed)).toHaveLength(2);
      expect(text).not.toContain(original);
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
