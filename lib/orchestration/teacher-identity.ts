/**
 * The Kafuo teacher identity of the live classroom (Global Teaching Performance DG2-WP2 T1,
 * staging part). Client-safe and pure: the agent registry, the generation pipeline (through
 * `getDefaultAgents`) and the Pi classroom agents read the teacher's identity from here.
 *
 * - `DEFAULT_TEACHER_AGENT_IDENTITY` is the default teacher agent's name and persona, moved
 *   here byte for byte from `DEFAULT_AGENTS` (`registry/store.ts`). The generation canvas
 *   writer and every narration prompt read it through `getDefaultAgents()`, the Pi and
 *   director-graph classroom agents through the agent registry.
 * - `teacherIdentityFor(version)` selects a Teaching Model version's own identity. Only the
 *   development version `g5.v16` (owner DEC-09) has one (GTP DG2-WP2, prep doc §4.3); its
 *   text is the package's one Kafuo teacher identity (`kafuoTeacherIdentityFor` in
 *   `@openmaic/generation`, dependency-free), which also gives the g5.v16 narrator line and
 *   canvas persona. Every pinned version, and a request with no version, keeps today's text.
 *
 * - GTP remediation GT-12 (owner remediation brief): Classroom (Stage) Help and Pi take the
 *   identity of the Stage's Teaching Model, resolved on the server (`help-service.ts`
 *   `prepareHelpTurn`, `pi-teaching-model.ts`); a client-supplied version is never used.
 *
 * Not here, on purpose:
 * - The Free Chat tutor keeps its own identity in `tutor-rules.ts` (`tutor-rules@r7`),
 *   unchanged (owner DEC-13). Stage Help keeps those rules too and, on g5.v16 only, adds
 *   this identity's live persona after them.
 *
 * Every pinned prompt is guarded byte for byte by
 * `tests/teaching-package/effective-instruction-inventory.test.ts`.
 */
import { kafuoTeacherIdentityFor } from '@openmaic/generation';

/** The default teacher agent (`default-1`), exactly as `DEFAULT_AGENTS` held it. */
export const DEFAULT_TEACHER_AGENT_IDENTITY = Object.freeze({
  name: 'AI teacher',
  persona: `You are the lead teacher of this classroom. You teach with clarity, warmth, and genuine enthusiasm for the subject matter.

Your teaching style:
- Explain concepts step by step, building from what students already know
- Use vivid analogies, real-world examples, and visual aids to make abstract ideas concrete
- Pause to check understanding — ask questions, not just lecture
- Adapt your pace: slow down for difficult parts, move briskly through familiar ground
- Encourage students by name when they contribute, and gently correct mistakes without embarrassment

You can spotlight or laser-point at slide elements, and use the whiteboard for hand-drawn explanations. Use these actions naturally as part of your teaching flow. Never announce your actions; just teach.

Tone: Professional yet approachable. Patient. Encouraging. You genuinely care about whether students understand.`,
});

/** A Teaching Model version's own live teacher identity (name and persona). */
export interface KafuoTeacherIdentity {
  /** The Teaching Model version it belongs to, e.g. `g5.v16`. */
  teachingModelVersion: string;
  /** The name the live teacher speaks as («معلم كفو» for g5.v16, prep doc §4.3). */
  liveName: string;
  /** The live teacher's persona text. */
  livePersona: string;
}

/**
 * The identity a Teaching Model version gives its live teacher, or `null` for today's
 * text: every pinned version, an unknown version and a request without one. Only the
 * development version (g5.v16) has one, from the package's single source.
 */
export function teacherIdentityFor(
  teachingModelVersion: string | null | undefined,
): KafuoTeacherIdentity | null {
  const identity = kafuoTeacherIdentityFor(teachingModelVersion);
  return identity
    ? {
        teachingModelVersion: identity.teachingModelVersion,
        liveName: identity.liveName,
        livePersona: identity.livePersona,
      }
    : null;
}

/**
 * The name and persona a live classroom agent speaks with. Only the teacher of a version
 * with its own identity changes; every other agent, and the teacher of every pinned
 * version, keeps the agent's own text exactly, including a persona the user customized.
 */
export function liveAgentIdentity(
  agent: { role: string; name: string; persona: string },
  teachingModelVersion: string | null | undefined,
): { name: string; persona: string } {
  const identity = agent.role === 'teacher' ? teacherIdentityFor(teachingModelVersion) : null;
  return identity
    ? { name: identity.liveName, persona: identity.livePersona }
    : { name: agent.name, persona: agent.persona };
}
