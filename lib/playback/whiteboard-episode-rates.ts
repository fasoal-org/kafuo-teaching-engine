import type { TeachingModelLineage } from '@/lib/types/teaching-package';

/** PPD-07 b: the currently supported Whiteboard-Only author-preview profile. */
const previewProfile = {
  teachingMode: 'whiteboard',
  formatVersion: 1,
  teachingModel: { key: 'g5', version: 'g5.v16' },
  rates: [0.75, 1, 1.5],
  defaultRate: 1,
  pausedExploration: 'return-to-taught-view',
  recovery: 'sentence-boundary',
} as const;

export type WhiteboardEpisodePlaybackProfile = typeof previewProfile;
export type WhiteboardEpisodePlaybackRate = (typeof previewProfile.rates)[number];

export function whiteboardEpisodePlaybackProfile(
  teachingMode: unknown,
  formatVersion: unknown,
  teachingModel?: TeachingModelLineage,
): WhiteboardEpisodePlaybackProfile | null {
  if (
    teachingMode !== previewProfile.teachingMode ||
    formatVersion !== previewProfile.formatVersion
  ) {
    return null;
  }
  if (
    teachingModel &&
    (teachingModel.key !== previewProfile.teachingModel.key ||
      teachingModel.version !== previewProfile.teachingModel.version)
  ) {
    return null;
  }
  return previewProfile;
}

export function whiteboardEpisodePlaybackRate(
  profile: WhiteboardEpisodePlaybackProfile,
  requested: unknown,
): WhiteboardEpisodePlaybackRate {
  return profile.rates.find((rate) => rate === requested) ?? profile.defaultRate;
}
