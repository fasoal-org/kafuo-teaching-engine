'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import { boardPointAt } from '@/lib/whiteboard/whiteboard-board-size';
import {
  whiteboardHostMessage,
  type WhiteboardHostMessage,
  type WhiteboardRuntimeMessage,
  type WhiteboardTraceItem,
  type WhiteboardTraceSelection,
} from '@/packages/@openmaic/whiteboard-runtime/src/host-protocol';
import type { BoardSlideStart } from './BoardScroll';
import type { MeasuredBoard } from './use-measured-board';

/** The widest movement one message may carry. */
const PAN_LIMIT = 4096;

/** Does the shown board have an equation or a table that moves sideways in its own room? */
export const movesSideways = ({ episode, predecessors }: MeasuredBoard) =>
  [...predecessors, episode].some(
    ({ program: { boardView } }) =>
      boardView?.windows?.length || boardView?.tables?.some(({ room }) => room),
  );

/** A sideways movement on the window, as the request that moves the wide work under it. */
export function boardPan(
  { size, window }: Pick<MeasuredBoard, 'size' | 'window'>,
  from: BoardSlideStart,
  dx: number,
) {
  const at = boardPointAt(size, window, from, from.top);
  const by = Math.max(-PAN_LIMIT, Math.min(PAN_LIMIT, dx / size.scale));
  return at && { action: 'pan' as const, ...at, dx: by };
}

export type WhiteboardTracedMessage = Extract<WhiteboardRuntimeMessage, { kind: 'traced' }>;

/** One part with its origin, or the equally plausible parts a learner must choose from. */
export type BoardPick =
  | { readonly selection: WhiteboardTraceSelection }
  | { readonly choices: readonly WhiteboardTraceItem[] };

/**
 * The learner's trace on the visible board. The runtime finds the parts, because only it
 * knows what is painted now. Nothing here guesses a link: a part without one is not offered.
 */
export function useBoardTrace(send: (message: WhiteboardHostMessage) => void, episodeId: string) {
  const [items, setItems] = useState<readonly WhiteboardTraceItem[]>([]);
  const [pick, setPick] = useState<BoardPick | null>(null);
  const shown = useRef<BoardPick | null>(null);
  const listing = useRef('');
  const picking = useRef('');

  const show = useCallback((next: BoardPick | null) => {
    shown.current = next;
    setPick(next);
  }, []);
  const ask = useCallback(
    (
      request: { current: string },
      fields: { action: 'list' | 'at' | 'select' | 'pan' | 'look' | 'clear' } & Partial<
        Record<'x' | 'y' | 'dx' | 'reach' | 'version' | 'index', number>
      > & { id?: string; episodeId?: string },
    ) => {
      request.current = crypto.randomUUID();
      send(whiteboardHostMessage('trace', { requestId: request.current, episodeId, ...fields }));
    },
    [episodeId, send],
  );
  /** Read the parts that can be traced now, for the keyboard and a screen reader. */
  // It stays the same after a reply, so a caller that waits for a new one never asks again.
  const list = useCallback(() => ask(listing, { action: 'list' }), [ask]);

  return useMemo(
    () => ({
      items,
      pick,
      list,
      at: (x: number, y: number, reach: number) => ask(picking, { action: 'at', x, y, reach }),
      /** Its answer is a new list of the parts, and never a pick. */
      pan: (request: NonNullable<ReturnType<typeof boardPan>>) => ask(listing, request),
      /** Bring one source of the picked part into the room of its own wide equation or table. */
      look(index: number) {
        const now = shown.current;
        if (!now || !('selection' in now)) return;
        const { episodeId, id, version } = now.selection;
        ask(listing, { action: 'look', episodeId, id, version, index });
      },
      select: ({
        episodeId,
        id,
        version,
      }: Pick<WhiteboardTraceItem, 'episodeId' | 'id' | 'version'>) =>
        ask(picking, { action: 'select', episodeId, id, version }),
      /** The board was rebuilt, for example after a rotation: draw the same trace again. */
      again() {
        const now = shown.current;
        if (now && 'selection' in now) {
          const { episodeId, id, version } = now.selection;
          ask(picking, { action: 'select', episodeId, id, version });
        } else show(null);
        list();
      },
      clear() {
        if (!shown.current) return;
        picking.current = '';
        show(null);
        ask({ current: '' }, { action: 'clear' });
      },
      /** Drop everything of a board that is gone. */
      reset() {
        listing.current = '';
        picking.current = '';
        show(null);
        setItems([]);
      },
      /** What a reply did: a part was picked, or nothing traceable was there. */
      reply(message: WhiteboardTracedMessage): 'picked' | 'missed' | null {
        if (message.requestId === listing.current) {
          setItems(message.items);
          return null;
        }
        if (message.requestId !== picking.current) return null;
        picking.current = '';
        if (message.selection) show({ selection: message.selection });
        else if (message.items.length > 1) show({ choices: message.items });
        else {
          show(null);
          return 'missed';
        }
        return 'picked';
      },
    }),
    [ask, items, list, pick, show],
  );
}
