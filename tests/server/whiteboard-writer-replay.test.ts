import { it, expect } from 'vitest';
import {
  replayAdmission,
  type ReplaySnapshot,
  type ReplayCall,
} from '../../scripts/whiteboard-writer-replay';
import { sceneRecovery } from '@/lib/server/teaching-package/whiteboard-episode/recovery';
const job: ReplaySnapshot = {
  pin: 'primary',
  sections: 1,
  calls: [],
  status: 'owned',
  elapsedMs: 0,
  hostRemainingMs: 2700000,
  waitMs: 0,
  remainingWorkMs: 0,
  committedMicros: 3000000,
  outstandingMicros: 0,
  remainingWorkMicros: 1000000,
  boundMicros: 250000,
};
const first: ReplayCall = {
  id: 'first',
  pin: 'primary',
  section: 0,
  kind: 'initial',
  request: 'base',
  result: 'timeout',
};
it('counts physical calls across transport, field, and register corrections after restart', () => {
  const calls: ReplayCall[] = [];
  for (const call of [
    { ...first, result: 'field_rejected' },
    { ...first, kind: 'field', id: 'second', request: 'x' },
    { ...first, kind: 'transport', id: 'third', request: 'x', result: 'register_rejected' },
    { ...first, kind: 'register', id: 'fourth', request: 'speech' },
  ] as const) {
    expect(replayAdmission(structuredClone({ ...job, calls }), call)).toBe('fits');
    calls.push(call);
  }
  expect(
    replayAdmission(
      { ...job, calls },
      { ...first, id: 'five', request: 'speech', kind: 'transport' },
    ),
  ).toBe('exhausted');
});
it('allows every planned section one first pass and shares three retries across all sections', () => {
  const calls: ReplayCall[] = [first, { ...first, id: 'b', section: 1 }];
  const snapshot = { ...job, sections: 3, calls };
  for (const section of [1, 0, 1]) {
    const retry = { ...first, id: String(calls.length), section, kind: 'transport' as const };
    expect(replayAdmission(snapshot, retry)).toBe('fits');
    calls.push(retry);
  }
  expect(replayAdmission(snapshot, { ...first, id: 'late', kind: 'transport' })).toBe('exhausted');
  expect(replayAdmission(snapshot, { ...first, id: 'c', section: 2 })).toBe('fits');
  expect(replayAdmission(snapshot, first)).toBe('duplicate');
  expect(replayAdmission(snapshot, { ...first, id: 'sub', section: 2, pin: 'fallback' })).toBe(
    'incompatible',
  );
});
it.each([
  'safety_refused',
  'request_rejected',
  'aborted',
  'provider_credit_exhausted',
  'in_flight',
  'succeeded',
] as const)('does not repeat %s', (result) => {
  expect(
    replayAdmission(
      { ...job, calls: [{ ...first, result }] },
      { ...first, id: 'next', kind: 'transport' },
    ),
  ).not.toBe('fits');
});
it('keeps interrupted requests identical and fails closed on changed input or uncertain ownership', () => {
  for (const status of [
    'cancelled',
    'ownership_lost',
    'storage_unavailable',
    'outage',
    'unsupported_image',
    'unavailable',
  ] as const)
    expect(replayAdmission({ ...job, status }, first)).toBe(status);
  expect(
    replayAdmission(
      { ...job, calls: [first] },
      { ...first, id: 'new', kind: 'transport', request: 'different' },
    ),
  ).toBe('changed_request');
  expect(
    replayAdmission(
      { ...job, calls: [{ ...first, result: 'rewrite_required' }] },
      { ...first, id: 'new', kind: 'rewrite' },
    ),
  ).toBe('invalid_correction');
});
it('requires transient evidence and rejects repeated corrections after restart', () => {
  const retry = { ...first, id: 'retry', kind: 'transport' as const };
  for (const [result, repeatable] of [
    ['provider_error', 'transient_transport'],
    ['unusable_output', 'incomplete_stream'],
  ] as const) {
    expect(replayAdmission({ ...job, calls: [{ ...first, result }] }, retry)).toBe('terminal');
    expect(replayAdmission({ ...job, calls: [{ ...first, result, repeatable }] }, retry)).toBe(
      'fits',
    );
  }
  const rejected = { ...first, result: 'rewrite_required' as const };
  const calls = [
    rejected,
    { ...rejected, id: 'B', kind: 'rewrite' as const, request: 'B' },
    { ...first, id: 'A', kind: 'rewrite' as const },
  ];
  expect(replayAdmission({ ...job, calls }, retry)).toBe('incompatible');
});
it('accounts for job-wide liability, remaining work, host lifetime and final save', () => {
  for (const delta of [-1, 0, 1]) {
    expect(replayAdmission({ ...job, outstandingMicros: 750000 + delta }, first)).toBe(
      delta > 0 ? 'cost' : 'fits',
    );
    expect(
      replayAdmission(
        { ...job, elapsedMs: 2400000 + delta, waitMs: 10000, remainingWorkMs: 50000 },
        first,
      ),
    ).toBe(delta > 0 ? 'deadline' : 'fits');
  }
  expect(replayAdmission({ ...job, hostRemainingMs: 30000 }, first)).toBe('deadline');
  expect(replayAdmission({ ...job, boundMicros: null }, first)).toBe('cost');
});
it('recovers 19 independent synthetic transcripts and invalidates changed predecessor and model inputs', async () => {
  const data = new Map<string, string>();
  const store = {
    async read(key: string) {
      return data.get(key) ?? null;
    },
    async save(key: string, value: string) {
      data.set(key, value);
    },
    async discard(key: string) {
      data.delete(key);
    },
  };
  const inputs = Array.from({ length: 20 }, (_, index) => ({ pin: job.pin, index, previous: 0 }));
  for (const input of inputs) {
    if (input.index === 4) continue;
    const saved = sceneRecovery(store, input.index, 'old');
    saved.record(input, 'synthetic');
    await saved.commit();
  }
  const restore = (input: (typeof inputs)[number]) =>
    sceneRecovery(store, input.index, 'new').reuse(input);
  const restored = await Promise.all(inputs.map(restore));
  expect(restored.filter(Boolean)).toHaveLength(19);
  expect(restored[4]).toBeNull();
  expect(await restore({ ...inputs[5]!, previous: 1 })).toBeNull();
  expect(await restore({ ...inputs[6]!, pin: 'fallback' })).toBeNull();
});
