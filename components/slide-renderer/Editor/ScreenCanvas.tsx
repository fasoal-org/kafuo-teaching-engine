'use client';

import { ScreenElement } from './ScreenElement';
import { HighlightOverlay } from './HighlightOverlay';
import { SpotlightOverlay } from './SpotlightOverlay';
import { LaserOverlay } from './LaserOverlay';
import { RendererScreenCanvas } from './RendererScreenCanvas';
import { useSlideBackgroundStyle } from '@/lib/hooks/use-slide-background-style';
import { useCanvasStore } from '@/lib/store';
import { useSyncCanvasViewportFromSlide } from '@/lib/store/sync-canvas-viewport';
import { useSceneData, useSceneSelector } from '@/lib/contexts/scene-context';
import { LectureMarksOverlay } from './LectureMarksOverlay';
import { useLectureMarksView } from './use-lecture-marks';
import { findElementGeometry } from '@/lib/utils/geometry';
import type { SlideContent } from '@/lib/types/stage';
import type { PPTElement, SlideBackground } from '@openmaic/dsl';
import type { PercentageGeometry } from '@/lib/types/action';
import { useViewportSize } from './Canvas/hooks/useViewportSize';
import { useRef, useMemo } from 'react';
import { AnimatePresence } from 'motion/react';
import { isPlaybackRendererEnabled } from '@/lib/config/feature-flags';

export function ScreenCanvas() {
  useSyncCanvasViewportFromSlide();
  const canvasScale = useCanvasStore.use.canvasScale();
  const elements = useSceneSelector<SlideContent, PPTElement[]>(
    (content) => content.canvas.elements,
  );
  const canvasRef = useRef<HTMLDivElement>(null);

  // Viewport size and positioning
  const { viewportStyles } = useViewportSize(canvasRef);

  // Get background style
  const background = useSceneSelector<SlideContent, SlideBackground | undefined>(
    (content) => content.canvas.background,
  );
  const { backgroundStyle } = useSlideBackgroundStyle(background);

  // Get visual effect state
  const laserElementId = useCanvasStore.use.laserElementId();
  const laserOptions = useCanvasStore.use.laserOptions();
  const zoomTarget = useCanvasStore.use.zoomTarget();
  // GTP DG4: reveal targets stay hidden until revealed; subpart targets and annotate marks
  // are drawn by the lecture overlay. All absent for today's scenes.
  const { sceneId } = useSceneData<SlideContent>();
  const { hiddenElementIds, annotations } = useLectureMarksView(sceneId);
  const shownElements = useMemo(
    () =>
      hiddenElementIds
        ? elements.filter((element) => !hiddenElementIds.includes(element.id))
        : elements,
    [elements, hiddenElementIds],
  );
  const spotlightElementId = useCanvasStore.use.spotlightElementId();
  const spotlightTarget = useCanvasStore.use.spotlightOptions()?.target;
  const laserTarget = laserOptions?.target;
  const laserColor = laserOptions?.color;
  const spotlightMark = useMemo(
    () =>
      spotlightTarget && spotlightElementId
        ? { elementId: spotlightElementId, target: spotlightTarget }
        : null,
    [spotlightElementId, spotlightTarget],
  );
  const laserMark = useMemo(
    () =>
      laserTarget && laserElementId
        ? { elementId: laserElementId, target: laserTarget, color: laserColor }
        : null,
    [laserElementId, laserTarget, laserColor],
  );

  // Compute laser pointer geometry
  const laserGeometry = useMemo<PercentageGeometry | null>(() => {
    if (!laserElementId) return null;
    const element = elements.find((el) => el.id === laserElementId);
    if (!element) return null;
    return findElementGeometry(
      { type: 'slide', content: { canvas: { elements } } } as Record<string, unknown>,
      laserElementId,
    );
  }, [laserElementId, elements]);

  // Compute zoom target geometry
  const zoomGeometry = useMemo<PercentageGeometry | null>(() => {
    if (!zoomTarget) return null;
    const element = elements.find((el) => el.id === zoomTarget.elementId);
    if (!element) return null;
    return findElementGeometry(
      { type: 'slide', content: { canvas: { elements } } } as Record<string, unknown>,
      zoomTarget.elementId,
    );
  }, [zoomTarget, elements]);

  return (
    <div className="relative h-full w-full overflow-hidden select-none" ref={canvasRef}>
      <div
        className="absolute shadow-[0_0_0_1px_rgba(0,0,0,0.01),0_0_12px_0_rgba(0,0,0,0.1)] rounded-lg overflow-hidden transition-transform duration-700"
        style={{
          width: `${viewportStyles.width * canvasScale}px`,
          height: `${viewportStyles.height * canvasScale}px`,
          left: `${viewportStyles.left}px`,
          top: `${viewportStyles.top}px`,
          ...(zoomTarget && zoomGeometry
            ? {
                transform: `scale(${zoomTarget.scale})`,
                transformOrigin: `${zoomGeometry.centerX}% ${zoomGeometry.centerY}%`,
              }
            : {}),
        }}
      >
        {/* Background layer */}
        <div
          className="w-full h-full bg-position-center rounded-lg"
          style={{ ...backgroundStyle }}
        ></div>

        {/* Content layer - scaled */}
        <div
          className="absolute top-0 left-0 origin-top-left"
          style={{
            width: `${viewportStyles.width}px`,
            height: `${viewportStyles.height}px`,
            transform: `scale(${canvasScale})`,
          }}
        >
          {shownElements.map((element) => (
            <ScreenElement
              key={element.id}
              elementInfo={element}
              elementIndex={elements.indexOf(element) + 1}
            />
          ))}

          {/* Highlight overlay - stacked above elements */}
          <HighlightOverlay />
        </div>

        {/* Spotlight overlay - covers the entire slide, positioned via DOM measurement */}
        <SpotlightOverlay />

        {/* Visual effects layer - outside the scale layer, using percentage coordinates */}
        <div className="absolute inset-0 pointer-events-none" style={{ padding: '5%' }}>
          <div className="relative w-full h-full">
            {/* Laser pointer overlay */}
            <AnimatePresence>
              {laserElementId && laserGeometry && !laserTarget && (
                <LaserOverlay
                  key={`laser-${laserElementId}`}
                  geometry={laserGeometry}
                  color={laserOptions?.color}
                  duration={laserOptions?.duration}
                />
              )}
            </AnimatePresence>
          </div>
        </div>
      </div>
      {/* GTP DG4 lecture overlay: mounted only while there is a target or a mark. */}
      {spotlightMark || laserMark || annotations.length > 0 ? (
        <LectureMarksOverlay
          spotlight={spotlightMark}
          laser={laserMark}
          annotations={annotations}
        />
      ) : null}
    </div>
  );
}

export function PlaybackScreenCanvas() {
  return isPlaybackRendererEnabled() ? <RendererScreenCanvas /> : <ScreenCanvas />;
}
