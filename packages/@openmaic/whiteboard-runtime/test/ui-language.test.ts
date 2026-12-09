import { describe, expect, it } from 'vitest';
import {
  isWhiteboardPlayerLanguage,
  resolveWhiteboardPlayerLanguage,
  WHITEBOARD_PLAYER_LANGUAGES,
} from '../src/ui-language';

describe('whiteboard player control language', () => {
  it.each(WHITEBOARD_PLAYER_LANGUAGES)('prefers the explicit %s setting', (language) => {
    expect(isWhiteboardPlayerLanguage(language)).toBe(true);
    expect(resolveWhiteboardPlayerLanguage(language, 'fr-FR')).toBe(language);
  });

  it('inherits a supported UI locale when storage has no valid preference', () => {
    for (const value of [null, undefined, 'ar', 'en-us', 'de-DE', { language: 'en-US' }]) {
      expect(isWhiteboardPlayerLanguage(value)).toBe(false);
      expect(resolveWhiteboardPlayerLanguage(value, 'ar-SA')).toBe('ar-SA');
    }
  });

  it('uses the app fallback for an unsupported UI locale', () => {
    expect(resolveWhiteboardPlayerLanguage(null, 'fr-FR')).toBe('zh-CN');
  });
});
