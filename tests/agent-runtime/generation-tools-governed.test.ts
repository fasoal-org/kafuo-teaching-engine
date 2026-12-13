import { randomUUID } from 'node:crypto';

import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentTool } from '@earendil-works/pi-agent-core';

import { validateAppScene, validateAppStage } from '@/lib/document-store/validators';
import { createOwnerBoundDocumentStore } from '@/lib/persistence/owner-bound-document-store';
import { ensureDocumentSchema, ensureStageMetaSchema } from '@/tests/teaching-package/helpers';
import {
  ensureTeachingPackageSchema,
  insertAttempt,
  insertVersion,
} from '@/lib/persistence/teaching-package';
import { deriveSceneAlignment } from '@/lib/server/teaching-package/alignment';
import { editedSinceGeneration } from '@/lib/server/teaching-package/intent-preservation';
import { slidesNeedingRegeneration } from '@/lib/server/teaching-package/lifecycle';
import { teachingPackageStageGuardFence } from '@/lib/server/teaching-package/stage-guard';
import { TEACHING_PACKAGE_STAGE_OWNER } from '@/lib/server/teaching-package/owner';
import { buildDslCourseTools } from '@/lib/server/agent-runtime/dsl-tools';
import { buildGenerationTools } from '@/lib/server/agent-runtime/generation-tools';
import type { AppScene } from '@/lib/types/stage';
import type { AppDocumentOutline, AppStage } from '@/lib/document-store/persistence-types';
import type { TeachingFlowEntry } from '@/lib/types/teaching-package';
import { makeDocument, makeSlideScene } from '../teaching-package/../agent-runtime/_stage-fixtures';

/**
 * Module 3/4 W4 integration (TAE-RQ-018/019/020 + §7.4.4, plan §7.4): the
 * agent regeneration tools on a GOVERNED Stage generate under the
 * authoritative context — the assembled prompts demonstrably carry the exact
 * Flow Instructions and the resolved Skill definitions — or refuse. Carrier
 * preservation alone is never accepted as proof: that is precisely the
 * false-governance pattern W4 exists to close, so every "governed" assertion
 * here is a PROMPT assertion, not a metadata one.
 *
 * The governed-context resolution runs the REAL default wiring
 * (resolveGovernedRegenerationContextForStage → durable marker → flow →
 * skills) against this suite's PGlite.
 */

// Pass-through spies (every prompt is the real one), so a test can read the options the
// tools hand the scene writer (g5.v12 `bookPartOpener`).
const writer = vi.hoisted(() => ({
  content: undefined as unknown as ReturnType<typeof vi.fn>,
  actions: undefined as unknown as ReturnType<typeof vi.fn>,
}));
vi.mock('@openmaic/generation', async (importOriginal) => {
  const original = await importOriginal<typeof import('@openmaic/generation')>();
  writer.content = vi.fn(original.generateSceneContent);
  writer.actions = vi.fn(original.generateSceneActions);
  return {
    ...original,
    generateSceneContent: writer.content,
    generateSceneActions: writer.actions,
  };
});

class PGlitePool {
  constructor(readonly db: PGlite) {}

  query(text: string, params?: unknown[]) {
    return this.db.query(text, params);
  }

  async connect() {
    return {
      query: (text: string, params?: unknown[]) => this.db.query(text, params),
      release() {},
    };
  }

  async end() {
    await this.db.close();
  }
}

const FEYNMAN = { skillId: 'feynman-learning', version: 'v1' };
const LECTURE = { skillId: 'lecture-style', version: 'v1' };

const FLOW: TeachingFlowEntry[] = [
  {
    stage: 'lesson_introduction',
    instructions: 'Open by connecting the goal to the learner.',
    skillPolicy: {
      required: [],
      preferred: [],
      allowed: [FEYNMAN, LECTURE],
      combinationRestrictions: [],
    },
  },
  {
    stage: 'outcome_teaching_cards',
    instructions: 'Consolidate the outcome with the cards.',
    skillPolicy: {
      required: [],
      preferred: [],
      allowed: [FEYNMAN, LECTURE],
      combinationRestrictions: [],
    },
  },
];

const ACTIONS_PROMPT = /^# (Slide|Quiz|Interactive|PBL).*Action Generator/m;
const CONTENT_REPLY = JSON.stringify({
  elements: [
    { type: 'text', content: 'Regenerated body', left: 100, top: 100, width: 600, height: 60 },
  ],
  background: { type: 'solid', color: '#ffffff' },
  remark: '',
});
const ASSISTANCE_REPLY = JSON.stringify({
  hint: '<p>Check the units.</p>',
  explanation: '<p>Divide the distance by the time.</p>',
});
const ACTIONS_REPLY = JSON.stringify([{ type: 'text', content: 'Governed narration.' }]);

interface Captured {
  system: string;
  user: string;
}

function governedScene(id: string, stageId: string, order: number): AppScene {
  const base = makeSlideScene(id, stageId, order);
  return {
    ...base,
    teachingStage: { key: FLOW[0]!.stage, flowIndex: 0 },
    teachingSkills: {
      classification: 'instructional' as const,
      primary: FEYNMAN,
      supporting: [LECTURE],
    },
    learningObjectives: [],
    content: {
      ...base.content,
      canvas: {
        ...(base.content as { canvas: object }).canvas,
        elements: [
          {
            id: 'el-1',
            type: 'text',
            content: 'Original body',
            left: 0,
            top: 0,
            width: 100,
            height: 10,
            rotate: 0,
          },
        ],
      },
    },
    actions: [{ id: 'a-old', type: 'speech', text: 'Old narration.' }] as never,
  } as unknown as AppScene;
}

describe('generation tools on a governed Stage (W4)', () => {
  let pool: PGlitePool;
  let counter = 0;
  const nextId = (prefix: string) => `${prefix}-w4-${(counter += 1)}`;
  const qp = () => pool as never;
  const calls: Captured[] = [];

  function makeStore() {
    return createOwnerBoundDocumentStore<AppScene, AppStage>({
      pool,
      ownerId: TEACHING_PACKAGE_STAGE_OWNER,
      validateScene: validateAppScene,
      validateStage: validateAppStage,
      mutationFence: teachingPackageStageGuardFence(),
    });
  }

  const synthesizeTts = vi.fn(async (_input: unknown) => ({
    available: true,
    changed: false,
    generated: 0,
    skipped: 0,
    failed: [],
  }));

  function tools() {
    const built = buildGenerationTools({
      store: makeStore() as never,
      stageAccess: async () => ({ kind: 'owned' as const }),
      sessionId: 'session-w4',
      onCheckpoint: vi.fn(),
      synthesizeTts: synthesizeTts as never,
      aiCall: (async (system: string, user: string) => {
        calls.push({ system, user });
        if (system.includes('Slide Assistance Author')) return ASSISTANCE_REPLY;
        return ACTIONS_PROMPT.test(system) ? ACTIONS_REPLY : CONTENT_REPLY;
      }) as never,
    });
    const find = (name: string): AgentTool<never, never> => {
      const tool = built.find((item) => item.name === name);
      if (!tool) throw new Error(`missing tool ${name}`);
      return tool;
    };
    return { generateActions: find('generate_actions'), generateScene: find('generate_scene') };
  }

  /**
   * Seed a stage whose scene 1 is governed at position 0, plus a version +
   * governed attempt (contract marker + flow). Returns ids.
   */
  async function seedGovernedStage(
    options: { contract?: string | null; version?: string } = {},
  ): Promise<{
    stageId: string;
    versionId: string;
  }> {
    const teachingModel = { key: 'g5', version: options.version ?? 'g5.v1' };
    const stageId = nextId('stage');
    const store = makeStore();
    await store.saveDocument(
      makeDocument(
        stageId,
        'W4',
        [
          governedScene('scene-w4-1', stageId, 1),
          // Scene 2 has NO teachingStage: a governed regeneration of it cannot
          // resolve a context and must refuse.
          makeSlideScene('scene-w4-2', stageId, 2),
        ],
        // The governed pipeline persists the outline record WITH its W10
        // carriers — outlineFromScene spreads this record, which is how the
        // Skill identity reaches the regeneration prompt.
        {
          outlines: [
            {
              id: 'scene-w4-1',
              order: 1,
              title: 'Opening',
              type: 'slide' as const,
              description: 'Opening brief',
              keyPoints: [],
              teachingStage: { key: FLOW[0]!.stage, flowIndex: 0 },
              teachingSkills: {
                classification: 'instructional' as const,
                primary: FEYNMAN,
                supporting: [LECTURE],
              },
            },
            {
              id: 'scene-w4-2',
              order: 2,
              title: 'Second',
              type: 'slide' as const,
              description: 'Second brief',
              keyPoints: [],
            },
          ],
          requirement: 'W4',
          generationComplete: true,
          createdAt: 1,
          updatedAt: 1,
        } as never,
      ),
    );
    const item = { type: 'lesson' as const, id: nextId('li') };
    const versionId = nextId('tpv');
    const attemptId = nextId('tpa');
    await insertVersion(qp(), {
      id: versionId,
      aggregate: { tenantId: 'tenant-test', learningItem: item },
      version: 1,
      status: 'draft',
      currentStageId: stageId,
      currentAttemptId: attemptId,
      teachingModel,
      now: 1,
    });
    const contract = options.contract === undefined ? 'kafuo.teaching-skills.v1' : options.contract;
    await insertAttempt(qp(), {
      id: attemptId,
      aggregate: { tenantId: 'tenant-test', learningItem: item },
      kind: 'initial',
      status: 'succeeded',
      requestedByActorRef: 'actor-1',
      teachingModel,
      ...(contract ? { teachingSkillsContract: contract } : {}),
      inputSnapshot: {
        learningItem: item,
        teachingModel,
        learningObjectives: [],
        contentUnitRefs: [],
        sourceRefs: [],
        generationContext: {},
        generationOptions: {},
        requirementDigest: '0'.repeat(64),
        requirementPreview: 'p',
        pdfContentSummary: null,
        requestedAt: 1,
        teachingFlow: FLOW,
      },
      now: 1,
    });
    return { stageId, versionId };
  }

  beforeEach(async () => {
    vi.resetModules();
    vi.unstubAllEnvs();
    vi.stubEnv('DATABASE_URL', `postgres://w4-${randomUUID()}`);
    vi.stubEnv('ASSET_S3_BUCKET', '');
    vi.stubEnv('OPENMAIC_AGENT_RUNTIME_ENABLED', 'true');
    calls.length = 0;
    const db = new PGlite();
    await db.waitReady;
    pool = new PGlitePool(db);
    const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
    await getServerPersistenceProvider(process.env.DATABASE_URL!, () => pool as never);
    await ensureDocumentSchema(qp());
    await ensureStageMetaSchema(qp());
    await ensureTeachingPackageSchema(qp());
  });

  afterEach(async () => {
    await pool.end();
    vi.unstubAllEnvs();
  });

  it('generate_actions on a governed Scene assembles its prompt under the exact governed context (the headline)', async () => {
    const { stageId } = await seedGovernedStage();
    const { generateActions } = tools();

    const outcome = await generateActions.execute(
      'call-1',
      { stageId, order: 1 } as never,
      undefined,
    );
    expect((outcome.details as { error?: unknown }).error).toBeUndefined();

    // THE assertion: the assembled Action prompt carries the authoritative
    // context — exact Flow Instructions, model identity, position, and the
    // resolved Primary AND Supporting Skill definitions (not just ids).
    const actionsPrompt = calls.find(({ system }) => ACTIONS_PROMPT.test(system))!;
    expect(actionsPrompt.system).toContain('## Teaching Model Flow Authority');
    expect(actionsPrompt.system).toContain('Open by connecting the goal to the learner.');
    expect(actionsPrompt.system).toContain('Teaching Model: g5@g5.v1');
    expect(actionsPrompt.system).toContain('Flow position:  lesson_introduction (position 1)');
    expect(actionsPrompt.system).toContain('PRIMARY SKILL: feynman-learning@v1');
    expect(actionsPrompt.system).toContain('SUPPORTING SKILL: lecture-style@v1');
    // The definitions are the resolved SKILL.md bodies, not placeholders.
    expect(actionsPrompt.system).toMatch(/Feynman/);
    expect(actionsPrompt.system).toMatch(/Masterclass/);
  });

  it('generate_actions replaces only the Actions; lineage survives and a fresh generation baseline is stamped (TAE-RQ-019 + §7.4.4)', async () => {
    const { stageId } = await seedGovernedStage();
    const store = makeStore();
    const before = (await store.loadDocument(stageId))!.scenes[0]!;
    const { generateActions } = tools();

    await generateActions.execute('call-1', { stageId, order: 1 } as never, undefined);

    const after = (await store.loadDocument(stageId))!.scenes[0]!;
    expect(after.id).toBe(before.id);
    expect(after.content).toEqual(before.content);
    expect(after.teachingStage).toEqual(before.teachingStage);
    expect(after.teachingSkills).toEqual(before.teachingSkills);
    expect(after.learningObjectives).toEqual(before.learningObjectives);
    // Actions replaced with the regenerated canonical sequence.
    expect((after.actions as Array<{ text?: string }>)[0]!.text).toBe('Governed narration.');
    // New generation-origin baseline; the Scene derives current.
    expect(after.alignmentBaseline?.origin).toBe('generation');
    expect(deriveSceneAlignment(after)).toMatchObject({ state: 'current', aligned: true });
  });

  it('GT-07: on a g5.v16 Stage the workbench output is marked ungoverned, never stamped as governed generation; g5.v15 unchanged', async () => {
    const run = async (version: string) => {
      const { stageId } = await seedGovernedStage({ version });
      const { generateActions, generateScene } = tools();
      const actionsOutcome = await generateActions.execute(
        'call-a',
        { stageId, order: 1 } as never,
        undefined,
      );
      const afterActions = (await makeStore().loadDocument(stageId))!.scenes[0]!;
      const sceneOutcome = await generateScene.execute(
        'call-s',
        { stageId, order: 1, title: 'Opening', brief: 'Rewrite it', type: 'slide' } as never,
        undefined,
      );
      const afterScene = (await makeStore().loadDocument(stageId))!.scenes[0]!;
      return { actionsOutcome, afterActions, sceneOutcome, afterScene };
    };
    const v16 = await run('g5.v16');
    for (const outcome of [v16.actionsOutcome, v16.sceneOutcome]) {
      expect((outcome.details as { governance?: string }).governance).toBe('ungoverned_workbench');
    }
    for (const scene of [v16.afterActions, v16.afterScene]) {
      expect(scene.generationIssues?.map((issue) => issue.code)).toContain(
        'WORKBENCH_UNGOVERNED_OUTPUT',
      );
      expect(deriveSceneAlignment(scene)).not.toMatchObject({ state: 'current', aligned: true });
      // GTP V1.1 D2-rereview M-C: no fresh generation baseline hides the write, so the
      // teaching-intent check reads the slide as edited (NOT_VOICED, and a later governed
      // regeneration compares against the tag labels); the mark itself refuses Submit.
      expect(editedSinceGeneration(scene as never)).toBe(true);
      // ...and the mark is a Submit/Approve blocker (the lifecycle's own blocker list).
      expect(slidesNeedingRegeneration([scene as never])[0]?.codes).toContain(
        'WORKBENCH_UNGOVERNED_OUTPUT',
      );
    }
    const v15 = await run('g5.v15');
    for (const outcome of [v15.actionsOutcome, v15.sceneOutcome]) {
      expect(outcome.details).not.toHaveProperty('governance');
    }
    expect(v15.afterActions.alignmentBaseline?.origin).toBe('generation');
    expect(v15.afterActions.generationIssues ?? []).toEqual([]);
  });

  it('GTP V1.1 E4: generate_actions records measured clip durations on g5.v16 only (stubbed TTS)', async () => {
    const recordOption = async (version: string) => {
      const { stageId } = await seedGovernedStage({ version });
      synthesizeTts.mockClear();
      const { generateActions } = tools();
      await generateActions.execute('call-e4', { stageId, order: 1 } as never, undefined);
      expect(synthesizeTts).toHaveBeenCalledTimes(1);
      return (synthesizeTts.mock.calls[0]![0] as { recordMeasuredDuration?: boolean })
        .recordMeasuredDuration;
    };
    expect(await recordOption('g5.v16')).toBe(true);
    expect(await recordOption('g5.v15')).toBeUndefined();
  });

  it('GT-07 challenge 2: a patch_stage write to a g5.v16 Stage’s actions or content is marked ungoverned (real default lineage read); g5.v15 unchanged', async () => {
    const patch = async (version: string, op: Record<string, unknown>) => {
      const { stageId } = await seedGovernedStage({ version });
      const patchTool = buildDslCourseTools({
        store: makeStore() as never,
        stageAccess: async () => ({ kind: 'owned' as const }),
        onCheckpoint: vi.fn(),
      }).find((item) => item.name === 'patch_stage')!;
      const outcome = await patchTool.execute(
        'call-p',
        { stageId, target: '/scenes/1', intent: 'Staff edit', ops: [op] } as never,
        undefined,
      );
      return { outcome, after: (await makeStore().loadDocument(stageId))!.scenes[0]! };
    };
    const ACTIONS = {
      op: 'set',
      path: '/actions',
      value: [{ id: 'p1', type: 'speech', text: 'x' }],
    };
    const CONTENT = {
      op: 'add_element',
      element: {
        type: 'text',
        left: 20,
        top: 120,
        width: 300,
        height: 60,
        rotate: 0,
        content: '<p>Added</p>',
        defaultFontName: 'Inter',
        defaultColor: '#111',
      },
    };
    for (const op of [ACTIONS, CONTENT]) {
      const v16 = await patch('g5.v16', op);
      expect(v16.outcome).not.toHaveProperty('isError');
      expect((v16.outcome.details as { governance?: string }).governance).toBe(
        'ungoverned_workbench',
      );
      expect(v16.after.generationIssues?.map((issue) => issue.code)).toContain(
        'WORKBENCH_UNGOVERNED_OUTPUT',
      );
      const v15 = await patch('g5.v15', op);
      expect(v15.outcome).not.toHaveProperty('isError');
      expect(v15.outcome.details).not.toHaveProperty('governance');
      expect(v15.after.generationIssues ?? []).toEqual([]);
    }
  });

  it('g5.v12 (W2.5, review LOW-2): generate_scene and generate_actions pass bookPartOpener; g5.v11 never', async () => {
    const optionsAfter = async (version: string) => {
      const { stageId } = await seedGovernedStage({ version });
      writer.content.mockClear();
      writer.actions.mockClear();
      const { generateActions, generateScene } = tools();
      await generateScene.execute(
        'call-v',
        { stageId, order: 1, title: 'Opening', brief: 'Rewrite it', type: 'slide' } as never,
        undefined,
      );
      await generateActions.execute('call-a', { stageId, order: 1 } as never, undefined);
      const at = (spy: ReturnType<typeof vi.fn>, index: number) =>
        spy.mock.calls.map((call) => call[index] as Record<string, unknown>);
      return { content: at(writer.content, 2), actions: at(writer.actions, 3) };
    };
    const v12 = await optionsAfter('g5.v12');
    expect(v12.content.length).toBeGreaterThan(0);
    expect(v12.actions.length).toBeGreaterThanOrEqual(2);
    for (const options of [...v12.content, ...v12.actions]) {
      expect(options.bookPartOpener).toBe(true);
    }
    const v11 = await optionsAfter('g5.v11');
    expect(v11.content.length).toBeGreaterThan(0);
    expect(v11.actions.length).toBeGreaterThanOrEqual(2);
    for (const options of [...v11.content, ...v11.actions]) {
      expect(options).not.toHaveProperty('bookPartOpener');
      // Not passed by this change (LOW-2 note): the agent tools keep their v10/v11 rules.
      expect(options).not.toHaveProperty('learnerFirst');
      expect(options).not.toHaveProperty('visibleWorkingSteps');
    }
  });

  it('generate_scene on a governed Stage regenerates under the context and preserves position + Skills (TAE-RQ-020)', async () => {
    const { stageId } = await seedGovernedStage();
    const store = makeStore();
    const before = (await store.loadDocument(stageId))!.scenes[0]!;
    const { generateScene } = tools();

    const outcome = await generateScene.execute(
      'call-2',
      {
        stageId,
        order: 1,
        title: 'Opening',
        brief: 'Rewrite the opening slide',
        type: 'slide',
      } as never,
      undefined,
    );
    expect((outcome.details as { error?: unknown }).error).toBeUndefined();

    // Content AND action prompts ran governed: the Skill definitions reached
    // the content pass, the Flow block the action pass.
    const contentPrompt = calls.find(({ system }) => !ACTIONS_PROMPT.test(system))!;
    expect(contentPrompt.system).toContain('PRIMARY SKILL: feynman-learning@v1');
    const actionsPrompt = calls.find(({ system }) => ACTIONS_PROMPT.test(system))!;
    expect(actionsPrompt.system).toContain('Open by connecting the goal to the learner.');

    const after = (await store.loadDocument(stageId))!.scenes[0]!;
    // No reselection: the flow position and Skill assignment are identical.
    expect(after.teachingStage).toEqual(before.teachingStage);
    expect(after.teachingSkills).toEqual(before.teachingSkills);
    expect(after.alignmentBaseline?.origin).toBe('generation');
    expect(deriveSceneAlignment(after)).toMatchObject({ state: 'current' });
  });

  it('generate_scene keeps the replaced slide classification verbatim and gives a legacy slide none', async () => {
    const { stageId } = await seedGovernedStage();
    const store = makeStore();
    const seeded = (await store.loadDocument(stageId))!;
    const [first] = seeded.scenes;
    // The first slide is classified (as Phase-2 generation leaves it); the
    // second stays a historical, unclassified slide.
    await store.putScene(stageId, {
      ...first!,
      content: {
        ...(first!.content as object),
        canvas: { ...(first!.content as { canvas: object }).canvas, type: 'content' },
        contentRole: 'explanation',
        contentKind: 'definition',
      },
    } as never);
    // A non-governed Stage hosts the historical, unclassified slide (scene 2
    // carries no teachingStage, so a governed Stage would refuse it).
    const { stageId: legacyStageId } = await seedGovernedStage({ contract: null });
    const { generateScene } = tools();

    for (const [target, order] of [
      [stageId, 1],
      [legacyStageId, 2],
    ] as const) {
      const outcome = await generateScene.execute(
        `call-sem-${order}`,
        // A brief that reads like a summary: the classification must not move.
        {
          stageId: target,
          order,
          title: 'Summary',
          brief: 'Summarize the lesson',
          type: 'slide',
        } as never,
        undefined,
      );
      expect((outcome.details as { error?: unknown }).error).toBeUndefined();
    }

    const after = (await store.loadDocument(stageId))!.scenes;
    const classified = after.find((scene) => scene.order === 1)!.content as {
      canvas: { type?: string };
      contentRole?: string;
      contentKind?: string;
    };
    expect(classified.canvas.type).toBe('content');
    expect(classified.contentRole).toBe('explanation');
    expect(classified.contentKind).toBe('definition');

    const legacyAfter = (await store.loadDocument(legacyStageId))!.scenes;
    const legacy = legacyAfter.find((scene) => scene.order === 2)!.content as unknown as {
      canvas: Record<string, unknown>;
    };
    expect(legacy.canvas).not.toHaveProperty('type');
    expect(legacy).not.toHaveProperty('contentRole');
    expect(legacy).not.toHaveProperty('contentKind');
  });

  it('generate_scene refuses an unclassified NEW slide page with an actionable error, and accepts a classified one', async () => {
    const { stageId: target } = await seedGovernedStage({ contract: null });
    const store = makeStore();
    const { generateScene } = tools();
    const page = {
      stageId: target,
      order: 9,
      title: 'Worked problem',
      brief: 'Solve it',
      type: 'slide',
    };

    const refused = await generateScene.execute('call-new-1', page as never, undefined);
    expect(refused).toMatchObject({
      isError: true,
      details: { error: 'OUTLINE_SLIDE_SEMANTICS_INVALID' },
    });
    expect(JSON.stringify(refused.content)).toContain('worked_example');
    expect((await store.loadDocument(target))!.scenes.some((scene) => scene.order === 9)).toBe(
      false,
    );

    // A mismatched pair is refused too — never remapped.
    const mismatched = await generateScene.execute(
      'call-new-2',
      {
        ...page,
        slideType: 'content',
        contentRole: 'worked_example',
        contentKind: 'concept',
      } as never,
      undefined,
    );
    expect(mismatched).toMatchObject({ isError: true });

    const accepted = await generateScene.execute(
      'call-new-3',
      { ...page, slideType: 'content', contentRole: 'worked_example' } as never,
      undefined,
    );
    expect((accepted.details as { error?: unknown }).error).toBeUndefined();
    const created = (await store.loadDocument(target))!.scenes.find((scene) => scene.order === 9)!;
    expect(created.content).toMatchObject({
      canvas: { type: 'content' },
      contentRole: 'worked_example',
    });
    expect(created.content).not.toHaveProperty('contentKind');
  });

  it('generate_scene authors independent-practice assistance from the hidden plan, and keeps it on an in-place replacement', async () => {
    const { stageId: target } = await seedGovernedStage({ contract: null });
    const store = makeStore();
    const { generateScene } = tools();
    const page = {
      stageId: target,
      order: 9,
      title: 'Try it yourself',
      brief: 'A runner covers 12 km in 1.5 hours. Find the speed.',
      type: 'slide',
      slideType: 'content',
      contentRole: 'practice',
      contentKind: 'independent',
    };

    // No plan → refused; the error tells the agent what is missing.
    const refused = await generateScene.execute('call-ip-1', page as never, undefined);
    expect(refused).toMatchObject({ isError: true });
    expect(JSON.stringify(refused.content)).toContain('assistancePlan');

    const PLAN = { hint: 'PLAN-SENTINEL-HINT', explanation: 'PLAN-SENTINEL-EXPLANATION' };
    calls.length = 0;
    const accepted = await generateScene.execute(
      'call-ip-2',
      { ...page, assistancePlan: PLAN } as never,
      undefined,
    );
    expect((accepted.details as { error?: unknown }).error).toBeUndefined();
    const created = (await store.loadDocument(target))!.scenes.find((scene) => scene.order === 9)!;
    expect(created.content).toMatchObject({
      assistance: { hint: '<p>Check the units.</p>' },
    });
    // The plan reached the assistance step only — never canvas or narration.
    for (const call of calls) {
      const sees = (call.system + call.user).includes('PLAN-SENTINEL');
      expect(sees).toBe(call.system.includes('Slide Assistance Author'));
    }
    expect(JSON.stringify(created)).not.toContain('PLAN-SENTINEL');

    // Replacing it in place without a new plan keeps the authored assistance.
    const replaced = await generateScene.execute(
      'call-ip-3',
      {
        stageId: target,
        order: 9,
        title: 'Try it yourself',
        brief: 'Same task',
        type: 'slide',
      } as never,
      undefined,
    );
    expect((replaced.details as { error?: unknown }).error).toBeUndefined();
    const after = (await store.loadDocument(target))!.scenes.find((scene) => scene.order === 9)!;
    expect(after.content).toMatchObject({
      contentKind: 'independent',
      assistance: { explanation: '<p>Divide the distance by the time.</p>' },
    });
  });

  it('refuses on a governed Stage whose context cannot be resolved, writing nothing', async () => {
    const { stageId } = await seedGovernedStage();
    const store = makeStore();
    const before = JSON.stringify((await store.loadDocument(stageId))!.scenes);
    const { generateActions } = tools();

    // Scene 2 has no teachingStage: no Flow entry resolves.
    const outcome = await generateActions.execute(
      'call-3',
      { stageId, order: 2 } as never,
      undefined,
    );
    expect((outcome.details as { error?: unknown }).error).toBeDefined();
    const text = (outcome.content[0] as { text: string }).text;
    expect(text).toContain('refused on a governed Stage');
    // Nothing was written — the document is byte-unchanged.
    expect(JSON.stringify((await store.loadDocument(stageId))!.scenes)).toBe(before);
  });

  it('non-governed Stage (tier B: flow, carriers, NO marker): prompts and writes stay legacy', async () => {
    const { stageId } = await seedGovernedStage({ contract: null });
    const store = makeStore();
    const { generateActions } = tools();

    const outcome = await generateActions.execute(
      'call-4',
      { stageId, order: 1 } as never,
      undefined,
    );
    expect((outcome.details as { error?: unknown }).error).toBeUndefined();

    const actionsPrompt = calls.find(({ system }) => ACTIONS_PROMPT.test(system))!;
    expect(actionsPrompt.system).not.toContain('Teaching Model Flow Authority');
    expect(actionsPrompt.system).not.toContain('PRIMARY SKILL:');
    // No baseline fabricated for a tier-B regeneration.
    const after = (await store.loadDocument(stageId))!.scenes[0]!;
    expect('alignmentBaseline' in after).toBe(false);
  });

  it('an UNCLASSIFIED governed Scene regenerates with NO baseline — validation-required, never fabricated stale (§7.4.4)', async () => {
    const { stageId } = await seedGovernedStage();
    const store = makeStore();
    // Strip the classification (and the baseline) from scene 1: a malformed
    // carrier the Stage-1 gate would normally refuse.
    const document = (await store.loadDocument(stageId))!;
    const { alignmentBaseline: _b, teachingSkills: _s, ...carrierless } = document.scenes[0]!;
    void _b;
    void _s;
    await store.putScene(stageId, {
      ...carrierless,
      teachingSkills: { primary: FEYNMAN },
    } as AppScene);

    const { generateActions } = tools();
    const outcome = await generateActions.execute(
      'call-5',
      { stageId, order: 1 } as never,
      undefined,
    );
    expect((outcome.details as { error?: unknown }).error).toBeUndefined();

    const after = (await store.loadDocument(stageId))!.scenes[0]!;
    expect('alignmentBaseline' in after).toBe(false);
    expect(deriveSceneAlignment(after)).toMatchObject({
      state: 'validation-required',
      aligned: false,
    });
  });

  it('the §8 sweep: every W4 write/generation path takes a governed Scene in and yields a governed Scene out', async () => {
    // Plan §8 rows exercised here, end to end on fresh stages: grant-delegated
    // scene PUT (carry-forward), Action-only regenerate, agent generate_scene.
    // The generation rows additionally require the governed CONTEXT — asserted
    // by the prompt-capture tests above, because carriers alone would score
    // the false-governance pattern as a pass. The remaining §8 rows are
    // pinned where they live: initial generation (W1 AC-002 harness), Stage
    // regeneration (generation-runner suites), clone and materially-changed
    // successors (stage-clone / lifecycle / submit-skill-gate suites), and
    // the browser/Workbench legacy rows (non-kafuo-call-sites +
    // scene-skill-context byte-identity pins).
    for (const path of ['grant-put', 'action-only', 'full-scene'] as const) {
      const { stageId } = await seedGovernedStage();
      const store = makeStore();
      const before = (await store.loadDocument(stageId))!.scenes[0]!;
      expect(before.teachingStage).toBeDefined();
      expect(before.teachingSkills).toBeDefined();

      if (path === 'grant-put') {
        const { alignmentBaseline: _kept, ...lineageLess } = before;
        void _kept;
        const stripped = makeSlideScene(before.id, stageId, 1);
        await store.putScene(stageId, { ...stripped, actions: before.actions } as AppScene);
        void lineageLess;
      } else if (path === 'action-only') {
        const { generateActions } = tools();
        await generateActions.execute(`sweep-`, { stageId, order: 1 } as never, undefined);
      } else {
        const { generateScene } = tools();
        await generateScene.execute(
          `sweep-`,
          { stageId, order: 1, title: 'Opening', brief: 'Rewritten', type: 'slide' } as never,
          undefined,
        );
      }

      const after = (await store.loadDocument(stageId))!.scenes[0]!;
      expect(after.teachingStage, path).toEqual(before.teachingStage);
      expect(after.teachingSkills, path).toEqual(before.teachingSkills);
      // Every governed OUT state is coherent: the classified regeneration
      // paths stamped a fresh baseline; the grant-put row kept exactly what
      // the stored Scene carried (carry-forward retains, never fabricates).
      if (path === 'grant-put') {
        expect('alignmentBaseline' in after).toBe('alignmentBaseline' in before);
      } else {
        expect('alignmentBaseline' in after, path).toBe(true);
      }
      calls.length = 0;
    }
  });

  it('GT-07b / V11-02: generate_actions on g5.v16 flags dropped teaching intents and lost required assessments', async () => {
    const { stageId } = await seedGovernedStage({ version: 'g5.v16' });
    const store = makeStore();
    const doc = (await store.loadDocument(stageId))!;
    const scene1 = doc.scenes[0]!;
    // The stored document types `outline` as `unknown`; the seeded one is the app outline.
    const storedOutline = doc.outline as AppDocumentOutline;
    // Tag the outline with an open question and seed scene 1 with both that intent and a
    // required independent_application activity.
    await store.saveDocument({
      ...doc,
      outline: {
        ...storedOutline,
        outlines: storedOutline.outlines.map((outline, index) =>
          index === 0
            ? {
                ...outline,
                description: 'Opening brief [open Q1: why does the rolling ball slow down?]',
              }
            : outline,
        ),
      },
      scenes: doc.scenes.map((scene, index) =>
        index === 0
          ? ({
              ...scene,
              actions: [
                { id: 's-open', type: 'speech', text: 'Why does the rolling ball slow down?' },
                {
                  id: 'act-req',
                  type: 'activity',
                  pattern: 'independent_application',
                  prompt: 'احسب 10 ÷ 2',
                  inputType: 'numeric',
                  evaluation: 'deterministic',
                  key: { kind: 'numeric', value: '5' },
                  authority: { source: 'calculation' },
                },
              ],
            } as unknown as AppScene)
          : scene,
      ),
    });

    const { generateActions } = tools();
    const outcome = await generateActions.execute(
      'call-gt07b',
      { stageId, order: 1 } as never,
      undefined,
    );
    expect((outcome.details as { error?: unknown }).error).toBeUndefined();

    const after = (await makeStore().loadDocument(stageId))!.scenes[0]!;
    const codes = (after.generationIssues ?? []).map((issue) => issue.code);
    expect(codes).toContain('WORKBENCH_UNGOVERNED_OUTPUT');
    expect(codes).toContain('INTENT_DROPPED');
    expect(codes).toContain('ACTIVITY_AUTHORITY_MISSING');
    expect(scene1.id).toBe(after.id);
  });
});
