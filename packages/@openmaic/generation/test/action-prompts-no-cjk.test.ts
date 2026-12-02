/**
 * Narration V3 §8 (owner, agreed 29 Nov 2026, ported 2 Dec 2026): the teacher-voice
 * action prompts carry no Chinese examples; the forbidden speaker labels and stage
 * directions are shown with Arabic examples.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const TEMPLATES = join(__dirname, '..', 'templates');
const CJK = /[　-〿㐀-䶿一-鿿＀-￯]/u;

describe('action prompts have no Chinese examples', () => {
  for (const name of ['slide-actions', 'quiz-actions', 'pbl-actions']) {
    it(`${name}/system.md`, () => {
      const text = readFileSync(join(TEMPLATES, name, 'system.md'), 'utf8');
      expect(CJK.test(text)).toBe(false);
      expect(text).toContain('«(الطالب): …»');
      expect(text).toContain('«(بفضول)»');
    });
  }
});
