/**
 * Experiment C5.5 (owner, 1 Dec 2026): on g5.v13 the planner writes less, and the code fills
 * what it already knows — `languageDirective`, `id`, `order`, `teachingSkills` and, on a
 * book-part run, `teachingStage`. These goldens pin the planner prompt on both sides of the
 * switch: g5.v12 byte-identical to the code before the change, g5.v13 without the fields.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { buildOutlinePrompt } from '../src/outline-generator.js';
import type { SceneOutline } from '../src/outline-types.js';
import {
  bookPartPlannerContext,
  G5_V13_PLANNER_FLOW,
  PLANNER_REQUIREMENT,
  SUBJECT_SKILL_TEXT,
} from './fixtures/g5-v13-planner-flow.js';

import {
  mathFigures,
  mathPlannerOptions,
  mathRequirements,
  mathSource,
} from './fixtures/whiteboard-math-plan.js';

const GOLDEN_DIR = join(dirname(fileURLToPath(import.meta.url)), 'outline-prompt-golden');
const golden = (name: string) => readFileSync(join(GOLDEN_DIR, `${name}.txt`), 'utf-8');

/**
 * The lines that differ between two prompts and are not explained by a trailing comma (the
 * JSON examples drop one when the field after it is gone).
 */
const unexplained = (before: string, after: string): string[] => {
  const trim = (line: string) => line.replace(/,$/, '');
  const other = (line: string, text: string) =>
    text.split('\n').some((l) => trim(l) === trim(line));
  return [
    ...before.split('\n').filter((line) => !other(line, after)),
    ...after.split('\n').filter((line) => !other(line, before)),
  ];
};

/** The lines of a section of a system prompt: from its heading to the next `---`. */
const section = (system: string, heading: string): string[] => {
  const start = system.indexOf(heading);
  expect(start).toBeGreaterThan(-1);
  return system.slice(start, system.indexOf('\n---\n', start)).split('\n');
};

/** The g5.v13 switch, with the hook a book-part run passes (a stand-in: no field to assign). */
const V13 = {
  lessonBudget: true,
  assignPlanFields: (outlines: readonly SceneOutline[]): SceneOutline[] => [...outlines],
};
const v13 = (extra: Record<string, unknown> = {}) =>
  buildOutlinePrompt(PLANNER_REQUIREMENT, { ...bookPartPlannerContext(), ...V13, ...extra });

/** The JSON object of the first fenced block after a heading (its comments removed). */
const exampleAfter = (text: string, heading: string): unknown => {
  const start = text.indexOf(heading);
  expect(start).toBeGreaterThan(-1);
  const open = text.indexOf('```json\n', start) + '```json\n'.length;
  return JSON.parse(text.slice(open, text.indexOf('\n```', open)).replace(/\/\*[^*]*\*\//g, ''));
};

describe('g5.v12: the planner prompt is byte-identical', () => {
  // `v12-full-*` were written by the code of tag exp-tpo-te-C5.4, before this change
  // (sha256 81471042… system, 2c05e6fd… user).
  it('renders the book-part, governed, register-directed prompt byte for byte', () => {
    const prompts = buildOutlinePrompt(PLANNER_REQUIREMENT, bookPartPlannerContext());
    expect(prompts.system).toBe(golden('v12-full-system'));
    expect(prompts.user).toBe(golden('v12-full-user'));
  });

  it('treats an explicit false switch like an absent one', () => {
    const absent = buildOutlinePrompt(PLANNER_REQUIREMENT, bookPartPlannerContext());
    const explicit = buildOutlinePrompt(PLANNER_REQUIREMENT, {
      ...bookPartPlannerContext(),
      lessonBudget: false,
    });
    expect(explicit).toEqual(absent);
  });

  it('asks for every field the code fills on g5.v13', () => {
    for (const text of [golden('v12-full-system'), golden('v12-full-user')]) {
      expect(text).toContain('"languageDirective"');
      expect(text).toContain('"teachingSkills"');
      expect(text).toContain('teachingStage');
      expect(text).toContain('"id": "scene_1"');
      expect(text).toMatch(/"order": [1-4]/);
    }
    expect(golden('v12-full-system')).toContain('| teachingStage ');
    expect(golden('v12-full-user')).toContain('Example outline field: `"teachingStage"');
  });
});

describe('g5.v13: the fields the code fills are not asked for', () => {
  it('renders the committed golden byte for byte', () => {
    const prompts = v13();
    expect(prompts.system).toBe(golden('v13-plan-fields-system'));
    expect(prompts.user).toBe(golden('v13-plan-fields-user'));
  });

  it('drops languageDirective, teachingSkills, teachingStage, id and order from the contract', () => {
    const { system, user } = v13();
    for (const text of [system, user]) {
      // Never as a field to return: no example line, no field-table row.
      expect(text).not.toContain('"languageDirective"');
      expect(text).not.toContain('"teachingSkills"');
      expect(text).not.toContain('"teachingStage"');
      expect(text).not.toMatch(/"id": "scene_/);
      expect(text).not.toMatch(/"order": \d/);
    }
    expect(system).not.toContain('| id ');
    expect(system).not.toContain('| order ');
    expect(system).not.toContain('| teachingStage ');
    expect(system).not.toContain('| teachingSkills ');
    expect(user).not.toContain('Teaching Skill Selection');
    // …and the model is told the server fills them, so none is written.
    expect(system).toContain('exactly these two top-level keys');
    expect(system).toContain('**Do not return `languageDirective`.**');
    expect(system).toContain(
      'from the Content Units it cites and the lesson parts: do not return `teachingStage`',
    );
    expect(system).toContain('do not return `teachingSkills`');
    expect(user).toContain(
      "The server assigns each outline's `teachingStage` from the units it cites",
    );
    expect(user).toContain('Do not return `teachingSkills`');
    expect(user).toContain('there is no third: do not return `languageDirective`');
    // The flow list itself stays: the planner still needs the lesson's stages.
    expect(system).toContain('SHARED INSTRUCTIONS S1 (flow positions 1, 3)');
    expect(user).toContain('SHARED INSTRUCTIONS S1 (flow positions 1, 3)');
    expect(system).toContain('4. stage="outcome_check_understanding"');
  });

  it('changes only lines that ask the model to return one of the five fields', () => {
    // Owner, 1 Dec 2026 (PROTECTED): in requirements-to-outlines/* only the lines that ask
    // the model to RETURN languageDirective, id, order, teachingStage or teachingSkills, and
    // their JSON examples, may change. Every other line is the same on g5.v12 and g5.v13.
    const before = buildOutlinePrompt(PLANNER_REQUIREMENT, bookPartPlannerContext());
    const after = v13();
    for (const [name, a, b] of [
      ['system', before.system, after.system],
      ['user', before.user, after.user],
    ] as const) {
      for (const line of unexplained(a, b)) {
        // (`top-level keys` is the shape line that counts `languageDirective` in or out.)
        expect(line, `${name}: ${line}`).toMatch(
          /languageDirective|teachingSkills|teachingStage|"id"|"order"|top-level keys|Teaching Skill|\| (id|order|teachingStage|teachingSkills) +\|/,
        );
      }
    }
  });

  it('keeps the Teaching Skill Policy block word for word: only the sentence that asks the outline to return teachingSkills changes', () => {
    const before = section(
      golden('v12-full-system'),
      '## Teaching Skill Policy — Selection Authority',
    );
    const after = section(v13().system, '## Teaching Skill Policy — Selection Authority');
    expect(after).toHaveLength(before.length);
    // The heading, the responsibilities paragraph, the permitted-Skills table and rules 1, 3, 4, 5, 6.
    const changed = before.flatMap((line, index) => (line === after[index] ? [] : [index]));
    expect(changed).toHaveLength(1);
    const [index] = changed;
    expect(before[index]).toMatch(
      /^2\. Every \*\*instructional\*\* outline carries exactly one `primary`/,
    );
    expect(after[index]).toBe(
      "2. The server assigns each outline's `teachingSkills` from its flow position's policy: do not return `teachingSkills`. Selecting a Skill changes how the outline is taught — never its `teachingStage`, the flow order, the scene count, or any other structural field.",
    );
  });

  it("sends the subject's Teaching Skill exactly as today", () => {
    const before = buildOutlinePrompt(PLANNER_REQUIREMENT, bookPartPlannerContext()).system;
    const after = v13().system;
    expect(after).toContain(SUBJECT_SKILL_TEXT);
    expect(section(after, "## The subject's Teaching Skill")).toEqual(
      section(before, "## The subject's Teaching Skill"),
    );
  });

  it('keeps the top-level shape and the minimal example valid JSON', () => {
    const { system, user } = v13();
    expect(Object.keys(exampleAfter(system, '### Top-level shape') as object)).toEqual([
      'courseTitle',
      'outlines',
    ]);
    expect(Object.keys(exampleAfter(user, 'Top-level shape') as object)).toEqual([
      'courseTitle',
      'outlines',
    ]);
    const example = exampleAfter(system, '### Minimal complete example') as {
      outlines: Array<Record<string, unknown>>;
    };
    expect(example.outlines).toHaveLength(4);
    for (const scene of example.outlines) {
      expect(scene).not.toHaveProperty('id');
      expect(scene).not.toHaveProperty('order');
      expect(scene).not.toHaveProperty('teachingSkills');
    }
    // The user's "minimum shape" is a schema sketch (`|` unions), not JSON: read it as text.
    const minimumAt = user.indexOf('minimum shape');
    const minimum = user.slice(minimumAt, user.indexOf('\n```', minimumAt));
    for (const field of ['id', 'order', 'teachingSkills', 'teachingStage', 'languageDirective']) {
      expect(minimum, field).not.toMatch(new RegExp(`"${field}"`));
    }
  });

  it('without the hook (no book-part run) teachingStage is still asked for, and nothing else changes', () => {
    const { assignPlanFields: _hook, ...withoutHook } = V13;
    const noHook = buildOutlinePrompt(PLANNER_REQUIREMENT, {
      ...bookPartPlannerContext(),
      ...withoutHook,
    });
    expect(noHook.user).toContain('Example outline field: `"teachingStage"');
    for (const text of [noHook.system, noHook.user]) {
      expect(text).toContain('teachingStage');
      expect(text).not.toContain('"languageDirective"');
      expect(text).not.toContain('"teachingSkills"');
      expect(text).not.toMatch(/"id": "scene_/);
      expect(text).not.toMatch(/"order": \d/);
    }
    expect(noHook.system).toContain(
      'Every scene outline MUST carry a `teachingStage` object: `{ "key": <string>, "flowIndex": <number> }`',
    );
    expect(noHook.system).toContain('| teachingStage ');
  });

  it('without a server directive the planner still infers languageDirective', () => {
    const { authoritativeLanguageDirective: _directive, ...rest } = bookPartPlannerContext();
    const prompts = buildOutlinePrompt(PLANNER_REQUIREMENT, { ...rest, ...V13 });
    expect(prompts.system).toContain('"languageDirective"');
    expect(prompts.system).toContain('exactly these three top-level keys');
    expect(prompts.user).toContain('"languageDirective"');
    expect(prompts.user).toContain('All three keys are required');
    for (const text of [prompts.system, prompts.user]) {
      expect(text).not.toContain('"teachingSkills"');
    }
    expect(prompts.system).toContain(
      '**`languageDirective`** (required): A 2-5 sentence instruction',
    );
  });

  it('a flow position the code cannot fill keeps the Skill selection contract for it alone', () => {
    // The block itself stays; only rule 2 says which position the planner still fills.
    // Position 4 loses its preferred Skill: the policy table and the selection rules stay,
    // and the planner is asked for that position's outlines only.
    const flow = G5_V13_PLANNER_FLOW.map((entry, index) =>
      index === 4 ? { ...entry, skillPolicy: { ...entry.skillPolicy!, preferred: [] } } : entry,
    );
    const prompts = v13({ teachingFlow: flow });
    expect(prompts.system).toContain('Selection Authority');
    expect(prompts.system).toContain('| teachingSkills ');
    expect(prompts.user).toContain('### Teaching Skill Selection');
    expect(prompts.system).toContain(
      "The server assigns each outline's `teachingSkills` at every flow position except 4; at flow position(s) 4, every **instructional** outline carries exactly one `primary`",
    );
    expect(prompts.user).toContain(
      'On g5.v13 the server assigns `teachingSkills` at every other flow position: return `teachingSkills` only on outlines at flow position(s) 4.',
    );
    expect(prompts.system).not.toContain('policy: do not return `teachingSkills`');
    // Everything else the code fills is still not asked for.
    for (const text of [prompts.system, prompts.user]) {
      expect(text).not.toContain('"languageDirective"');
      expect(text).not.toContain('"teachingStage"');
      expect(text).not.toMatch(/"id": "scene_/);
    }
    expect(prompts.user).not.toContain('Example outline field: `"teachingStage"');
  });
});

describe('native whiteboard Planner prompt', () => {
  it('pins the Mathematics mode without any slide-only fields', async () => {
    const { system, user } = buildOutlinePrompt(mathRequirements, {
      ...mathPlannerOptions,
      pdfText: mathSource,
      pdfImages: mathFigures,
    });
    expect(system).toContain('type: whiteboard-episode | teachingRole: one of orientation');
    expect(system).toContain('type: quiz | outlines: exactly one');
    expect(system).toContain('each «تحقق من فهمك» check has one teaching episode');
    expect(user).toContain('[[CONTENT_UNIT id=slope order=2 role=INSTRUCTIONAL]]');
    expect(user).toContain('approved-slope-diagram');
    expect(system).toContain('mathematics-academic-teaching@v6');
    for (const prompt of [system, user]) {
      expect(prompt).not.toMatch(
        /slideType|contentRole|contentKind|visualPlan|imagePlans|suggestedImageIds|assistancePlan|mediaGenerations|{{/,
      );
    }

    await expect(system).toMatchFileSnapshot('./outline-prompt-golden/whiteboard-math-system.txt');
    await expect(user).toMatchFileSnapshot('./outline-prompt-golden/whiteboard-math-user.txt');
  });
});
