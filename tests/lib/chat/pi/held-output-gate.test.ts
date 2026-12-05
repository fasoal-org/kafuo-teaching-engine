/**
 * GTP remediation GT-01: on a guarded Pi request (a verified learner grant on a held scene,
 * or the fail-closed guard), no output channel states a held answer: streamed text, legacy
 * classroom actions (sent, ledgered), native whiteboard mutations (persisted, projected),
 * the cue prompt and the `done` event's traces. Harmless runtime-control actions and normal
 * scaffolding pass; a request without a gate is unchanged.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentConfig } from '@/lib/orchestration/registry/types';
import type { StatelessChatRequest, StatelessEvent } from '@/lib/types/chat';
import type { WhiteboardRuntimeService } from '@/lib/whiteboard/runtime/store';

const mocks = vi.hoisted(() => ({ buildAgent: vi.fn() }));
vi.mock('@/lib/agent/runtime/build-agent', () => ({ buildAgent: mocks.buildAgent }));
vi.mock('@/lib/agent/runtime/stream-fn', () => ({ createCallLlmStreamFn: vi.fn(() => vi.fn()) }));

import { bufferHeldAnswerReplies } from '@/lib/chat/pi/held-answer-buffer';
import {
  contentTextsOfAction,
  createHeldOutputGate,
  type HeldOutputGate,
} from '@/lib/chat/pi/held-output-gate';
import { buildChildActionTools } from '@/lib/chat/pi/tools/classroom-actions';
import { buildNativeWhiteboardTools } from '@/lib/chat/pi/tools/native-whiteboard';
import {
  HELD_ANSWER_REPLY_AR,
  heldAnswerReplyGuard,
  type HeldAnswer,
} from '@/lib/server/tutor/held-answer-guard';

const NUMBER: HeldAnswer = { answer: { type: 'number', value: 12 }, bookText: '3، 6، 9، ...' };
const guard = heldAnswerReplyGuard([NUMBER], ['3، 6، 9، ...']);
const failClosed = () => true;

const ACTIONS = [
  'spotlight',
  'laser',
  'wb_open',
  'wb_draw_text',
  'wb_draw_shape',
  'wb_draw_chart',
  'wb_draw_latex',
  'wb_draw_table',
  'wb_draw_line',
  'wb_draw_code',
  'wb_edit_code',
  'wb_clear',
  'wb_delete',
  'wb_close',
];
const teacher: AgentConfig = {
  id: 'teacher-1',
  name: 'AI teacher',
  role: 'teacher',
  persona: 'Teach clearly.',
  avatar: '',
  color: '#3366ff',
  allowedActions: ACTIONS,
  priority: 10,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
  isDefault: true,
};

function body(): StatelessChatRequest {
  return {
    messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'ساعدني' }] }],
    storeState: {
      stage: { id: 'stage-1', name: 'درس' },
      scenes: [
        {
          id: 'scene-1',
          title: 'تحقق',
          type: 'slide',
          content: { type: 'slide', canvas: { elements: [{ id: 'el-1', type: 'text' }] } },
        },
      ],
      currentSceneId: 'scene-1',
      mode: 'autonomous',
      whiteboardOpen: false,
    },
    config: { agentIds: [teacher.id], agentConfigs: [teacher], piEnableWhiteboardTools: true },
    apiKey: '',
  } as unknown as StatelessChatRequest;
}

function legacyTools(gate?: HeldOutputGate) {
  const sent: StatelessEvent[] = [];
  const onActionDone = vi.fn();
  const tools = buildChildActionTools({
    body: body(),
    agent: teacher,
    messageId: 'm1',
    send: async (event) => void sent.push(event),
    onActionDone,
    maxActionsPerAgent: 10,
    enableWhiteboardTools: true,
    ...(gate ? { heldOutputGate: gate } : {}),
  } as Parameters<typeof buildChildActionTools>[0]);
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const run = (name: string, params: Record<string, unknown>) =>
    byName.get(name)!.execute(`call-${name}`, params as never);
  return { sent, onActionDone, run };
}

function fakeService() {
  const append = vi.fn(async (input: { payload: { operation: { kind: string } } }) => {
    const operation = input.payload.operation as { kind: string; element?: { id: string } };
    return {
      committedSeq: 0,
      replayed: false,
      state: {
        sessionId: 's',
        lastSeq: 0,
        whiteboard: {
          id: 'b',
          viewportSize: 1000,
          viewportRatio: 0.5625,
          elements: operation.element ? [operation.element] : [],
        },
      },
    };
  });
  const service = {
    read: vi.fn(async () => ({ sessionId: null, whiteboard: null, lastSeq: null })),
    append,
    reconcileOperation: vi.fn(),
  } as unknown as WhiteboardRuntimeService;
  return { service, append };
}

function nativeTools(service: WhiteboardRuntimeService, gate?: HeldOutputGate) {
  const sent: StatelessEvent[] = [];
  const tools = buildNativeWhiteboardTools({
    agent: teacher,
    messageId: 'm1',
    send: async (event) => void sent.push(event),
    service,
    stageId: 'stage-1',
    learnerKey: 'learner-1',
    requestStartManualVisibilityRevision: 0,
    ...(gate ? { heldOutputGate: gate } : {}),
  } as Parameters<typeof buildNativeWhiteboardTools>[0]);
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const run = (name: string, params: Record<string, unknown>) =>
    byName.get(name)!.execute(`call-${name}`, params as never);
  return { sent, run };
}

describe('GT-01: action text extraction', () => {
  it('reads every written field; control actions carry none', () => {
    expect(contentTextsOfAction('wb_draw_latex', { latex: 'x = 12' })).toEqual(['x = 12']);
    expect(
      contentTextsOfAction('wb_draw_table', {
        data: [
          ['n', 'الحد'],
          ['4', '12'],
        ],
      }),
    ).toEqual(['n | الحد', '4 | 12']);
    expect(
      contentTextsOfAction('wb_draw_chart', {
        data: { labels: ['أ'], legends: ['ب'], series: [[12]] },
      }),
    ).toEqual(['أ', 'ب', '12']);
    expect(contentTextsOfAction('wb_draw_code', { code: 'print(12)' })).toEqual(['print(12)']);
    expect(contentTextsOfAction('wb_edit_code', { content: 'x = 12' })).toEqual(['x = 12']);
    expect(contentTextsOfAction('annotate', { label: '12' })).toEqual(['12']);
    expect(contentTextsOfAction('wb_transform', { latex: '12' })).toEqual(['12']);
    expect(contentTextsOfAction('spotlight', { elementId: '12' })).toEqual([]);
    expect(contentTextsOfAction('wb_draw_shape', { shape: 'circle', x: 12 })).toEqual([]);
  });
});

describe('GT-01: legacy classroom actions (checked before dispatch)', () => {
  it('a board action stating the held answer is never sent nor ledgered', async () => {
    const gate = createHeldOutputGate(guard);
    const { sent, onActionDone, run } = legacyTools(gate);
    const result = await run('wb_draw_latex', { latex: 'x = 12', x: 10, y: 10 });
    expect(sent).toEqual([]);
    expect(onActionDone).not.toHaveBeenCalled();
    expect(result.details).toMatchObject({ skipped: true, reason: 'held_answer_withheld' });
    expect(JSON.stringify(result)).not.toContain('12');
    expect(gate.withheld('m1')).toBe(true);
  });

  it('mixed output: control and scaffolding pass, only the unsafe action drops', async () => {
    const gate = createHeldOutputGate(guard);
    const { sent, run } = legacyTools(gate);
    await run('spotlight', { elementId: 'el-1' });
    await run('wb_draw_text', { content: 'لاحظ الفرق بين 3 و 6', x: 1, y: 1 });
    await run('wb_draw_table', {
      data: [
        ['n', 'الحد'],
        ['4', '12'],
      ],
      x: 1,
      y: 1,
      width: 1,
      height: 1,
    });
    await run('wb_draw_chart', {
      chartType: 'bar',
      data: { labels: ['4'], legends: ['الحد'], series: [[12]] },
      x: 1,
      y: 1,
      width: 1,
      height: 1,
    });
    expect(
      sent.map((event) => (event as { data: { actionName: string } }).data.actionName),
    ).toEqual(['spotlight', 'wb_draw_text']);
    expect(JSON.stringify(sent)).not.toContain('12');
  });

  it('a context-resolution failure (fail-closed guard): every written action drops, control passes', async () => {
    const gate = createHeldOutputGate(failClosed);
    const { sent, run } = legacyTools(gate);
    await run('spotlight', { elementId: 'el-1' });
    await run('wb_draw_shape', { shape: 'circle', x: 1, y: 1, width: 5, height: 5 });
    await run('wb_draw_text', { content: 'لاحظ الفرق', x: 1, y: 1 });
    expect(
      sent.map((event) => (event as { data: { actionName: string } }).data.actionName),
    ).toEqual(['spotlight', 'wb_draw_shape']);
    expect(gate.withheld('m1')).toBe(true);
  });

  it('without a gate (every unrestricted request) the action is sent as before', async () => {
    const { sent, onActionDone, run } = legacyTools();
    await run('wb_draw_latex', { latex: 'x = 12', x: 10, y: 10 });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      type: 'action',
      data: { actionName: 'wb_draw_latex', params: { latex: 'x = 12' } },
    });
    expect(onActionDone).toHaveBeenCalledTimes(1);
  });
});

describe('GT-01: native whiteboard mutations (checked before persistence)', () => {
  it('a mutation stating the held answer is never appended nor projected', async () => {
    const { service, append } = fakeService();
    const gate = createHeldOutputGate(guard);
    const { sent, run } = nativeTools(service, gate);
    const result = await run('wb_draw_text', {
      content: 'الحد التالي 12',
      x: 1,
      y: 1,
      expectedLastSeq: null,
    });
    expect(append).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
    expect(result).toMatchObject({ isError: true, details: { code: 'HELD_ANSWER_WITHHELD' } });
    expect(JSON.stringify(result)).not.toContain('12');
    const edit = await run('wb_edit_code', {
      elementId: 'e',
      operation: 'insert_after',
      lineId: 'L1',
      content: 'answer = 12',
      expectedLastSeq: 0,
    });
    expect(append).not.toHaveBeenCalled();
    expect(edit).toMatchObject({ details: { code: 'HELD_ANSWER_WITHHELD' } });
    expect(gate.withheld('m1')).toBe(true);
  });

  it('persisted board state after a rejection holds only the admitted element', async () => {
    const { service, append } = fakeService();
    const { run } = nativeTools(service, createHeldOutputGate(guard));
    await run('wb_draw_latex', { latex: 'a_n = 12', x: 1, y: 1, expectedLastSeq: null });
    await run('wb_draw_text', { content: 'كم نضيف كل مرة؟', x: 1, y: 1, expectedLastSeq: null });
    expect(append).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(append.mock.calls)).not.toContain('12');
  });

  it('without a gate the mutation is appended as before', async () => {
    const { service, append } = fakeService();
    const { run } = nativeTools(service);
    await run('wb_draw_text', { content: 'الحد التالي 12', x: 1, y: 1, expectedLastSeq: null });
    expect(append).toHaveBeenCalledTimes(1);
  });
});

describe('GT-01: the stream (buffer) on a guarded request', () => {
  const sink = () => {
    const out: StatelessEvent[] = [];
    return { out, send: async (event: StatelessEvent) => void out.push(event) };
  };

  it('a turn whose action was withheld gets the fixed reply even with clean text', async () => {
    const gate = createHeldOutputGate(guard);
    gate.admits('m1', 'wb_draw_latex', { latex: '12' });
    const { out, send } = sink();
    const buffer = bufferHeldAnswerReplies(send, guard, HELD_ANSWER_REPLY_AR, gate);
    await buffer.send({
      type: 'agent_start',
      data: { messageId: 'm1', agentId: 'a', agentName: 'A' },
    });
    await buffer.send({ type: 'text_delta', data: { content: 'انظر للسبورة', messageId: 'm1' } });
    await buffer.send({ type: 'agent_end', data: { messageId: 'm1', agentId: 'a' } });
    expect(out[1]).toEqual({
      type: 'text_delta',
      data: { content: HELD_ANSWER_REPLY_AR, messageId: 'm1' },
    });
  });

  it('a tool executed before any text: the turn still ends with the fixed reply', async () => {
    const gate = createHeldOutputGate(guard);
    const { out, send } = sink();
    const buffer = bufferHeldAnswerReplies(send, guard, HELD_ANSWER_REPLY_AR, gate);
    await buffer.send({
      type: 'agent_start',
      data: { messageId: 'm1', agentId: 'a', agentName: 'A' },
    });
    expect(gate.admits('m1', 'wb_draw_text', { content: 'الجواب 12' })).toBe(false);
    await buffer.send({ type: 'agent_end', data: { messageId: 'm1', agentId: 'a' } });
    expect(out.map((event) => event.type)).toEqual(['agent_start', 'text_delta', 'agent_end']);
    expect(out[1]).toEqual({
      type: 'text_delta',
      data: { content: HELD_ANSWER_REPLY_AR, messageId: 'm1' },
    });
  });

  it('the cue prompt and the done event never carry the held answer', async () => {
    const { out, send } = sink();
    const buffer = bufferHeldAnswerReplies(send, guard, HELD_ANSWER_REPLY_AR);
    await buffer.send({ type: 'cue_user', data: { fromAgentId: 'a', prompt: 'الجواب 12، صح؟' } });
    await buffer.send({
      type: 'done',
      data: {
        totalActions: 0,
        totalAgents: 1,
        directorToolTrace: [
          {
            sequence: 1,
            toolName: 'call_agent',
            args: { agentId: 'a', instruction: 'قل له إن الحد التالي 12' },
            isError: false,
            resultPreview: 'A: الحد التالي 12',
            details: { text: 'الحد التالي 12' },
          },
        ],
        directorCompaction: {
          enabled: true,
          contextWindow: 1,
          reserveTokens: 1,
          keepRecentTokens: 1,
          checkCount: 1,
          triggerCount: 1,
          failures: [],
          events: [
            {
              tokensBefore: 1,
              tokensAfter: 1,
              messagesBefore: 1,
              messagesAfter: 1,
              firstKeptEntryId: 'e',
              summary: 'المعلم قال 12',
            },
          ],
        },
        directorState: {
          turnCount: 1,
          agentResponses: [
            {
              agentId: 'a',
              agentName: 'A',
              contentPreview: 'الحد التالي 12',
              actionCount: 0,
              whiteboardActions: [],
            },
          ],
          whiteboardLedger: [],
        },
      },
    });
    expect(JSON.stringify(out)).not.toContain('12');
    expect(out[0]).toEqual({ type: 'cue_user', data: { fromAgentId: 'a' } });
    const done = out[1] as Extract<StatelessEvent, { type: 'done' }>;
    expect(done.data.directorState?.agentResponses[0]?.contentPreview).toBe(HELD_ANSWER_REPLY_AR);
    expect(done.data.directorToolTrace?.[0]).toMatchObject({ sequence: 1, toolName: 'call_agent' });
  });

  it('normal scaffolding passes unchanged, cue and done included', async () => {
    const { out, send } = sink();
    const buffer = bufferHeldAnswerReplies(send, guard, HELD_ANSWER_REPLY_AR);
    const events: StatelessEvent[] = [
      { type: 'agent_start', data: { messageId: 'm1', agentId: 'a', agentName: 'A' } },
      {
        type: 'text_delta',
        data: { content: 'كم نضيف كل مرة؟ لاحظ الفرق بين 3 و 6.', messageId: 'm1' },
      },
      { type: 'agent_end', data: { messageId: 'm1', agentId: 'a' } },
      { type: 'cue_user', data: { fromAgentId: 'a', prompt: 'جرّب الآن' } },
    ];
    for (const event of events) await buffer.send(event);
    expect(out).toEqual(events);
  });
});

describe('GT-01: end to end through call_agent (legacy child)', () => {
  beforeEach(() => mocks.buildAgent.mockReset());

  function childSaying(json: string) {
    let handler: ((event: unknown) => unknown) | null = null;
    mocks.buildAgent.mockReturnValue({
      subscribe: (next: (event: unknown) => unknown) => {
        handler = next;
        return () => {};
      },
      prompt: async () => {},
      waitForIdle: async () => {
        await handler?.({
          type: 'message_update',
          assistantMessageEvent: { type: 'text_delta', delta: json },
        });
      },
      state: { messages: [{ role: 'assistant', content: [{ type: 'text', text: json }] }] },
    });
  }

  async function runTurn(gate: HeldOutputGate | undefined, json: string) {
    childSaying(json);
    const { buildCallAgentTool } = await import('@/lib/chat/pi/tools/call-agent');
    const out: StatelessEvent[] = [];
    const sink = async (event: StatelessEvent) => void out.push(event);
    const buffer = gate ? bufferHeldAnswerReplies(sink, guard, HELD_ANSWER_REPLY_AR, gate) : null;
    const ledger: unknown[] = [];
    const tool = buildCallAgentTool({
      body: body(),
      agentConfigs: [teacher],
      send: buffer ? buffer.send : sink,
      languageModel: {} as never,
      onAgentDone: vi.fn(),
      onActionDone: (record) => void (record && ledger.push(record)),
      thinkingConfig: { mode: 'disabled', enabled: false },
      abortSignal: new AbortController().signal,
      maxAgentTurns: 3,
      getAgentTurnCount: () => 0,
      getAgentResponses: () => [],
      getWhiteboardLedger: () => [],
      maxActionsPerAgent: 8,
      enableWhiteboardTools: true,
      ...(gate ? { heldOutputGate: gate } : {}),
    } as Parameters<typeof buildCallAgentTool>[0]);
    await tool.execute('call-1', { agentId: teacher.id, instruction: 'ساعده' });
    await buffer?.flush();
    return { out, ledger };
  }

  const leaking = JSON.stringify([
    { type: 'action', name: 'wb_draw_latex', params: { latex: 'a_4 = 12', x: 1, y: 1 } },
    { type: 'text', content: 'انظر للسبورة.' },
  ]);

  it('the board action comes before the text: dropped, the reply is the fixed one', async () => {
    const { out, ledger } = await runTurn(createHeldOutputGate(guard), leaking);
    expect(JSON.stringify(out)).not.toContain('12');
    expect(ledger).toEqual([]);
    expect(out.filter((event) => event.type === 'text_delta')).toEqual([
      {
        type: 'text_delta',
        data: { content: HELD_ANSWER_REPLY_AR, messageId: expect.any(String) },
      },
    ]);
  });

  it('an unguarded turn streams the same output exactly as before', async () => {
    const { out, ledger } = await runTurn(undefined, leaking);
    expect(out.map((event) => event.type)).toEqual([
      'agent_start',
      'action',
      'text_delta',
      'agent_end',
    ]);
    expect(ledger).toHaveLength(1);
  });
});
