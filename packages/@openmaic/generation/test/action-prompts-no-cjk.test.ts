/**
 * Narration V3 §8 (owner, agreed 29 Nov 2026, ported 2 Dec 2026): the teacher-voice
 * action prompts carry no Chinese examples; the forbidden speaker labels and stage
 * directions are shown with Arabic examples.
 */
import { loadPrompt } from '@openmaic/generation';
import { describe, expect, it } from 'vitest';

const CJK = /[　-〿㐀-䶿一-鿿＀-￯]/u;

describe('action prompts have no Chinese examples', () => {
  for (const name of ['slide-actions', 'quiz-actions', 'pbl-actions'] as const) {
    it(`${name}/system.md`, () => {
      const prompt = loadPrompt(name);
      expect(prompt).not.toBeNull();
      const text = prompt!.systemPrompt;
      expect(CJK.test(text)).toBe(false);
      expect(text).toContain('«(الطالب): …»');
      expect(text).toContain('«(بفضول)»');
    });
  }
});
