/**
 * GTP DG4 (0.11.7): the additive visual-teaching contract — `annotate` and `reveal`
 * actions, the optional `target` / `anchor` fields on spotlight and laser, and the
 * optional `measuredDurationMs` on speech provenance. Every existing document stays valid.
 */
import { describe, expect, it } from 'vitest';
import Ajv from 'ajv';
import {
  ACTION_TYPES,
  FIRE_AND_FORGET_ACTIONS,
  SLIDE_ONLY_ACTIONS,
  SYNC_ACTIONS,
  isActionType,
  sanitizeAudioProvenance,
  validateAction,
} from '@openmaic/dsl';
// JS codegen helper (the build-only generator), as in schema.test.ts.
import { generateSchema } from '../scripts/gen-schema.mjs';

const ajv = new Ajv({ allErrors: true, strict: false });
const validateActionSchema = ajv.compile(generateSchema('Action'));

describe('DG4 action vocabulary (additive)', () => {
  it('appends annotate and reveal, fire-and-forget and slide-only', () => {
    // GTP DG5 appended `pause` and `activity` after them, then GTP DG4-L6 `wb_transform`,
    // then the expandable board `wb_refer` (never reordered).
    expect(ACTION_TYPES.slice(-6, -4)).toEqual(['annotate', 'reveal']);
    expect(isActionType('annotate')).toBe(true);
    expect(isActionType('reveal')).toBe(true);
    expect(FIRE_AND_FORGET_ACTIONS).toEqual(['spotlight', 'laser', 'annotate', 'reveal']);
    expect(SLIDE_ONLY_ACTIONS).toEqual(['spotlight', 'laser', 'annotate', 'reveal']);
    expect(SYNC_ACTIONS).not.toContain('annotate');
    expect(SYNC_ACTIONS).not.toContain('reveal');
  });

  it('GTP DG4-L6 T3: wb_transform is appended, sync, and requires {elementId, kind}', () => {
    // The expandable board appended `wb_refer` after it.
    expect(ACTION_TYPES.at(-2)).toBe('wb_transform');
    expect(SYNC_ACTIONS.at(-1)).toBe('wb_transform');
    expect(FIRE_AND_FORGET_ACTIONS).not.toContain('wb_transform');
    const transform = {
      id: 't',
      type: 'wb_transform',
      elementId: 'wb_1',
      kind: 'equivalence',
      latex: '2x = 6',
    };
    expect(validateAction(transform)).toEqual({ valid: true });
    expect(validateActionSchema(transform)).toBe(true);
    expect(validateAction({ id: 't', type: 'wb_transform', elementId: 'wb_1' }).valid).toBe(false);
    expect(validateActionSchema({ ...transform, kind: 'rotate' })).toBe(false);
  });

  it('the expandable board: wb_refer is appended last, in none of the three behaviour lists', () => {
    expect(ACTION_TYPES.at(-1)).toBe('wb_refer');
    expect(ACTION_TYPES).toHaveLength(27);
    expect(isActionType('wb_refer')).toBe(true);
    // A board action, not a slide effect, and it never makes playback wait.
    expect(SYNC_ACTIONS).not.toContain('wb_refer');
    expect(FIRE_AND_FORGET_ACTIONS).not.toContain('wb_refer');
    expect(SLIDE_ONLY_ACTIONS).not.toContain('wb_refer');
    const refer = { id: 'r', type: 'wb_refer', elementIds: ['wb_3'] };
    expect(validateAction(refer)).toEqual({ valid: true });
    expect(validateActionSchema(refer)).toBe(true);
    expect(validateAction({ id: 'r', type: 'wb_refer' }).valid).toBe(false);
    expect(validateActionSchema({ id: 'r', type: 'wb_refer' })).toBe(false);
  });

  it('validateAction and the schema require annotate {elementId, mark} and reveal {elementIds}', () => {
    const annotate = { id: 'a', type: 'annotate', elementId: 'e', mark: 'circle' };
    const reveal = { id: 'r', type: 'reveal', elementIds: ['e1', 'e2'] };
    for (const action of [annotate, reveal]) {
      expect(validateAction(action)).toEqual({ valid: true });
      expect(validateActionSchema(action)).toBe(true);
    }
    expect(validateAction({ id: 'a', type: 'annotate', elementId: 'e' }).valid).toBe(false);
    expect(validateAction({ id: 'r', type: 'reveal', elementIds: 'e1' }).valid).toBe(false);
    expect(validateActionSchema({ ...annotate, mark: 'wave' })).toBe(false);
  });

  it('accepts the optional target and anchor on spotlight / laser in the schema', () => {
    const spotlight = {
      id: 's',
      type: 'spotlight',
      elementId: 'e',
      target: { kind: 'text', text: '2x', occurrence: 1 },
      anchor: { speechActionId: 'sp', textOffset: 4 },
    };
    const laser = {
      id: 'l',
      type: 'laser',
      elementId: 'e',
      target: { kind: 'region', x: 0, y: 0, width: 0.5, height: 0.5 },
    };
    expect(validateActionSchema(spotlight)).toBe(true);
    expect(validateActionSchema(laser)).toBe(true);
    expect(validateAction(spotlight)).toEqual({ valid: true });
    expect(validateActionSchema({ ...laser, target: { kind: 'word' } })).toBe(false);
  });

  it('keeps every pre-0.11.7 action valid, and measuredDurationMs passes provenance through', () => {
    expect(validateActionSchema({ id: 's', type: 'spotlight', elementId: 'e' })).toBe(true);
    expect(validateActionSchema({ id: 'l', type: 'laser', elementId: 'e', color: '#f00' })).toBe(
      true,
    );
    const provenance = {
      fingerprint: 'fp1:x',
      providerId: 'p',
      modelId: 'm',
      voice: 'v',
      preparedDigest: 'd',
      measuredDurationMs: 2100,
    };
    expect(sanitizeAudioProvenance(provenance)).toBe(provenance);
  });
});
