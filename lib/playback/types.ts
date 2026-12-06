/**
 * Playback Types - Types for lecture playback and live discussion engine
 */
import type { ActivityAction } from '@openmaic/dsl';

export interface PlaybackSnapshot {
  sceneIndex: number;
  actionIndex: number;
  consumedDiscussions: string[];
  sceneId?: string;
  /**
   * GTP fix-plan V1.1 D1-review M1: the activity whose authored recheck is armed at this
   * position (present only then), so a restore plays the recheck instead of skipping it.
   */
  armedRecheck?: string;
}

/** Visual effects (for onEffectFire callback) */
export type Effect =
  | { kind: 'spotlight'; targetId: string; dimOpacity?: number }
  | { kind: 'laser'; targetId: string; color?: string };

/** Engine mode state machine */
export type EngineMode = 'idle' | 'playing' | 'paused' | 'live';

/** Discussion topic state */
export type TopicState = 'active' | 'pending' | 'closed';

/** Trigger event (for proactive discussion card) */
export interface TriggerEvent {
  id: string;
  question: string;
  prompt?: string;
  agentId?: string;
}

/** Playback engine callbacks */
export interface PlaybackEngineCallbacks {
  onModeChange?: (mode: EngineMode) => void;
  onSceneChange?: (sceneId: string) => void;
  onSpeechStart?: (text: string) => void;
  onSpeechEnd?: () => void;
  onTextDelta?: (content: string) => void;
  onSpeakerChange?: (role: string) => void;
  onEffectFire?: (effect: Effect) => void;

  // Proactive discussion
  onProactiveShow?: (trigger: TriggerEvent) => void;
  onProactiveHide?: () => void;

  // Discussion lifecycle
  onDiscussionConfirmed?: (topic: string, prompt?: string, agentId?: string) => void;
  onDiscussionEnd?: () => void;
  onUserInterrupt?: (text: string) => void;

  // Topic / Transcript
  onTopicStart?: (type: 'lecture' | 'discussion', title: string) => void;
  onTopicAppend?: (role: string, text: string) => void;
  onTopicEnd?: () => void;

  // Progress tracking (for persistence)
  onProgress?: (snapshot: PlaybackSnapshot) => void;

  /** Check if a given agent is in the user's selected list (for skipping discussion actions) */
  isAgentSelected?: (agentId: string) => boolean;

  /** Get current playback speed multiplier (e.g. 1, 1.5, 2) */
  getPlaybackSpeed?: () => number;

  onComplete?: () => void;

  // GTP DG5-WP1: authored pauses. Absent handler: an automatic pause still waits its
  // interval silently; a learner-resumed pause without a handler is skipped (nothing
  // could resume it).
  onAuthoredPauseStart?: (pause: AuthoredPauseEvent) => void;
  onAuthoredPauseEnd?: (pauseId: string) => void;

  // GTP DG5-WP4: in-slide activities. Absent handler: the activity is skipped (today's
  // behaviour for an unknown action), so a consumer without the UI never stalls.
  onActivityStart?: (activity: ActivityEvent) => void;
  onActivityEnd?: (activityId: string) => void;
}

/** GTP DG5-WP1: an authored pause as the UI sees it. */
export interface AuthoredPauseEvent {
  id: string;
  sceneId: string;
  purpose: string;
  resume: 'auto' | 'learner';
  /** Automatic: the interval; learner: a suggested length (may be absent). */
  durationMs?: number;
}

/** GTP DG5-WP4: an in-slide activity as the UI sees it (the action as delivered). */
export interface ActivityEvent {
  id: string;
  sceneId: string;
  action: ActivityAction;
}
