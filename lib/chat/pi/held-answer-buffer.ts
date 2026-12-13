/**
 * GTP DG5 T4 (D-6): buffer-then-check for a Pi request on a held scene. From an agent's
 * first `text_delta` until its `agent_end`, every event is held in order; at `agent_end`
 * the agent's text is checked: a clean reply is emitted exactly as it came (same events,
 * same order), a reply stating a held answer loses its text deltas and gets one
 * `text_delta` with the fixed "try first" reply instead (its other events are kept).
 * A turn that ends without `agent_end` (done, error, the loop's end) is flushed the same way.
 *
 * GTP remediation GT-01: the text is not the only output.
 * - Content-bearing actions are checked BEFORE dispatch or persistence by the request's
 *   `HeldOutputGate` (`held-output-gate.ts`), so every action event that reaches this buffer
 *   is already admitted. A turn the gate withheld anything from gets the fixed reply, even
 *   when its own text is clean or it has no text at all.
 * - `cue_user`: a prompt stating a held answer is dropped (the cue itself stays).
 * - `done`: the director's tool trace (the director's own instructions, each child's raw
 *   text, native child runs) is reduced to its sequence, tool name and error flag; a
 *   compaction summary is emptied; an agent response preview stating a held answer becomes
 *   the fixed reply. The client stores `directorState` and sends it back, so nothing of a
 *   withheld reply returns through it.
 *
 * Used only when `resolvePiReplyGuard` returned a guard; every other request keeps the
 * route's own `send`.
 */
import type { StatelessEvent } from '@/lib/types/chat';

import type { HeldOutputGate } from './held-output-gate';
import type { SendEvent } from './types';

export interface HeldAnswerBuffer {
  send: SendEvent;
  /** Emits anything still held (checked). Call once the loop ends. */
  flush(): Promise<void>;
}

type DoneData = Extract<StatelessEvent, { type: 'done' }>['data'];

function guardedDone(
  data: DoneData,
  check: (reply: string) => boolean,
  replacement: string,
): DoneData {
  const next: DoneData = { ...data };
  if (data.directorToolTrace) {
    next.directorToolTrace = data.directorToolTrace.map((entry) => ({
      sequence: entry.sequence,
      toolName: entry.toolName,
      args: {},
      isError: entry.isError,
      resultPreview: '',
    }));
  }
  if (data.directorCompaction) {
    next.directorCompaction = {
      ...data.directorCompaction,
      events: data.directorCompaction.events.map((event) => ({ ...event, summary: '' })),
    };
  }
  if (data.directorState) {
    next.directorState = {
      ...data.directorState,
      agentResponses: data.directorState.agentResponses.map((response) =>
        check(response.contentPreview) ? { ...response, contentPreview: replacement } : response,
      ),
    };
  }
  return next;
}

export function bufferHeldAnswerReplies(
  send: SendEvent,
  check: (reply: string) => boolean,
  replacement: string,
  gate?: Pick<HeldOutputGate, 'withheld'>,
): HeldAnswerBuffer {
  let held: StatelessEvent[] | null = null;
  let text = '';

  /** The cue prompt and the `done` traces, as a guarded request may show them. */
  const outward = (event: StatelessEvent): StatelessEvent => {
    if (event.type === 'cue_user' && event.data.prompt && check(event.data.prompt)) {
      const { prompt: _withheld, ...data } = event.data;
      return { type: 'cue_user', data };
    }
    if (event.type === 'done') {
      return { type: 'done', data: guardedDone(event.data, check, replacement) };
    }
    return event;
  };

  const release = async (endingMessageId?: string) => {
    if (!held) {
      // GT-01: a turn whose content was withheld before any text still ends with the reply.
      if (endingMessageId && gate?.withheld(endingMessageId)) {
        await send({
          type: 'text_delta',
          data: { content: replacement, messageId: endingMessageId },
        });
      }
      return;
    }
    const events = held;
    const reply = text;
    held = null;
    text = '';
    const first = events.find((event) => event.type === 'text_delta');
    const messageId = first && first.type === 'text_delta' ? first.data.messageId : undefined;
    if (!check(reply) && !gate?.withheld(messageId ?? endingMessageId)) {
      for (const event of events) await send(event);
      return;
    }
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
      const guarded = outward(event);
      if (held && event.type !== 'agent_end' && event.type !== 'done' && event.type !== 'error') {
        held.push(guarded);
        return;
      }
      await release(event.type === 'agent_end' ? event.data.messageId : undefined);
      await send(guarded);
    },
    flush: () => release(),
  };
}
