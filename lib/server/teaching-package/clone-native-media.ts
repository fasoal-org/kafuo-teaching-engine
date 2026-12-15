import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { AppDocumentOutline } from '@/lib/document-store/persistence-types';
import type { AppScene } from '@/lib/types/stage';
import { CLASSROOMS_DIR, isValidClassroomId } from '@/lib/server/classroom-storage';
import { markNativeNarrationStage, markProtectedStage } from './protected-stage-marker';
import { deriveSceneAlignment, sceneMaterialFingerprint } from './alignment';
import { TeachingPackageError } from './errors';

function unavailable(): never {
  throw new TeachingPackageError(
    'SCENE_RUNTIME_UNAVAILABLE',
    'Source whiteboard media is unavailable',
  );
}

/** Rebind only native media fields. Never rewrite teacher text or transfer a
 * rendered proof, clip, or signed URL from a different stage. */
export async function cloneNativeMedia(
  sourceId: string,
  stageId: string,
  clone: { scenes: AppScene[]; outline: AppDocumentOutline },
): Promise<'ready' | 'collision'> {
  if (!isValidClassroomId(sourceId) || !isValidClassroomId(stageId) || sourceId === stageId)
    return unavailable();
  const from = '/api/classroom-media/' + sourceId + '/';
  const to = '/api/classroom-media/' + stageId + '/';
  const files = new Map<string, string | undefined>();
  const rebind = (url: string, directory: 'audio' | 'media', hash?: string) => {
    if (!url.startsWith(from)) return unavailable();
    const file = url.slice(from.length);
    const valid =
      directory === 'audio'
        ? /^audio\/tts[-_][a-zA-Z0-9_-]+\.(mp3|wav)$/.test(file)
        : /^media\/(?:src|guide)_[a-zA-Z0-9_-]+\.(png|webp|jpe?g)$/.test(file);
    if (!valid) return unavailable();
    if (hash && files.get(file) && files.get(file) !== hash) return unavailable();
    files.set(file, hash ?? files.get(file));
    return to + file;
  };
  for (const figure of clone.outline.sourceVisuals ?? []) {
    figure.servingPath = rebind(figure.servingPath, 'media', figure.sha256);
  }
  for (const scene of clone.scenes) {
    const aligned = deriveSceneAlignment(scene).aligned;
    if (scene.content.type === 'whiteboard-episode') {
      for (const step of scene.content.program.steps)
        for (const op of step.ops) if (op.op === 'image') op.src = rebind(op.src, 'media');
      if (scene.visualValidation) delete scene.visualValidation.whiteboardEpisode;
    }
    for (const action of scene.actions ?? []) {
      if (action.type !== 'speech') continue;
      const speech = action as typeof action & { audioUrl?: string };
      if (speech.audioUrl) speech.audioUrl = rebind(speech.audioUrl, 'audio');
      if (speech.audioId?.startsWith('/api/classroom-media/'))
        speech.audioId = rebind(speech.audioId, 'audio');
    }
    // Only the storage namespace changed. A stale or absent baseline remains so.
    if (aligned && scene.alignmentBaseline)
      scene.alignmentBaseline.fingerprint = sceneMaterialFingerprint(scene);
  }

  if (!files.size) return 'ready';
  const root = await fs.realpath(CLASSROOMS_DIR);
  const target = path.join(/* turbopackIgnore: true */ root, stageId);
  try {
    await fs.mkdir(target, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return 'collision';
    throw error;
  }
  try {
    await markNativeNarrationStage(stageId);
    await markProtectedStage(stageId);
    for (const [file, hash] of files) {
      const src = path.join(/* turbopackIgnore: true */ root, sourceId, file);
      const dst = path.join(target, file);
      if ((await fs.realpath(src)) !== src) return unavailable();
      const handle = await fs.open(
        src,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const info = await handle.stat();
        if (
          !info.isFile() ||
          info.size === 0 ||
          info.size > 32 * 1024 * 1024 ||
          (await fs.realpath(src)) !== src
        )
          return unavailable();
        const bytes = await handle.readFile();
        if (
          bytes.length !== info.size ||
          (hash && createHash('sha256').update(bytes).digest('hex') !== hash)
        )
          return unavailable();
        await fs.mkdir(path.dirname(dst), { recursive: true, mode: 0o700 });
        if ((await fs.realpath(path.dirname(dst))) !== path.dirname(dst)) return unavailable();
        await fs.writeFile(dst, bytes, { flag: 'wx', mode: 0o600 });
      } finally {
        await handle.close();
      }
    }
    return 'ready';
  } catch {
    // The document has not been submitted yet and we created this directory exclusively.
    await fs.rm(target, { recursive: true, force: true }).catch(() => undefined);
    return unavailable();
  }
}
