/**
 * Approval gate for governed packages (RSS 7.5.6): at submit / approve, every
 * learner-visible image in the Stage must resolve to bytes we can screen AND
 * hold an `approved` verdict. Freshly generated and source-derived visuals were
 * screened at generation, so they are cache hits here; anything unscreened
 * (typically author-supplied or imported media) is screened now. `rejected` /
 * `unresolved` blocks the transition with an actionable list — this is what
 * makes "no unscreened visual reaches the learner" true for EDITED packages.
 */
import { isWhiteboardEpisodeContent } from '@openmaic/dsl';
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { CLASSROOMS_DIR, isValidClassroomId } from '@/lib/server/classroom-storage';
import { screenVisualWithDefaults } from './index';
import type { ImageTextPolicy, VisualVerdict } from './types';

export interface StageVisualFinding {
  sceneId: string;
  elementId: string;
  verdict: Exclude<VisualVerdict, 'approved'>;
  reason: string;
}

interface SceneLike {
  stageId?: string;
  id: string;
  type: string;
  content: unknown;
}

const MEDIA_PATH = /^\/api\/classroom-media\/([^/?#]+)\/(media\/[^?#]+)(?:[?#].*)?$/;

/** The bytes behind an image `src`, when this server can read them. */
export async function bytesOfSource(
  src: string,
  stageId?: string,
  allowInherited?: (id: string) => Promise<boolean>,
): Promise<{ bytes: Buffer; mimeType?: string } | undefined> {
  const data = /^data:([^;,]+);base64,([\s\S]+)$/.exec(src);
  if (data) return { bytes: Buffer.from(data[2]!, 'base64'), mimeType: data[1] };
  const media = MEDIA_PATH.exec(src);
  if (!media || !isValidClassroomId(media[1]!)) return undefined;
  let relative: string;
  try {
    relative = decodeURIComponent(media[2]!);
  } catch {
    return undefined;
  }
  if (relative.includes('..') || relative.includes('\0')) return undefined;
  try {
    if (!stageId || (media[1] !== stageId && !(await allowInherited?.(media[1]!))))
      return undefined;
    if (!/^media\/[^/\\]+$/.test(relative)) return undefined;
    const root = await fs.realpath(CLASSROOMS_DIR);
    const file = path.join(/* turbopackIgnore: true */ root, media[1]!, relative);
    if ((await fs.realpath(file)) !== file) return undefined;
    return { bytes: await fs.readFile(file, { flag: constants.O_RDONLY | constants.O_NOFOLLOW }) };
  } catch {
    return undefined;
  }
}

export async function collectStageVisualFindings(
  scenes: readonly SceneLike[],
  options: {
    textPolicy?: ImageTextPolicy;
    allowInherited?: (id: string) => Promise<boolean>;
    screen?: typeof screenVisualWithDefaults;
  } = {},
): Promise<StageVisualFinding[]> {
  const screen = options.screen ?? screenVisualWithDefaults;
  const findings: StageVisualFinding[] = [];
  for (const scene of scenes) {
    const images: Array<{ id: string; src: string }> = [];
    if (scene.type === 'whiteboard-episode') {
      if (!isWhiteboardEpisodeContent(scene.content)) {
        findings.push({
          sceneId: scene.id,
          elementId: '',
          verdict: 'unresolved',
          reason: 'Invalid whiteboard program',
        });
        continue;
      }
      for (const step of scene.content.program.steps) {
        for (const op of step.ops) {
          if (op.op !== 'image') continue;
          const match = /^\/api\/classroom-media\/([\w-]+)\/media\/([\w.-]+)$/.exec(op.src);
          if (!match || (scene.stageId && match[1] !== scene.stageId)) {
            findings.push({
              sceneId: scene.id,
              elementId: op.id,
              verdict: 'unresolved',
              reason: 'Invalid protected whiteboard image reference',
            });
            continue;
          }
          images.push({ id: op.id, src: op.src });
        }
      }
    } else if (scene.type === 'slide') {
      const elements =
        (scene.content as { canvas?: { elements?: Array<Record<string, unknown>> } })?.canvas
          ?.elements ?? [];
      for (const element of elements) {
        if (element.type === 'image' && typeof element.src === 'string' && element.src)
          images.push({ id: String(element.id ?? ''), src: element.src });
      }
    }
    for (const { id: elementId, src } of images) {
      const source = await bytesOfSource(
        src,
        scene.stageId,
        scene.type === 'slide' ? options.allowInherited : undefined,
      );
      if (!source) {
        findings.push({
          sceneId: scene.id,
          elementId,
          verdict: 'unresolved',
          reason: 'the image bytes cannot be read for screening (external or unregistered source)',
        });
        continue;
      }
      const verdict = await screen(source.bytes, {
        origin: 'author-supplied',
        textPolicy: options.textPolicy,
        ...(source.mimeType ? { mimeType: source.mimeType } : {}),
      });
      if (verdict.verdict !== 'approved') {
        findings.push({
          sceneId: scene.id,
          elementId,
          verdict: verdict.verdict,
          reason: verdict.reasons.join('; ') || verdict.verdict,
        });
      }
    }
  }
  return findings;
}
