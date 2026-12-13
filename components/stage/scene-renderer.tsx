'use client';

import { useMemo } from 'react';
import type { Scene, StageMode } from '@/lib/types/stage';
import { SlideEditor as SlideRenderer } from '../slide-renderer/Editor';
import { QuizView } from '../scene-renderers/quiz-view';
import { BankQuizView } from '../scene-renderers/bank-quiz-view';
import { InteractiveRenderer } from '../scene-renderers/interactive-renderer';
import { PBLRenderer } from '../scene-renderers/pbl-renderer';
import { WhiteboardEpisodeRenderer } from '../scene-renderers/whiteboard-episode-renderer';

interface SceneRendererProps {
  readonly inlinePractice?: boolean;
  readonly scene: Scene;
  readonly mode: StageMode;
}

/**
 * Playback scene dispatcher. In Pro (edit) mode, Stage renders EditShell
 * directly as a top-level takeover — SceneRenderer is only on the playback
 * path, so it does not branch on `mode === 'edit'`.
 */
export function SceneRenderer({ scene, mode, inlinePractice }: SceneRendererProps) {
  const renderer = useMemo(() => {
    switch (scene.type) {
      case 'slide':
        if (scene.content.type !== 'slide') return <div>Invalid slide content</div>;
        return <SlideRenderer mode={mode} />;
      case 'quiz':
        if (scene.content.type !== 'quiz') return <div>Invalid quiz content</div>;
        // W6: a bank quiz shows the approved Kafuo question-bank questions.
        if (scene.questionSource === 'bank') {
          return (
            <BankQuizView
              key={scene.id}
              questions={scene.content.questions}
              sceneId={scene.id}
              stageId={scene.stageId}
            />
          );
        }
        return (
          <QuizView
            inlinePractice={inlinePractice}
            key={scene.id}
            questions={scene.content.questions}
            sceneId={scene.id}
            stageId={scene.stageId}
          />
        );
      case 'interactive':
        if (scene.content.type !== 'interactive') return <div>Invalid interactive content</div>;
        return <InteractiveRenderer content={scene.content} sceneId={scene.id} />;
      case 'pbl':
        if (scene.content.type !== 'pbl') return <div>Invalid PBL content</div>;
        return <PBLRenderer content={scene.content} mode={mode} sceneId={scene.id} />;
      case 'whiteboard-episode':
        return <WhiteboardEpisodeRenderer key={scene.stageId} scene={scene} />;
      default:
        return <div>Unknown scene type</div>;
    }
  }, [scene, mode, inlinePractice]);

  return <div className="w-full h-full">{renderer}</div>;
}
