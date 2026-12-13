/**
 * Prompt and context building utilities for the generation pipeline.
 */

import type { PdfImage } from './outline-types.js';
import type { AgentInfo, SceneGenerationContext, TaughtPageNote } from './pipeline-types.js';
import type { KafuoTeacherIdentity } from './teacher-identity.js';

/** Build a course context string for injection into action prompts */
export function buildCourseContext(
  ctx?: SceneGenerationContext,
  /** g5.v12 (W2.5): page 1 is the lesson's short opening, never a course introduction. */
  options: {
    bookPartOpener?: boolean;
    /** GTP DG2 C1c (g5.v16 only): the opener's length is the Teaching Model Flow's. */
    openerLengthFromFlow?: boolean;
  } = {},
): string {
  if (!ctx) return '';

  const lines: string[] = [];

  // Course outline with position marker (the PLAN: a later title is not yet taught)
  lines.push(ctx.taughtSoFar ? 'Course Outline (planned pages):' : 'Course Outline:');
  ctx.allTitles.forEach((t, i) => {
    const marker = i === ctx.pageIndex - 1 ? ' ← current' : '';
    lines.push(`  ${i + 1}. ${t}${marker}`);
  });

  // Position information
  lines.push('');
  lines.push(
    'IMPORTANT: All pages belong to the SAME class session. Do NOT greet again after the first page. When referencing content from earlier pages, say "we just covered" or "as mentioned on page N" — NEVER say "last class" or "previous session" because there is no previous session.',
  );
  lines.push('');
  if (ctx.pageIndex === 1) {
    lines.push(
      options.bookPartOpener && options.openerLengthFromFlow
        ? "Position: This is the FIRST page, the lesson's light intro, as long as the Teaching Model Flow's opener sets; no course introduction."
        : options.bookPartOpener
          ? "Position: This is the FIRST page, the lesson's light intro: about 4–6 sentences (roughly 20–35 seconds), no course introduction."
          : 'Position: This is the FIRST page. Open with a greeting and course introduction.',
    );
  } else if (ctx.pageIndex === ctx.totalPages) {
    lines.push('Position: This is the LAST page. Conclude the course with a summary and closing.');
    lines.push(
      'Transition: Continue naturally from the previous page. Do NOT greet or re-introduce.',
    );
  } else {
    lines.push(`Position: Page ${ctx.pageIndex} of ${ctx.totalPages} (middle of the course).`);
    lines.push(
      'Transition: Continue naturally from the previous page. Do NOT greet or re-introduce.',
    );
  }

  // Experiment (1 Dec 2026, audit RC3): what earlier pages actually showed.
  const taught = taughtSoFarLines(ctx.taughtSoFar);
  if (taught.length > 0) {
    lines.push('');
    lines.push(...taught);
  }

  // GTP DG2-WP4 W2 (g5.v16 only): the plan's live questions and threads at this page.
  const intents = liveIntentLines(ctx.liveIntents);
  if (intents.length > 0) {
    lines.push('');
    lines.push(...intents);
  }

  // Previous page speech for transition reference
  if (ctx.previousSpeeches.length > 0) {
    lines.push('');
    lines.push('Previous page speech (for transition reference):');
    const lastSpeech = ctx.previousSpeeches[ctx.previousSpeeches.length - 1];
    lines.push(`  "...${lastSpeech.slice(ctx.taughtSoFar ? -300 : -150)}"`);
  } else if (ctx.previousPage) {
    // Experiment C5.6 (owner, 1 Dec 2026, N1 narration): a g5.v13 MATH slide reads the
    // previous page from its outline, never from its narration.
    lines.push('');
    lines.push('Previous page (title and what it showed), for the transition:');
    lines.push(`  ${ctx.previousPage.title}`);
    for (const point of ctx.previousPage.keyPoints) lines.push(`  - ${point}`);
  }

  return lines.join('\n');
}

/** At most this many live entries reach a prompt (W2: 6 entries × 80-character labels). */
export const LIVE_INTENTS_MAX_ENTRIES = 6;
const LIVE_INTENT_LABEL_MAX = 80;

/**
 * GTP DG2-WP4 W2: the live-intent block of the course context, or `[]` when there is
 * none (every pinned version: the field is absent, so the prompt keeps its bytes).
 */
export function liveIntentLines(liveIntents: SceneGenerationContext['liveIntents']): string[] {
  if (!liveIntents) return [];
  const cap = (text: string) =>
    text.length > LIVE_INTENT_LABEL_MAX ? text.slice(0, LIVE_INTENT_LABEL_MAX).trimEnd() : text;
  const open = liveIntents.open.slice(0, LIVE_INTENTS_MAX_ENTRIES);
  const threads = liveIntents.threadsHere.slice(
    0,
    Math.max(0, LIVE_INTENTS_MAX_ENTRIES - open.length),
  );
  const resolves = liveIntents.resolvesHere.slice(0, LIVE_INTENTS_MAX_ENTRIES);
  if (open.length === 0 && threads.length === 0 && resolves.length === 0) return [];
  const lines = ['Open questions and threads (from the lesson plan; ids and short labels only):'];
  for (const entry of open) {
    lines.push(`- ${entry.id} (opened on page ${entry.openedOnPage}): ${cap(entry.label)}`);
  }
  if (resolves.length > 0) {
    lines.push(
      `This page resolves: ${resolves.join(', ')}. Answer it explicitly and link back to it.`,
    );
  }
  if (threads.length > 0) {
    lines.push(
      `This page continues: ${threads.map((thread) => `${thread.id} ${cap(thread.label)}`).join('; ')}.`,
    );
  }
  return lines;
}

/** The most earlier pages {@link taughtSoFarLines} lists (the latest ones). */
export const TAUGHT_SO_FAR_MAX_PAGES = 14;
/** The most bold terms one page contributes, and the longest one kept. */
const TAUGHT_TERMS_PER_PAGE = 4;
const TAUGHT_TERM_MAX_CHARS = 70;

/** Roles whose canvas terms are taught ideas (definitions, rules, the closing list). */
const TERM_ROLES: ReadonlySet<string> = new Set([
  'orientation',
  'explanation',
  'procedure',
  'summary',
]);

function plainText(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Experiment (owner, 1 Dec 2026, audit RC3): the note of one GENERATED page for the
 * narration of later pages — its title and, on a teaching slide, the bold terms its canvas
 * showed. Read only from generated content: deterministic, no model call.
 */
export function taughtPageNote(input: {
  page: number;
  title: string;
  type: string;
  contentRole?: string;
  content: unknown;
}): TaughtPageNote {
  const terms: string[] = [];
  if (input.type === 'slide' && TERM_ROLES.has(String(input.contentRole ?? ''))) {
    const elements = (input.content as { elements?: unknown } | null | undefined)?.elements;
    for (const element of Array.isArray(elements) ? elements : []) {
      const html = (element as { content?: unknown }).content;
      if (typeof html !== 'string') continue;
      for (const match of html.matchAll(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
        const term = plainText(match[2] ?? '')
          .replace(/[:：،,]+$/u, '')
          .trim();
        if (term.length < 2 || terms.includes(term)) continue;
        terms.push(
          term.length > TAUGHT_TERM_MAX_CHARS
            ? `${term.slice(0, TAUGHT_TERM_MAX_CHARS - 1)}…`
            : term,
        );
        if (terms.length >= TAUGHT_TERMS_PER_PAGE) break;
      }
      if (terms.length >= TAUGHT_TERMS_PER_PAGE) break;
    }
  }
  return { page: input.page, title: input.title, terms };
}

function taughtSoFarLines(notes: readonly TaughtPageNote[] | undefined): string[] {
  if (!notes || notes.length === 0) return [];
  const latest = notes.slice(-TAUGHT_SO_FAR_MAX_PAGES);
  return [
    'Already shown on earlier pages of this lesson (read from the generated slides; it says what was shown, never that the learner understood or answered anything). Build on it: refer back where it helps, do not re-teach a definition or re-read a symbol list already given, and say each symbol and term the same way as before:',
    ...latest.map(
      (note) =>
        `  ${note.page}. ${note.title}${note.terms.length > 0 ? ` — shown: ${note.terms.join('؛ ')}` : ''}`,
    ),
  ];
}

/** Format agent list for injection into action prompts */
export function formatAgentsForPrompt(agents?: AgentInfo[]): string {
  if (!agents || agents.length === 0) return '';

  const lines = ['Classroom Agents:'];
  for (const a of agents) {
    const personaPart = a.persona ? ` — ${a.persona}` : '';
    lines.push(`- id: "${a.id}", name: "${a.name}", role: ${a.role}${personaPart}`);
  }
  return lines.join('\n');
}

/**
 * Extract the teacher agent's persona for injection into outline/content prompts. GTP
 * DG2-WP2: a version with its own Kafuo teacher identity (g5.v16) uses that identity's
 * canvas persona instead; without one (every pinned version) the text is today's.
 */
export function formatTeacherPersonaForPrompt(
  agents?: AgentInfo[],
  identity?: KafuoTeacherIdentity | null,
): string {
  if (!agents || agents.length === 0) return '';
  if (identity && agents.some((a) => a.role === 'teacher')) {
    return `Teacher Persona:\n${identity.canvasPersona}`;
  }

  const teacher = agents.find((a) => a.role === 'teacher');
  if (!teacher?.persona) return '';

  return `Teacher Persona:\nName: ${teacher.name}\n${teacher.persona}\n\nAdapt the content style and tone to match this teacher's personality. IMPORTANT: The teacher's name and identity must NOT appear on the slides — no "Teacher ${teacher.name}'s tips", no "Teacher's message", etc. Slides should read as neutral, professional visual aids.`;
}

/**
 * Format a single PdfImage description for prompt inclusion.
 * Includes dimension/aspect-ratio info when available.
 */
export function formatImageDescription(img: PdfImage): string {
  let dimInfo = '';
  if (img.width && img.height) {
    const ratio = (img.width / img.height).toFixed(2);
    dimInfo = ` | size: ${img.width}×${img.height} (aspect ratio ${ratio})`;
  }
  const sourceInfo = img.sourceDocumentName ? ` from ${img.sourceDocumentName}` : ' from PDF';
  const desc = img.description ? ` | ${img.description}` : '';
  const grounding = [
    // Content Units only: Blocks are internal provenance and never reach the model.
    img.sourceContentUnitIds?.length ? `Content Units: ${img.sourceContentUnitIds.join(', ')}` : '',
    img.sourceRole ? `Role: ${img.sourceRole}` : '',
    img.caption ? `Caption: ${img.caption}` : '',
    img.figureLabel ? `Figure: ${img.figureLabel}` : '',
  ]
    .filter(Boolean)
    .join(' | ');
  return `- **${img.id}**:${sourceInfo} page ${img.pageNumber}${dimInfo}${desc}${grounding ? ` | ${grounding}` : ''}`;
}

/**
 * Format a short image placeholder for vision mode.
 * ID + page + dimensions + aspect ratio (no description — the model can see the
 * actual image), plus the Content Unit association, which vision cannot supply:
 * which approved unit a figure belongs to is not visible in the pixels. Block
 * ids stay internal here as everywhere else.
 */
export function formatImagePlaceholder(img: PdfImage): string {
  let dimInfo = '';
  if (img.width && img.height) {
    const ratio = (img.width / img.height).toFixed(2);
    dimInfo = ` | size: ${img.width}×${img.height} (aspect ratio ${ratio})`;
  }
  const sourceInfo = img.sourceDocumentName ? ` from ${img.sourceDocumentName}` : ' from PDF';
  const units = img.sourceContentUnitIds?.length
    ? ` | Content Units: ${img.sourceContentUnitIds.join(', ')}`
    : '';
  return `- **${img.id}**: image${sourceInfo} page ${img.pageNumber}${dimInfo}${units} [see attached]`;
}

/**
 * Build a multimodal user content array for the AI SDK.
 * Interleaves text and images so the model can associate img_id with actual image.
 * Each image label includes dimensions when available so the model knows the size
 * before seeing the image (important for layout decisions).
 */
export function buildVisionUserContent(
  userPrompt: string,
  images: Array<{ id: string; src: string; width?: number; height?: number }>,
): Array<{ type: 'text'; text: string } | { type: 'image'; image: string; mimeType?: string }> {
  const parts: Array<
    { type: 'text'; text: string } | { type: 'image'; image: string; mimeType?: string }
  > = [{ type: 'text', text: userPrompt }];
  if (images.length > 0) {
    parts.push({ type: 'text', text: '\n\n--- Attached Images ---' });
    for (const img of images) {
      let dimInfo = '';
      if (img.width && img.height) {
        const ratio = (img.width / img.height).toFixed(2);
        dimInfo = ` (${img.width}×${img.height}, aspect ratio ${ratio})`;
      }
      parts.push({ type: 'text', text: `\n**${img.id}**${dimInfo}:` });
      // Strip data URI prefix — AI SDK only accepts http(s) URLs or raw base64
      const dataUriMatch = img.src.match(/^data:([^;]+);base64,(.+)$/);
      if (dataUriMatch) {
        parts.push({
          type: 'image',
          image: dataUriMatch[2],
          mimeType: dataUriMatch[1],
        });
      } else {
        parts.push({ type: 'image', image: img.src });
      }
    }
  }
  return parts;
}

/**
 * Build language instruction text from course-level directive and optional per-scene note.
 * Used by scene content and action generators to inject into prompt templates.
 */
export function buildLanguageText(directive?: string, sceneNote?: string): string {
  if (!directive && !sceneNote) return '';
  let text = directive || '';
  if (sceneNote) {
    text += (text ? '\n\n' : '') + `Additional language note for this scene: ${sceneNote}`;
  }
  return text;
}
