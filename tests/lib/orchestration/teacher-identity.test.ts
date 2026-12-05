/**
 * GTP DG2-WP2 T1/T4 (staging part): the teacher identity module. Every pinned Teaching
 * Model version maps to today's text; the byte-level guard of every prompt that carries
 * it is `tests/teaching-package/effective-instruction-inventory.test.ts`.
 */
import { describe, expect, it } from 'vitest';

import { kafuoTeacherIdentityFor } from '@openmaic/generation';

import matrix from '../../fixtures/version-subject-matrix.v1.json';
import { getDefaultAgents, useAgentRegistry } from '@/lib/orchestration/registry/store';
import {
  DEFAULT_TEACHER_AGENT_IDENTITY,
  liveAgentIdentity,
  teacherIdentityFor,
} from '@/lib/orchestration/teacher-identity';

/** Every table version but the development one (g5.v16 has its own identity). */
const PINNED = matrix.versions.filter((version) => version !== 'g5.v16');

describe('teacher identity module (DG2-WP2 T1)', () => {
  it('the default teacher agent reads its name and persona from the module', () => {
    const teacher = getDefaultAgents().find((agent) => agent.id === 'default-1')!;
    expect(teacher.role).toBe('teacher');
    expect(teacher.name).toBe(DEFAULT_TEACHER_AGENT_IDENTITY.name);
    expect(teacher.persona).toBe(DEFAULT_TEACHER_AGENT_IDENTITY.persona);
    const registered = useAgentRegistry.getState().getAgent('default-1')!;
    expect(registered.name).toBe(DEFAULT_TEACHER_AGENT_IDENTITY.name);
    expect(registered.persona).toBe(DEFAULT_TEACHER_AGENT_IDENTITY.persona);
  });

  it('no pinned version, and no request without a version, has an identity of its own', () => {
    for (const version of [...PINNED, null, undefined, '', 'g5.v17']) {
      expect(teacherIdentityFor(version), String(version)).toBeNull();
    }
  });

  it('g5.v16 (DG2-WP2) has the Kafuo teacher identity from the package’s one source', () => {
    const identity = teacherIdentityFor('g5.v16')!;
    const source = kafuoTeacherIdentityFor('g5.v16')!;
    expect(identity).toEqual({
      teachingModelVersion: 'g5.v16',
      liveName: 'معلم كفو',
      livePersona: source.livePersona,
    });
    expect(identity.livePersona.startsWith(source.core)).toBe(true);
    expect(identity.livePersona).toContain('You are an AI teacher, not a person');
    const agents = getDefaultAgents().map((agent) => ({ ...agent, persona: agent.persona ?? '' }));
    for (const agent of agents) {
      const live = liveAgentIdentity(agent, 'g5.v16');
      expect(live).toEqual(
        agent.role === 'teacher'
          ? { name: 'معلم كفو', persona: source.livePersona }
          : { name: agent.name, persona: agent.persona },
      );
    }
  });

  it('every agent keeps its own name and persona on every pinned version, a customized teacher included', () => {
    const agents = [
      ...getDefaultAgents().map((agent) => ({ ...agent, persona: agent.persona ?? '' })),
      { id: 'custom', role: 'teacher', name: 'أستاذة سارة', persona: 'Custom persona.' },
    ];
    for (const agent of agents) {
      for (const version of [...PINNED, undefined]) {
        expect(liveAgentIdentity(agent, version), `${agent.id} ${version}`).toEqual({
          name: agent.name,
          persona: agent.persona,
        });
      }
    }
  });
});
