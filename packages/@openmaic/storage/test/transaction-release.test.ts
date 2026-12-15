import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { nodePostgresTransaction } from '../src/server/reference.js';

function fixture(failures: Record<string, Error> = {}) {
  const client = Object.assign(new EventEmitter(), {
    query: vi.fn(async (sql: string) => {
      if (failures[sql]) throw failures[sql];
      return { rows: [] };
    }),
    release: vi.fn(),
  });
  return { client, tx: nodePostgresTransaction({ connect: async () => client }) };
}

describe('node-postgres client release', () => {
  it('preserves the original error when rollback also fails and evicts the client', async () => {
    const { tx, client } = fixture({ ROLLBACK: new Error('offline') });
    const original = new Error('write failed');
    await expect(
      tx(async () => {
        throw original;
      }),
    ).rejects.toBe(original);
    expect(client.release).toHaveBeenCalledExactlyOnceWith(true);
  });

  it.each(['BEGIN', 'COMMIT'])('evicts after a lost %s response', async (sql) => {
    const original = new Error('lost response');
    const { tx, client } = fixture({ [sql]: original });
    await expect(tx(async () => 1)).rejects.toBe(original);
    expect(client.release).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('handles a checked-out disconnect and never commits or returns a broken client', async () => {
    const { tx, client } = fixture();
    const original = new Error('disconnect');
    await expect(tx(async () => client.emit('error', original))).rejects.toBe(original);
    expect(client.query).not.toHaveBeenCalledWith('COMMIT');
    expect(client.release).toHaveBeenCalledExactlyOnceWith(true);
    expect(client.listenerCount('error')).toBe(0);
  });

  it('keeps a healthy client reusable after a domain rejection and successful rollback', async () => {
    const { tx, client } = fixture();
    await expect(
      tx(async () => {
        throw new Error('domain refusal');
      }),
    ).rejects.toThrow('domain refusal');
    expect(client.release).toHaveBeenCalledExactlyOnceWith();
    expect(client.listenerCount('error')).toBe(0);
    expect(await tx(async () => 1)).toBe(1);
    expect(client.listenerCount('error')).toBe(0);
  });
});
