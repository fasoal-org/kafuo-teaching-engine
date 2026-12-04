/**
 * GTP DG2-WP2 T1/T4 (staging part): the teacher identity module. Every pinned Teaching
 * Model version maps to today's text; the byte-level guard of every prompt that carries
 * it is `tests/teaching-package/effective-instruction-inventory.test.ts`.
 */
import { describe, expect, it } from 'vitest';

import matrix from '../../fixtures/version-subject-matrix.v1.json';
import { getDefaultAgents, useAgentRegistry } from '@/lib/orchestration/registry/store';
import {
  DEFAULT_TEACHER_AGENT_IDENTITY,
  liveAgentIdentity,
  teacherIdentityFor,
} from '@/lib/orchestration/teacher-identity';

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

  it('no routed version, and no request without a version, has an identity of its own', () => {
    for (const version of [...matrix.versions, null, undefined, '', 'g5.v15', 'g5.v16']) {
      expect(teacherIdentityFor(version), String(version)).toBeNull();
    }
  });

  it('every agent keeps its own name and persona on every pinned version, a customized teacher included', () => {
    const agents = [
      ...getDefaultAgents().map((agent) => ({ ...agent, persona: agent.persona ?? '' })),
      { id: 'custom', role: 'teacher', name: 'أستاذة سارة', persona: 'Custom persona.' },
    ];
    for (const agent of agents) {
      for (const version of [...matrix.versions, undefined]) {
        expect(liveAgentIdentity(agent, version), `${agent.id} ${version}`).toEqual({
          name: agent.name,
          persona: agent.persona,
        });
      }
    }
  });
});
