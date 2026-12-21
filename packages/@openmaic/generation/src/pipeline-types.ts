/**
 * Type definitions for the generation pipeline.
 */

import type { WhiteboardMarkOp, WhiteboardOp } from '@openmaic/dsl';

// ==================== Agent Info ====================

/** Lightweight agent info passed to the generation pipeline */
export interface AgentInfo {
  id: string;
  name: string;
  role: string;
  persona?: string;
}

// ==================== Cross-Page Context ====================

/** Cross-page context for maintaining speech coherence across scenes */
export interface SceneGenerationContext {
  pageIndex: number; // Current page (1-based)
  totalPages: number; // Total number of pages
  allTitles: string[]; // All page titles in order
  previousSpeeches: string[]; // Speech texts from the previous page only
  /**
   * Experiment (owner, 1 Dec 2026, conceptual-teaching audit RC3): what the earlier pages
   * of THIS run actually showed, read from their generated content (never the plan, never a
   * model summary). Absent → unchanged prompt.
   */
  taughtSoFar?: TaughtPageNote[];
  /**
   * Experiment C5.6 (owner, 1 Dec 2026, N1 narration): on a g5.v13 MATH slide the previous
   * page as its OUTLINE states it — its title and key points — so that no narration reads
   * another narration. Sent only with an empty `previousSpeeches`. Absent → unchanged prompt.
   */
  previousPage?: { title: string; keyPoints: readonly string[] };
  /**
   * g5.v16 (DG2-WP4): ids and short labels from the plan, never narration text; absent →
   * unchanged prompt.
   */
  liveIntents?: {
    open: Array<{ id: string; label: string; openedOnPage: number }>;
    resolvesHere: string[];
    threadsHere: Array<{ id: string; label: string }>;
  };
}

/** The disclosed authored state sent to the native Writer before its own episode. */
export interface WhiteboardWriterBoardObject {
  id: string;
  episodeId: string;
  drawing: Exclude<Extract<WhiteboardOp, { id: string }>, WhiteboardMarkOp>;
  marks?: WhiteboardMarkOp[];
  /** Source program capability, for inline rendering of predecessor ink. */
  guidedBoard?: true;
  offset?: { x: number; y: number };
  replacement?: { text: string } | { latex: string };
  /** A prior region erase needs live measurement before this object can be referenced. */
  needsMeasurement?: true;
}

/** One earlier generated page, as {@link SceneGenerationContext.taughtSoFar} lists it. */
export interface TaughtPageNote {
  /** The page's 1-based position. */
  page: number;
  title: string;
  /** The bold terms its canvas showed (a teaching slide only), deduplicated and short. */
  terms: string[];
}

// ==================== Generated Slide Data Interface ====================

/**
 * AI-generated slide data structure
 * Used to parse AI responses
 */
export interface GeneratedSlideData {
  elements: Array<{
    type: 'text' | 'image' | 'video' | 'shape' | 'chart' | 'latex' | 'line';
    left: number;
    top: number;
    width: number;
    height: number;
    [key: string]: unknown;
  }>;
  background?: {
    type: 'solid' | 'gradient';
    color?: string;
    gradient?: {
      type: 'linear' | 'radial';
      colors: Array<{ pos: number; color: string }>;
      rotate: number;
    };
  };
  remark?: string;
}

// ==================== Types ====================

export interface GenerationResult<T> {
  success: boolean;
  data?: T;
  error?: string;
}

export type AICallFn = (
  systemPrompt: string,
  userPrompt: string,
  images?: Array<{ id: string; src: string }>,
) => Promise<string>;
