import { ensureGenerationUsageSchema } from '@/lib/persistence/generation-usage';
import { PgAssetStore, ensureAssetSchema } from '@openmaic/storage/asset/pg';
import { PgDocumentStore, ensureDocumentSchema } from '@openmaic/storage/document/pg';
import { PgRuntimeStore, ensureSchema } from '@openmaic/storage/runtime/pg';
import {
  nodePostgresTransaction,
  type ConnectableQueryable,
} from '@openmaic/storage/server/reference';
import { Pool } from 'pg';

import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
import { lazyAssetByteStore } from '@/lib/persistence/asset-byte-store';
import { resolveAssetQuotaBytes } from '@/lib/persistence/asset-quota';
import { ensureBoardDiagnosticsSchemaSafely } from '@/lib/persistence/board-diagnostics';
import { ensureLegacyHelpTurnsSchema } from '@/lib/persistence/legacy-help-turns';
import { ensureMeterFinalizeOutboxSchema } from '@/lib/persistence/meter-finalize-outbox';
import { ensureOwnerMaterialSchema } from '@/lib/persistence/owner-materials';
import { ensureStageMetaSchema } from '@/lib/persistence/stage-meta';
import { ensureTeachingModelAttemptsSchema } from '@/lib/persistence/teaching-model-attempts';
import { ensureTeachingPackageSchema } from '@/lib/persistence/teaching-package';
import { ensureTutorRuntimeSchema } from '@/lib/persistence/tutor-runtime';
import { APP_RUNTIME_PAYLOAD_VALIDATORS } from '@/lib/runtime/payload-validators';
import { ensureHandoffNonceSchema } from '@/lib/server/tutor/handoff-nonce-store';

export type PersistencePoolFactory = (connectionString: string) => Pool;

export interface ServerPersistenceProvider {
  pool: Pool;
  runtimeStore: PgRuntimeStore;
  documentStore: PgDocumentStore;
  assetStore: PgAssetStore;
}

interface ProviderState {
  connectionString?: string;
  providerPromise?: Promise<ServerPersistenceProvider>;
}

const PROVIDER_STATE_KEY = Symbol.for('openmaic.persistence.provider');
const globalState = globalThis as typeof globalThis & {
  [key: symbol]: ProviderState | undefined;
};
const providerState = (globalState[PROVIDER_STATE_KEY] ??= {});

async function createServerPersistenceProvider(
  connectionString: string,
  poolFactory: PersistencePoolFactory,
): Promise<ServerPersistenceProvider> {
  // Resolved before anything is opened: a malformed ceiling is a configuration
  // mistake, and refusing it here costs no connection and no schema work.
  // Allocation is reachable by any caller this deployment admits, so the
  // store's own quota is what keeps it from growing without bound.
  const quotaBytes = resolveAssetQuotaBytes();
  const pool = poolFactory(connectionString);
  // pg emits idle-client disconnects here. Do not log the client or its credentials.
  pool.on?.('error', () => console.warn('persistence_connection_unavailable'));
  const queryable = pool as unknown as ConnectableQueryable;
  try {
    await ensureSchema(queryable);
    await ensureDocumentSchema(queryable);
    await ensureStageMetaSchema(queryable);
    await ensureOwnerMaterialSchema(queryable);
    // After ensureDocumentSchema: the teaching package tables carry FKs to
    // document_stages, so the document schema must exist first.
    await ensureTeachingPackageSchema(queryable);
    // Kafuo R1 teaching model ledger (attempts, worker heartbeats, calibration).
    // Standalone tables — no FK into the package tables — so order is free.
    await ensureTeachingModelAttemptsSchema(queryable);
    await ensureGenerationUsageSchema(queryable);
    // Lecture board diagnostics (owner, 7 Dec 2026): standalone, no FK; evidence of what
    // the board guard and validators did, kept even when the attempt fails. Optional, so
    // best-effort: a failure here is logged and never fails or closes shared persistence.
    await ensureBoardDiagnosticsSchemaSafely(queryable);
    // Kafuo R1 student runtime (conversations, messages, help sessions,
    // groundings). After the package schema: help sessions reference
    // teaching_package_versions.
    await ensureTutorRuntimeSchema(queryable);
    // Kafuo R1 meter finalize outbox — standalone, transactional with the
    // turn completion (plan §8.6).
    await ensureMeterFinalizeOutboxSchema(queryable);
    // Kafuo R1 legacy Help model-turn results (plan §5.1 `legacy_help_turns`):
    // standalone, 7-day retention through the accounting sweeper.
    await ensureLegacyHelpTurnsSchema(queryable);
    // ET-16 (a) single-use handoff nonces (`tutor_handoff_redemptions`):
    // standalone. Created at boot so a redeem never depends on lazy DDL (G2).
    await ensureHandoffNonceSchema(queryable);
    await ensureAssetSchema(queryable);
    const withTransaction = nodePostgresTransaction(queryable);
    const byteStore = lazyAssetByteStore(process.env.ASSET_S3_BUCKET, queryable);
    return {
      pool,
      runtimeStore: new PgRuntimeStore(queryable, {
        withTransaction,
        payloadValidators: APP_RUNTIME_PAYLOAD_VALIDATORS,
      }),
      documentStore: new PgDocumentStore(queryable, {
        withTransaction,
        validateScene: validateAppScene,
        validateStage: validateAppStage,
      }),
      assetStore: new PgAssetStore(queryable, {
        withTransaction,
        byteStore,
        ...(quotaBytes === undefined ? {} : { quotaBytes }),
      }),
    };
  } catch (error) {
    await pool.end().catch(() => {});
    throw error;
  }
}

/** Shared server bootstrap used by both HTTP persistence and Pi composition. */
export function getServerPersistenceProvider(
  connectionString: string,
  poolFactory: PersistencePoolFactory = (value) =>
    new Pool({ connectionString: value, connectionTimeoutMillis: 10000 }),
): Promise<ServerPersistenceProvider> {
  if (providerState.providerPromise && providerState.connectionString === connectionString) {
    return providerState.providerPromise;
  }

  providerState.connectionString = connectionString;
  const initialization = createServerPersistenceProvider(connectionString, poolFactory).catch(
    (error) => {
      if (providerState.providerPromise === initialization) {
        providerState.providerPromise = undefined;
        providerState.connectionString = undefined;
      }
      throw error;
    },
  );
  providerState.providerPromise = initialization;
  return initialization;
}
