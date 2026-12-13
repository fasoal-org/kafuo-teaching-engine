/**
 * g5.v16 derivation proof and diff ledger (GTP DG2, prep doc §1.5). Every g5.v16 cell of the
 * committed effective-instruction snapshot (`tests/fixtures/effective-instructions`, written
 * by `effective-instruction-inventory.test.ts` with the g5.v16 write scope only) is compared
 * with its g5.v15 cell after replacing the version string `g5.v16` → `g5.v15`.
 *
 * At C0 g5.v16 is g5.v15 exactly, except the lecture board (owner O-3 / d-10, BIOLOGY by
 * d-13): the narration system prompt of a board slide (explanation, worked example, check
 * solution) on a board subject carries the board section. From C1 on this file is the
 * ledger: every other difference is named by its checkpoint id, appears only in the cells
 * that entry selects, and is exactly that entry's text change.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { V16_ADDED_TEX_SYMBOLS } from '@/packages/@openmaic/generation/src/board-tex-v16';
import { kafuoTeacherIdentityFor } from '@/packages/@openmaic/generation/src/teacher-identity';
import { contextBoundariesFor } from '@/packages/@openmaic/generation/src/context-boundaries';
import {
  PACKAGE_REVIEW_SYSTEM_V12,
  PACKAGE_REVIEW_SYSTEM_V16,
} from '@/lib/server/teaching-package/package-review-prompt';

import { cellText, readSnapshot } from './effective-instructions/inventory';

const snapshot = readSnapshot();
/**
 * GT-12 (challenge 2): the g5.v16 persona recipients (`pi/g5.v16/…`, `tutor/g5.v16/…`) have
 * no g5.v15 cell (every pinned version renders the version-independent `all/` prompt); they
 * derive from their `all/` cell by the persona ledger entry below, not from g5.v15.
 */
const PERSONA_FAMILIES = ['pi', 'tutor'];
const isPersonaKey = (key: string) => PERSONA_FAMILIES.includes(key.split('/')[0] ?? '');
const V16_KEYS = Object.keys(snapshot.manifest.cells).filter(
  (key) => key.split('/')[1] === 'g5.v16' && !isPersonaKey(key),
);
const PERSONA_KEYS = Object.keys(snapshot.manifest.cells).filter(
  (key) => key.split('/')[1] === 'g5.v16' && isPersonaKey(key),
);
const asV15 = (key: string) => key.replace('/g5.v16/', '/g5.v15/');
const normalized = (text: string) => text.split('g5.v16').join('g5.v15');

/** One ledger entry: which cells it may change, and how it turns g5.v15 text into g5.v16. */
interface LedgerEntry {
  id: string;
  selects: (key: string) => boolean;
  /** Applies this entry's change to a g5.v15 cell (after earlier entries). */
  apply: (v15: string, key: string) => string;
}

const BOARD_SUBJECTS = ['MATH', 'PHYSICS', 'CHEMISTRY', 'BIOLOGY'];
const BOARD_ROLES = ['explanation-definition', 'worked-example', 'check-solution'];
const BOARD_HEADING = '## Lecture Whiteboard (this slide)';
/** The fixture plan's order of each board scene (`fixtureOutlines`). */
const BOARD_SCENE_ORDER: Record<string, number> = {
  'explanation-definition': 3,
  'worked-example': 4,
  'check-solution': 6,
};
/** Owner, 7 Dec 2026: the planner's whiteboard decision line, as the template carries it. */
const OUTLINE_TEMPLATE = readFileSync(
  join(process.cwd(), 'packages/@openmaic/generation/templates/requirements-to-outlines/system.md'),
  'utf8',
);
const BOARD_PLAN_LINE = OUTLINE_TEMPLATE.slice(
  OUTLINE_TEMPLATE.indexOf('{{#if v16BoardPlan}}') + '{{#if v16BoardPlan}}'.length,
  OUTLINE_TEMPLATE.indexOf('{{/if}}5. `quiz` scenes must include'),
);
/** GTP DG4-L5: the g5.v16 board snippet's heading (it follows the C0 board section). */
const BOARD_V16_HEADING = '### Board build order';
/** The g5.v16 board snippet as the template includes it (trimmed, then the separator). */
const BOARD_V16_SECTION = `${readFileSync(
  join(process.cwd(), 'packages/@openmaic/generation/snippets/slide-whiteboard-v16.md'),
  'utf8',
).trim()}\n\n---\n\n`;

/** GTP DG5 W1: the g5.v16 participation snippet as the template includes it. */
const PARTICIPATION_V16_SECTION = `${readFileSync(
  join(process.cwd(), 'packages/@openmaic/generation/snippets/slide-participation-v16.md'),
  'utf8',
).trim()}\n\n---\n\n`;

/** Challenge 2 (WB03–WB06, DG4 B.11 item 2): the g5.v16 visual-actions snippet. */
const VISUAL_ACTIONS_V16_SECTION = `${readFileSync(
  join(process.cwd(), 'packages/@openmaic/generation/snippets/slide-visual-actions-v16.md'),
  'utf8',
).trim()}\n\n---\n\n`;

/**
 * GT-05 (remediation, 5 Dec 2026): the participation snippet's key rules, as [DG5 W1 text,
 * GT-05 text]. A key never verifies itself (no «accepts its own answer»); the reasoning
 * challenge is deterministic first (WP4 row 9); an open written answer is acknowledged.
 */
const GT05_PARTICIPATION_CHANGES: ReadonlyArray<readonly [string, string]> = [
  [
    '| `reasoning_challenge` | a why or what-if question with an open answer | `graded` |',
    '| `reasoning_challenge` | a why or what-if question the learner answers by choosing or computing | `deterministic` |',
  ],
  [
    'The key must accept its own answer. An open written answer is `"evaluation": "graded"` with no `key`.',
    'A key is checked only when it is the approved answer of a book item on this slide, or the value of the one calculation the prompt states in full (for example «كم ناتج 15 ÷ 3؟»); any other activity is `"evaluation": "ack"` with no `key`. An open written answer is `"evaluation": "ack"` with no `key`.',
  ],
  [
    'a `step_completion` or a `guided_discovery` needs a deterministic key that accepts its own answer;',
    'a `step_completion` or a `guided_discovery` needs a checked key (an approved answer, or the calculation the prompt states), otherwise leave it out;',
  ],
];
/**
 * GTP fix-plan V1.1 C1 (K7): the participation snippet's binding rule, as [GT-05 text, C1
 * text]. The writer names the book item in `authority`; an open written answer to an item
 * whose guide gives a proof or a possible answer is graded through it; any other stays ack.
 */
const C1_PARTICIPATION_CHANGES: ReadonlyArray<readonly [string, string]> = [
  [
    'any other activity is `"evaluation": "ack"` with no `key`. An open written answer is `"evaluation": "ack"` with no `key`.',
    'any other activity is `"evaluation": "ack"` with no `key`. For a book item, name it in `"authority": { "source": "guide_item", "item": "1A" }` (its label as the slide shows it) and cite that label in the prompt or restate the item\'s own text; a `true_false` statement restates the book\'s own statement. An open written answer to a book item whose teacher guide gives a proof or a possible answer is `"evaluation": "graded"` with that `authority` and no `key`; any other open written answer is `"evaluation": "ack"` with no `key`.',
  ],
];
/**
 * GTP fix-plan V1.1 C4: the task semantics the writer copies from the book item (a form or a
 * rounding it states, never invented), and a non-terminating calculation's prompt-stated
 * rounding, as [C1 text, C4 text].
 */
const C4_PARTICIPATION_CHANGES: ReadonlyArray<readonly [string, string]> = [
  [
    'any other open written answer is `"evaluation": "ack"` with no `key`.',
    'any other open written answer is `"evaluation": "ack"` with no `key`. When the book item\'s own text asks for a written form or a rounding, copy it into the key: `"form"` (`math_expression`: `"expanded"`, `"factored"` or `"simplified"`; `numeric`: `"fraction"`, `"decimal"` or `"scientific"`) or `"decimals": 2, "rounding": "required"` (`"at_least"` when the item says at least); never add a form or a rounding the item does not state. A calculation with no finite decimal form states its rounding in the prompt (for example «كم ناتج 1 ÷ 3 مقربًا لأقرب جزء من مئة؟») and keys the rounded value with that `decimals`.',
  ],
];
/**
 * GTP fix-plan V1.1 D3 (M09): an option tag only where the option's own label states the
 * method or the link (recognition evidence), as [before, D3 text].
 */
const D3_PARTICIPATION_CHANGES: ReadonlyArray<readonly [string, string]> = [
  [
    'A `choice` activity carries `"options": [{ "label": "…", "value": "A" }, …]`.',
    'A `choice` activity carries `"options": [{ "label": "…", "value": "A" }, …]`. An option whose own label states a method of solving may carry `"tag": "strategy"`, and one whose own label states the link between two ideas `"tag": "connection"`; never tag an option whose label does not state it.',
  ],
];
/**
 * GTP fix-plan V1.1 C-review M1: a label that is only a number is cited with its word; an
 * open written answer restates the item, as [before, C-review text].
 */
const CREVIEW_M1_PARTICIPATION_CHANGES: ReadonlyArray<readonly [string, string]> = [
  [
    "cite that label in the prompt or restate the item's own text;",
    "cite that label in the prompt (a label that is only a number with its word: «السؤال 3», «تدرّب 3») or restate the item's own text;",
  ],
  [
    'is `"evaluation": "graded"` with that `authority` and no `key`;',
    'is `"evaluation": "graded"` with that `authority` and no `key`, and its prompt restates the item\'s own text;',
  ],
];
/**
 * GTP fix-plan V1.1 D1 (M08/M10): an optional rationale on a wrong option and an optional
 * conditional recheck right after a checked activity (no quota), as [before, D1 text].
 */
const D1_PARTICIPATION_CHANGES: ReadonlyArray<readonly [string, string]> = [
  [
    'never tag an option whose label does not state it.',
    'never tag an option whose label does not state it. A wrong option may carry `"rationale"`: one short sentence in the learner\'s language saying why that choice is wrong (the mistake it shows), never stating the right answer. Only where it truly helps, a checked activity may be followed DIRECTLY (no speech between) by one recheck: a second checked activity on the same idea with a new case, marked `"conditional": { "when": "incorrect" }`; it plays only after a wrong answer, so its prompt stands on its own, and it is never an `independent_application`, never `ack` and never followed by another recheck.',
  ],
];
/**
 * The participation section as DG5 W1 wrote it (the live snippet with D1, C-review M1, D3,
 * C4, C1 and GT-05 undone).
 */
const PARTICIPATION_V16_SECTION_DG5 = [
  ...D1_PARTICIPATION_CHANGES,
  ...CREVIEW_M1_PARTICIPATION_CHANGES,
  ...D3_PARTICIPATION_CHANGES,
  ...C4_PARTICIPATION_CHANGES,
  ...C1_PARTICIPATION_CHANGES,
  ...GT05_PARTICIPATION_CHANGES,
].reduce(
  (text, [before, after]) => replaceOnce(text, after, before, 'participation snippet'),
  PARTICIPATION_V16_SECTION,
);

/** GTP DG5 W1 (D-2): the quiz writer's typed-answer block, read from its template. */
const QUIZ_TEMPLATE = readFileSync(
  join(process.cwd(), 'packages/@openmaic/generation/templates/quiz-content/system.md'),
  'utf8',
);
const TYPED_ANSWERS_SECTION = QUIZ_TEMPLATE.slice(
  QUIZ_TEMPLATE.indexOf('{{#if v16TypedAnswers}}') + '{{#if v16TypedAnswers}}'.length,
  QUIZ_TEMPLATE.indexOf('{{/if}}## Design Principles'),
);

/**
 * The C0 board section a v16 cell carries: from its heading to the g5.v16 board snippet
 * (DG4-L5) or, without it, to the next `## Design` heading.
 */
function boardSectionOf(key: string): string {
  const v16 = normalized(cellText(snapshot, key) ?? '');
  const start = v16.indexOf(BOARD_HEADING);
  const design = v16.indexOf('## Design Requirements', start);
  const v16Board = v16.indexOf(BOARD_V16_HEADING, start);
  const end = v16Board >= 0 && v16Board < design ? v16Board : design;
  if (start < 0 || end < 0) throw new Error(`${key}: no board section`);
  return v16.slice(start, end);
}

/** `gen/<version>/<subject>/<recipient>[/<role>]/<part>` matched against a pattern. */
function isCell(key: string, want: { recipient: string; role?: string; part: string }): boolean {
  const parts = key.split('/');
  if (parts[0] !== 'gen') return false;
  const recipient = parts[3];
  const part = parts[parts.length - 1];
  const role = parts.length === 6 ? parts[4] : undefined;
  return (
    recipient === want.recipient &&
    part === want.part &&
    (want.role === undefined || role === want.role)
  );
}

/** `text` with `from` replaced by `to`; `from` must occur exactly once. */
function replaceOnce(text: string, from: string, to: string, key: string): string {
  const count = text.split(from).length - 1;
  if (count !== 1) throw new Error(`${key}: expected one "${from.slice(0, 60)}…", found ${count}`);
  return text.replace(from, () => to);
}

// C2 (DG2-WP2): register 4 and the Kafuo teacher identity.
const R3_LABEL = 'Server language policy ar-speech-register-3:';
const R4_LABEL = 'Server language policy ar-speech-register-4:';
const R3_SAUDI_CLAUSE =
  'No city-specific slang, jokes or exaggerated colloquial words, and no connector forced into every sentence.';
const R4_SAUDI_CLAUSE =
  'No city-specific slang or exaggerated colloquial words, and no connector forced into every sentence. Light educational humor is welcome where it serves the idea (a humorous analogy that says where it stops being true, a playful contrast, a relatable everyday moment, a callback to something said earlier in the lesson): it stays respectful and age-appropriate, never mocks a learner, a group, a region or a way of speaking, never touches a Quran verse, a hadith or a religious matter, never changes, blurs or exaggerates the scientific meaning, a value or a definition, never hints at an answer the learner has not yet attempted, and is left out wherever it would distract from a difficult step. Never force a joke or add one by habit; a lesson may have none.';
const MSA_NO_LATIN_LINE = '- Spoken text contains no Latin, Chinese or other non-Arabic script.';
const R4_MSA_HUMOR_LINE =
  '- Light educational humor in clear Modern Standard Arabic is allowed under the same limits: respectful, age-appropriate, never beside or about a Quran verse, a hadith or a religious matter, never changing the meaning of an example or a rule, and left out wherever it would distract.';
const LEGACY_NARRATOR =
  'You are an expert teacher at Kafuo, with deep subject knowledge and strong pedagogical expertise.';
const CANVAS_PERSONA_END = 'Slides should read as neutral, professional visual aids.';
const V16_IDENTITY = kafuoTeacherIdentityFor('g5.v16')!;

// C3a (DG2-WP3 Option A): the planner's teaching-intent tags and their narration rule.
const A2_LINE =
  "   - TEACHING INTENT (in `description`, never on the slide). Plan the lesson's curiosity and continuity as short tags at the end of a slide's description: `[open Q1: <the question in the learner's words>]` on the slide that raises a question the lesson will answer (the book's hook or «لماذا؟» question first); `[resolve Q1]` on the slide whose taught idea answers it; `[thread T1: <short label>]` on each slide that carries one running example or approved scenario, and `[resolve T1]` where it concludes; `[beat: reset]`, `[beat: participation]`, `[beat: humor]`, `[beat: breathing]` or `[beat: reveal]` only where that slide's content benefits; `[visual: <what the learner should notice>]` when the visual's purpose is not obvious. Every opened id is resolved on a later slide, on the closing slide at the latest. There is no quota: a lesson may carry no tag. A tag never adds content: a question comes from the book's units and a thread from the book or an approved context; a tag never names or hints at a checked answer. Tags go on slide outlines only, never on a quiz.";
const A3_SENTENCE =
  "Tag the opener's book hook question `[open Q1: …]` and the slide that answers it `[resolve Q1]`. ";
const A4_LINE =
  "- Planner's tags. If the planner's note carries `[open Qn: …]`, pose that question naturally and do not answer it on this slide. If it carries `[resolve Qn]`, answer the question explicitly and say that it answers the question asked earlier (for example «تذكرون سؤالنا في البداية؟»). If it carries `[thread Tn]`, continue the same example or scenario. A `[beat: …]` tag tells you what this moment is for; realise it only through what this slide teaches. Never read a tag aloud, and never mention the planner.";

// C-DEC05: the per-role context-boundaries line (implementer wording from rows D-1…D-F).
const BOUNDARIES_HEAD = '**Imagined framing and real-world context (this lesson):**';
const BOUNDARY_LINES = [
  'orientation',
  'explanation',
  'worked_example',
  'practice',
  'check_understanding',
  'summary',
  null,
].map((role) => `- ${contextBoundariesFor(role)}\n`);

const C8_LINE =
  "- A planned hook, analogy with its limit, humorous line, story beat, participation prompt or attention reset that carries this slide's idea is teaching, not filler. Filler is repetition, praise without content, and words that carry no idea.";

export const LEDGER: LedgerEntry[] = [
  {
    id: 'C0-board (O-3, d-10, d-13)',
    selects: (key) => {
      const [, , subject, recipient, role, part] = key.split('/');
      return (
        BOARD_SUBJECTS.includes(subject ?? '') &&
        recipient === 'narration' &&
        BOARD_ROLES.includes(role ?? '') &&
        part === 'system'
      );
    },
    // A replacer function: the board text holds `$` sequences a replacement string reads.
    apply: (v15, key) =>
      v15.replace('## Design Requirements', (heading) => `${boardSectionOf(key)}${heading}`),
  },
  {
    id: 'DG4-L5 board v16 snippet (build order, formation; WP5 lines from DG4-L6)',
    // The same board cells as C0: the g5.v16 snippet right after the C0 board section.
    selects: (key) => {
      const [, , subject, recipient, role, part] = key.split('/');
      return (
        BOARD_SUBJECTS.includes(subject ?? '') &&
        recipient === 'narration' &&
        BOARD_ROLES.includes(role ?? '') &&
        part === 'system'
      );
    },
    apply: (text, key) =>
      replaceOnce(
        text,
        '---\n\n## Design Requirements',
        `---\n\n${BOARD_V16_SECTION}## Design Requirements`,
        key,
      ),
  },
  {
    id: 'C1a (opener rule defers its length to the Flow)',
    // The orientation rule file serves the opener and the learning-map slide alike.
    selects: (key) =>
      isCell(key, { recipient: 'narration', role: 'orientation', part: 'user' }) ||
      isCell(key, { recipient: 'narration', role: 'learning-map', part: 'user' }),
    apply: (v15, key) =>
      replaceOnce(
        v15,
        '**For this slide:** About 4–6 sentences (roughly 20–35 seconds):',
        "**For this slide:** As long as the Teaching Model Flow's opener sets:",
        key,
      ),
  },
  {
    id: 'C1c (course context: first-page length from the Flow)',
    selects: (key) => isCell(key, { recipient: 'narration', role: 'orientation', part: 'user' }),
    apply: (v15, key) =>
      replaceOnce(
        v15,
        "Position: This is the FIRST page, the lesson's light intro: about 4–6 sentences (roughly 20–35 seconds), no course introduction.",
        "Position: This is the FIRST page, the lesson's light intro, as long as the Teaching Model Flow's opener sets; no course introduction.",
        key,
      ),
  },
  {
    id: 'C1b (narration template: opener length clause from the Flow)',
    selects: (key) => isCell(key, { recipient: 'narration', part: 'system' }),
    apply: (v15, key) =>
      replaceOnce(
        v15,
        'light lesson intro instead: about 4–6 sentences (roughly 20–35 seconds), naming the lesson',
        "light lesson intro instead: as long as the Teaching Model Flow's opener sets, naming the lesson",
        key,
      ),
  },
  {
    id: 'C8 (positive definition: teaching, not filler)',
    selects: (key) => isCell(key, { recipient: 'narration', part: 'system' }),
    apply: (v15, key) =>
      replaceOnce(
        v15,
        'fill time with praise. Vary your wording naturally.\n',
        `fill time with praise. Vary your wording naturally.\n${C8_LINE}\n`,
        key,
      ),
  },
  {
    id: 'C2 (planner user prompt: the opener poses the book hook)',
    selects: (key) => isCell(key, { recipient: 'planner', part: 'user' }),
    apply: (v15, key) =>
      replaceOnce(
        v15,
        "It never tells an opening story or the book's hook question (the lesson answers it later), never lists objectives",
        "It poses the book's own hook question or situation (the LESSON_OPENER unit) in the book's words, without answering it, and names in its description the slide that answers it. It never tells an opening story, never lists objectives",
        key,
      ),
  },
  {
    id: 'C2 (planner system prompt: the opener poses the book hook)',
    selects: (key) => isCell(key, { recipient: 'planner', part: 'system' }),
    apply: (v15, key) =>
      replaceOnce(
        v15,
        'at most one recall a unit states (no hook, no learning-objectives list',
        "at most one recall a unit states (the book's own hook question, posed and not answered; no learning-objectives list",
        key,
      ),
  },
  {
    id: 'C2 (planner system prompt: the classification contract poses the book hook too; review M1)',
    selects: (key) => isCell(key, { recipient: 'planner', part: 'system' }),
    apply: (v15, key) =>
      replaceOnce(
        replaceOnce(
          replaceOnce(
            v15,
            'and at most one recall — no hook, no objectives list, no invented big idea)',
            "and at most one recall — the book's own hook question, posed and not answered, no objectives list, no invented big idea)",
            key,
          ),
          'the one earlier idea the lesson needs — never a hook, an objectives list or an invented big idea — and it plans one simple visual.',
          "the one earlier idea the lesson needs — the book's own hook question, posed and not answered, and never an objectives list or an invented big idea — and it plans one simple visual.",
          key,
        ),
        "and one simple visual. It never tells an opening story or the book's hook question (the lesson answers it later), never lists objectives,",
        "and one simple visual. It poses the book's own hook question or situation in the book's words, without answering it (tagged `[open Q1: …]`, with `[resolve Q1]` on the slide that answers it). It never tells an opening story, never lists objectives,",
        key,
      ),
  },
  {
    id: 'C8f (trim keeps tagged lines)',
    selects: (key) => key.startsWith('trim/'),
    apply: (v15) =>
      `${v15} Keep every line that opens, carries or resolves a tagged question or thread.`,
  },
  {
    id: 'C2-register-4 (label, Saudi humor clause, MSA humor line)',
    selects: (key) => key.startsWith('gen/'),
    apply: (v15) => {
      const relabelled = v15.split(R3_LABEL).join(R4_LABEL);
      const saudi = relabelled.split(R3_SAUDI_CLAUSE).join(R4_SAUDI_CLAUSE);
      return saudi.split(MSA_NO_LATIN_LINE).join(`${MSA_NO_LATIN_LINE}\n${R4_MSA_HUMOR_LINE}`);
    },
  },
  {
    id: 'C2-identity (narrator line and canvas persona)',
    selects: (key) => key.startsWith('gen/'),
    apply: (v15) => {
      const narrator = v15.split(LEGACY_NARRATOR).join(V16_IDENTITY.core);
      const start = narrator.indexOf('Teacher Persona:\nName: ');
      if (start < 0) return narrator;
      const end = narrator.indexOf(CANVAS_PERSONA_END, start) + CANVAS_PERSONA_END.length;
      return `${narrator.slice(0, start)}Teacher Persona:\n${V16_IDENTITY.canvasPersona}${narrator.slice(end)}`;
    },
  },
  {
    id: 'C3a-A2 (planner system: the teaching-intent rule)',
    selects: (key) => isCell(key, { recipient: 'planner', part: 'system' }),
    apply: (text, key) =>
      replaceOnce(
        text,
        '\n5. `quiz` scenes must include `quizConfig`.',
        `\n${A2_LINE}\n5. \`quiz\` scenes must include \`quizConfig\`.`,
        key,
      ),
  },
  {
    id: 'C3a-A3 (planner user: tag the opener hook and its answer)',
    selects: (key) => isCell(key, { recipient: 'planner', part: 'user' }),
    apply: (text, key) =>
      replaceOnce(
        text,
        'the slide that answers it. It never tells an opening story,',
        `the slide that answers it. ${A3_SENTENCE}It never tells an opening story,`,
        key,
      ),
  },
  {
    id: 'C3a-A4 (narration: realise the planner tags)',
    selects: (key) => isCell(key, { recipient: 'narration', part: 'system' }),
    apply: (text, key) => replaceOnce(text, `${C8_LINE}\n`, `${C8_LINE}\n${A4_LINE}\n`, key),
  },
  {
    id: 'C-DEC05 block (owner d-8: DEC-05 rows D-1…D-F, one line per slide role)',
    selects: (key) => isCell(key, { recipient: 'narration', part: 'system' }),
    apply: (text, key) => {
      const v16 = normalized(cellText(snapshot, key) ?? '');
      const start = v16.indexOf(`${A4_LINE}\n- ${BOUNDARIES_HEAD}`);
      if (start < 0) throw new Error(`${key}: no context-boundaries line`);
      const lineStart = start + A4_LINE.length + 1;
      const line = v16.slice(lineStart, v16.indexOf('\n', lineStart) + 1);
      expect(BOUNDARY_LINES, key).toContain(line);
      return replaceOnce(text, `${A4_LINE}\n`, `${A4_LINE}\n${line}`, key);
    },
  },
  {
    id: 'C-DEC05 R-5 (the opener rule allowance)',
    selects: (key) =>
      isCell(key, { recipient: 'narration', role: 'orientation', part: 'user' }) ||
      isCell(key, { recipient: 'narration', role: 'learning-map', part: 'user' }),
    apply: (text, key) =>
      replaceOnce(
        text,
        'invented stories, values or examples, and any list of objectives or vocabulary.',
        'invented stories, values or examples beyond what the opener rule allows, and any list of objectives or vocabulary.',
        key,
      ),
  },
  {
    id: 'C-DEC05 R-6/R-7 (transition wording, where the scene has that transition)',
    selects: (key) => key.startsWith('gen/') && key.split('/')[3] === 'narration',
    apply: (text) =>
      text
        .split(
          'Keep it scientifically correct and add no fact, value or story the source does not give.',
        )
        .join(
          'Keep it scientifically correct and add no fact, value or story the source does not give, except the one everyday use the opener rule allows.',
        )
        .split('never invent motivation or repeat')
        .join(
          'never invent motivation beyond one qualitative real use the context rules allow or repeat',
        ),
  },
  {
    id: 'DG5 W1 participation snippet (WP4 pattern table, ack never judged, key and pause shapes, MATH v6)',
    // Every narration system prompt, after the board sections (when present).
    selects: (key) => isCell(key, { recipient: 'narration', part: 'system' }),
    apply: (text, key) =>
      replaceOnce(
        text,
        '## Design Requirements',
        `${PARTICIPATION_V16_SECTION_DG5}## Design Requirements`,
        key,
      ),
  },
  {
    id: 'GT-05 participation key authority (no self-verifying key; reasoning challenge deterministic first; open answer ack)',
    selects: (key) => isCell(key, { recipient: 'narration', part: 'system' }),
    apply: (text, key) =>
      GT05_PARTICIPATION_CHANGES.reduce(
        (current, [before, after]) => replaceOnce(current, before, after, key),
        text,
      ),
  },
  {
    id: 'GTP fix-plan V1.1 C1 participation binding (authority names the book item; a guide-bound open answer is graded)',
    selects: (key) => isCell(key, { recipient: 'narration', part: 'system' }),
    apply: (text, key) =>
      C1_PARTICIPATION_CHANGES.reduce(
        (current, [before, after]) => replaceOnce(current, before, after, key),
        text,
      ),
  },
  {
    id: 'GTP fix-plan V1.1 C4 task semantics (form and rounding copied from the book item; prompt-stated calculation rounding)',
    selects: (key) => isCell(key, { recipient: 'narration', part: 'system' }),
    apply: (text, key) =>
      C4_PARTICIPATION_CHANGES.reduce(
        (current, [before, after]) => replaceOnce(current, before, after, key),
        text,
      ),
  },
  {
    id: 'GTP fix-plan V1.1 D3 recognition evidence (a choice option tagged strategy or connection only where its own label states it)',
    selects: (key) => isCell(key, { recipient: 'narration', part: 'system' }),
    apply: (text, key) =>
      D3_PARTICIPATION_CHANGES.reduce(
        (current, [before, after]) => replaceOnce(current, before, after, key),
        text,
      ),
  },
  {
    id: 'GTP fix-plan V1.1 C-review M1 citation (a number label with its word; an open answer restates the item)',
    selects: (key) => isCell(key, { recipient: 'narration', part: 'system' }),
    apply: (text, key) =>
      CREVIEW_M1_PARTICIPATION_CHANGES.reduce(
        (current, [before, after]) => replaceOnce(current, before, after, key),
        text,
      ),
  },
  {
    id: 'GTP fix-plan V1.1 D1 adaptive teaching (an optional wrong-option rationale; an optional conditional recheck right after a checked activity, no quota)',
    selects: (key) => isCell(key, { recipient: 'narration', part: 'system' }),
    apply: (text, key) =>
      D1_PARTICIPATION_CHANGES.reduce(
        (current, [before, after]) => replaceOnce(current, before, after, key),
        text,
      ),
  },
  {
    id: 'Challenge 2 WB03–WB06 visual actions (spotlight/laser target, annotate, reveal; no anchor; DG4 B.11 item 2)',
    // Every narration system prompt, right after the participation section.
    selects: (key) => isCell(key, { recipient: 'narration', part: 'system' }),
    apply: (text, key) =>
      replaceOnce(
        text,
        '## Design Requirements',
        `${VISUAL_ACTIONS_V16_SECTION}## Design Requirements`,
        key,
      ),
  },
  {
    id: 'DG5 W1 typed answers (quiz writer: numeric, math_expression, true_false keys; D-2)',
    selects: (key) => isCell(key, { recipient: 'quiz-writer', part: 'system' }),
    apply: (text, key) =>
      replaceOnce(
        text,
        '## Design Principles',
        `${TYPED_ANSWERS_SECTION}## Design Principles`,
        key,
      ),
  },
  {
    id: 'C5 (reviewer: package-review-v16 rubric, S4 humor line, AP1-AP5, v16 schema)',
    selects: (key) => key === 'reviewer/g5.v16/system',
    apply: (text, key) => {
      expect(text, key).toBe(PACKAGE_REVIEW_SYSTEM_V12);
      return PACKAGE_REVIEW_SYSTEM_V16;
    },
  },
  {
    id: 'Board plan (owner, 7 Dec 2026): the planner decides the whiteboard, as a `[board: …]` tag',
    // Board subjects only: the planner's system prompt gains the decision line.
    selects: (key) =>
      BOARD_SUBJECTS.includes(key.split('/')[2] ?? '') &&
      isCell(key, { recipient: 'planner', part: 'system' }),
    apply: (text, key) =>
      replaceOnce(
        text,
        '5. `quiz` scenes must include `quizConfig`.',
        `${BOARD_PLAN_LINE}5. \`quiz\` scenes must include \`quizConfig\`.`,
        key,
      ),
  },
  {
    id: 'Board plan (owner, 7 Dec 2026): the fixture plan chooses the board on its three board scenes',
    // The narration reads the planner's note with its tags: the board scenes' own user
    // prompt carries the plan's `[board: …]` (the C0 board section, read from the cell,
    // carries the command the tag turns the offer into).
    selects: (key) => {
      const [, , subject, recipient, role, part] = key.split('/');
      return (
        BOARD_SUBJECTS.includes(subject ?? '') &&
        recipient === 'narration' &&
        BOARD_ROLES.includes(role ?? '') &&
        part === 'user'
      );
    },
    apply: (text, key) => {
      const role = key.split('/')[4]!;
      const planned = `خطة المشهد ${BOARD_SCENE_ORDER[role]} (${role}).`;
      if (!text.includes(planned)) throw new Error(`${key}: the scene's plan note is missing`);
      return text.split(planned).join(`${planned} [board: خطوات المثال]`);
    },
  },
];

describe('g5.v16 derivation (C0) and diff ledger', () => {
  it('has exactly the g5.v15 cells, one for one', () => {
    const v15 = Object.keys(snapshot.manifest.cells)
      .filter((key) => key.split('/')[1] === 'g5.v15')
      .sort();
    expect(V16_KEYS.length).toBeGreaterThan(0);
    expect(V16_KEYS.map(asV15).sort()).toEqual(v15);
  });

  it('every g5.v16 cell is its g5.v15 cell with only the ledger entries applied', () => {
    for (const key of V16_KEYS) {
      const v15 = cellText(snapshot, asV15(key))!;
      const expected = LEDGER.reduce(
        (text, entry) => (entry.selects(key) ? entry.apply(text, key) : text),
        v15,
      );
      expect(normalized(cellText(snapshot, key)!), key).toBe(expected);
    }
  });

  it('every ledger entry changes at least one cell (no stale entry)', () => {
    for (const entry of LEDGER) {
      const changed = V16_KEYS.filter(
        (key) =>
          entry.selects(key) &&
          normalized(cellText(snapshot, key)!) !== cellText(snapshot, asV15(key)),
      );
      expect(changed.length, entry.id).toBeGreaterThan(0);
    }
  });

  it('review M1: no g5.v16 planner prompt both poses the book hook and forbids it', () => {
    const forbids = [
      "or the book's hook question (the lesson answers it later)",
      'no hook,',
      'never a hook,',
      '(no hook',
    ];
    for (const key of V16_KEYS.filter(
      (k) =>
        isCell(k, { recipient: 'planner', part: 'system' }) ||
        isCell(k, { recipient: 'planner', part: 'user' }),
    )) {
      const text = cellText(snapshot, key)!;
      for (const phrase of forbids) expect(text, `${key}: ${phrase}`).not.toContain(phrase);
    }
    // The pinned g5.v15 planner keeps today's "no hook" wording.
    expect(cellText(snapshot, 'gen/g5.v15/MATH/planner/system')).toContain('never a hook,');
  });

  it('C1 precondition: the opener narration reads the lesson_opener Flow entry', () => {
    // C1 hands the opener's length to the Flow, so the opener slide's narration must
    // receive the `lesson_opener` entry in full (`flowInstructionsForRole` keeps the whole
    // text for `orientation`). The Backend half (`test_g5_v16_flow.py`) asserts that entry
    // carries the Flow's "about 5–7 sentences (roughly 25–40 seconds)".
    for (const subject of ['MATH', 'PHYSICS', 'ARABIC']) {
      const text = cellText(snapshot, `gen/g5.v16/${subject}/narration/orientation/system`)!;
      expect(text).toContain('Flow position:  lesson_opener');
      expect(text).toContain('Teach the lesson_opener position.');
    }
  });

  it('GT-12 persona ledger entry: each g5.v16 Pi and Stage Help cell is its all/ cell with only the teacher identity applied', async () => {
    const { getDefaultAgents } = await import('@/lib/orchestration/registry/store');
    const identity = kafuoTeacherIdentityFor('g5.v16')!;
    const agents = new Map(getDefaultAgents().map((agent) => [agent.id, agent]));
    expect(PERSONA_KEYS.sort()).toEqual(
      [
        ...[...agents.keys()].flatMap((id) => [
          `pi/g5.v16/child/${id}`,
          `pi/g5.v16/native-child/${id}`,
        ]),
        'tutor/g5.v16/stage-help',
      ].sort(),
    );
    let swapped = 0;
    for (const key of PERSONA_KEYS.filter((k) => k.startsWith('pi/'))) {
      const [, , kind, id] = key.split('/');
      const today = cellText(snapshot, `all/pi/${kind}/${id}`)!;
      const agent = agents.get(id!)!;
      // A teacher speaks as «معلم كفو» with the identity's live persona; a student is unchanged.
      const expected =
        agent.role === 'teacher'
          ? today
              .split(`You are ${agent.name}.\n${agent.persona}`)
              .join(`You are ${identity.liveName}.\n${identity.livePersona}`)
          : today;
      if (expected !== today) swapped += 1;
      expect(cellText(snapshot, key), key).toBe(expected);
    }
    expect(swapped).toBeGreaterThan(0);
    // Stage Help: the identity's live persona as its own system message right after the rules.
    const help = cellText(snapshot, 'all/tutor/stage-help')!;
    const rulesEnd = help.indexOf('\n\n[system]\n');
    expect(rulesEnd).toBeGreaterThan(0);
    expect(cellText(snapshot, 'tutor/g5.v16/stage-help')).toBe(
      `${help.slice(0, rulesEnd)}\n\n[system]\n${identity.livePersona}${help.slice(rulesEnd)}`,
    );
  });

  it('the C0 board section is the whiteboard snippet only', () => {
    const section = boardSectionOf('gen/g5.v16/BIOLOGY/narration/explanation-definition/system');
    expect(section.startsWith(BOARD_HEADING)).toBe(true);
    // Owner, 7 Dec 2026: the plan chose the board, so the writer is commanded, never offered.
    expect(section).toContain(
      'The lesson plan chose the whiteboard for this slide: خطوات المثال. You MUST work it step by step on a whiteboard while you speak.',
    );
    expect(section).not.toContain('you may work the example');
    expect(section.endsWith('\n\n---\n\n')).toBe(true);
    expect(section).not.toContain('## Design');
  });

  // Whiteboard corrections (owner, 7 Dec 2026): the planner and the writer are told the
  // limits the g5.v16 guard enforces. Both texts reach the cells through the two board
  // ledger entries above (the plan line and the g5.v16 board snippet are read from their
  // files), so this pins the sentences themselves, in g5.v16 cells only.
  it('whiteboard corrections: the plan line and the board snippet state what the board can draw', () => {
    expect(BOARD_PLAN_LINE).toContain('or a graph or a number line built in stages.');
    expect(BOARD_PLAN_LINE).toContain(
      'The board can draw only formulas, short text lines, small tables, straight lines or arrows and small point circles: add no board tag to a slide whose build needs anything else (a curve, a shape, a picture).',
    );
    expect(BOARD_PLAN_LINE).not.toContain('diagram');
    const writer = [
      'With a `region`, `x` and `y` are optional on a text, a formula or a table: leave them out and the drawing takes the next free place in its region.',
      'A formula is at most 160 characters.',
      'When a line needs any other symbol, write it in words with `wb_draw_text` or split it into shorter lines; never use a command that is not listed.',
      'An Arabic label with a formula is two drawings: `wb_draw_text` for the words, then `wb_draw_latex` for the formula beside or under it.',
      'Every table cell is a short string of at most 40 characters (`"8"`, never the number `8`); a table has at most 4 columns and 2–6 rows.',
    ];
    for (const sentence of writer) expect(BOARD_V16_SECTION).toContain(sentence);
    // Every symbol the g5.v16 grammar adds is offered by name, and nothing else is.
    for (const symbol of V16_ADDED_TEX_SYMBOLS) {
      expect(BOARD_V16_SECTION, symbol).toContain(`\\\\${symbol}`);
    }
    const planner = 'gen/g5.v16/MATH/planner/system';
    const narration = 'gen/g5.v16/MATH/narration/worked-example/system';
    expect(cellText(snapshot, planner)).toContain(BOARD_PLAN_LINE);
    expect(cellText(snapshot, narration)).toContain(BOARD_V16_SECTION);
    for (const key of [planner, narration]) {
      const v15 = cellText(snapshot, asV15(key))!;
      expect(v15, key).not.toContain('small point circles: add no board tag');
      expect(v15, key).not.toContain('A formula is at most 160 characters.');
    }
  });
});
