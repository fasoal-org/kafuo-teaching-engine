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
import { BrandLockup } from '@/components/brand/brand-lockup';
import { cn } from '@/lib/utils';
import { outlineGroups } from '@/lib/whiteboard/book-section';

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
  /** Absent when the board shows its own captions control. */
  toggleCaptions?: () => void;
  /** Room for what a measured board puts here: its parts and starting again. */
  partsSlot?: (element: HTMLElement | null) => void;
  restartSlot?: (element: HTMLElement | null) => void;
  /** A part was chosen from the list. */
  select: (id: string) => void;
  /** The list opened over the lesson, or was closed with nothing chosen. */
  onOutline?: (open: boolean) => void;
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
  partsSlot,
  restartSlot,
  select,
  onOutline,
  prev,
  next,
}: HeaderProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const chosen = useRef(false);
  const { t } = useI18n();
  const router = useRouter();
  const params = useSearchParams();
  const title = t('whiteboard.contents');
  const current = scenes[index];
  const board = partsSlot !== undefined;
  // A board has no title for the learner until its work is out.
  const named = (scene: (typeof scenes)[number], i: number) =>
    scene.title || t('edit.slideInsertion.untitledPart', { order: i + 1 });
  // Parts with one name are told apart by their place, whatever else is known about them.
  const repeated = (name: string) => scenes.filter((scene) => scene.title === name).length > 1;
  const groups = outlineGroups(scenes);
  const heading = current ? named(current, index) : emptyTitle;

  const screen = t(fullscreen ? 'stage.exitFullscreen' : 'stage.fullscreen');
  return (
    <header
      className={cn(
        'relative flex flex-wrap shrink-0 items-center gap-1 bg-background px-2 py-2 sm:gap-2 sm:px-5',
        board && 'border-b short:flex-nowrap short:py-1',
      )}
    >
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
        className={cn('max-sm:px-2', board ? 'short:px-2' : 'max-sm:me-auto')}
        aria-label={title}
        aria-haspopup="dialog"
        onClick={() => {
          chosen.current = false;
          onOutline?.(true);
          dialog.current?.showModal();
          dialog.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'center' });
        }}
      >
        <List />
        <span className={cn('hidden sm:inline', board && 'short:hidden')}>{title}</span>
      </Button>
      {board && (
        <BrandLockup
          decorative
          useShortName
          className="hidden h-6 border-e pe-3 lg:inline-flex"
          logoClassName="h-6 w-auto"
          markClassName="size-6"
        />
      )}
      <h1
        className={cn(
          'min-w-0 flex-1 truncate px-1 text-sm font-semibold sm:text-lg',
          board ? 'short:text-sm' : 'max-sm:order-last max-sm:basis-full',
        )}
        title={heading}
        aria-live="polite"
      >
        {heading}
      </h1>
      {board && (
        <>
          <div
            ref={partsSlot}
            className="order-last flex min-w-0 basis-full justify-center empty:hidden lg:order-none lg:max-w-[46%] lg:basis-auto short:order-none short:max-w-[50%] short:basis-auto"
          />
          <div ref={restartSlot} className="flex empty:hidden" />
        </>
      )}
      {toggleCaptions && current?.type === 'whiteboard-episode' && (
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
      <dialog
        ref={dialog}
        aria-label={title}
        onClose={() => {
          if (!chosen.current) onOutline?.(false);
        }}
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
        <div className="p-2">
          {groups.map(({ section, items }, g) => {
            const name =
              section && (section.title ?? t('whiteboard.bookSection', { order: section.order }));
            return (
              <section
                key={items[0]!.scene.id}
                aria-label={name}
                className={g ? 'border-t pt-1' : undefined}
              >
                {name && (
                  <h3 className="px-3 pt-3 pb-1 text-xs font-bold text-muted-foreground">{name}</h3>
                )}
                <ol>
                  {items.map(({ scene, index: i }) => (
                    <li key={scene.id}>
                      <button
                        type="button"
                        aria-current={i === index ? 'step' : undefined}
                        className="flex w-full items-center gap-3 rounded-lg px-3 py-3 text-start text-sm hover:bg-muted aria-[current=step]:bg-teal-600/10 aria-[current=step]:font-bold"
                        onClick={() => {
                          // Closing reports only a list that was left without a choice.
                          chosen.current = true;
                          dialog.current?.close();
                          select(scene.id);
                        }}
                      >
                        <span
                          aria-hidden
                          className={
                            i === index
                              ? 'size-2 rounded-full bg-teal-600'
                              : 'size-2 rounded-full border border-muted-foreground'
                          }
                        />
                        <span className="flex-1">
                          {named(scene, i)}
                          {repeated(scene.title) && scene.title && (
                            <span className="block text-xs font-normal text-muted-foreground">
                              {t('edit.slideInsertion.untitledPart', { order: i + 1 })}
                            </span>
                          )}
                        </span>
                        {scene.type === 'quiz' && (
                          <span className="rounded bg-muted px-2 text-xs">
                            {t('whiteboard.checkpoint')}
                          </span>
                        )}
                      </button>
                    </li>
                  ))}
                </ol>
              </section>
            );
          })}
        </div>
      </dialog>
    </header>
  );
}
