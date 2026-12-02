/**
 * Experiment C5.9 (owner, 2 Dec 2026): the plan requirement no longer demands
 * `teachingStage` where the server assigns it (C5.5). Two sentences change and nothing else;
 * without the change the requirement is byte for byte the C5.8 one.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  buildDeterministicKafuoRequirement,
  withServerAssignedTeachingStage,
} from '@/lib/server/teaching-package/kafuo-requirement';
import { requirementInput } from './kafuo-requirement-fixture';

const golden = (name: string) =>
  readFileSync(join(__dirname, 'goldens', `kafuo-requirement-${name}-c58.txt`), 'utf8');

const OLD_RULE = 'Every scene outline MUST carry';
const OLD_CONSTRAINT = '- Every outline carries `teachingStage` exactly as specified above (5).';
const NEW_RULE =
  "The server assigns each outline's\n`teachingStage` from the Content Units it cites and the lesson parts: do not return\n`teachingStage`.";
const NEW_CONSTRAINT = "- The server assigns each outline's `teachingStage`; do not return it (5).";

describe('the plan requirement (C5.9)', () => {
  it('is byte for byte the C5.8 requirement for g5.v13 and g5.v12 when built', () => {
    expect(buildDeterministicKafuoRequirement(requirementInput('g5.v13'))).toBe(golden('v13'));
    expect(buildDeterministicKafuoRequirement(requirementInput('g5.v12'))).toBe(golden('v12'));
  });

  it('no longer demands teachingStage where the server assigns it: two sentences, nothing else', () => {
    const before = buildDeterministicKafuoRequirement(requirementInput('g5.v13'));
    const after = withServerAssignedTeachingStage(before);
    expect(after).not.toContain(OLD_RULE);
    expect(after).not.toContain(OLD_CONSTRAINT);
    expect(after).not.toContain('MUST carry');
    expect(after).toContain(NEW_RULE);
    expect(after).toContain(NEW_CONSTRAINT);
    // The rest of the flow paragraph keeps every word.
    expect(after.replace(/\s+/g, ' ')).toContain(
      'Outline order covers the flow positions in order with no gaps, no reordering, and no re-entry: one flow position may produce ONE OR MORE consecutive outlines.',
    );
    // Every line outside the two changed sentences is identical, in order.
    const changed = new Set([
      'The flow below is the authority for course structure. Every scene outline MUST carry',
      '`teachingStage: { "key": <stage>, "flowIndex": <flowIndex> }` copied exactly from this',
      'list. Outline order covers the flow positions in order with no gaps, no reordering, and',
      'no re-entry: one flow position may produce ONE OR MORE consecutive outlines.',
      OLD_CONSTRAINT,
    ]);
    const added = new Set([
      "The flow below is the authority for course structure. The server assigns each outline's",
      '`teachingStage` from the Content Units it cites and the lesson parts: do not return',
      '`teachingStage`. Outline order covers the flow positions in order with no gaps, no',
      'reordering, and no re-entry: one flow position may produce ONE OR MORE consecutive outlines.',
      NEW_CONSTRAINT,
    ]);
    expect(before.split('\n').filter((line) => !changed.has(line))).toEqual(
      after.split('\n').filter((line) => !added.has(line)),
    );
  });

  it('keeps the flow list and its SHARED INSTRUCTIONS word for word', () => {
    const before = buildDeterministicKafuoRequirement(requirementInput('g5.v13'));
    const after = withServerAssignedTeachingStage(before);
    const flowList = (text: string) =>
      text
        .split('\n')
        .filter((line) => line.startsWith('- flowIndex') || line.startsWith('- SHARED'));
    expect(flowList(after)).toEqual(flowList(before));
    expect(flowList(after).length).toBeGreaterThan(0);
    expect(after.split('SHARED INSTRUCTIONS').length - 1).toBe(
      before.split('SHARED INSTRUCTIONS').length - 1,
    );
  });

  it('leaves a requirement without the rule exactly once unchanged, and is idempotent', () => {
    expect(withServerAssignedTeachingStage('no rule here')).toBe('no rule here');
    const before = buildDeterministicKafuoRequirement(requirementInput('g5.v13'));
    const twice = `${before}\n${before}`;
    expect(withServerAssignedTeachingStage(twice)).toBe(twice);
    const once = withServerAssignedTeachingStage(before);
    expect(withServerAssignedTeachingStage(once)).toBe(once);
  });
});
