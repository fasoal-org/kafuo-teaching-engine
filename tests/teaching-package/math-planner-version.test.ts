// Planner V3 (22 Dec 2026): who is admitted on the V3 pair, what a resume keeps, what turning
// the switch off leaves, and when a labelled attempt is refused.
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import type { ConnectableQueryable } from '@openmaic/storage/server/reference';
import {
  MATH_PLANNER_V3,
  isWhiteboardBoardCapability,
  whiteboardBoardFeatures,
  whiteboardInstructionFeatures,
} from '@openmaic/generation';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MATH_PLANNER_BOARD_CAPABILITIES,
  MATH_PLANNER_VERSION_ENV,
  MATH_PLANNER_VERSION_KEY,
  admissionMathPlannerVersion,
  admittedMathPlanner,
  requireMathPlannerDefinitions,
  retainedMathPlannerVersion,
} from '@/lib/server/teaching-package/math-planner-version';
import { resolveFlowSkillPolicies } from '@/lib/server/teaching-package/skill-policy';
import { v3Flow } from '../../packages/@openmaic/generation/test/fixtures/math-planner-v3';

class PGlitePool {
  constructor(readonly db: PGlite) {}
  query(text: string, params?: unknown[]) {
    return this.db.query(text, params);
  }
  async connect() {
    return { query: (text: string, params?: unknown[]) => this.query(text, params), release() {} };
  }
}

const v16 = { key: 'g5', version: 'g5.v16' };
const PROFILE = 'math-board-32';
const GOVERNED = 'kafuo.teaching-skills.v1';
const flow = v3Flow(2);

describe('the switch', () => {
  it('is off by default, and only the known version turns it on', () => {
    const read = (value?: string) =>
      admissionMathPlannerVersion({ [MATH_PLANNER_VERSION_ENV]: value });
    expect(
      [undefined, '', '  ', 'baseline', 'true', 'v3', `${MATH_PLANNER_V3}-1`].map(read),
    ).toEqual(Array(7).fill(null));
    expect(read(` ${MATH_PLANNER_V3} `)).toBe(MATH_PLANNER_V3);
  });
});

describe('a compatible board', () => {
  it('is one without a label, or one that keeps everything the profile draws with', () => {
    expect(MATH_PLANNER_BOARD_CAPABILITIES).toEqual([null, 'board-links-1']);
    const profile = whiteboardInstructionFeatures(PROFILE)!;
    for (const label of MATH_PLANNER_BOARD_CAPABILITIES) {
      if (label !== null) expect(isWhiteboardBoardCapability(label)).toBe(true);
      expect(whiteboardBoardFeatures(profile, label, 'MATH')).toMatchObject(
        label === null ? profile : { ...profile, boardLinks: true },
      );
    }
  });
});

describe('a new attempt', () => {
  const request = {
    tenantId: 't',
    learningItem: { type: 'lesson' },
    teachingModel: v16,
    teachingSkillsContract: GOVERNED,
    resolvedTeachingMode: 'whiteboard',
    subjectCode: 'MATH',
    teachingFlow: flow,
    learningObjectives: [{ objectiveRef: 'o1' }],
    bookStructure: { units: [] },
    normalizedContentResource: { id: 'ncr-1' },
  };
  const admit = (change: object = {}, capability: string | null = null, profile = PROFILE) =>
    admittedMathPlanner(
      { query: () => Promise.reject(new Error('a new attempt reads no row')) } as never,
      { ...request, ...change },
      profile,
      capability,
    );
  beforeEach(() => vi.stubEnv(MATH_PLANNER_VERSION_ENV, MATH_PLANNER_V3));
  afterEach(() => vi.unstubAllEnvs());

  it('takes the pair for a whole governed lesson on a compatible board only', async () => {
    const label = { mathPlannerPromptVersion: MATH_PLANNER_V3 };
    expect(await admit()).toEqual(label);
    expect(await admit({}, null, 'math-board-34')).toEqual(label);
    expect(await admit({}, 'board-links-1', 'math-board-34')).toEqual(label);
    expect(await admit({}, 'board-links-1', 'math-board-35')).toEqual(label);
    expect(await admit({}, 'board-links-1', 'math-board-36')).toEqual(label);
    expect(await admit({}, 'board-links-1', 'math-board-37')).toEqual(label);
    expect(await admit({}, 'board-links-1', 'math-board-38')).toEqual(label);
    expect(await admit({}, 'board-links-1', 'math-board-39')).toEqual(label);
    expect(await admit({}, 'board-links-1', 'math-board-40')).toEqual(label);
    expect(await admit({}, 'board-links-1', 'math-board-42')).toEqual(label);
    expect(await admit({}, 'board-links-1', 'math-board-43')).toEqual(label);
    expect(await admit({}, null, 'math-board-33')).toEqual(label);
    expect(await admit({}, 'board-links-1', 'math-board-33')).toEqual(label);
    expect(await admit({}, 'board-links-1')).toEqual(label);
    // Everything else keeps today's route: no label, and nothing to refuse later.
    expect(await admit({ learningItem: { type: 'section' } })).toEqual({});
    for (const contract of [undefined, null, ''])
      expect(await admit({ teachingSkillsContract: contract })).toEqual({});
    expect(await admit({}, 'board-links-2')).toEqual({});
    for (const missing of [
      { learningObjectives: undefined },
      { learningObjectives: [] },
      { bookStructure: undefined },
      { normalizedContentResource: undefined },
    ])
      expect(await admit(missing)).toEqual({});
  });
});

describe('the Skills a run resolved', () => {
  const definitions = [...resolveFlowSkillPolicies(flow).values()];
  const check = (change: object = {}) =>
    requireMathPlannerDefinitions({
      profile: PROFILE,
      teachingModel: v16,
      subjectCode: 'MATH',
      definitions,
      ...change,
    });

  it('let a V3 run go on only with the approved mathematics Skill', () => {
    expect(() => check()).not.toThrow();
    const changed = definitions.map((skill) => ({ ...skill, content: `${skill.content}\n- x` }));
    for (const change of [
      { definitions: changed },
      { definitions: [] },
      { definitions: null },
      { definitions: undefined },
      { profile: 'math-board-31' },
      { profile: null },
      { subjectCode: 'PHYSICS' },
      { teachingModel: { key: 'g5', version: 'g5.v15' } },
    ])
      expect(() => check(change)).toThrow(
        expect.objectContaining({ code: 'MATH_PLANNER_INPUT_INVALID', retryable: false }),
      );
  });
});

describe('a retained label', () => {
  const scope = {
    learningItemType: 'lesson',
    teachingSkillsContract: GOVERNED,
    teachingModel: v16,
    subjectCode: 'MATH',
    teachingMode: 'whiteboard',
    teachingFlow: flow,
    boardCapability: undefined as unknown,
  };
  const at = (label: unknown, profile: unknown = PROFILE, change: object = {}) =>
    retainedMathPlannerVersion(label, profile, { ...scope, ...change });

  it('is today’s Planner when there is none', () => {
    for (const label of [undefined, null, '']) expect(at(label)).toEqual({});
  });

  it('is honoured or refused, and never replaced by today’s Planner', () => {
    expect(at(MATH_PLANNER_V3)).toEqual({ version: MATH_PLANNER_V3 });
    expect(at(MATH_PLANNER_V3, 'math-board-34')).toEqual({ version: MATH_PLANNER_V3 });
    expect(at(MATH_PLANNER_V3, 'math-board-35')).toEqual({ version: MATH_PLANNER_V3 });
    expect(at(MATH_PLANNER_V3, 'math-board-36')).toEqual({ version: MATH_PLANNER_V3 });
    expect(at(MATH_PLANNER_V3, 'math-board-37')).toEqual({ version: MATH_PLANNER_V3 });
    expect(at(MATH_PLANNER_V3, 'math-board-38')).toEqual({ version: MATH_PLANNER_V3 });
    expect(at(MATH_PLANNER_V3, 'math-board-39')).toEqual({ version: MATH_PLANNER_V3 });
    expect(at(MATH_PLANNER_V3, 'math-board-40')).toEqual({ version: MATH_PLANNER_V3 });
    expect(at(MATH_PLANNER_V3, 'math-board-42')).toEqual({ version: MATH_PLANNER_V3 });
    expect(at(MATH_PLANNER_V3, 'math-board-43')).toEqual({ version: MATH_PLANNER_V3 });
    expect(at(MATH_PLANNER_V3, 'math-board-33')).toEqual({ version: MATH_PLANNER_V3 });
    expect(at('whiteboard-math-lesson-planner-v9')).toEqual({ refusal: 'unknown_version' });
    for (const [profile, change] of [
      ['math-board-31', {}],
      [null, {}],
      [PROFILE, { subjectCode: 'PHYSICS' }],
      [PROFILE, { teachingMode: 'slide' }],
      [PROFILE, { teachingModel: { key: 'g5', version: 'g5.v15' } }],
    ] as const)
      expect(at(MATH_PLANNER_V3, profile, change)).toEqual({ refusal: 'instruction_profile' });
  });

  it('is checked again for the item, the governance and the raw board label', () => {
    for (const [change, refusal] of [
      [{ learningItemType: 'section' }, 'learning_item'],
      [{ learningItemType: undefined }, 'learning_item'],
      [{ teachingSkillsContract: null }, 'governance'],
      // Read as "no label" by the board itself, and never by this check.
      [{ boardCapability: 'board-links-2' }, 'board_capability'],
      [{ boardCapability: 1 }, 'board_capability'],
    ] as const) {
      expect(at(MATH_PLANNER_V3, PROFILE, change)).toEqual({ refusal });
      // An attempt with no label is never touched by any of them.
      expect(at(undefined, PROFILE, change)).toEqual({});
    }
    for (const boardCapability of [undefined, null, '', 'board-links-1'])
      expect(at(MATH_PLANNER_V3, PROFILE, { boardCapability })).toEqual({
        version: MATH_PLANNER_V3,
      });
  });
});

describe('the attempt row', () => {
  let db: PGlite;
  let pool: PGlitePool;
  const tx = () => pool as unknown as ConnectableQueryable;

  beforeEach(async () => {
    vi.resetModules();
    vi.stubEnv('DATABASE_URL', `postgres://tp-planner-${randomUUID()}`);
    vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', PROFILE);
    vi.stubEnv(MATH_PLANNER_VERSION_ENV, '');
    db = new PGlite();
    await db.waitReady;
    pool = new PGlitePool(db);
    const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
    await getServerPersistenceProvider(process.env.DATABASE_URL!, () => pool as never);
  });
  afterEach(async () => {
    await db.close();
    vi.unstubAllEnvs();
  });

  it('labels an eligible new lesson only, and keeps the label through a resume and a rollback', async () => {
    const generation = await import('@/lib/server/teaching-package/generation');
    const persistence = await import('@/lib/persistence/teaching-package');
    const { openRecovery } =
      await import('@/lib/server/teaching-package/whiteboard-episode/recovery');
    const start = async (id: string, overrides: Record<string, unknown> = {}) => {
      const { attempt } = await generation.startGenerationAttempt(tx(), {
        tenantId: 'tenant-planner',
        learningItem: { type: 'lesson' as const, id },
        teachingModel: v16,
        teachingFlow: flow,
        learningObjectives: [
          { objectiveRef: 'o1', snapshot: { statement: 's1' }, contentUnitIds: ['u1'] },
        ],
        bookStructure: { templateVersionId: '1', rules: [], units: [] },
        normalizedContentResource: { id: 'ncr-1' },
        subjectCode: 'MATH',
        teachingMode: 'whiteboard',
        resolvedTeachingMode: 'whiteboard',
        teachingSkillsContract: GOVERNED,
        generation: { requirement: 'Teach the lesson' },
        actorRef: 'actor-1',
        requestDigest: 'c'.repeat(64),
        ...overrides,
      } as never);
      const { rows } = await db.query<{ input_snapshot: Record<string, unknown> }>(
        'SELECT input_snapshot FROM teaching_package_generation_attempts WHERE id = $1',
        [attempt.id],
      );
      const snapshot = rows[0]!.input_snapshot;
      return {
        id: attempt.id,
        label: snapshot[MATH_PLANNER_VERSION_KEY],
        has: Object.keys(snapshot).some((key) => key.startsWith('mathPlanner')),
        digest: attempt.requestDigest,
        snapshot,
      };
    };
    const resume = async (id: string, from: string) => {
      await db.query(
        `UPDATE teaching_package_generation_attempts SET status = 'running' WHERE id = $1`,
        [from],
      );
      const failed = await persistence.readAttemptById(tx(), from);
      const { recovery } = await openRecovery(pool as never, failed!, 'source');
      await recovery.save('plan', JSON.stringify({ outlines: [{ id: 'axis' }] }));
      await generation.failGenerationAttempt(tx(), from, 'worker stopped');
      return start(id, { resumeFailedAttemptId: from });
    };

    const before = await start('before');
    expect(before.has).toBe(false);

    vi.stubEnv(MATH_PLANNER_VERSION_ENV, MATH_PLANNER_V3);
    const admitted = await start('eligible');
    expect(admitted.label).toBe(MATH_PLANNER_V3);
    // The label identifies no request: the digest is the one of a lesson without it.
    expect(admitted.digest).toBe(before.digest);
    // An attempt of before the switch does not change Planner in the middle.
    expect((await resume('before', before.id)).has).toBe(false);

    for (const [id, overrides] of Object.entries({
      physics: { subjectCode: 'PHYSICS' },
      'no-subject': { subjectCode: undefined },
      slides: { teachingMode: 'slide', resolvedTeachingMode: 'slide' },
      'old-model': { teachingModel: { key: 'g5', version: 'g5.v15' } },
      'no-flow': { teachingFlow: undefined },
      // An otherwise eligible section, and a request outside Teaching Skills.
      section: { learningItem: { type: 'section', id: 'section' } },
      ungoverned: { teachingSkillsContract: undefined },
      // Nothing to fill the pair from: today's route, not a labelled attempt refused later.
      'no-content': { normalizedContentResource: undefined },
      'no-book-map': { bookStructure: undefined },
      'no-objectives': { learningObjectives: undefined },
    }))
      expect([id, (await start(id, overrides)).has]).toEqual([id, false]);
    vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', 'math-board-31');
    expect((await start('old-profile')).has).toBe(false);
    vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', PROFILE);

    // The board capability the same admission stores is the one the label is decided on.
    vi.stubEnv('WHITEBOARD_BOARD_CAPABILITY', 'board-links-1');
    expect((await start('linked-board')).snapshot).toMatchObject({
      whiteboardBoardCapability: 'board-links-1',
      [MATH_PLANNER_VERSION_KEY]: MATH_PLANNER_V3,
    });
    vi.stubEnv('WHITEBOARD_BOARD_CAPABILITY', '');

    // What the saved plan was made from, and what the failed attempt had delivered.
    const made = {
      mathPlannerAssessment: { bindings: [{ outlineId: 'quiz-1' }] },
      mathPlannerGuidance: { basis: 'classified', knownTags: ['useProof'], evidence: [] },
    };
    const counts = { authored: 15, origins: { planned: ['axis'], inserted: { x: 'person' } } };
    await db.query(
      `UPDATE teaching_package_generation_attempts
          SET input_snapshot = input_snapshot || $2::jsonb WHERE id = $1`,
      [
        admitted.id,
        JSON.stringify({ ...made, mathPlannerCounts: { ...counts, delivered: { scenes: 9 } } }),
      ],
    );

    // Rollback: no new admission, and the admitted attempt goes on with its own Planner.
    vi.stubEnv(MATH_PLANNER_VERSION_ENV, 'baseline');
    expect((await start('after')).has).toBe(false);
    const resumed = await resume('eligible', admitted.id);
    expect(resumed.label).toBe(MATH_PLANNER_V3);
    expect(resumed.snapshot).toMatchObject(made);
    expect(resumed.snapshot.mathPlannerCounts).toEqual(counts);

    // Another tenant's attempt gives nothing away.
    const generic = {
      tenantId: 'tenant-other',
      learningItem: { type: 'lesson' },
      teachingModel: v16,
      resumeFailedAttemptId: admitted.id,
    };
    expect(await admittedMathPlanner(tx(), generic, PROFILE, null)).toEqual({});
  });
});
