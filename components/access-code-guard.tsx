'use client';

import { useEffect, useState, ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { AccessCodeModal } from '@/components/access-code-modal';
import { markClassroomPreview } from '@/lib/access-code/classroom-preview';
import { classroomStageIdFromPathname } from '@/lib/access-code/classroom-stage-id';
import {
  createEditorQuizPreview,
  EditorQuizContext,
  type EditorQuizPreview,
} from '@/lib/quiz/editor-preview';
import { useSettingsStore } from '@/lib/store/settings';

export function AccessCodeGuard({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  // The classroom the browser is actually opening, if this page is one: an editor
  // handoff's Stage-scoped grant covers exactly that classroom and no other page.
  const stageId = classroomStageIdFromPathname(pathname);
  const [status, setStatus] = useState<{
    enabled: boolean;
    authenticated: boolean;
    loading: boolean;
    stageId?: string | null;
    preview?: EditorQuizPreview;
  }>({ enabled: false, authenticated: false, loading: true });

  useEffect(() => {
    let cancelled = false;
    let clearPreview: (() => void) | undefined;
    // With a classroom Stage id the status route also checks the editor grant
    // (owner, 21 Nov 2026): a handoff-redeemed browser opens its own classroom
    // without the access-code modal. Without one the question is unchanged.
    const url = stageId
      ? `/api/access-code/status?stageId=${encodeURIComponent(stageId)}`
      : '/api/access-code/status';
    fetch(url)
      .then((res) => res.json())
      .then((data) => {
        if (!cancelled) {
          const preview =
            stageId && data.enabled && !data.authenticated && data.editorGrantCovered === true
              ? createEditorQuizPreview(stageId)
              : undefined;
          if (preview) clearPreview = markClassroomPreview(preview.stageId);
          setStatus({
            stageId,
            preview,
            enabled: data.enabled,
            authenticated: data.authenticated,
            loading: false,
          });
        }
      })
      .catch(() => {
        if (!cancelled) {
          // Default to requiring auth on error — safer than silently disabling
          setStatus({
            stageId,
            enabled: true,
            authenticated: false,
            loading: false,
          });
        }
      });
    return () => {
      cancelled = true;
      clearPreview?.();
    };
  }, [stageId]);

  const pending = status.loading || status.stageId !== stageId;
  const needsAuth = !pending && status.enabled && !status.authenticated && !status.preview;

  return (
    <>
      {needsAuth && (
        <AccessCodeModal
          open={true}
          onSuccess={() => {
            setStatus((s) => ({ ...s, authenticated: true }));
            // ServerProvidersInit runs on mount, which on an ACCESS_CODE-gated
            // deployment is before any access cookie exists: the middleware
            // answers 401 and the store silently keeps its blank defaults.
            // Nothing re-fetches afterwards, so every server-configured
            // provider reads as unconfigured until a manual reload. Re-fetch
            // now that the request will be authorized.
            void useSettingsStore.getState().fetchServerProviders();
          }}
        />
      )}
      <EditorQuizContext.Provider
        value={!stageId ? null : pending || needsAuth ? undefined : (status.preview ?? null)}
      >
        {children}
      </EditorQuizContext.Provider>
    </>
  );
}
