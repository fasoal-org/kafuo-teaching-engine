/**
 * Best-effort writer of lecture board diagnostics (owner, 7 Dec 2026): the three
 * generation paths call it right after the board validation screen, outside any package
 * save, so the evidence survives an attempt that fails later. It never throws and never
 * logs board text. Without a database (the filesystem classroom path) it does nothing.
 */
import type { Queryable } from '@openmaic/storage/document/pg';

import {
  recordBoardDiagnosticsSafely,
  type BoardDiagnosticInput,
} from '@/lib/persistence/board-diagnostics';
import { getServerPersistenceProvider } from '@/lib/persistence/server-provider';

export type { BoardDiagnosticInput };

export async function recordBoardDiagnosticsBestEffort(
  inputs: readonly BoardDiagnosticInput[],
): Promise<number> {
  const connection = process.env.DATABASE_URL ?? '';
  if (inputs.length === 0 || !connection) return 0;
  try {
    return await recordBoardDiagnosticsSafely(
      async () => (await getServerPersistenceProvider(connection)).pool as unknown as Queryable,
      inputs,
    );
  } catch {
    return 0;
  }
}
