'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  Captions,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  SkipBack,
  Settings2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { lessonTime } from './lesson-flow';
import type { BoardPart } from './board-parts';

const ROUND = 'size-11 rounded-full text-slate-700';

/** The parts of the lesson that were released, or are open to this reviewer. */
export function BoardPartTabs({
  parts,
  activeMs,
  label,
  onSelect,
}: {
  readonly parts: readonly BoardPart[];
  readonly activeMs: number;
  readonly label: string;
  readonly onSelect: (part: BoardPart) => void;
}) {
  const active = parts.findLastIndex((part) => part.open && part.startMs <= activeMs);
  const current = useRef<HTMLButtonElement>(null);
  // The names keep their room and the row scrolls, so the part that is on now is brought in view.
  useEffect(() => {
    current.current?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [active, parts.length]);
  if (parts.length < 2) return null;
  return (
    <nav
      aria-label={label}
      className="flex min-w-0 max-w-full gap-1 overflow-x-auto rounded-xl bg-slate-100 p-1"
      data-testid="board-parts"
    >
      {parts.map((part, index) => (
        <button
          key={part.stepId}
          ref={index === active ? current : undefined}
          type="button"
          dir="auto"
          title={part.title}
          disabled={!part.open}
          aria-current={index === active ? 'step' : undefined}
          onClick={() => onSelect(part)}
          className="min-h-9 min-w-20 max-w-64 shrink-0 grow truncate rounded-lg px-3 text-sm font-semibold text-slate-600 outline-offset-2 hover:bg-white/70 focus-visible:outline-2 focus-visible:outline-teal-700 disabled:cursor-not-allowed disabled:opacity-45 aria-[current=step]:bg-white aria-[current=step]:text-teal-900 aria-[current=step]:shadow-sm"
        >
          {part.title}
        </button>
      ))}
    </nav>
  );
}

/** One bar for the whole lesson, with a gap between its parts. Only released time can be chosen. */
function PartedProgress({
  parts,
  positionMs,
  totalMs,
  limitMs,
  label,
  disabled,
  onSeek,
}: {
  readonly parts: readonly BoardPart[];
  readonly positionMs: number;
  readonly totalMs: number;
  readonly limitMs: number;
  readonly label: string;
  readonly disabled: boolean;
  readonly onSeek: (ms: number) => void;
}) {
  // While dragging, only the thumb moves. The lesson moves once, when it is let go.
  const [draft, setDraft] = useState<number | null>(null);
  const shown = Math.min(totalMs, draft ?? positionMs);
  const spans = parts.length > 1 ? parts : [{ stepId: 'all', startMs: 0, endMs: totalMs }];
  const commit = () => {
    if (draft === null) return;
    setDraft(null);
    onSeek(draft);
  };
  return (
    <div className="relative flex h-11 min-w-0 flex-1 items-center short:max-lg:h-7" dir="ltr">
      <div className="flex h-1.5 w-full gap-1" aria-hidden="true">
        {spans.map(({ stepId, startMs, endMs }) => {
          const filled = Math.min(1, Math.max(0, (shown - startMs) / Math.max(1, endMs - startMs)));
          return (
            <span
              key={stepId}
              className="h-full overflow-hidden rounded-full bg-slate-200"
              style={{ flexGrow: Math.max(1, endMs - startMs), flexBasis: 0 }}
            >
              <span
                className="block h-full bg-teal-700"
                style={{ width: `${(filled * 100).toFixed(2)}%` }}
              />
            </span>
          );
        })}
      </div>
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-white bg-teal-700 shadow"
        style={{ left: `${(shown / Math.max(1, totalMs)) * 100}%` }}
      />
      <input
        type="range"
        min={0}
        max={Math.max(1, Math.round(totalMs))}
        step={1000}
        value={Math.round(shown)}
        disabled={disabled}
        aria-label={label}
        aria-valuetext={`${lessonTime(shown)} / ${lessonTime(totalMs)}`}
        onChange={(event) => setDraft(Math.min(limitMs, event.currentTarget.valueAsNumber))}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-default"
      />
    </div>
  );
}

export interface MeasuredBoardBarProps {
  readonly t: (key: string) => string;
  /** The step on the board now, or what the learner picked. */
  readonly children: ReactNode;
  readonly parts: readonly BoardPart[];
  readonly positionMs: number;
  readonly totalMs: number;
  /** The latest moment that may be chosen now. */
  readonly limitMs: number;
  readonly playing: boolean;
  readonly disabled: boolean;
  readonly onPlayPause: () => void;
  readonly onRestart: () => void;
  /** The header's place for it, as the bar keeps only what moves the lesson. */
  readonly restartSlot: HTMLElement | null;
  readonly onSeek: (ms: number) => void;
  readonly rate: number;
  readonly rates: readonly number[];
  readonly onRate: (rate: number) => void;
  readonly captions?: { readonly on: boolean; readonly toggle: () => void };
  readonly sound?: { readonly muted: boolean; readonly toggle: () => void };
  readonly settings: { readonly open: boolean; readonly toggle: () => void };
  readonly next?: ReactNode;
}

export function MeasuredBoardBar({
  t,
  children,
  parts,
  positionMs,
  totalMs,
  limitMs,
  playing,
  disabled,
  onPlayPause,
  onRestart,
  restartSlot,
  onSeek,
  rate,
  rates,
  onRate,
  captions,
  sound,
  settings,
  next,
}: MeasuredBoardBarProps) {
  const time = 'w-10 shrink-0 text-center text-xs tabular-nums text-slate-500';
  return (
    <div className="flex w-full min-w-0 flex-col short:flex-row short:items-center short:gap-3">
      {restartSlot &&
        createPortal(
          <Button
            variant="ghost"
            size="icon"
            title={t('whiteboard.episodeRestart')}
            aria-label={t('whiteboard.episodeRestart')}
            disabled={disabled}
            onClick={onRestart}
          >
            <SkipBack />
          </Button>,
          restartSlot,
        )}
      {/* One fixed row: choosing a part never changes the height of the board. */}
      <div
        className="flex h-11 min-w-0 items-center gap-2 whitespace-nowrap text-sm short:w-[38%] short:shrink-0"
        data-testid="board-row"
      >
        {children}
      </div>
      {/* The time has its own line where the buttons would leave it no room: a phone on its side too. */}
      <div
        className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0 not-short:sm:flex-nowrap not-short:sm:gap-x-3 short:flex-1 lg:flex-nowrap"
        dir="ltr"
      >
        <div className="order-2 me-auto flex items-center not-short:sm:order-none not-short:sm:me-0 lg:order-none lg:me-0">
          <Button
            variant="ghost"
            size="icon"
            className={ROUND}
            aria-label={t('whiteboard.back10')}
            title={t('whiteboard.back10')}
            disabled={disabled}
            onClick={() => onSeek(positionMs - 10_000)}
          >
            <span className="relative grid place-items-center">
              <RotateCcw className="size-6" />
              <span aria-hidden="true" className="absolute text-[8px] font-bold">
                10
              </span>
            </span>
          </Button>
          <Button
            size="icon"
            className="size-12 rounded-full bg-teal-800 text-white hover:bg-teal-900"
            aria-label={t(playing ? 'whiteboard.episodePause' : 'whiteboard.episodePlay')}
            disabled={disabled}
            onClick={onPlayPause}
          >
            {playing ? (
              <Pause className="size-5 fill-current" />
            ) : (
              <Play className="size-5 fill-current" />
            )}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className={ROUND}
            aria-label={t('whiteboard.forward10')}
            title={t('whiteboard.forward10')}
            disabled={disabled || positionMs >= limitMs}
            onClick={() => onSeek(Math.min(limitMs, positionMs + 10_000))}
          >
            <span className="relative grid place-items-center">
              <RotateCw className="size-6" />
              <span aria-hidden="true" className="absolute text-[8px] font-bold">
                10
              </span>
            </span>
          </Button>
        </div>
        <div className="order-1 flex w-full min-w-0 items-center gap-1 not-short:sm:order-none not-short:sm:w-auto not-short:sm:flex-1 lg:order-none lg:w-auto lg:flex-1">
          <span className={time}>{lessonTime(positionMs)}</span>
          <PartedProgress
            parts={parts}
            positionMs={positionMs}
            totalMs={totalMs}
            limitMs={limitMs}
            label={t('whiteboard.lessonTime')}
            disabled={disabled}
            onSeek={onSeek}
          />
          <span className={cn(time, 'short:hidden')}>{lessonTime(totalMs)}</span>
        </div>
        <div className="order-3 flex items-center not-short:sm:order-none lg:order-none">
          {next}
          <select
            aria-label={t('whiteboard.episodePlaybackSpeed')}
            className="h-11 rounded-lg bg-transparent px-1 text-sm font-semibold text-slate-700"
            value={rate}
            onChange={(event) => onRate(Number(event.currentTarget.value))}
          >
            {rates.map((option) => (
              <option key={option} value={option}>
                {option}×
              </option>
            ))}
          </select>
          {captions && (
            <Button
              variant="ghost"
              size="icon"
              className={cn(ROUND, captions.on && 'bg-teal-50 text-teal-800')}
              aria-pressed={captions.on}
              title={t('whiteboard.captions')}
              aria-label={t('whiteboard.captions')}
              onClick={captions.toggle}
            >
              <Captions />
            </Button>
          )}
          {sound && (
            <Button
              variant="ghost"
              size="icon"
              className={ROUND}
              aria-pressed={sound.muted}
              title={t('whiteboard.mute')}
              aria-label={t('whiteboard.mute')}
              onClick={sound.toggle}
            >
              {sound.muted ? <VolumeX /> : <Volume2 />}
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            className={ROUND}
            aria-expanded={settings.open}
            aria-label={t('whiteboard.playerSettings')}
            onClick={settings.toggle}
          >
            <Settings2 />
          </Button>
        </div>
      </div>
    </div>
  );
}

const PILL =
  'min-h-9 shrink-0 rounded-full bg-teal-50 px-3 sm:px-4 short:px-3 font-semibold text-teal-800 hover:bg-teal-100 focus-visible:outline-2 focus-visible:outline-teal-700 disabled:opacity-60';

export function BoardPill({
  children,
  onClick,
  label,
}: {
  readonly children: ReactNode;
  readonly onClick: () => void;
  readonly label?: string;
}) {
  return (
    <button type="button" className={PILL} onClick={onClick} aria-label={label}>
      {children}
    </button>
  );
}
