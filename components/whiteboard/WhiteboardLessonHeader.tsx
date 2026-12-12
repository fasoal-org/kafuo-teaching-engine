'use client';

import { useRef, type ReactNode } from 'react';
import {
  ArrowLeft,
  Captions,
  ChevronLeft,
  ChevronRight,
  List,
  Maximize,
  Minimize,
  Pencil,
  X,
} from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useI18n } from '@/lib/hooks/use-i18n';
import { classroomExitLabelKey, exitClassroom } from '@/lib/workbench/classroom-exit';
import type { Scene } from '@/lib/types/stage';
import { Button } from '@/components/ui/button';

interface HeaderProps {
  scenes: readonly Scene[];
  index: number;
  emptyTitle: string;
  back?: ReactNode;
  hideBack?: boolean;
  edit?: () => void;
  fullscreen: boolean;
  toggleFullscreen: () => void;
  captions: boolean;
  toggleCaptions: () => void;
  select: (id: string) => void;
  prev?: () => void;
  next?: () => void;
}

export function WhiteboardLessonHeader({
  scenes,
  index,
  emptyTitle,
  back,
  hideBack,
  edit,
  fullscreen,
  toggleFullscreen,
  captions,
  toggleCaptions,
  select,
  prev,
  next,
}: HeaderProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { t } = useI18n();
  const router = useRouter();
  const params = useSearchParams();
  const title = t('whiteboard.contents');
  const current = scenes[index];
  const position = Math.min(index + 1, scenes.length);
  const screen = t(fullscreen ? 'stage.exitFullscreen' : 'stage.fullscreen');
  return (
    <header className="relative flex flex-wrap shrink-0 items-center gap-1 bg-background px-2 py-2 sm:gap-2 sm:px-5">
      {!hideBack &&
        (back ?? (
          <Button
            variant="ghost"
            size="icon"
            aria-label={t(classroomExitLabelKey(params))}
            onClick={() => exitClassroom(router, params)}
          >
            <ArrowLeft className="rtl:rotate-180" />
          </Button>
        ))}
      <Button
        variant="secondary"
        className="max-sm:me-auto max-sm:px-2"
        aria-label={title}
        aria-haspopup="dialog"
        onClick={() => {
          dialog.current?.showModal();
          dialog.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'center' });
        }}
      >
        <List />
        <span className="hidden md:inline">{title}</span>
        <bdi dir="ltr" className="text-xs tabular-nums">
          {position} / {scenes.length}
        </bdi>
      </Button>
      <h1
        className="max-sm:order-last max-sm:basis-full min-w-0 flex-1 truncate px-1 text-sm font-semibold sm:text-lg"
        title={current?.title ?? emptyTitle}
        aria-live="polite"
      >
        {current?.title ?? emptyTitle}
      </h1>
      {current?.type === 'whiteboard-episode' && (
        <Button
          size="icon"
          variant={captions ? 'secondary' : 'ghost'}
          aria-pressed={captions}
          title={t('whiteboard.captions')}
          aria-label={t('whiteboard.captions')}
          onClick={toggleCaptions}
        >
          <Captions />
        </Button>
      )}
      {edit && (
        <Button
          size="icon"
          variant="ghost"
          aria-label={t('whiteboard.editLesson')}
          title={t('whiteboard.editLesson')}
          onClick={edit}
        >
          <Pencil />
        </Button>
      )}
      <Button
        size="icon"
        variant="ghost"
        title={screen}
        aria-label={screen}
        onClick={toggleFullscreen}
      >
        {fullscreen ? <Minimize /> : <Maximize />}
      </Button>
      <div className="flex border-s ps-1">
        <Button
          size="icon"
          variant="ghost"
          title={t('quiz.previous')}
          aria-label={t('whiteboard.prevPart')}
          disabled={!prev}
          onClick={prev}
        >
          <ChevronLeft className="rtl:rotate-180" />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          title={t('quiz.next')}
          aria-label={t('whiteboard.nextPart')}
          disabled={!next}
          onClick={next}
        >
          <ChevronRight className="rtl:rotate-180" />
        </Button>
      </div>
      <div className="absolute inset-x-0 bottom-0 h-0.5 bg-muted">
        <div
          className="h-full bg-teal-600"
          style={{ width: (position / scenes.length) * 100 + '%' }}
        />
      </div>
      <dialog
        ref={dialog}
        aria-label={title}
        className="fixed inset-0 m-auto max-h-[80dvh] w-[min(26rem,92vw)] rounded-2xl bg-background text-foreground shadow-xl backdrop:bg-black/35"
      >
        <div className="sticky top-0 flex items-center justify-between border-b bg-background px-4 py-2 font-bold">
          {title}
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('common.close')}
            onClick={() => dialog.current?.close()}
          >
            <X />
          </Button>
        </div>
        <ol className="p-2">
          {scenes.map((scene, i) => (
            <li key={scene.id}>
              <button
                type="button"
                aria-current={i === index ? 'step' : undefined}
                className="flex w-full items-center gap-3 rounded-lg px-3 py-3 text-start text-sm hover:bg-muted aria-[current=step]:bg-teal-600/10 aria-[current=step]:font-bold"
                onClick={() => {
                  dialog.current?.close();
                  select(scene.id);
                }}
              >
                <span className="w-6 text-center tabular-nums text-muted-foreground">{i + 1}</span>
                <span className="flex-1">{scene.title}</span>
                {scene.type === 'quiz' && (
                  <span className="rounded bg-muted px-2 text-xs">
                    {t('whiteboard.checkpoint')}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ol>
      </dialog>
    </header>
  );
}
