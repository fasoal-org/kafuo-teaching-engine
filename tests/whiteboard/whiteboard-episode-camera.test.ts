import { advanceTeachingView, type WhiteboardProgram } from '@openmaic/dsl';
import { describe, expect, it } from 'vitest';
import {
  resolveWhiteboardEpisodeCameraCue,
  type WhiteboardEpisodeCameraFrame,
} from '@/lib/whiteboard/whiteboard-episode-camera';

const cue = { sentenceId: 'reference', text: 'الشكل', occurrence: 2 };
const program: WhiteboardProgram = {
  episodeId: 'episode',
  title: 'شكل',
  lang: 'ar',
  steps: [
    {
      id: 'step',
      title: 'الشكل',
      say: 'الشكل ثم الشكل.',
      sentences: [{ id: 'reference', text: 'الشكل ثم الشكل.' }],
      ops: [
        { op: 'rect', id: 'diagram', x: 0, y: 24, w: 100, h: 80 },
        { op: 'refer', ids: ['diagram'], cue },
        { op: 'rect', id: 'future', x: 0, y: 900, w: 100, h: 80 },
      ],
    },
  ],
};
const position = { episodeId: 'episode', stepId: 'step', opIndex: 1 };
const frame: WhiteboardEpisodeCameraFrame = {
  position,
  boxes: [{ id: 'diagram', x: 15, y: 800, w: 98, h: 80 }],
};

describe('the whiteboard episode Camera cue adapter', () => {
  it('returns a measured target and its authored cue for the existing Camera policy', () => {
    const resolved = resolveWhiteboardEpisodeCameraCue([program], position, frame)!;
    expect(resolved).toEqual({
      cue,
      target: { elementIds: ['diagram'], box: { x: 15, y: 800, width: 98, height: 80 } },
    });
    expect(advanceTeachingView(500, resolved.target, { height: 300 }, 1500)).toEqual({
      view: 604,
      box: resolved.target.box,
    });
  });

  it('refuses a stale frame from a different episode, step or op', () => {
    for (const wrongPosition of [
      { ...position, episodeId: 'foreign' },
      { ...position, stepId: 'foreign' },
      { ...position, opIndex: 0 },
    ]) {
      expect(
        resolveWhiteboardEpisodeCameraCue([program], position, {
          ...frame,
          position: wrongPosition,
        }),
      ).toBeNull();
    }
  });

  it('returns no movement target for a missing or forward reference', () => {
    expect(
      resolveWhiteboardEpisodeCameraCue([program], position, { ...frame, boxes: [] }),
    ).toBeNull();
    const withForwardReference: WhiteboardProgram = {
      ...program,
      steps: [
        {
          ...program.steps[0]!,
          ops: [
            program.steps[0]!.ops[0]!,
            { op: 'refer', ids: ['diagram', 'future'], cue },
            program.steps[0]!.ops[2]!,
          ],
        },
      ],
    };
    expect(
      resolveWhiteboardEpisodeCameraCue([withForwardReference], position, {
        ...frame,
        boxes: [...frame.boxes, { id: 'future', x: 0, y: 900, w: 100, h: 80 }],
      }),
    ).toBeNull();
  });
});
