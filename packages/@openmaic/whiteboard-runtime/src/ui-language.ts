/** Local preference for player controls. The board program owns the lesson language. */
export const WHITEBOARD_PLAYER_LANGUAGE_KEY = 'whiteboard-player-ui-locale';

export const WHITEBOARD_PLAYER_LANGUAGES = ['en-US', 'zh-CN', 'ar-SA'] as const;
export type WhiteboardPlayerLanguage = (typeof WHITEBOARD_PLAYER_LANGUAGES)[number];

export function isWhiteboardPlayerLanguage(value: unknown): value is WhiteboardPlayerLanguage {
  return WHITEBOARD_PLAYER_LANGUAGES.some((language) => language === value);
}

export function resolveWhiteboardPlayerLanguage(
  preference: unknown,
  appLocale: string,
): WhiteboardPlayerLanguage {
  if (isWhiteboardPlayerLanguage(preference)) return preference;
  return isWhiteboardPlayerLanguage(appLocale) ? appLocale : 'zh-CN';
}
