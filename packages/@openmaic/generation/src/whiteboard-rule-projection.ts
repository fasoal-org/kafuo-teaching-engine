import { createHash } from 'node:crypto';
import { loadPromptAsset } from './prompts/loader.js';
import type { SceneOutline } from './outline-types.js';
import type { ResolvedSkillDefinition } from './teaching-rules.js';

// R0 register, immutable SKILL.md line numbers (including six header lines).
// Match the complete body before removing anything. Unrecognised versions,
// changed definitions and supporting techniques retain their full instructions.
const bodies: Readonly<Record<string, string>> = {
  'mathematics-academic-teaching@v6':
    '589ba071ccab9d66dd8306b3d8362d663768e9d25111a80c1a9c818e8f886281',
  'physics-conceptual-teaching@v4':
    '19e9cb61626b6507a989041af5e1bcd52d0ffbecf1d357058920b6750de6f793',
  'chemistry-scientific-teaching@v5':
    'e1d4be5af6f259e4fb73c1f8b7c4f0cf090ec12e5bc6a67a71a8641b9859b7ee',
  'arabic-language-teaching@v1': 'e9f52c60c1288a0406553a46ab79ced54d3f9b87c019db1dffccb8d3d9bf687a',
  'biology-structured-teaching@v1':
    'aa8009407e8e50c033398418afb27ca07b2286812533e2956e44924905c892a9',
};

// Only the role bullets in the pinned primary are conditional. Keep
// unlabelled participation, closing caveats and neighbouring sections.
const roleNames: Partial<Record<NonNullable<SceneOutline['teachingRole']>, string>> = {
  explanation: 'explanation',
  example: 'worked_example',
  worked_example: 'worked_example',
  practice: 'check_understanding',
  check_understanding: 'check_understanding',
  summary: 'summary',
};

function selectRole(rows: string[], outline: SceneOutline) {
  const role = outline.teachingRole && roleNames[outline.teachingRole];
  if (!role) return;
  const header = rows.findIndex(
    (row) => row === '### Role' || row === '## 8. By scene role' || row === '## By slide role',
  );
  if (header < 0) return;
  for (let i = header + 1; i < rows.length; i++) {
    if (rows[i]!.startsWith('## ')) break;
    const label = rows[i]!.match(/^- \*\*(.+?):\*\*/)?.[1]
      ?.toLowerCase()
      .replace(' / practice', '')
      .replaceAll(' ', '_');
    if (!label || label === role || (label === 'transition' && outline.transition)) continue;
    if (label === 'transition' || Object.values(roleNames).includes(label)) {
      // Keep the old blank lines for exact replay. The new list has contiguous bullets.
      if (rows[header] === '### Role') rows.splice(i--, 1);
      else rows[i] = '';
    }
  }
}

function pinnedBody(skill: ResolvedSkillDefinition) {
  const body = skill.definition
    .replace(/\r\n/g, '\n')
    .replace(/^---\n[\s\S]*?\n---\n/, '')
    .trim();
  const expected = bodies[skill.skillId + '@' + skill.version];
  return expected && createHash('sha256').update(body).digest('hex') === expected
    ? body
    : undefined;
}

/** Whether a resolved Skill is one of the pinned versions with its approved body. */
export function hasApprovedBody(skill: ResolvedSkillDefinition): boolean {
  return pinnedBody(skill) !== undefined;
}

// The review document is not a registry entry. Only its approved board body
// ships with generation. Never pass it through v6's line-based projection.
const approvedMathDigest = 'ed15da4fac39987a5806835597bc3ec5e066b5e80093bee76cf52df9dfe48e7e';

// The owner-approved board text of each instruction profile revision, by asset file. Each
// has its own digest over the same trimmed, LF-normalised bytes the loader ships. A text
// that is missing or differs is never sent: the caller falls back to the method above.
const approvedProfileMethods: Readonly<Record<string, string>> = {
  'mathematics-v6-math-board-1.md':
    'bb23b1e7068a87c5392c799c28bd00caa98d838aa63c456af9d52babe2f0077f',
  'mathematics-v6-math-board-2.md':
    '53e61cbeab63eeb62ca9d883eb93441ef6433c8a28ee8bab561e0fcd4dc93b78',
  'mathematics-v6-math-board-3.md':
    'b858691aff8c996010224ec0cbbf8c7c12dcac97831622ee4252dcdfa9bec1cb',
  'mathematics-v6-math-board-4.md':
    'b8e73947bf4ff992a3bca454a6c3538b32facc1308d831cab165e2de135889eb',
};

export class MathMethodDigestMismatch extends Error {}

export function boardMathematicsMethod(
  primary: ResolvedSkillDefinition,
  scene?: SceneOutline,
  /** A profile's own board text asset. Absent → the approved baseline method. */
  profileAsset?: string,
): string {
  if (
    primary.skillId !== 'mathematics-academic-teaching' ||
    primary.version !== 'v6' ||
    !pinnedBody(primary)
  )
    return '';
  const text = loadPromptAsset(
    'templates/whiteboard-episode/' + (profileAsset ?? 'mathematics-v6.md'),
  ).replace(/\r\n/g, '\n');
  const approved = profileAsset
    ? Object.hasOwn(approvedProfileMethods, profileAsset)
      ? approvedProfileMethods[profileAsset]
      : undefined
    : approvedMathDigest;
  if (!approved || createHash('sha256').update(text).digest('hex') !== approved)
    throw new MathMethodDigestMismatch();
  const rows = text.split('\n');
  if (scene) selectRole(rows, scene);
  return rows
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function consolidateSkill(
  skill: ResolvedSkillDefinition,
  scene?: SceneOutline,
): ResolvedSkillDefinition {
  const body = pinnedBody(skill);
  if (!body) return skill;

  const rows = body.split('\n');
  const omit = (first: number, last = first) => rows.fill('', first - 7, last - 6);
  const edit = (line: number, value: string) => {
    rows[line - 7] = value;
  };
  const line = (n: number) => rows[n - 7]!;
  // Authority and curricular accuracy move to Scope and source.
  if (skill.skillId === 'mathematics-academic-teaching') {
    omit(11, 17);
    edit(22, line(22).split(' Never claim')[0]!);
    edit(
      23,
      line(23).replace(
        ', or say something was learned in an earlier grade unless the book says so',
        '',
      ),
    );
    omit(30, 31);
    edit(
      32,
      '- Use an approved diagram, example or boundary case when it clarifies the definition.',
    );
    omit(34);
    edit(
      48,
      '- Map givens and goal to textbook symbols or labels. Identify missing information and how to find it.',
    );
    edit(72, line(72).split(' Keep the textbook')[0]!);
    omit(73, 74);
    edit(
      80,
      '- **Worked example:** teach through the approved problem in section 5 order. Close with a transferable principle when useful.',
    );
    edit(
      81,
      '- **Check understanding / practice:** create no extra questions, pauses or activities.',
    );
    // Retain the final Writer instruction in the planning section. The
    // domain, foundation, plan and worked transformation rules stay intact.
    omit(86, 96);
    edit(97, line(97).slice(line(97).indexOf('When you write one scene')));
    omit(99, rows.length + 6);
    // Existing whiteboard exclusions in section 7.
    for (const clause of [
      ', and spread dense content across scenes rather than crowding one slide',
      'Give a map its own scene when its complexity needs it; ',
    ]) {
      const i = rows.findIndex((row) => row.includes(clause));
      if (i < 0) throw new Error('Unexpected mathematics visual guidance');
      rows[i] = rows[i]!.replace(clause, '').replace(
        "in the book's names. a map",
        "in the book's names. A map",
      );
    }
  } else {
    const chemistry = skill.skillId === 'chemistry-scientific-teaching';
    const physics = skill.skillId === 'physics-conceptual-teaching';
    omit(11, 15);
    if (chemistry) edit(16, '- ' + line(16).slice(line(16).indexOf('Read chemical')));
    else omit(16);
    omit(20, 22);
    edit(
      23,
      '- Any permitted illustration of your own must be correct, consistent with the book and never attributed to it.',
    );
    // Shared working and answer protection are in Learner tasks. Keep
    // subject-specific transfer, mistakes, checks and the method itself.
    if (physics || chemistry) {
      omit(28);
      edit(physics ? 52 : 39, '- Name the skill the example builds.');
      if (physics) {
        omit(34);
        omit(37, 38);
        omit(43);
        edit(
          49,
          line(49).replace(
            " Point with spotlight or laser only at elements in the slide's element list.",
            '',
          ),
        );
        omit(53, 56);
        omit(67, 68);
        omit(94);
      } else {
        omit(40, 42);
        omit(53, 54);
      }
    } else {
      omit(27);
      omit(36, 40);
      omit(49, 50);
    }
  }
  if (scene) selectRole(rows, scene);
  return {
    ...skill,
    definition: rows
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
  };
}

// Only exact g5.v16 clauses subsumed by the episode policy. Never
// truncate an unknown Flow between two guessed sentence boundaries.
const repeatedFlowClauses = [
  'Later slides of the same concept carry on directly without repeating the bridge, opening sentence or frame. Build only on what earlier slides actually taught, and never treat having seen an idea as having mastered it.',
  "Never add a step, case or method the cited book units do not support; explaining what the book's own content means is not an addition.",
  'use only the methods the cited book units use, and never bring in a method the book does not use.',
  "Each new term gets a definition box on the first slide that uses it: the term and the book's definition sentence, verbatim; a term the lesson relies on but the book never defines gets a one-line gloss the first time, and only then. Every supporting unit listed for this objective (something the book prints beside the lesson, for example a caution, a study tip, a real-life link, a main idea, a lab, an experiment, a critical-thinking question or a challenge problem) is taught where the book prints it; never skip one. Put a side note or definition on the slide of the element it explains, just before it is needed. A printed sidebar (a history note, a word's origin, a career link or a Vision 2030 link) is one short side note on the slide of the idea it is printed beside, said in a sentence or two from its printed text only, unless it prints its own questions;",
  "An everyday story is optional and only closes the slide as an application or the check question, and only when it fits the book's own example unchanged; when the example would have to change or the story would make no sense, tell no story.",
  "PHYSICS (this lesson's subject): teach the lesson's physics ideas, laws, examples and problems. Leave out the general information the book prints beside them: history timelines and the dates of discoveries, scientists' life stories, and prize news such as the Nobel Prize. Never put it on a slide or in the narration, even when it sits in the same content unit as a concept; teach that unit's concept only.",
  "On a check, practice or exercise slide nothing of this comes before the learner's attempt; after the solution, one sentence of callback or real use is allowed. Never a history-of-science claim (a name, a date, a discovery) the book does not print, and never an invented dialogue with a real scientist.",
];
export function consolidateFlow(text: string, explanation: boolean) {
  // The same analogy limits are already in the explanation boundary.
  if (explanation)
    text = text.replace(
      "After a concept's definition and the book's own figure or example (never before them), one analogy or personification said as an analogy, with the point where it stops being true, and one qualitative real-world use of the idea, scientifically valid and consistent with the book, are allowed, never with invented data; on the concept's later slides and at transitions, a labelled hypothetical («لو…») or a callback to an earlier labelled scenario, of one or two sentences, is allowed.",
      '',
    );
  text = text
    .replace(
      "Open the concept by saying in one or two sentences what the learner is about to learn and why it matters, using a reason the book gives or that follows from it. On that first slide of the concept: (1) bridge from what the learner already knows, in one sentence: the previous lesson's idea, and the same idea from an earlier grade only when the book says the learner met it there, never an earlier-grade claim the book does not make; (2) state the idea, rule or law as the book does within the first minute of narration, then what every term or symbol in it stands for and means, and how its parts relate; (3) the graph or picture is required and is never replaced by a story: the book's own figure for the concept or its first example, or, only when the book prints none, one drawn on the slide from the book's own example or data, pointed at part by part while saying what it shows and how to read it, with the book's own labels, values and notation; (4) show how to use it, step by step, on the book's own example or case.",
      "Bridge to the previous lesson's idea in one introductory sentence. Within the first minute state the concept, rule or law as printed. Explain each term and symbol and how the parts relate. Show the book's graph or picture for the concept or first example. Only if none is printed, draw from its example or data. Never substitute a story. Point out each part and explain how to read it using the book's labels, values and notation. Show each required use step by step on its example or case.",
    )
    .replace(
      'for an assigned task, state the task, the questions or the problem as the book prints them, then answers or solves each one step by step; for something the learner does',
      'For assigned supporting tasks follow Learner tasks above. For something the learner does',
    );

  for (const clause of repeatedFlowClauses) text = text.replace(clause, '');
  return text.trim();
}
