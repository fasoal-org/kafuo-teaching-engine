/**
 * GTP remediation GT-12: Stage Help speaks with the Stage's authored teacher identity. The
 * identity comes from the server-resolved anchor (`LearnerScene.version.teachingModel`),
 * never from the client; only g5.v16 has one. Every pinned version, and Free Chat (DEC-13),
 * keep today's prompt byte for byte.
 */
import { describe, expect, it } from 'vitest';

import { teacherIdentityFor } from '@/lib/orchestration/teacher-identity';
import { prepareHelpTurn } from '@/lib/server/tutor/help-service';
import { assembleTutorPrompt } from '@/lib/server/tutor/prompt-assembly';

function prepare(teachingModelVersion: string | undefined) {
  return prepareHelpTurn({ turnId: 't-1', history: [] } as never, {
    academic: {} as never,
    anchor: {
      version: {
        id: 'tpv-1',
        ...(teachingModelVersion
          ? { teachingModel: { key: 'g5', version: teachingModelVersion } }
          : {}),
      },
      scene: { id: 'scene-1' },
      sceneTitle: 'تحقق',
      sceneText: 'نص',
      document: { stage: { name: 'درس' } },
    } as never,
    candidates: [],
    selection: {
      units: [],
      capped: false,
      droppedUnitIds: [],
      totalChars: 0,
      truncated: false,
    } as never,
    scope: { decision: 'scene', overlap: 1, keywordCount: 1 } as never,
    lineage: { status: 'own_attempt', resolvedAttemptId: null },
    stepRef: null,
    intentHint: null,
  });
}

const POLICY = {
  primary: { counterKind: 'proxy' as const, modelString: 'qwen:qwen3.7-flash' },
  fallback: { counterKind: 'exact' as const, modelString: 'openai:gpt-5-nano' },
};

function assemble(helpMode: boolean, teacherIdentity?: ReturnType<typeof teacherIdentityFor>) {
  return assembleTutorPrompt({
    academic: null,
    grounding: { mode: 'scene', sceneTitle: 'مشهد', sceneText: 'نص', units: [] },
    history: { turns: [] },
    message: 'ما معنى التغير؟',
    policy: POLICY,
    helpMode,
    ...(teacherIdentity ? { teacherIdentity } : {}),
  } as Parameters<typeof assembleTutorPrompt>[0]).messages;
}

describe('GT-12: Stage Help identity from the server-resolved version', () => {
  it('a g5.v16 anchor carries the Kafuo teacher identity; every pinned version none', async () => {
    const v16 = await prepare('g5.v16');
    expect(v16).toMatchObject({ teacherIdentity: { liveName: 'معلم كفو' } });
    for (const pinned of ['g5.v15', 'g5.v12', 'g5.v1', undefined]) {
      expect(await prepare(pinned)).not.toHaveProperty('teacherIdentity');
    }
  });

  it('Help with the identity adds its live persona; without it the prompt is today’s', () => {
    const identity = teacherIdentityFor('g5.v16')!;
    const today = assemble(true);
    const v16 = assemble(true, identity);
    expect(v16).toHaveLength(today.length + 1);
    expect(JSON.stringify(v16)).toContain(identity.livePersona);
    expect(
      v16.filter((message) => !JSON.stringify(message).includes(identity.livePersona)),
    ).toEqual(today);
  });

  it('Free Chat (DEC-13) never takes the identity', () => {
    expect(assemble(false, teacherIdentityFor('g5.v16'))).toEqual(assemble(false));
  });
});
