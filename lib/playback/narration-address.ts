/**
 * The recording of an owner's own lesson, by its audio id. It reads the app's audio store, so it
 * stays apart from the players, which a page without that store loads too.
 */
export async function narrationAddress(audioId: string): Promise<string | null> {
  try {
    const { resolveAudioBlob } = await import('@/lib/media/resolve-audio-bytes');
    const blob = await resolveAudioBlob(audioId);
    return blob ? URL.createObjectURL(blob) : null;
  } catch {
    return null;
  }
}
