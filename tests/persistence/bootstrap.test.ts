import { beforeEach, describe, expect, it, vi } from 'vitest';

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => void values.delete(key),
    setItem: (key, value) => void values.set(key, String(value)),
  } as Storage;
}

describe('persistence client bootstrap', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('prefers the editor grant learner-key cookie over the device key', async () => {
    vi.stubEnv('NEXT_PUBLIC_PERSISTENCE', '1');
    vi.stubEnv('NEXT_PUBLIC_PERSISTENCE_TOKEN', 'test-dev-token');
    vi.stubGlobal('window', {});
    vi.stubGlobal('localStorage', memoryStorage());
    vi.stubGlobal('document', {
      cookie: 'teaching_package_learner_key=tp%3Agrant-nonce-1',
    });

    const { getPersistenceLearnerKey } = await import('@/lib/persistence/bootstrap');
    await expect(getPersistenceLearnerKey()).resolves.toBe('tp:grant-nonce-1');
  });

  it('falls back to the device key when the grant cookie is absent', async () => {
    vi.stubEnv('NEXT_PUBLIC_PERSISTENCE', '1');
    vi.stubEnv('NEXT_PUBLIC_PERSISTENCE_TOKEN', 'test-dev-token');
    vi.stubGlobal('window', {});
    vi.stubGlobal('localStorage', memoryStorage());
    vi.stubGlobal('document', { cookie: '' });

    const { getPersistenceLearnerKey } = await import('@/lib/persistence/bootstrap');
    await expect(getPersistenceLearnerKey()).resolves.toMatch(/^anon:/);
  });

  it('leaves all sealed storage seams untouched when the flag is unset', async () => {
    vi.stubEnv('NEXT_PUBLIC_PERSISTENCE', '');

    const runtime = await import('@/lib/runtime/store');
    const documents = await import('@/lib/document-store');
    const assets = await import('@/lib/media/asset-pool-config');

    expect(runtime.isRuntimeStorageConfigured()).toBe(false);
    expect(documents.isDocumentStorageConfigured()).toBe(false);
    expect(assets.isAssetPoolStorageConfigured()).toBe(false);
  });

  it('configures the runtime, document and asset HTTP stores together', async () => {
    vi.stubEnv('NEXT_PUBLIC_PERSISTENCE', '1');
    vi.stubEnv('NEXT_PUBLIC_PERSISTENCE_TOKEN', 'test-dev-token');
    vi.stubGlobal('window', {});
    vi.stubGlobal('localStorage', memoryStorage());

    const { HttpAssetStore, HttpDocumentStore } = await import('@openmaic/storage');
    const { HttpRuntimeStore } = await import('@openmaic/storage/runtime/http');
    // Importing any seam must structurally run bootstrap before the seam can
    // resolve its default store.
    const runtime = await import('@/lib/runtime/store');
    const documents = await import('@/lib/document-store');
    const assets = await import('@/lib/media/asset-pool-config');

    expect(runtime.isRuntimeStorageConfigured()).toBe(true);
    expect(documents.isDocumentStorageConfigured()).toBe(true);
    expect(assets.isAssetPoolStorageConfigured()).toBe(true);

    const runtimeStore = runtime.getRuntimeStore();
    const documentStore = documents.getDocumentStore();
    expect(runtimeStore).toBeInstanceOf(HttpRuntimeStore);
    expect(documentStore).toBeInstanceOf(HttpDocumentStore);

    const documentInternals = documentStore as unknown as {
      validateSceneFn: unknown;
      validateStageFn: unknown;
    };
    expect(documentInternals.validateSceneFn).toBe(documents.validateAppScene);
    expect(documentInternals.validateStageFn).toBe(documents.validateAppStage);

    const headersOf = async (store: unknown, path: string) =>
      new Headers(
        await (
          store as {
            headersHook: (context: { method: string; path: string }) => Promise<HeadersInit>;
          }
        ).headersHook({ method: 'GET', path }),
      );

    const runtimeHeaders = await headersOf(runtimeStore, '/runtime/sessions/example');
    expect(runtimeHeaders.get('authorization')).toBe('Bearer test-dev-token');
    expect(runtimeHeaders.get('x-learner-key')).toMatch(/^anon:/);

    // The asset pool is a server-backed pool over the same endpoint, carrying
    // the same credentials the document store carries. Anything less and the
    // written-back reference would resolve for nobody.
    const assetStore = assets.resolveConfiguredAssetPoolStore();
    expect(assetStore).toBeInstanceOf(HttpAssetStore);
    expect(assets.isAssetPoolServerBacked()).toBe(true);
    expect((assetStore as unknown as { baseUrl: string }).baseUrl).toBe('/api/persistence');
    const assetHeaders = await headersOf(assetStore, '/assets');
    expect(assetHeaders.get('authorization')).toBe('Bearer test-dev-token');
    expect(assetHeaders.get('x-learner-key')).toBe(runtimeHeaders.get('x-learner-key'));

    runtime.resetRuntimeStorageForTests();
    documents.resetDocumentStorageForTests();
    assets.resetAssetPoolStorageForTests();
    expect(runtime.isRuntimeStorageConfigured()).toBe(false);
    expect(documents.isDocumentStorageConfigured()).toBe(false);
    expect(assets.isAssetPoolStorageConfigured()).toBe(false);
  });

  it('leaves the asset pool on its browser default in browser-only mode', async () => {
    vi.stubEnv('NEXT_PUBLIC_PERSISTENCE', '');
    vi.stubGlobal('window', {});
    vi.stubGlobal('localStorage', memoryStorage());

    const assets = await import('@/lib/media/asset-pool-config');
    await import('@/lib/document-store');

    expect(assets.isAssetPoolStorageConfigured()).toBe(false);
    expect(assets.resolveConfiguredAssetPoolStore()).toBeUndefined();
    expect(assets.isAssetPoolServerBacked()).toBe(false);
  });

  it('does not run client configuration during server module evaluation', async () => {
    vi.stubEnv('NEXT_PUBLIC_PERSISTENCE', '1');

    const runtime = await import('@/lib/runtime/store');
    const documents = await import('@/lib/document-store');
    const assets = await import('@/lib/media/asset-pool-config');

    expect(runtime.isRuntimeStorageConfigured()).toBe(false);
    expect(documents.isDocumentStorageConfigured()).toBe(false);
    expect(assets.isAssetPoolStorageConfigured()).toBe(false);
  });

  it('preflights both configured seams so a failure cannot partially configure bootstrap', async () => {
    vi.stubEnv('NEXT_PUBLIC_PERSISTENCE', '1');
    vi.stubGlobal('window', {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const documents = await import('@/lib/document-store/config');
    documents.configureDocumentStorage({});

    const runtime = await import('@/lib/runtime/store');
    const assets = await import('@/lib/media/asset-pool-config');

    expect(runtime.isRuntimeStorageConfigured()).toBe(false);
    expect(documents.isDocumentStorageConfigured()).toBe(true);
    expect(assets.isAssetPoolStorageConfigured()).toBe(false);
    expect(errorSpy).toHaveBeenCalledOnce();
    expect(errorSpy.mock.calls[0]?.[0]).toContain('FATAL');
  });

  // GTP DG5 T5 (D-8): a grant session's document reads declare the TE web learner's
  // delivery capabilities; outside one, the document headers are unchanged.
  // GTP final review fix 1: never `attempt_release_v1` on a document read.
  it('declares the TE web learner capabilities on a grant session’s document reads only', async () => {
    const documentHeaders = async (cookie: string) => {
      vi.resetModules();
      vi.stubEnv('NEXT_PUBLIC_PERSISTENCE', '1');
      vi.stubGlobal('window', {});
      vi.stubGlobal('localStorage', memoryStorage());
      vi.stubGlobal('document', { cookie });
      const documents = await import('@/lib/document-store');
      const store = documents.getDocumentStore() as unknown as {
        headersHook: (context: { method: string; path: string }) => Promise<HeadersInit>;
      };
      const headers = new Headers(
        await store.headersHook({ method: 'GET', path: '/documents/stage-1' }),
      );
      documents.resetDocumentStorageForTests();
      return headers;
    };
    const granted = await documentHeaders('teaching_package_learner_key=tp%3Agrant-nonce-1');
    // GTP fix-plan V1.1 D1-delivery (EXPECTATION CHANGED, labelled; was
    // 'activity_v1,pause_v1,typed_answer_v1'): the TE web player also declares
    // activity_conditional_v1 and mark_until_v1.
    // GTP fix-plan V1.1 F7-followup (EXPECTATION CHANGED, labelled; was without
    // ',reveal_v1,annotate_v1'): honoured by the server only under a g5.v16 grant.
    // Vertical expandable whiteboard, P7b (EXPECTATION CHANGED, labelled; was without
    // ',lecture_board_v1'): the player can play a lecture board. The server keeps the board
    // only for a staff preview grant on a g5.v16 package, and drops the token elsewhere.
    expect(granted.get('x-kafuo-client-capabilities')).toBe(
      'activity_v1,pause_v1,typed_answer_v1,activity_conditional_v1,mark_until_v1,reveal_v1,annotate_v1,lecture_board_v1',
    );
    expect(granted.get('x-kafuo-client-capabilities')).not.toContain('attempt_release_v1');
    expect(granted.get('x-learner-key')).toBe('tp:grant-nonce-1');
    const plain = await documentHeaders('');
    expect(plain.get('x-kafuo-client-capabilities')).toBeNull();
  });

  // Vertical expandable whiteboard (plan §4.10, §4.14): the document store's own `fetch` is
  // the one place the browser reads the runtime header of a document read. The session's
  // selection is recorded from it, and cleared by a later read without it.
  it('records the lecture board runtime header of the document store’s document read', async () => {
    vi.stubEnv('NEXT_PUBLIC_PERSISTENCE', '1');
    vi.stubGlobal('window', {});
    vi.stubGlobal('localStorage', memoryStorage());
    vi.stubGlobal('document', { cookie: 'teaching_package_learner_key=tp%3Agrant-nonce-1' });
    const answers: Array<Record<string, string>> = [
      { 'x-kafuo-lecture-board-runtime': 'expandable' },
      {},
    ];
    const requested: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        requested.push(String(input));
        return Response.json(
          { stage: { id: 'stage-1', name: 'Lesson', createdAt: 1, updatedAt: 1 }, scenes: [] },
          { headers: answers.shift() ?? {} },
        );
      }),
    );
    const documents = await import('@/lib/document-store');
    const { lectureBoardRuntimeFor } = await import('@/lib/classroom/stage-ownership-signal');
    const store = documents.getDocumentStore();
    expect(lectureBoardRuntimeFor('stage-1')).toBe('legacy');

    await store.loadDocument('stage-1');
    expect(requested).toEqual(['/api/persistence/documents/stage-1']);
    expect(lectureBoardRuntimeFor('stage-1')).toBe('expandable');
    expect(lectureBoardRuntimeFor('stage-2')).toBe('legacy');

    // The session's next document read carries no header: the selection is cleared.
    await store.loadDocument('stage-1');
    expect(lectureBoardRuntimeFor('stage-1')).toBe('legacy');
    documents.resetDocumentStorageForTests();
  });

  it('preflights the asset seam too, so a sealed pool cannot half-configure bootstrap', async () => {
    vi.stubEnv('NEXT_PUBLIC_PERSISTENCE', '1');
    vi.stubGlobal('window', {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const assets = await import('@/lib/media/asset-pool-config');
    assets.configureAssetPoolStorage({});

    const runtime = await import('@/lib/runtime/store');
    const documents = await import('@/lib/document-store/config');

    expect(runtime.isRuntimeStorageConfigured()).toBe(false);
    expect(documents.isDocumentStorageConfigured()).toBe(false);
    expect(errorSpy).toHaveBeenCalled();
    for (const call of errorSpy.mock.calls) expect(String(call[0])).toContain('FATAL');
  });
});
