/**
 * GTP DG5 T4 (D-6): buffer-then-check for a Pi request on a held scene. From an agent's
 * first `text_delta` until its `agent_end`, every event is held in order; at `agent_end`
 * the agent's text is checked: a clean reply is emitted exactly as it came (same events,
 * same order), a reply stating a held answer loses its text deltas and gets one
 * `text_delta` with the fixed "try first" reply instead (its other events are kept).
 * A turn that ends without `agent_end` (done, error, the loop's end) is flushed the same way.
 *
 * Used only when `resolvePiReplyGuard` returned a guard; every other request keeps the
 * route's own `send`.
 */
import type { StatelessEvent } from '@/lib/types/chat';

import type { SendEvent } from './types';

export interface HeldAnswerBuffer {
  send: SendEvent;
  /** Emits anything still held (checked). Call once the loop ends. */
  flush(): Promise<void>;
}

export function bufferHeldAnswerReplies(
  send: SendEvent,
  check: (reply: string) => boolean,
  replacement: string,
): HeldAnswerBuffer {
  let held: StatelessEvent[] | null = null;
  let text = '';

  const release = async () => {
    if (!held) return;
    const events = held;
    const reply = text;
    held = null;
    text = '';
    if (!check(reply)) {
      for (const event of events) await send(event);
      return;
    }
    const first = events.find((event) => event.type === 'text_delta');
    const messageId = first && first.type === 'text_delta' ? first.data.messageId : undefined;
    let replaced = false;
    for (const event of events) {
      if (event.type !== 'text_delta') {
        await send(event);
        continue;
      }
      if (replaced) continue;
      replaced = true;
      await send({
        type: 'text_delta',
        data: { content: replacement, ...(messageId ? { messageId } : {}) },
      });
    }
  };

  return {
    async send(event) {
      if (event.type === 'text_delta') {
        held ??= [];
        held.push(event);
        text += event.data.content;
        return;
      }
      if (held && event.type !== 'agent_end' && event.type !== 'done' && event.type !== 'error') {
        held.push(event);
        return;
      }
      await release();
      await send(event);
    },
    flush: release,
  };
}
