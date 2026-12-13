import {
  BrowserKVStore,
  HttpAssetStore,
  HttpDocumentStore,
  type HttpAssetHeadersHook,
  type HttpDocumentHeadersHook,
} from '@openmaic/storage';
import { HttpRuntimeStore, type HttpRuntimeHeadersHook } from '@openmaic/storage/runtime/http';

import {
  assertDocumentStorageConfigurable,
  configureDocumentStorage,
  type DocumentStorageOptions,
} from '@/lib/document-store/config';
import {
  assertAssetPoolStorageConfigurable,
  configureAssetPoolStorage,
  type AssetPoolStorageOptions,
} from '@/lib/media/asset-pool-config';
import { assertRuntimeStorageConfigurable, configureRuntimeStorage } from '@/lib/runtime/config';
import { getLearnerKey } from '@/lib/runtime/learner-key';
import { comparisonPaneStageId, fetchStageMeta } from '@/lib/classroom/stage-meta-client';
import { readGrantLearnerKeyCookie } from '@/lib/persistence/grant-session';
import {
  CLIENT_CAPABILITIES_HEADER,
  TE_WEB_DOCUMENT_CAPABILITIES,
} from '@/lib/playback/attempt-hold';
import { lectureBoardRuntimeAwareFetch } from '@/lib/persistence/lecture-board-runtime-fetch';
import {
  revisionAwareFetch,
  withExpectedSceneRevs,
} from '@/lib/persistence/scene-revision-registry';

let deviceKv: BrowserKVStore | undefined;
let learnerKeyPromise: Promise<string> | undefined;
let comparisonLearner: { stageId: string; key: Promise<string> } | undefined;

function getComparisonLearnerKey(stageId: string): Promise<string> {
  if (comparisonLearner?.stageId === stageId) return comparisonLearner.key;

  const pending = fetchStageMeta(stageId)
    .then((result) => {
      if (result.outcome !== 'found' || !result.meta.comparisonLearnerKey)
        throw new Error('The comparison Stage access could not be established');
      return result.meta.comparisonLearnerKey;
    })
    .catch((error) => {
      // A transient failure may be retried, but never borrows the other pane's hint.
      if (comparisonLearner?.key === pending) comparisonLearner = undefined;
      throw error;
    });
  comparisonLearner = { stageId, key: pending };
  return pending;
}

export function isBrowserPersistenceEnabled(): boolean {
  return typeof window !== 'undefined' && process.env.NEXT_PUBLIC_PERSISTENCE === '1';
}

export function getPersistenceLearnerKey(): Promise<string> {
  if (!isBrowserPersistenceEnabled()) {
    return Promise.reject(new Error('Browser persistence is not enabled'));
  }
  const comparisonStageId = comparisonPaneStageId(window.location, window.parent !== window);
  if (comparisonStageId) return getComparisonLearnerKey(comparisonStageId);

  // A grant session runs in its own `tp:<nonce>` sandbox, separate from any
  // real learner partition and from this device's own partition.
  const grantLearnerKey = readGrantLearnerKeyCookie();
  if (grantLearnerKey) return Promise.resolve(grantLearnerKey);
  return (learnerKeyPromise ??= getLearnerKey((deviceKv ??= new BrowserKVStore())).catch(
    (error) => {
      learnerKeyPromise = undefined;
      throw error;
    },
  ));
}

export async function getPersistenceRequestHeaders(): Promise<Record<string, string>> {
  if (!isBrowserPersistenceEnabled()) return {};
  const resolvedLearnerKey = await getPersistenceLearnerKey();
  const token = process.env.NEXT_PUBLIC_PERSISTENCE_TOKEN;
  return {
    'x-learner-key': resolvedLearnerKey,
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
}

if (isBrowserPersistenceEnabled()) {
  const learnerKey = getPersistenceLearnerKey;
  const headers = getPersistenceRequestHeaders;

  const runtimeOptions = {
    store: () =>
      new HttpRuntimeStore({
        baseUrl: '/api/persistence',
        headers: headers satisfies HttpRuntimeHeadersHook,
      }),
    learnerKey,
  };
  // Teaching Package grant writes carry the Scene revisions they are based on
  // and learn the revisions they produced (single-slide-regeneration-plan
  // §11.3); a Stage the revision registry never bound adds nothing, so every
  // other document request is byte-identical to before.
  // GTP DG5 T5 (D-8): a Teaching Package grant session's document reads declare the TE web
  // learner's delivery capabilities. The server reads the declaration on a LEARNER grant only
  // (the delivery projection); a preview or edit grant reads the Stage unchanged whatever it
  // declares. Outside a grant session nothing is added.
  // GTP final review fix 1: never `attempt_release_v1` here, so a pinned or existing Stage is
  // read exactly as today; only the per-scene re-read of a held scene declares it.
  const documentHeaders: HttpDocumentHeadersHook = async (context) => {
    const base = withExpectedSceneRevs(await headers(), context);
    return readGrantLearnerKeyCookie()
      ? { ...base, [CLIENT_CAPABILITIES_HEADER]: TE_WEB_DOCUMENT_CAPABILITIES }
      : base;
  };
  const documentOptions: DocumentStorageOptions = {
    store: ({ validateScene, validateStage }) =>
      new HttpDocumentStore({
        baseUrl: '/api/persistence',
        headers: documentHeaders,
        // Expandable whiteboard (plan §4.14): the one place the browser reads the runtime
        // header of a document read (the Staff Preview session's selection).
        fetch: lectureBoardRuntimeAwareFetch(revisionAwareFetch(globalThis.fetch.bind(globalThis))),
        validateScene,
        validateStage,
      }),
  };
  // The document outlives the browser that produced it, so the media it
  // references must too: generated bytes go to the same endpoint under the
  // same credentials, and the document holds the id the pool allocated.
  // `serverBacked` is what tells local-cache cleanup that these refs are not
  // this browser's to delete.
  const assetOptions: AssetPoolStorageOptions = {
    store: () =>
      new HttpAssetStore({
        baseUrl: '/api/persistence',
        headers: headers satisfies HttpAssetHeadersHook,
      }),
    serverBacked: true,
  };
  try {
    // All checks are mutation-free. Once they pass, the synchronous configure
    // calls cannot leave only a subset of the persistence seams configured.
    assertRuntimeStorageConfigurable();
    assertDocumentStorageConfigurable();
    assertAssetPoolStorageConfigurable();
    configureRuntimeStorage(runtimeOptions);
    configureDocumentStorage(documentOptions);
    configureAssetPoolStorage(assetOptions);
  } catch (error) {
    console.error(
      'FATAL: server-backed persistence bootstrap failed; no storage seam changes were applied',
      error,
    );
  }
}
