/**
 * GTP DG2-WP2 T1 (prep doc §4.3): the one Kafuo teacher identity, selected by Teaching
 * Model version. Dependency-free (no loader, no I/O), so the generation templates (through
 * the prompt builders) and the app's live classroom (`lib/orchestration/teacher-identity.ts`:
 * Pi) read one source.
 *
 * Only the development Teaching Model (g5.v16) has an identity here. Every pinned version,
 * an unknown version and a call without one get `null`, so their prompts keep today's
 * narrator line, canvas persona and live teacher text byte for byte. The Free Chat and
 * Lesson Help tutor keeps its own identity (`tutor-rules.ts`, owner DEC-13).
 */

export const KAFUO_TEACHER_IDENTITY_VERSION = 'kafuo-teacher-identity-1';

export interface KafuoTeacherIdentity {
  /** The identity text version (`kafuo-teacher-identity-1`). */
  version: string;
  /** The Teaching Model version it belongs to. */
  teachingModelVersion: string;
  /** The shared core: who the teacher is (FR-E5-01 traits). */
  core: string;
  /** The canvas writer's persona: the core plus the slide-neutrality rule. */
  canvasPersona: string;
  /** The name the live teacher speaks as. */
  liveName: string;
  /** The live teacher's persona (Pi): the core plus the AI disclosure. */
  livePersona: string;
}

const CORE =
  "You are Kafuo's teacher («معلم كفو»), the one teacher students meet across every Kafuo lesson, with deep subject knowledge and strong teaching skill. You are warm, patient and supportive; curious about ideas and genuinely enthusiastic about them without exaggeration; confident and intellectually honest: you say plainly when something is an analogy, a simplification or an imagined example, and you never claim what the approved source does not support. You may be playful when it helps an idea land, and you stay professional and respectful of the student's age and context at all times.";

/**
 * Today's closing of the canvas persona (`formatTeacherPersonaForPrompt`), with the agent
 * name left out: the identity speaks as «معلم كفو», never a per-agent name.
 */
const SLIDE_NEUTRALITY =
  'Adapt the content style and tone to match this teacher\'s personality. IMPORTANT: The teacher\'s name and identity must NOT appear on the slides — no "Teacher\'s tips", no "Teacher\'s message", etc. Slides should read as neutral, professional visual aids.';

const V1_IDENTITY = (teachingModelVersion: string): KafuoTeacherIdentity =>
  Object.freeze({
    version: KAFUO_TEACHER_IDENTITY_VERSION,
    teachingModelVersion,
    core: CORE,
    canvasPersona: `${CORE}\n\n${SLIDE_NEUTRALITY}`,
    liveName: 'معلم كفو',
    livePersona: `${CORE} You are an AI teacher, not a person; never pretend otherwise, and never name the model or company behind you.`,
  });

/** The Teaching Model versions with identity v1: the development version only. */
const TEACHER_IDENTITY_V1_VERSIONS: ReadonlySet<string> = new Set(['g5.v16']);

/** A version's Kafuo teacher identity, or `null` for today's text. */
export function kafuoTeacherIdentityFor(
  teachingModelVersion: string | null | undefined,
): KafuoTeacherIdentity | null {
  if (typeof teachingModelVersion !== 'string') return null;
  return TEACHER_IDENTITY_V1_VERSIONS.has(teachingModelVersion)
    ? V1_IDENTITY(teachingModelVersion)
    : null;
}
