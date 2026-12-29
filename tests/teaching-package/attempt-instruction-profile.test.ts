// Mathematics teaching experience plan (20 Dec 2026), P0-T06: an optional key in
// the attempt snapshot survives create, read, patch, resume admission and the
// recovery transfer. The key used here is the one the instruction profile takes.
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SceneOutline } from '@openmaic/generation';
import type { ConnectableQueryable } from '@openmaic/storage/server/reference';

import type {
  ClassroomPersistenceSink,
  GenerateClassroomInput,
} from '@/lib/server/classroom-generation';
import { streamReply } from '../fixtures/whiteboard-episode/stream-reply';

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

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
}

const KEY = 'whiteboardInstructionProfile';

describe('attempt snapshot: an optional key', () => {
  let db: PGlite;
  let pool: PGlitePool;
  const tx = () => pool as unknown as ConnectableQueryable;

  beforeEach(async () => {
    vi.resetModules();
    vi.stubEnv('DATABASE_URL', `postgres://tp-profile-${randomUUID()}`);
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

  const request = (overrides: Record<string, unknown> = {}) => ({
    tenantId: 'tenant-profile',
    learningItem: { type: 'lesson' as const, id: 'li-profile' },
    teachingModel: { key: 'g5', version: 'g5.v16' },
    generation: { requirement: 'Teach the lesson' },
    actorRef: 'actor-1',
    requestDigest: 'b'.repeat(64),
    ...overrides,
  });

  const stored = async (id: string) =>
    (
      await db.query<{ input_snapshot: Record<string, unknown> }>(
        'SELECT input_snapshot FROM teaching_package_generation_attempts WHERE id = $1',
        [id],
      )
    ).rows[0]!.input_snapshot;

  it('survives create, read, patch, resume admission and the recovery transfer', async () => {
    const generation = await import('@/lib/server/teaching-package/generation');
    const persistence = await import('@/lib/persistence/teaching-package');
    const { openRecovery, recoverySummary } =
      await import('@/lib/server/teaching-package/whiteboard-episode/recovery');

    const { attempt: first } = await generation.startGenerationAttempt(tx(), request());
    await db.query(
      `UPDATE teaching_package_generation_attempts
          SET input_snapshot = input_snapshot || $2::jsonb, status = 'running' WHERE id = $1`,
      [first.id, JSON.stringify({ [KEY]: 'profile-under-test' })],
    );

    // Read: the attempt record keeps a key its type does not name.
    const read = await persistence.readAttemptById(tx(), first.id);
    expect((read!.inputSnapshot as unknown as Record<string, unknown>)[KEY]).toBe(
      'profile-under-test',
    );

    // Patch: the runner's snapshot writes merge and never replace the object.
    await generation.recordEngineBuild(tx(), first.id, { sha: null, resumed: false });
    await generation.recordSpeechRegister(tx(), first.id, {
      policyVersion: 'ar-speech-register-4',
      register: 'saudi-white-spoken',
      directiveDigest: '0'.repeat(64),
    });
    expect(await stored(first.id)).toMatchObject({
      [KEY]: 'profile-under-test',
      engineBuild: { sha: null },
      speechRegister: { register: 'saudi-white-spoken' },
    });

    // Resume admission and transfer: the failed attempt keeps its key, and its rows move.
    const opened = await openRecovery(pool as never, read!, 'source');
    await opened.recovery.save('plan', JSON.stringify({ outlines: [{ id: 'axis' }] }));
    await generation.failGenerationAttempt(tx(), first.id, 'worker stopped');
    const { attempt: second } = await generation.startGenerationAttempt(
      tx(),
      request({ resumeFailedAttemptId: first.id }),
    );
    expect(second.inputSnapshot.resumeFailedAttemptId).toBe(first.id);
    expect((await stored(first.id))[KEY]).toBe('profile-under-test');
    expect(await recoverySummary(pool as never, first.id)).toBeUndefined();
    expect(await recoverySummary(pool as never, second.id)).toBeDefined();
    // Truth table row 6: the successor copies the failed attempt's label,
    // whatever the admission default is. Here the default is the baseline.
    expect((await stored(second.id))[KEY]).toBe('profile-under-test');
  });

  it('labels a new attempt from the switch only, and only where a profile can apply', async () => {
    const generation = await import('@/lib/server/teaching-package/generation');
    const start = async (id: string, overrides: Record<string, unknown> = {}) => {
      const { attempt } = await generation.startGenerationAttempt(
        tx(),
        request({ learningItem: { type: 'lesson' as const, id }, ...overrides }),
      );
      return stored(attempt.id);
    };
    // No switch: the admission default, the newest profile of this build. Never on a
    // slide lesson or a pinned model, where nothing is written.
    vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', '');
    expect((await start('li-default'))[KEY]).toBe('math-board-32');
    expect(KEY in (await start('li-default-slide', { resolvedTeachingMode: 'slide' }))).toBe(false);
    expect(
      KEY in
        (await start('li-default-pinned', { teachingModel: { key: 'g5', version: 'g5.v15' } })),
    ).toBe(false);
    vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', 'math-board-0');
    expect((await start('li-switched'))[KEY]).toBe('math-board-0');
    expect(KEY in (await start('li-slide', { resolvedTeachingMode: 'slide' }))).toBe(false);
    expect(
      KEY in (await start('li-pinned', { teachingModel: { key: 'g5', version: 'g5.v15' } })),
    ).toBe(false);
    // Stepping back one profile at a time.
    vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', 'math-board-2');
    expect((await start('li-step-back-2'))[KEY]).toBe('math-board-2');
    vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', 'math-board-1');
    expect((await start('li-step-back-1'))[KEY]).toBe('math-board-1');
    // The rollback lever: baseline, and anything the build does not know.
    vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', 'baseline');
    expect(KEY in (await start('li-rollback'))).toBe(false);
    vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', 'math-board-999');
    expect(KEY in (await start('li-unknown'))).toBe(false);
  });

  it('keeps a labelled attempt on its own profile after the switch goes back to the baseline', async () => {
    const generation = await import('@/lib/server/teaching-package/generation');
    const persistence = await import('@/lib/persistence/teaching-package');
    const { openRecovery } =
      await import('@/lib/server/teaching-package/whiteboard-episode/recovery');
    vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', '');
    const { attempt: first } = await generation.startGenerationAttempt(tx(), request());
    expect((await stored(first.id))[KEY]).toBe('math-board-32');
    await db.query(
      "UPDATE teaching_package_generation_attempts SET status = 'running' WHERE id = $1",
      [first.id],
    );
    const running = await persistence.readAttemptById(tx(), first.id);
    const opened = await openRecovery(pool as never, running!, 'source');
    await opened.recovery.save('plan', JSON.stringify({ outlines: [{ id: 'axis' }] }));
    await generation.failGenerationAttempt(tx(), first.id, 'worker stopped');
    // The owner switches back to the baseline while the lesson is unfinished.
    vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', 'baseline');
    const { attempt: resumed } = await generation.startGenerationAttempt(
      tx(),
      request({ resumeFailedAttemptId: first.id }),
    );
    expect((await stored(resumed.id))[KEY]).toBe('math-board-32');
    // A lesson started after the switch gets today's instructions.
    const { attempt: fresh } = await generation.startGenerationAttempt(
      tx(),
      request({ learningItem: { type: 'lesson' as const, id: 'li-after-rollback' } }),
    );
    expect(KEY in (await stored(fresh.id))).toBe(false);
  });

  it('keeps an unlabelled attempt unlabelled on resume after the switch moves', async () => {
    const generation = await import('@/lib/server/teaching-package/generation');
    const persistence = await import('@/lib/persistence/teaching-package');
    const { openRecovery } =
      await import('@/lib/server/teaching-package/whiteboard-episode/recovery');
    // An attempt admitted on the baseline carries no label.
    vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', 'baseline');
    const { attempt: first } = await generation.startGenerationAttempt(tx(), request());
    expect(KEY in (await stored(first.id))).toBe(false);
    await db.query(
      "UPDATE teaching_package_generation_attempts SET status = 'running' WHERE id = $1",
      [first.id],
    );
    const running = await persistence.readAttemptById(tx(), first.id);
    const opened = await openRecovery(pool as never, running!, 'source');
    await opened.recovery.save('plan', JSON.stringify({ outlines: [{ id: 'axis' }] }));
    await generation.failGenerationAttempt(tx(), first.id, 'worker stopped');
    vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', 'math-board-0');
    const { attempt: second } = await generation.startGenerationAttempt(
      tx(),
      request({ resumeFailedAttemptId: first.id }),
    );
    expect(KEY in (await stored(second.id))).toBe(false);
  });
});

describe('the instruction profile in effect', () => {
  const skill = (version: string) => ({ skillId: 'mathematics-academic-teaching', version });
  // The Flow of a real g5.v16 mathematics lesson pins the mathematics Skill v6 as the
  // required primary of every instructional scene.
  const flow = (pinned = skill('v6')) =>
    [
      { stage: 'lesson_opener', instructions: 'Open.' },
      {
        stage: 'outcome_visual_explanations',
        instructions: 'Teach.',
        skillPolicy: {
          required: [{ role: 'primary', scope: 'every_instructional_scene', skill: pinned }],
          preferred: [],
          allowed: [pinned],
          combinationRestrictions: [],
        },
      },
    ] as never;
  const math = {
    teachingModel: { key: 'g5', version: 'g5.v16' },
    subjectCode: 'MATH',
    teachingMode: 'whiteboard',
    teachingFlow: flow(),
  };

  it('applies a known label to a mathematics g5.v16 whiteboard attempt only', async () => {
    const { effectiveWhiteboardProfile } =
      await import('@/lib/server/teaching-package/whiteboard-instruction-profile');
    expect(effectiveWhiteboardProfile('math-board-0', math)).toBe('math-board-0');
    // Rows 9 and 15: a package from an unlabelled attempt stays on the baseline.
    expect(effectiveWhiteboardProfile(undefined, math)).toBeUndefined();
    // An unknown label reads as the baseline and is never an error (row 13).
    expect(effectiveWhiteboardProfile('math-board-999', math)).toBeUndefined();
    expect(effectiveWhiteboardProfile({ name: 'math-board-0' }, math)).toBeUndefined();
    // Row 14: inert on another subject, on slides and on a pinned model.
    for (const scope of [
      { ...math, subjectCode: 'PHYSICS' },
      { ...math, subjectCode: null },
      { ...math, teachingMode: 'slide' },
      { ...math, teachingMode: undefined },
      { ...math, teachingModel: { key: 'g5', version: 'g5.v15' } },
    ])
      expect(effectiveWhiteboardProfile('math-board-0', scope)).toBeUndefined();
  });

  // Code review fix CR-05: ONE decision, read by every path. A lesson is on its profile
  // only when its own Flow pins the mathematics Skill v6 and the registry resolves it.
  it('needs the lesson’s own pinned mathematics Skill, and reads the baseline without it', async () => {
    const { effectiveWhiteboardProfile } =
      await import('@/lib/server/teaching-package/whiteboard-instruction-profile');
    for (const label of [
      'math-board-0',
      'math-board-1',
      'math-board-2',
      'math-board-3',
      'math-board-4',
      'math-board-5',
      'math-board-6',
      'math-board-7',
      'math-board-7-persona',
      'math-board-8',
      'math-board-9',
      'math-board-10',
      'math-board-11',
      'math-board-12',
      'math-board-13',
      'math-board-14',
      'math-board-15',
      'math-board-16',
      'math-board-17',
      'math-board-18',
      'math-board-19',
      'math-board-20',
      'math-board-21',
      'math-board-22',
      'math-board-23',
      'math-board-24',
      'math-board-25',
      'math-board-26',
      'math-board-27',
      'math-board-28',
      'math-board-29',
      'math-board-30',
      'math-board-31',
      'math-board-32',
    ])
      expect(effectiveWhiteboardProfile(label, math)).toBe(label);
    const ineligible = {
      'no Flow': { ...math, teachingFlow: undefined },
      'an empty Flow': { ...math, teachingFlow: [] },
      'a Flow with no Skill policy': {
        ...math,
        teachingFlow: [{ stage: 'outcome_visual_explanations', instructions: 'Teach.' }] as never,
      },
      'another version of the Skill': { ...math, teachingFlow: flow(skill('v5')) },
      'another subject’s Skill': {
        ...math,
        teachingFlow: flow({ skillId: 'physics-conceptual-teaching', version: 'v4' }),
      },
      'a registry that does not hold the pinned version': {
        ...math,
        skillsDir: '/nonexistent/skills',
      },
      'a subject code not in its stored form': { ...math, subjectCode: 'math' },
      'a padded subject code': { ...math, subjectCode: ' MATH ' },
      'an absent subject': { ...math, subjectCode: undefined },
      chemistry: { ...math, subjectCode: 'CHEMISTRY' },
      biology: { ...math, subjectCode: 'BIOLOGY' },
      arabic: { ...math, subjectCode: 'ARABIC' },
      slides: { ...math, teachingMode: 'slide' },
      'no model': { ...math, teachingModel: undefined },
    };
    for (const [name, scope] of Object.entries(ineligible))
      for (const label of [
        'math-board-1',
        'math-board-3',
        'math-board-4',
        'math-board-5',
        'math-board-6',
        'math-board-7',
        'math-board-7-persona',
        'math-board-8',
        'math-board-9',
        'math-board-10',
        'math-board-11',
        'math-board-12',
        'math-board-13',
        'math-board-14',
        'math-board-15',
        'math-board-16',
        'math-board-17',
        'math-board-18',
        'math-board-19',
        'math-board-20',
        'math-board-21',
        'math-board-22',
        'math-board-23',
        'math-board-24',
        'math-board-25',
        'math-board-26',
        'math-board-27',
        'math-board-28',
        'math-board-29',
        'math-board-30',
        'math-board-31',
        'math-board-32',
      ])
        expect(effectiveWhiteboardProfile(label, scope), name).toBeUndefined();
    // The decision is the stored label's alone: the process default never enters it.
    for (const current of ['math-board-3', 'math-board-1', 'baseline', 'math-board-999', '']) {
      vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', current);
      expect(effectiveWhiteboardProfile('math-board-1', math)).toBe('math-board-1');
      expect(effectiveWhiteboardProfile(undefined, math)).toBeUndefined();
      expect(effectiveWhiteboardProfile('math-board-1', ineligible['no Flow'])).toBeUndefined();
    }
  });

  it('gives a stored package the same answer for coverage as for its prompts', async () => {
    const { versionProfileCoverage } =
      await import('@/lib/server/teaching-package/whiteboard-profile-coverage');
    const book = {
      templateVersionId: '5',
      rules: [],
      units: [
        {
          contentUnitId: '1',
          kind: 'KEY_CONCEPT',
          element: 'key_concept',
          required: true,
          partIndex: 1,
        },
        {
          contentUnitId: '2',
          kind: 'REAL_WORLD_LINK',
          element: 'supporting',
          required: false,
          partIndex: 1,
          attachesToUnitId: '1',
        },
      ],
    } as never;
    const units = [
      { unitId: '2', role: 'REFERENCE', subtype: 'REAL_WORLD_LINK', normalizedText: 'المثال 1' },
    ];
    const judge = (snapshot: Record<string, unknown>) =>
      versionProfileCoverage({
        snapshot: {
          subjectCode: 'MATH',
          resolvedTeachingMode: 'whiteboard',
          whiteboardInstructionProfile: 'math-board-3',
          teachingFlow: flow(),
          ...snapshot,
        } as never,
        teachingModel: { key: 'g5', version: 'g5.v16' },
        book,
        units,
        essentialUnitIds: [],
      });
    expect([...judge({}).labelOnlyIds]).toEqual(['2']);
    expect(judge({}).explanationKeepsIdeaCredit).toBe(true);
    for (const other of [
      { teachingFlow: undefined },
      { teachingFlow: flow(skill('v5')) },
      { subjectCode: ' MATH ' },
      { subjectCode: 'PHYSICS' },
      { resolvedTeachingMode: 'slide' },
      { whiteboardInstructionProfile: 'math-board-999' },
      { whiteboardInstructionProfile: undefined },
    ]) {
      expect(judge(other).notRequiredIds.size).toBe(0);
      expect(judge(other).explanationKeepsIdeaCredit).toBe(false);
    }
  });

  // Second review R2-05. The decision that says what a lesson was REQUIRED to teach comes
  // from the attempt's retained data alone; the decision that says which INSTRUCTIONS may
  // be written also needs the approved Skill body to resolve at that call. Neither is
  // remembered between calls. A copy of the registry is used: no real Skill file changes.
  describe('against a registry that changes after admission', () => {
    const ID = 'mathematics-academic-teaching';
    const real = `skills/agent-runtime/${ID}`;
    const approved = readFileSync(`${real}/versions/v6/SKILL.md`, 'utf8');
    let dir: string;
    const file = () => join(dir, ID, 'versions', 'v6', 'SKILL.md');
    const manifest = () => join(dir, ID, 'skill-versions.json');
    const writeBody = async (text: string, declare = true) => {
      writeFileSync(file(), text);
      if (!declare) return;
      const { skillSourceHash } = await import('@/lib/server/agent-runtime/skills');
      const record = JSON.parse(readFileSync(manifest(), 'utf8'));
      record.versions.v6.digest = skillSourceHash(text);
      writeFileSync(manifest(), JSON.stringify(record));
    };

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'wb-profile-registry-'));
      mkdirSync(join(dir, ID, 'versions', 'v6'), { recursive: true });
      writeFileSync(file(), approved);
      writeFileSync(manifest(), readFileSync(`${real}/skill-versions.json`, 'utf8'));
    });
    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
      // The next test reads the real registry again, in a new module graph.
      vi.unstubAllEnvs();
      vi.resetModules();
    });

    const load = () => import('@/lib/server/teaching-package/whiteboard-instruction-profile');
    const scope = () => ({ ...math, skillsDir: dir });

    it('never remembers a yes: a body changed in a warm process is seen at the next call', async () => {
      const { effectiveWhiteboardProfile, retainedWhiteboardProfile } = await load();
      expect(effectiveWhiteboardProfile('math-board-3', scope())).toBe('math-board-3');
      // The registry declares the new body as v6: the same id and version, other bytes.
      await writeBody(approved + '\nA new rule.\n');
      expect(effectiveWhiteboardProfile('math-board-3', scope())).toBeUndefined();
      // Declared or not, a changed body is never the approved Skill.
      await writeBody(approved + '\nA new rule.\n', false);
      expect(effectiveWhiteboardProfile('math-board-3', scope())).toBeUndefined();
      // What the lesson was required to teach does not move with the registry.
      expect(retainedWhiteboardProfile('math-board-3', math)).toBe('math-board-3');
    });

    it('never remembers a no: a failure that passes is not kept, in the same directory', async () => {
      const { effectiveWhiteboardProfile, retainedWhiteboardProfile } = await load();
      const away = file() + '.away';
      renameSync(file(), away);
      expect(effectiveWhiteboardProfile('math-board-3', scope())).toBeUndefined();
      expect(retainedWhiteboardProfile('math-board-3', math)).toBe('math-board-3');
      renameSync(away, file());
      expect(effectiveWhiteboardProfile('math-board-3', scope())).toBe('math-board-3');
      // And an unreadable manifest, then a good one.
      const good = readFileSync(manifest(), 'utf8');
      writeFileSync(manifest(), '{');
      expect(effectiveWhiteboardProfile('math-board-3', scope())).toBeUndefined();
      writeFileSync(manifest(), good);
      expect(effectiveWhiteboardProfile('math-board-3', scope())).toBe('math-board-3');
    });

    it('answers alike in a cold and a warm process', async () => {
      await writeBody(approved + '\nA new rule.\n');
      const warm = await load();
      expect(warm.effectiveWhiteboardProfile('math-board-3', scope())).toBeUndefined();
      await writeBody(approved);
      // The warm process sees the approved body again, exactly as a new process does.
      expect(warm.effectiveWhiteboardProfile('math-board-3', scope())).toBe('math-board-3');
      vi.resetModules();
      const cold = await load();
      expect(cold.effectiveWhiteboardProfile('math-board-3', scope())).toBe('math-board-3');
      expect(cold.retainedWhiteboardProfile('math-board-3', math)).toBe('math-board-3');
    });

    it('is not disturbed by a newer version beside an intact v6', async () => {
      const { effectiveWhiteboardProfile } = await load();
      const { skillSourceHash } = await import('@/lib/server/agent-runtime/skills');
      const next = approved + '\nVersion seven.\n';
      mkdirSync(join(dir, ID, 'versions', 'v7'), { recursive: true });
      writeFileSync(join(dir, ID, 'versions', 'v7', 'SKILL.md'), next);
      const record = JSON.parse(readFileSync(manifest(), 'utf8'));
      record.versions.v7 = { digest: skillSourceHash(next) };
      record.currentVersion = 'v7';
      writeFileSync(manifest(), JSON.stringify(record));
      expect(effectiveWhiteboardProfile('math-board-3', scope())).toBe('math-board-3');
      // A lesson whose own Flow pins v7 was never on a profile of v6.
      expect(
        effectiveWhiteboardProfile('math-board-3', { ...scope(), teachingFlow: flow(skill('v7')) }),
      ).toBeUndefined();
    });

    it('keeps a stored package’s required set whatever happens to the registry', async () => {
      const book = {
        templateVersionId: '5',
        rules: [],
        units: [
          {
            contentUnitId: '1',
            kind: 'KEY_CONCEPT',
            element: 'key_concept',
            required: true,
            partIndex: 1,
          },
          {
            contentUnitId: '2',
            kind: 'REAL_WORLD_LINK',
            element: 'supporting',
            required: false,
            partIndex: 1,
          },
        ],
      } as never;
      const units = [
        {
          unitId: '2',
          role: 'REFERENCE',
          subtype: 'REAL_WORLD_LINK',
          normalizedText: 'يستعمل المهندسون المثلثات في بناء الجسور.',
        },
      ];
      const snapshot = {
        subjectCode: 'MATH',
        resolvedTeachingMode: 'whiteboard',
        whiteboardInstructionProfile: 'math-board-3',
        teachingFlow: flow(),
      } as never;
      const judge = async () => {
        const { versionProfileCoverage } =
          await import('@/lib/server/teaching-package/whiteboard-profile-coverage');
        const coverage = versionProfileCoverage({
          snapshot,
          teachingModel: { key: 'g5', version: 'g5.v16' },
          book,
          units,
          essentialUnitIds: [],
        });
        return {
          optional: [...coverage.notRequiredIds],
          credit: coverage.explanationKeepsIdeaCredit,
        };
      };
      // The registry the process reads, in each state; a new process each time.
      const states: [string, () => Promise<void> | void][] = [
        ['intact', () => {}],
        ['a changed body', () => writeBody(approved + '\nA new rule.\n')],
        ['an undeclared change', () => writeBody(approved + '\nA new rule.\n', false)],
        ['a missing file', () => rmSync(file())],
        ['a broken manifest', () => writeFileSync(manifest(), '{')],
      ];
      const seen: unknown[] = [];
      for (const [name, change] of states) {
        writeFileSync(file(), approved);
        writeFileSync(manifest(), readFileSync(`${real}/skill-versions.json`, 'utf8'));
        await change();
        vi.resetModules();
        vi.stubEnv('OPENMAIC_AGENT_SKILLS_DIR', dir);
        const result = await judge();
        // The note the run was allowed to leave out is never turned into a required unit.
        expect(result, name).toEqual({ optional: ['2'], credit: true });
        seen.push(result);
        // In the same state the instructions fall back to the baseline, or do not.
        const { effectiveWhiteboardProfile } = await load();
        expect(effectiveWhiteboardProfile('math-board-3', math), name).toBe(
          name === 'intact' ? 'math-board-3' : undefined,
        );
      }
      expect(new Set(seen.map((result) => JSON.stringify(result))).size).toBe(1);
    });

    it('reads the same retained answer for every label state and a conflicting default', async () => {
      const { retainedWhiteboardProfile, effectiveWhiteboardProfile } = await load();
      for (const current of ['math-board-1', 'baseline', 'math-board-999', '']) {
        vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', current);
        expect(retainedWhiteboardProfile('math-board-3', math)).toBe('math-board-3');
        expect(effectiveWhiteboardProfile('math-board-3', scope())).toBe('math-board-3');
        expect(retainedWhiteboardProfile(undefined, math)).toBeUndefined();
        expect(retainedWhiteboardProfile('math-board-999', math)).toBeUndefined();
        for (const other of [
          { ...math, subjectCode: 'math' },
          { ...math, subjectCode: 'PHYSICS' },
          { ...math, teachingMode: 'slide' },
          { ...math, teachingFlow: flow(skill('v5')) },
          { ...math, teachingFlow: undefined },
          { ...math, teachingModel: { key: 'g5', version: 'g5.v15' } },
        ]) {
          expect(retainedWhiteboardProfile('math-board-3', other)).toBeUndefined();
          expect(
            effectiveWhiteboardProfile('math-board-3', { ...other, skillsDir: dir }),
          ).toBeUndefined();
        }
      }
    });
  });

  // Code review fix CR-11: the whole switch matrix, and what is STORED on a new attempt
  // apart from what is IN EFFECT for a lesson. The switch decides the first only. It is
  // read for any new g5.v16 non-slide attempt, whatever its subject, so a physics attempt
  // carries the key too, and the key is inert there.
  it('tells what the switch stores apart from what is in effect', async () => {
    const { admissionWhiteboardProfile, effectiveWhiteboardProfile } =
      await import('@/lib/server/teaching-package/whiteboard-instruction-profile');
    const { whiteboardInstructionFeatures } = await import('@openmaic/generation');
    const matrix: [switched: string | undefined, stored: string | null, changesText: boolean][] = [
      [undefined, 'math-board-32', true],
      ['', 'math-board-32', true],
      ['   ', 'math-board-32', true],
      ['math-board-32', 'math-board-32', true],
      ['math-board-31', 'math-board-31', true],
      ['math-board-30', 'math-board-30', true],
      ['math-board-29', 'math-board-29', true],
      ['math-board-28', 'math-board-28', true],
      ['math-board-27', 'math-board-27', true],
      ['math-board-26', 'math-board-26', true],
      ['math-board-25', 'math-board-25', true],
      ['math-board-24', 'math-board-24', true],
      ['math-board-23', 'math-board-23', true],
      ['math-board-22', 'math-board-22', true],
      ['math-board-21', 'math-board-21', true],
      ['math-board-20', 'math-board-20', true],
      ['math-board-19', 'math-board-19', true],
      ['math-board-18', 'math-board-18', true],
      ['math-board-17', 'math-board-17', true],
      ['math-board-16', 'math-board-16', true],
      ['math-board-15', 'math-board-15', true],
      ['math-board-14', 'math-board-14', true],
      ['math-board-13', 'math-board-13', true],
      ['math-board-12', 'math-board-12', true],
      ['math-board-11', 'math-board-11', true],
      ['math-board-10', 'math-board-10', true],
      ['math-board-9', 'math-board-9', true],
      ['math-board-8', 'math-board-8', true],
      ['math-board-7-persona', 'math-board-7-persona', true],
      ['math-board-7', 'math-board-7', true],
      ['math-board-6', 'math-board-6', true],
      ['math-board-5', 'math-board-5', true],
      ['math-board-4', 'math-board-4', true],
      ['math-board-3', 'math-board-3', true],
      ['math-board-2', 'math-board-2', true],
      ['math-board-1', 'math-board-1', true],
      // The rehearsal label is stored, and renders the baseline text.
      ['math-board-0', 'math-board-0', false],
      ['baseline', null, false],
      ['math-board-999', null, false],
      ['BASELINE', null, false],
      ['3', null, false],
    ];
    for (const [switched, stored, changesText] of matrix) {
      const admitted = admissionWhiteboardProfile({ WHITEBOARD_INSTRUCTION_PROFILE: switched });
      expect(admitted, String(switched)).toBe(stored);
      // In effect on an eligible mathematics lesson: the stored label, nothing else.
      const inEffect = effectiveWhiteboardProfile(admitted, math);
      expect(inEffect, String(switched)).toBe(stored ?? undefined);
      expect(whiteboardInstructionFeatures(inEffect)?.teaching === true, String(switched)).toBe(
        changesText,
      );
      // The same stored key on another subject or on slides: never in effect.
      for (const other of [
        { ...math, subjectCode: 'PHYSICS' },
        { ...math, subjectCode: 'CHEMISTRY' },
        { ...math, teachingMode: 'slide' },
      ])
        expect(effectiveWhiteboardProfile(admitted, other)).toBeUndefined();
    }
  });

  it('keeps the default pinned and admits the proofreading and conversational profiles by switch', async () => {
    const { admissionWhiteboardProfile, WHITEBOARD_INSTRUCTION_PROFILE_ENV } =
      await import('@/lib/server/teaching-package/whiteboard-instruction-profile');
    const { whiteboardInstructionFeatures, whiteboardInstructionProfiles } =
      await import('@openmaic/generation');
    const env = (value?: string) => ({ [WHITEBOARD_INSTRUCTION_PROFILE_ENV]: value });
    // No switch, or an empty one: keep the released default until rollout.
    for (const unset of [env(), env(''), env('  ')])
      expect(admissionWhiteboardProfile(unset)).toBe('math-board-32');
    expect(whiteboardInstructionProfiles().slice(-3)).toEqual(['math-board-41', 'math-board-42', 'math-board-43']);
    expect(admissionWhiteboardProfile(env('math-board-43'))).toBe('math-board-43');
    expect(whiteboardInstructionFeatures('math-board-43')).toEqual({
      ...whiteboardInstructionFeatures('math-board-41'),
      omitSpokenSections: false,
      najdiExplanations: true,
    });
    expect(admissionWhiteboardProfile(env('math-board-42'))).toBe('math-board-42');
    expect(whiteboardInstructionFeatures('math-board-42')).toEqual({
      ...whiteboardInstructionFeatures('math-board-41'),
      omitSpokenSections: false,
      separateBookReadings: true,
    });
    expect(admissionWhiteboardProfile(env('math-board-41'))).toBe('math-board-41');
    expect(whiteboardInstructionFeatures('math-board-41')).toEqual({
      ...whiteboardInstructionFeatures('math-board-40'),
      lessonClarity: true,
      boardRevision: 2,
    });
    expect(admissionWhiteboardProfile(env('math-board-40'))).toBe('math-board-40');
    expect(whiteboardInstructionFeatures('math-board-40')).toEqual({
      ...whiteboardInstructionFeatures('math-board-39'),
      guidedMathClarity: true,
    });
    expect(admissionWhiteboardProfile(env('math-board-39'))).toBe('math-board-39');
    expect(whiteboardInstructionFeatures('math-board-39')).toEqual({
      ...whiteboardInstructionFeatures('math-board-38'),
      plannedMathTeaching: true,
    });
    expect(admissionWhiteboardProfile(env('math-board-38'))).toBe('math-board-38');
    expect(whiteboardInstructionFeatures('math-board-38')).toEqual({
      ...whiteboardInstructionFeatures('math-board-37'),
      explainEveryCalculation: true,
    });
    expect(admissionWhiteboardProfile(env('math-board-37'))).toBe('math-board-37');
    expect(whiteboardInstructionFeatures('math-board-37')).toEqual({
      ...whiteboardInstructionFeatures('math-board-36'),
      pacedMathExamples: true,
    });
    expect(admissionWhiteboardProfile(env('math-board-36'))).toBe('math-board-36');
    expect(whiteboardInstructionFeatures('math-board-36')).toEqual({
      ...whiteboardInstructionFeatures('math-board-35'),
      scopedMathTeaching: true,
    });
    expect(admissionWhiteboardProfile(env('math-board-35'))).toBe('math-board-35');
    expect(whiteboardInstructionFeatures('math-board-35')).toEqual({
      ...whiteboardInstructionFeatures('math-board-34'),
      mandatoryThinkingTurns: true,
    });
    expect(admissionWhiteboardProfile(env('math-board-34'))).toBe('math-board-34');
    expect(whiteboardInstructionFeatures('math-board-34')).toEqual({
      ...whiteboardInstructionFeatures('math-board-33'),
      conversationalTeaching: true,
    });
    expect(admissionWhiteboardProfile(env('math-board-33'))).toBe('math-board-33');
    expect(whiteboardInstructionFeatures('math-board-33')).toEqual({
      ...whiteboardInstructionFeatures('math-board-32'),
      arabicProofreading: true,
    });
    expect(whiteboardInstructionFeatures('math-board-32')).toEqual({
      ...whiteboardInstructionFeatures('math-board-31'),
      workedExampleTurns: true,
    });
    expect(whiteboardInstructionFeatures('math-board-31')).toEqual({
      ...whiteboardInstructionFeatures('math-board-30'),
      compactRemainingSections: true,
    });
    expect(whiteboardInstructionFeatures('math-board-30')).toEqual({
      ...whiteboardInstructionFeatures('math-board-29'),
      compactEpisodeContract: true,
    });
    expect(whiteboardInstructionFeatures('math-board-29')).toEqual({
      ...whiteboardInstructionFeatures('math-board-28'),
      compactSceneMathFlow: true,
    });
    expect(whiteboardInstructionFeatures('math-board-28')).toEqual({
      ...whiteboardInstructionFeatures('math-board-27'),
      compactNativeContract: true,
    });
    expect(whiteboardInstructionFeatures('math-board-27')).toEqual({
      ...whiteboardInstructionFeatures('math-board-26'),
      compactOperationNotes: true,
    });
    expect(whiteboardInstructionFeatures('math-board-26')).toEqual({
      ...whiteboardInstructionFeatures('math-board-25'),
      compactFigureLabelSpacing: true,
    });
    expect(whiteboardInstructionFeatures('math-board-25')).toEqual({
      ...whiteboardInstructionFeatures('math-board-24'),
      preferFigureLabelSizes: true,
    });
    expect(whiteboardInstructionFeatures('math-board-24')).toEqual({
      ...whiteboardInstructionFeatures('math-board-23'),
      clarifyPointLabelAnchor: true,
    });
    expect(whiteboardInstructionFeatures('math-board-23')).toEqual({
      ...whiteboardInstructionFeatures('math-board-22'),
      shapeBeforeCoordinateLabels: true,
    });
    expect(whiteboardInstructionFeatures('math-board-22')).toEqual({
      ...whiteboardInstructionFeatures('math-board-21'),
      compactSubstitutionExample: true,
    });
    expect(whiteboardInstructionFeatures('math-board-21')).toEqual({
      ...whiteboardInstructionFeatures('math-board-20'),
      compactRoleRule: true,
    });
    expect(whiteboardInstructionFeatures('math-board-20')).toEqual({
      ...whiteboardInstructionFeatures('math-board-19'),
      compactTargetRule: true,
    });
    expect(whiteboardInstructionFeatures('math-board-19')).toEqual({
      ...whiteboardInstructionFeatures('math-board-18'),
      compactInsideRule: true,
    });
    expect(whiteboardInstructionFeatures('math-board-18')).toEqual({
      ...whiteboardInstructionFeatures('math-board-17'),
      compactBelowRule: true,
    });
    expect(whiteboardInstructionFeatures('math-board-17')).toEqual({
      ...whiteboardInstructionFeatures('math-board-16'),
      compactCaptionRule: true,
    });
    expect(whiteboardInstructionFeatures('math-board-16')).toEqual({
      ...whiteboardInstructionFeatures('math-board-15'),
      compactPlacementRules: true,
    });
    expect(whiteboardInstructionFeatures('math-board-15')).toEqual({
      ...whiteboardInstructionFeatures('math-board-14'),
      compactTeachingNarration: true,
    });
    expect(whiteboardInstructionFeatures('math-board-14')).toEqual({
      ...whiteboardInstructionFeatures('math-board-13'),
      omitTopicSignposting: true,
    });
    expect(whiteboardInstructionFeatures('math-board-13')).toEqual({
      ...whiteboardInstructionFeatures('math-board-12'),
      omitSpokenSections: true,
    });
    expect(whiteboardInstructionFeatures('math-board-12')).toEqual({
      ...whiteboardInstructionFeatures('math-board-11'),
      guidedBoard: true,
    });
    expect(whiteboardInstructionFeatures('math-board-11')).toEqual({
      ...whiteboardInstructionFeatures('math-board-10'),
      semanticMarks: true,
    });
    expect(whiteboardInstructionFeatures('math-board-10')).toEqual({
      ...whiteboardInstructionFeatures('math-board-9'),
      semanticFigures: true,
    });
    expect(whiteboardInstructionFeatures('math-board-9')).toEqual({
      ...whiteboardInstructionFeatures('math-board-8'),
      blockLayout: true,
    });
    // math-board-8 is math-board-7-persona with the relational board added, nothing else.
    const persona = whiteboardInstructionFeatures('math-board-7-persona');
    expect(persona).toMatchObject({
      minimalPersona: true,
      teaching: true,
      drawing: true,
      thinkingStops: true,
      timedThinkingStops: true,
      stepContext: true,
      unifiedBoardRules: true,
      boardMethod: null,
    });
    expect(persona).not.toHaveProperty('relationalLayout');
    expect(whiteboardInstructionFeatures('math-board-8')).toEqual({
      ...persona,
      relationalLayout: true,
    });
    for (const earlier of [
      'math-board-11',
      'math-board-10',
      'math-board-9',
      'math-board-8',
      'math-board-7-persona',
      'math-board-7',
      'math-board-6',
      'math-board-5',
      'math-board-4',
      'math-board-3',
      'math-board-2',
      'math-board-1',
    ])
      expect(admissionWhiteboardProfile(env(earlier))).toBe(earlier);
    expect(admissionWhiteboardProfile(env('math-board-0'))).toBe('math-board-0');
    expect(admissionWhiteboardProfile(env(' math-board-0 '))).toBe('math-board-0');
    expect(admissionWhiteboardProfile(env('baseline'))).toBeNull();
    expect(admissionWhiteboardProfile(env('math-board-999'))).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Fourth review F4-09. The hand-off of the retained label to the planner and the writer
// at the real boundaries, and the saved reply a labelled run finds again.
//
// Nothing here calls a model: the model SDK boundary (`callLLM`) is a stub. The canonical
// Skill registry is a private copy holding the pinned mathematics Skill v6 only; the REAL
// registry code reads it, and a "transient failure" is that code refusing because the
// snapshot is really absent for exactly one read. The database is PGlite, in memory.
// ---------------------------------------------------------------------------

const MATH_SKILL = { skillId: 'mathematics-academic-teaching', version: 'v6' } as const;
const MATH_SKILL_DIR = `skills/agent-runtime/${MATH_SKILL.skillId}`;
const CURRENT_BOARD = 'math-board-32';
const sha = (value: string) => createHash('sha256').update(value).digest('hex');

/** A private canonical registry: the approved v6 body and the real manifest. */
function registryCopy() {
  const dir = mkdtempSync(join(tmpdir(), 'wb-handoff-registry-'));
  const approved = readFileSync(`${MATH_SKILL_DIR}/versions/v6/SKILL.md`, 'utf8');
  const declared = readFileSync(`${MATH_SKILL_DIR}/skill-versions.json`, 'utf8');
  const file = join(dir, MATH_SKILL.skillId, 'versions', 'v6', 'SKILL.md');
  const manifest = join(dir, MATH_SKILL.skillId, 'skill-versions.json');
  mkdirSync(join(dir, MATH_SKILL.skillId, 'versions', 'v6'), { recursive: true });
  const intact = () => {
    writeFileSync(file, approved);
    writeFileSync(manifest, declared);
    rmSync(join(dir, MATH_SKILL.skillId, 'versions', 'v7'), { recursive: true, force: true });
  };
  intact();
  return {
    dir,
    approved,
    intact,
    /** v6 is absent: the registry refuses it (`snapshot_missing`). */
    remove: () => rmSync(file, { force: true }),
    /** Other bytes under v6. Declared: the registry resolves them. Undeclared: it refuses. */
    async change(declare: boolean) {
      const text = approved + '\nA rule added after admission.\n';
      writeFileSync(file, text);
      if (!declare) return;
      const { skillSourceHash } = await import('@/lib/server/agent-runtime/skills');
      const record = JSON.parse(declared);
      record.versions.v6.digest = skillSourceHash(text);
      writeFileSync(manifest, JSON.stringify(record));
    },
    /** A newer version beside the intact v6, declared current. */
    async addV7() {
      const { skillSourceHash } = await import('@/lib/server/agent-runtime/skills');
      const next = approved + '\nVersion seven.\n';
      mkdirSync(join(dir, MATH_SKILL.skillId, 'versions', 'v7'), { recursive: true });
      writeFileSync(join(dir, MATH_SKILL.skillId, 'versions', 'v7', 'SKILL.md'), next);
      const record = JSON.parse(declared);
      record.versions.v7 = { digest: skillSourceHash(next) };
      record.currentVersion = 'v7';
      writeFileSync(manifest, JSON.stringify(record));
    },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}
type Registry = ReturnType<typeof registryCopy>;

/**
 * Counts every read of the canonical registry made by the module graph loaded now, and
 * can make chosen reads fail for real: the snapshot is taken away just before that one
 * read and put back right after it, so the registry's own code produces the refusal.
 * Install it once per module graph.
 */
async function watchRegistry(registry: Registry) {
  const canonical = await import('@/lib/server/agent-runtime/canonical-skills');
  const real = canonical.resolveCanonicalSkillVersion;
  const reads: ('resolved' | 'refused')[] = [];
  const failing = new Set<number>();
  vi.spyOn(canonical, 'resolveCanonicalSkillVersion').mockImplementation((...args) => {
    const transient = failing.has(reads.length + 1);
    if (transient) registry.remove();
    try {
      const definition = real(...args);
      reads.push('resolved');
      return definition;
    } catch (error) {
      reads.push('refused');
      throw error;
    } finally {
      if (transient) registry.intact();
    }
  });
  return {
    reads,
    /** Fail the n-th read from now (1 is the next one). */
    failNext: (...next: number[]) => next.forEach((n) => failing.add(reads.length + n)),
  };
}

/** The lesson's Flow: every position pins the mathematics Skill v6 as its required primary. */
const mathPolicy = {
  required: [{ role: 'primary', scope: 'every_instructional_scene', skill: MATH_SKILL }],
  preferred: [],
  allowed: [MATH_SKILL],
  combinationRestrictions: [],
};
const handoffFlow = [
  {
    stage: 'lesson_opener',
    instructions: 'Introduce the coordinate axis.',
    scenePolicy: {
      sceneTypes: ['slide'],
      contentRoles: ['orientation'],
      cardinality: 'exactly_one',
    },
    skillPolicy: mathPolicy,
  },
  {
    stage: 'outcome_visual_explanations',
    instructions: 'Explain the positive side of the same coordinate axis.',
    scenePolicy: {
      sceneTypes: ['slide'],
      contentRoles: ['explanation'],
      cardinality: 'one_or_more',
    },
    skillPolicy: mathPolicy,
  },
] as never as NonNullable<GenerateClassroomInput['teachingFlow']>;

/** A structural opener with no Skill of its own, then an instructional explanation. */
function handoffPlan(): SceneOutline[] {
  return [
    {
      id: 'axis',
      type: 'whiteboard-episode',
      order: 1,
      title: 'Coordinate axis',
      description: 'Draw a number line.',
      keyPoints: ['origin'],
      teachingRole: 'orientation',
      teachingStage: { key: 'lesson_opener', flowIndex: 0 },
      teachingSkills: { classification: 'non-instructional' },
      narrationBeats: ['Introduce the origin.'],
      boardNeeds: ['Draw the axis.'],
      cameraNeeds: [],
      predecessorEpisodeIds: [],
    },
    {
      id: 'positive-side',
      type: 'whiteboard-episode',
      order: 2,
      title: 'Positive side',
      description: 'Explain positive coordinates.',
      keyPoints: ['positive side'],
      teachingRole: 'explanation',
      teachingStage: { key: 'outcome_visual_explanations', flowIndex: 1 },
      teachingSkills: { classification: 'instructional', primary: MATH_SKILL },
      narrationBeats: ['Show the positive side.'],
      boardNeeds: ['Use the existing axis.'],
      cameraNeeds: [],
      predecessorEpisodeIds: ['axis'],
    },
  ] as SceneOutline[];
}

function handoffEpisode(id: string) {
  const text =
    id === 'axis' ? 'Find the origin on this line.' : 'Positive numbers sit to the right.';
  return {
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: {
      episodeId: id,
      title: id === 'axis' ? 'Coordinate axis' : 'Positive side',
      lang: 'en',
      steps: [
        {
          title: 'Observe',
          say: text,
          sentences: [{ id: id + '-sentence', text }],
          ops:
            id === 'axis'
              ? [{ op: 'line', id: 'axis-line', x1: 0, y1: 30, x2: 150, y2: 30 }]
              : [{ op: 'refer', ids: ['axis-line'] }],
        },
      ],
    },
  };
}

type Lookup = [system: string, user: string];

/** A sentence only a teaching profile's board rules carry, and the one it replaces. */
const PROFILE_RULE = 'Prepare a new idea briefly from the source';
const BASELINE_RULE = 'Introduce an idea with at most two short, source-grounded sentences';

/** The model SDK boundary, and what lets a routed call reach it without a key. */
const MODEL_BOUNDARY = [
  '@/lib/ai/llm',
  '@/lib/ai/providers',
  '@/lib/server/resolve-model',
  '@/lib/server/usage-storage',
];
type ModelCall = (
  params: { messages: { content: string }[] },
  stage: string,
  ...rest: unknown[]
) => Promise<{ text: string; finishReason: string; totalUsage?: unknown }>;
type ModelBoundary = ReturnType<typeof vi.fn<ModelCall>>;
function stubModelBoundary(llm: ModelBoundary) {
  vi.doMock('@/lib/ai/llm', async (original) => ({
    ...(await original<typeof import('@/lib/ai/llm')>()),
    callLLM: llm,
    streamLLM: vi.fn((params, stage, thinking) =>
      streamReply(llm(params, stage, undefined, thinking)),
    ),
  }));
  vi.doMock('@/lib/ai/providers', async (original) => ({
    ...(await original<typeof import('@/lib/ai/providers')>()),
    isProviderKeyRequired: () => false,
  }));
  vi.doMock('@/lib/server/resolve-model', async () => {
    const { getModelInfo, parseModelString } = await import('@/lib/ai/providers');
    return {
      resolveModel: async ({ modelString = 'openai:gpt-5.6-terra' }: { modelString?: string }) => {
        const { providerId, modelId } = parseModelString(modelString);
        return {
          model: { provider: providerId, modelId, modelString },
          modelInfo: getModelInfo(providerId, modelId) ?? {},
          modelString,
          providerId,
          modelId,
          apiKey: 'fixture-only',
        };
      },
    };
  });
  vi.doMock('@/lib/server/usage-storage', () => ({ recordGenerationUsage: vi.fn() }));
}
/** One provider call per entry: its stage and the two strings sent. */
const providerCallsOf = (llm: ModelBoundary) =>
  llm.mock.calls.map(([params, stage]) => ({
    stage,
    system: params.messages[0]!.content,
    user: params.messages[1]!.content,
  }));

describe('the profile hand-off of a generation run (fourth review F4-09)', () => {
  let db: PGlite;
  let pool: PGlitePool;
  let registry: Registry;
  let storage: string;
  /** The model SDK boundary. Every entry is one provider call. */
  const llm = vi.fn<ModelCall>();
  const providerCalls = () => providerCallsOf(llm);
  const writerCalls = () => providerCalls().filter(({ stage }) => stage === 'scene-actions');
  const plannerCalls = () =>
    providerCalls().filter(({ stage }) => stage === 'scene-outlines-stream');

  /** One process: a fresh module graph on the same database, registry and saved replies. */
  async function boot() {
    vi.resetModules();
    const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
    await getServerPersistenceProvider(process.env.DATABASE_URL!, () => pool as never);
    const watch = await watchRegistry(registry);
    const recoveryModule =
      await import('@/lib/server/teaching-package/whiteboard-episode/recovery');
    const realScene = recoveryModule.sceneRecovery;
    /** Every saved-reply lookup, per scene index, in the order the writer made them. */
    const lookups = new Map<number, Lookup[]>();
    const hits = new Map<number, number>();
    vi.spyOn(recoveryModule, 'sceneRecovery').mockImplementation((store, index, stageId) => {
      const scene = realScene(store, index, stageId);
      const reuse = scene.reuse.bind(scene);
      scene.reuse = async (input, onTimingReview) => {
        lookups.set(index, [...(lookups.get(index) ?? []), input as Lookup]);
        const reply = await reuse(input, onTimingReview);
        if (reply !== null) hits.set(index, (hits.get(index) ?? 0) + 1);
        return reply;
      };
      return scene;
    });
    const { generateClassroom } = await import('@/lib/server/classroom-generation');
    const { resolveSubjectModelPolicy } =
      await import('@/lib/server/teaching-model/resolve-policy');
    const { LESSON_BUDGET_V16_TEACHING_MODEL } =
      await import('@/lib/server/teaching-package/book-coverage');
    let generationRun = 0;
    async function run(
      saved: Map<string, string>,
      input: Partial<GenerateClassroomInput> = {},
      options: Partial<Parameters<typeof generateClassroom>[1]> = {},
    ) {
      lookups.clear();
      hits.clear();
      llm.mockClear();
      const persistence: ClassroomPersistenceSink = {
        reserve: async (makeStage) => ({ id: 'handoff-stage', stage: makeStage('handoff-stage') }),
        persist: async ({ id, stage, scenes }) => ({
          id,
          stage,
          scenes,
          url: '/classroom/' + id,
          createdAt: '2026-12-20T00:00:00.000Z',
        }),
        release: async () => {},
      };
      return generateClassroom(
        {
          requirement: 'Teach the origin and positive side of an axis.',
          language: 'en',
          subjectCode: 'MATH',
          teachingMode: 'whiteboard',
          enableTTS: false,
          teachingFlow: handoffFlow,
          governed: {
            contract: 'kafuo.teaching-skills.v1',
            teachingModel: LESSON_BUDGET_V16_TEACHING_MODEL,
            flow: handoffFlow,
          },
          modelPolicy: await resolveSubjectModelPolicy('MATH'),
          attribution: {
            tenantId: 'tenant-handoff',
            generationAttemptId: 'attempt-handoff',
            generationRun: ++generationRun,
            learningItemType: 'lesson',
            learningItemId: 'lesson-handoff',
          },
          whiteboardInstructionProfile: CURRENT_BOARD,
          ...input,
        },
        {
          baseUrl: '',
          persistence,
          recovery: {
            read: async (part) => saved.get(part) ?? null,
            save: async (part, payload) => void saved.set(part, payload),
            discard: async (part) => void saved.delete(part),
          },
          ...options,
        },
      );
    }
    /** A resume: the saved plan, so the planner is skipped. */
    const resume = (saved: Map<string, string>, input: Partial<GenerateClassroomInput> = {}) =>
      run(saved, input, { correction: { resumeOutlines: JSON.parse(saved.get('plan')!) } });
    return { watch, run, resume, lookups, hits };
  }

  beforeEach(async () => {
    registry = registryCopy();
    storage = mkdtempSync(join(tmpdir(), 'wb-handoff-media-'));
    vi.stubEnv('DATABASE_URL', `postgres://tp-handoff-${randomUUID()}`);
    vi.stubEnv('ASSET_S3_BUCKET', '');
    vi.stubEnv('OPENMAIC_CLASSROOMS_DIR', storage);
    vi.stubEnv('OPENMAIC_AGENT_SKILLS_DIR', registry.dir);
    llm.mockReset();
    llm.mockImplementation(async (params: { messages: { content: string }[] }, stage: string) => {
      const user = params.messages[1]!.content;
      const usage = { inputTokens: 10, outputTokens: 10 };
      const text =
        stage === 'scene-outlines-stream'
          ? JSON.stringify({ courseTitle: 'Coordinate axes', outlines: handoffPlan() })
          : stage === 'scene-actions' && user.includes('Episode ID: axis')
            ? JSON.stringify(handoffEpisode('axis'))
            : stage === 'scene-actions' && user.includes('Episode ID: positive-side')
              ? JSON.stringify(handoffEpisode('positive-side'))
              : null;
      if (text === null) throw new Error('Unexpected model call ' + stage);
      return { text, finishReason: 'stop', usage, totalUsage: usage };
    });
    stubModelBoundary(llm);
    db = new PGlite();
    await db.waitReady;
    pool = new PGlitePool(db);
  });

  afterEach(async () => {
    await db.close();
    registry.cleanup();
    rmSync(storage, { recursive: true, force: true });
    for (const mocked of MODEL_BOUNDARY) vi.doUnmock(mocked);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  /** The two scenes of the plan: index 0 is the structural opener. */
  const SCENES = [0, 1] as const;
  const snapshot = (saved: Map<string, string>) =>
    Object.fromEntries([...saved].map(([part, payload]) => [part, sha(payload)]));
  const pairs = (calls: { system: string; user: string }[]) =>
    calls.map(({ system, user }) => [system, user]);
  const same = (a: readonly string[], b: readonly string[]) => a[0] === b[0] && a[1] === b[1];

  /** A first healthy run on an empty store: what a labelled attempt pays for and saves. */
  async function firstRun(host: Awaited<ReturnType<typeof boot>>) {
    const saved = new Map<string, string>();
    const result = await host.run(saved);
    expect(result.scenes.map((scene) => scene.outlineId)).toEqual(['axis', 'positive-side']);
    const planner = plannerCalls();
    const writer = writerCalls();
    expect(planner).toHaveLength(1);
    expect(writer).toHaveLength(2);
    const candidates = SCENES.map((index) => host.lookups.get(index)!);
    for (const index of SCENES) {
      // The live pair is looked up first, and it is the pair that was sent.
      expect(candidates[index]![0]).toEqual(pairs(writer)[index]);
      expect(writer[index]!.system).toContain(PROFILE_RULE);
      expect(writer[index]!.system).not.toContain(BASELINE_RULE);
      expect(JSON.parse(saved.get('scene:' + index)!)).toHaveLength(1);
    }
    expect([...saved.keys()].sort()).toEqual(['plan', 'scene:0', 'scene:1']);
    return { saved, result, planner: planner[0]!.system, candidates, stored: snapshot(saved) };
  }

  /** Every scene was served from its saved reply, by its exact first pair, and nothing changed. */
  function expectReused(
    host: Awaited<ReturnType<typeof boot>>,
    first: Awaited<ReturnType<typeof firstRun>>,
  ) {
    expect(writerCalls()).toEqual([]);
    for (const index of SCENES) {
      expect(host.lookups.get(index)).toEqual([first.candidates[index]![0]]);
      expect(host.hits.get(index)).toBe(1);
    }
    expect(snapshot(first.saved)).toEqual(first.stored);
  }

  // Classroom-runner level: the real `generateClassroom`, planner seam, writer, recovery
  // transcript and registry code. Fails if `generateClassroom` drops or pre-filters the
  // retained label before the writer (classroom-generation.ts, `retainedProfile` and the
  // writer option `whiteboardInstructionProfile: retainedProfile`).
  it('full generation: a failed planner read then the healthy v6 in one request still finds every saved board-3 reply', async () => {
    const host = await boot();
    const first = await firstRun(host);
    expect(host.watch.reads).toEqual(['resolved', 'resolved']);

    // The same request again: the planner's own registry read fails once, the writer's
    // read right after it is healthy.
    host.watch.failNext(1);
    const again = await host.run(first.saved);
    expect(host.watch.reads).toEqual(['resolved', 'resolved', 'refused', 'resolved']);
    expect(again.scenes.map((scene) => scene.outlineId)).toEqual(['axis', 'positive-side']);
    // A full generation plans once, exactly as before: no retry, no second planner call.
    const degraded = plannerCalls();
    expect(degraded).toHaveLength(1);
    expectReused(host, first);
    expect(providerCalls()).toHaveLength(1);

    // What the label changes, measured against an unlabelled attempt in the same states.
    const plainSaved = new Map<string, string>();
    host.watch.failNext(1);
    await host.run(plainSaved, { whiteboardInstructionProfile: undefined });
    // With its read failed the planner reads the baseline, with or without a label.
    expect(degraded[0]!.system).toBe(plannerCalls()[0]!.system);
    expect(degraded[0]!.system).not.toBe(first.planner);
    const plain = SCENES.map((index) => host.lookups.get(index)!);
    const plainWriter = writerCalls();
    for (const index of SCENES) {
      expect(plainWriter[index]!.system).toContain(BASELINE_RULE);
      expect(plainWriter[index]!.system).not.toContain(PROFILE_RULE);
      // The whole ordered list behind the live pair is the unlabelled attempt's: same
      // inputs, same order, same number (the comparison is positional, so a pair the
      // history held twice would have to be there twice).
      expect(first.candidates[index]).toHaveLength(plain[index]!.length);
      expect(first.candidates[index]!.slice(1)).toEqual(plain[index]!.slice(1));
      expect(plain[index]![0]).toEqual(pairs(plainWriter)[index]);
      // Neither side's live pair is among the other's candidates.
      expect(plain[index]!.some((key) => same(key, first.candidates[index]![0]!))).toBe(false);
      expect(first.candidates[index]!.some((key) => same(key, plain[index]![0]!))).toBe(false);
    }
    // And the transcript key a labelled reply is saved under is not the baseline's.
    expect(JSON.parse(first.saved.get('scene:1')!)[0].key).not.toBe(
      JSON.parse(plainSaved.get('scene:1')!)[0].key,
    );
  });

  // Fails if a failed governed read is answered by anything but the governed refusal (a
  // silent baseline writer, a retry, a fallback call), or if it costs the saved replies.
  it('full generation: the reverse transition is the governed refusal, with no writer call and every saved reply kept', async () => {
    const host = await boot();
    const first = await firstRun(host);
    // The planner's read resolves; the writer's read right after it fails.
    host.watch.failNext(2);
    await expect(host.run(first.saved)).rejects.toMatchObject({
      code: 'SKILL_VERSION_UNRESOLVED',
    });
    expect(host.watch.reads.slice(2)).toEqual(['resolved', 'refused']);
    // The planner ran once, as in any full generation. Nothing else was sent or looked up.
    expect(providerCalls().map(({ stage }) => stage)).toEqual(['scene-outlines-stream']);
    expect(host.lookups.size).toBe(0);
    expect(snapshot(first.saved)).toEqual(first.stored);

    // The next request in the same process finds every reply again.
    await host.run(first.saved);
    expect(providerCalls().map(({ stage }) => stage)).toEqual(['scene-outlines-stream']);
    expectReused(host, first);
  });

  // Fails if the writer's label depends on the planner having run (a resume skips it), or
  // if anything remembers a registry answer between requests.
  it('resume: saved board-3 replies are found with zero provider calls, warm and cold, after a failed request too', async () => {
    const warm = await boot();
    const first = await firstRun(warm);
    const reads = () => warm.watch.reads.slice(2);

    await warm.resume(first.saved);
    // One registry read for the whole resume: the writer's governed definitions.
    expect(reads()).toEqual(['resolved']);
    expect(providerCalls()).toEqual([]);
    expectReused(warm, first);

    // The reverse transition: healthy, then the one read fails. The governed resolver
    // refuses the request; nothing is sent, nothing is looked up, nothing is lost.
    warm.watch.failNext(1);
    await expect(warm.resume(first.saved)).rejects.toMatchObject({
      code: 'SKILL_VERSION_UNRESOLVED',
    });
    expect(reads()).toEqual(['resolved', 'refused']);
    expect(providerCalls()).toEqual([]);
    expect(warm.lookups.size).toBe(0);
    expect(snapshot(first.saved)).toEqual(first.stored);

    // The next request in the same warm process: the refusal was not remembered.
    await warm.resume(first.saved);
    expect(reads()).toEqual(['resolved', 'refused', 'resolved']);
    expect(providerCalls()).toEqual([]);
    expectReused(warm, first);

    // A cold process whose very first read fails, then succeeds.
    const cold = await boot();
    cold.watch.failNext(1);
    await expect(cold.resume(first.saved)).rejects.toMatchObject({
      code: 'SKILL_VERSION_UNRESOLVED',
    });
    expect(providerCalls()).toEqual([]);
    await cold.resume(first.saved);
    expect(cold.watch.reads).toEqual(['refused', 'resolved']);
    expect(providerCalls()).toEqual([]);
    expectReused(cold, first);
  });

  // The correction path inside `generateClassroom`: a package paused with boards pending is
  // resumed on its retained Stage (`resumeScenes`). Fails if that path writes under another
  // label than the run that saved the replies.
  it('correction: a paused package resumed for its pending boards finds their saved board-3 replies with zero provider calls', async () => {
    const host = await boot();
    const first = await firstRun(host);
    const pending = () =>
      host.run(
        first.saved,
        {},
        {
          retainPartialWhiteboard: true,
          correction: {
            resumeOutlines: JSON.parse(first.saved.get('plan')!),
            resumeScenes: {
              stageId: first.result.id,
              stage: first.result.stage,
              scenes: [],
              regenerateOutlineIds: ['axis', 'positive-side'],
              sourceServingMapping: {},
              sourceManifest: [],
            },
          },
        },
      );
    const resumed = await pending();
    expect(resumed.pendingWhiteboard).toBeUndefined();
    expect(resumed.scenes.map((scene) => scene.outlineId)).toEqual(['axis', 'positive-side']);
    expect(host.watch.reads.slice(2)).toEqual(['resolved']);
    expect(providerCalls()).toEqual([]);
    expectReused(host, first);

    // The one read fails: the governed refusal, nothing sent, nothing lost.
    host.watch.failNext(1);
    await expect(pending()).rejects.toMatchObject({ code: 'SKILL_VERSION_UNRESOLVED' });
    expect(providerCalls()).toEqual([]);
    expect(snapshot(first.saved)).toEqual(first.stored);
  });

  // Fails if a changed or missing Skill body is trusted, if a saved reply is served under
  // other instructions, or if a refusal is turned into a retry or a fallback call.
  it('resume against a registry that changed: v7 beside v6 reuses, a missing or undeclared v6 refuses, a redeclared v6 never replays the board-3 reply', async () => {
    const host = await boot();
    const first = await firstRun(host);

    await registry.addV7();
    await host.resume(first.saved);
    expect(providerCalls()).toEqual([]);
    expectReused(host, first);

    for (const broken of [() => registry.remove(), () => registry.change(false)]) {
      registry.intact();
      await broken();
      await expect(host.resume(first.saved)).rejects.toMatchObject({
        code: 'SKILL_VERSION_UNRESOLVED',
      });
      expect(providerCalls()).toEqual([]);
      expect(host.lookups.size).toBe(0);
      expect(snapshot(first.saved)).toEqual(first.stored);
    }

    // Other bytes declared as v6: the registry resolves them, and they are not the
    // approved Skill. The warm process sees it at once and writes the baseline.
    registry.intact();
    await registry.change(true);
    const underOtherBytes = new Map(first.saved);
    await host.resume(underOtherBytes);
    const writer = writerCalls();
    // One ordinary request per scene, as for any reply that is not saved. Never two.
    expect(providerCalls().map(({ stage }) => stage)).toEqual(['scene-actions', 'scene-actions']);
    for (const index of SCENES) {
      expect(writer[index]!.system).toContain(BASELINE_RULE);
      expect(writer[index]!.system).not.toContain(PROFILE_RULE);
      const candidates = host.lookups.get(index)!;
      expect(candidates).toHaveLength(first.candidates[index]!.length);
      expect(candidates.some((key) => same(key, first.candidates[index]![0]!))).toBe(false);
      expect(host.hits.get(index)).toBeUndefined();
    }

    // The approved body is back: the untouched store is found again, exactly.
    registry.intact();
    await host.resume(first.saved);
    expect(providerCalls()).toEqual([]);
    expectReused(host, first);
  });

  // Fails if an unknown or absent label selects profile text, or if a baseline reply and a
  // board-3 reply become interchangeable.
  it('resume without a known label reads the baseline: it finds a baseline reply and never a board-3 one', async () => {
    const host = await boot();
    const first = await firstRun(host);
    const plainSaved = new Map<string, string>();
    await host.run(plainSaved, { whiteboardInstructionProfile: undefined });
    const plain = SCENES.map((index) => host.lookups.get(index)![0]!);
    const plainStored = snapshot(plainSaved);

    for (const label of [undefined, 'math-board-999', 'baseline', '']) {
      await host.resume(plainSaved, { whiteboardInstructionProfile: label });
      expect(providerCalls(), String(label)).toEqual([]);
      for (const index of SCENES) {
        expect(host.lookups.get(index), String(label)).toEqual([plain[index]]);
        expect(host.hits.get(index), String(label)).toBe(1);
      }
      expect(snapshot(plainSaved)).toEqual(plainStored);

      await host.resume(new Map(first.saved), { whiteboardInstructionProfile: label });
      expect(writerCalls(), String(label)).toHaveLength(2);
      for (const index of SCENES) {
        expect(host.hits.get(index), String(label)).toBeUndefined();
        expect(writerCalls()[index]!.system, String(label)).toContain(BASELINE_RULE);
      }
    }
    // And the labelled attempt never takes the baseline reply.
    await host.resume(new Map(plainSaved));
    expect(writerCalls()).toHaveLength(2);
    for (const index of SCENES) expect(host.hits.get(index)).toBeUndefined();
  });
});

// Runner level: the real `runGenerationAttempt` on real attempt rows, the real recovery
// store and the real registry code. `generateClassroom` is the boundary: what the runner
// hands it is captured and the run is stopped there, so no planner or writer runs. The
// tests above take over from exactly that input.
describe('the profile hand-off of the generation runner (fourth review F4-09)', () => {
  let db: PGlite;
  let pool: PGlitePool;
  let registry: Registry;
  let storage: string;
  let watch: Awaited<ReturnType<typeof watchRegistry>>;
  const tx = () => pool as unknown as ConnectableQueryable;
  /** Stands where `generateClassroom` is. */
  const handoff = vi.fn();
  type Handed = {
    execution: GenerateClassroomInput;
    options: {
      recovery: {
        read(part: string): Promise<string | null>;
        save(part: string, payload: string): Promise<void>;
      };
      validateOutlines?: (outlines: SceneOutline[]) => void | Promise<void>;
      correction: { resumeOutlines?: { outlines: SceneOutline[] }; resumeScenes?: unknown };
      persistence: ClassroomPersistenceSink;
    };
  };
  const TRANSCRIPT = JSON.stringify([{ key: 'a'.repeat(64), text: '{"saved":"board-3 reply"}' }]);

  beforeEach(async () => {
    vi.resetModules();
    registry = registryCopy();
    storage = mkdtempSync(join(tmpdir(), 'wb-handoff-runner-'));
    vi.stubEnv('DATABASE_URL', `postgres://tp-runner-handoff-${randomUUID()}`);
    vi.stubEnv('ASSET_S3_BUCKET', '');
    vi.stubEnv('OPENMAIC_AGENT_RUNTIME_ENABLED', 'true');
    vi.stubEnv('OPENMAIC_CLASSROOMS_DIR', storage);
    vi.stubEnv('OPENMAIC_AGENT_SKILLS_DIR', registry.dir);
    vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', '');
    handoff.mockReset();
    vi.doMock('@/lib/server/classroom-generation', () => ({ generateClassroom: handoff }));
    vi.doMock('@/lib/server/resolve-model', () => ({
      resolveModel: async () => ({
        model: { id: 'm' },
        modelInfo: { capabilities: { vision: true } },
        modelString: 'test:model',
        providerId: 'test',
        apiKey: '',
      }),
    }));
    vi.doMock('@/lib/server/teaching-package/content-resource', () => ({
      acquireContentResource: async () => ({
        text: 'pdf text',
        images: [],
        normalizedImages: [],
        visionImages: [],
        visionMapping: {},
        measuredBytes: 128,
        measuredSha256: 'b'.repeat(64),
      }),
      ContentResourceAcquisitionError: class extends Error {},
      recordPdfContentSummary: (snapshot: unknown) => snapshot,
    }));
    db = new PGlite();
    await db.waitReady;
    pool = new PGlitePool(db);
    const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
    await getServerPersistenceProvider(process.env.DATABASE_URL!, () => pool as never);
    const layout = await import('@/lib/server/teaching-package/whiteboard-episode/measured-layout');
    vi.spyOn(layout, 'requireBoardRenderer').mockResolvedValue(undefined);
    watch = await watchRegistry(registry);
  });

  afterEach(async () => {
    await db.close();
    registry.cleanup();
    rmSync(storage, { recursive: true, force: true });
    for (const mocked of [
      '@/lib/server/classroom-generation',
      '@/lib/server/resolve-model',
      '@/lib/server/teaching-package/content-resource',
    ])
      vi.doUnmock(mocked);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  /** A governed Kafuo wire request, parsed and built exactly as the generate route does. */
  async function wire(itemId: string, flow: unknown = handoffFlow) {
    const { buildKafuoStartRequest, parseKafuoGenerationRequest, TEACHING_SKILLS_CONTRACT_V1 } =
      await import('@/lib/server/teaching-package/kafuo-request');
    const { request, aggregate } = parseKafuoGenerationRequest({
      requestId: `handoff-${randomUUID()}`,
      tenantContext: { tenantId: 'tenant-handoff' },
      actorRef: 'actor-1',
      learningItem: {
        type: 'lesson',
        id: itemId,
        title: 'Lesson',
        unit: { id: 'u-1', title: 'Unit' },
        curriculum: { id: 'c-1', name: 'Curriculum' },
        curriculumVersion: { id: 'cv-1', versionLabel: '2026-A' },
        subjectOffering: {
          id: '10',
          name: 'Math',
          code: 'MATH',
          nameAr: 'الرياضيات',
          nameEn: 'Math',
          academicLanguage: 'ar',
        },
        language: 'ar',
      },
      learningObjectives: [{ objectiveRef: 'o1', snapshot: { statement: 's' } }],
      teachingModel: { key: 'g5', version: 'g5.v16', flow },
      teachingSkills: TEACHING_SKILLS_CONTRACT_V1,
      contentResource: {
        id: 'cs-1',
        url: 'https://r2.example.test/lesson.pdf?sig=abc',
        mimeType: 'application/pdf',
      },
      generation: {},
      teachingMode: 'whiteboard',
    });
    return buildKafuoStartRequest(request, aggregate);
  }

  /** Runs one attempt up to the hand-off. `there` acts as `generateClassroom` would. */
  async function runTo(
    attemptId: string,
    execution: unknown,
    kafuo: unknown,
    there: (handed: Handed) => Promise<unknown>,
    resume?: { resume: true; expectedRevision: number },
  ) {
    const runner = await import('@/lib/server/teaching-package/generation-runner');
    const from = watch.reads.length;
    let handed: Handed | undefined;
    let readsBefore = -1;
    handoff.mockReset();
    handoff.mockImplementationOnce(
      async (given: Handed['execution'], options: Handed['options']) => {
        handed = { execution: given, options };
        readsBefore = watch.reads.length - from;
        return there(handed);
      },
    );
    await runner.runGenerationAttempt(attemptId, execution as never, kafuo as never, resume);
    expect(handoff).toHaveBeenCalledTimes(1);
    return { handed: handed!, readsBefore, reads: watch.reads.slice(from) };
  }

  const stop = async () => {
    const { TeachingPackageError } = await import('@/lib/server/teaching-package/errors');
    throw new TeachingPackageError('INVALID_REQUEST', 'stopped at the hand-off');
  };
  const row = async (id: string) =>
    (
      await db.query<{
        status: string;
        error_code: string | null;
        request_digest: string | null;
        skill_policy_digest: string | null;
        label: string | null;
      }>(
        `SELECT status, error_code, request_digest, skill_policy_digest,
                input_snapshot->>'${KEY}' AS label
           FROM teaching_package_generation_attempts WHERE id = $1`,
        [id],
      )
    ).rows[0]!;
  const scopes = async (id: string) =>
    (
      await db.query<{ part: string; scope_hash: string; payload: string }>(
        'SELECT part, scope_hash, payload FROM teaching_whiteboard_recovery WHERE attempt_id = $1 ORDER BY part',
        [id],
      )
    ).rows;

  /** What every labelled hand-off carries, whatever the registry says at that moment. */
  function expectLabelled(handed: Handed, kafuo: { teachingFlow: unknown }) {
    expect(handed.execution.whiteboardInstructionProfile).toBe(CURRENT_BOARD);
    expect(handed.execution.teachingMode).toBe('whiteboard');
    expect(handed.execution.subjectCode).toBe('MATH');
    // The governed Flow the planner and the writer resolve their Skill bodies from is the
    // attempt's own Flow, the one the retained label was checked against.
    expect(handed.execution.governed).toEqual({
      contract: 'kafuo.teaching-skills.v1',
      teachingModel: { key: 'g5', version: 'g5.v16' },
      flow: kafuo.teachingFlow,
    });
    expect(handed.execution.teachingFlow).toEqual(kafuo.teachingFlow);
  }

  // Fails if the runner filters the stored label through a registry observation of its own
  // (generation-runner.ts, `coverageProfile = retainedWhiteboardProfile(...)` and the
  // `whiteboardInstructionProfile: coverageProfile` execution field), which is what
  // stranded the saved reply in R3-04.
  it('first run and resume hand generation the stored label and the saved reply with the registry down, and the Stage-1 gate still refuses', async () => {
    const generation = await import('@/lib/server/teaching-package/generation');
    const item = `li-handoff-${randomUUID()}`;
    const first = await wire(item);
    const admitted = await generation.startGenerationAttempt(tx(), first.start);
    expect((await row(admitted.attempt.id)).label).toBe(CURRENT_BOARD);

    // First run, healthy registry: generation saves its plan and one paid board reply.
    const ran = await runTo(admitted.attempt.id, admitted.execution, first.kafuo, async (h) => {
      await h.options.recovery.save(
        'plan',
        JSON.stringify({ outlines: handoffPlan(), courseTitle: 'Fixture', languageDirective: '' }),
      );
      await h.options.recovery.save('scene:1', TRANSCRIPT);
      return stop();
    });
    expectLabelled(ran.handed, first.kafuo);
    expect(ran.readsBefore).toBe(0);
    expect(ran.handed.options.correction.resumeOutlines).toBeUndefined();
    expect((await row(admitted.attempt.id)).status).toBe('failed');
    const saved = await scopes(admitted.attempt.id);
    expect(saved.map(({ part }) => part)).toEqual(expect.arrayContaining(['plan', 'scene:1']));

    // Resume. The default moved to the baseline and the registry cannot resolve v6 at all.
    vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', 'baseline');
    registry.remove();
    const next = await generation.startGenerationAttempt(tx(), {
      ...(await wire(item)).start,
      resumeFailedAttemptId: admitted.attempt.id,
    });
    expect((await row(next.attempt.id)).label).toBe(CURRENT_BOARD);
    let found: string | null = null;
    const resumed = await runTo(next.attempt.id, next.execution, first.kafuo, async (h) => {
      found = await h.options.recovery.read('scene:1');
      return stop();
    });
    expectLabelled(resumed.handed, first.kafuo);
    // The runner made no registry observation of its own before generation started.
    expect(resumed.readsBefore).toBe(0);
    expect(resumed.reads).toEqual([]);
    expect(resumed.handed.options.correction.resumeOutlines?.outlines.map(({ id }) => id)).toEqual([
      'axis',
      'positive-side',
    ]);
    // The saved reply is readable under the resumed run's own recovery scope: the scope
    // did not move with the registry, and the bytes are the ones saved.
    expect(found).toBe(TRANSCRIPT);
    const moved = await scopes(next.attempt.id);
    expect(moved.find(({ part }) => part === 'scene:1')).toEqual(
      saved.find(({ part }) => part === 'scene:1'),
    );

    // The digests that identify the request never contained the label or the registry.
    const before = await row(admitted.attempt.id);
    const after = await row(next.attempt.id);
    expect(after.request_digest).toBe(before.request_digest);
    expect(after.skill_policy_digest).toBe(before.skill_policy_digest);
    expect(before.skill_policy_digest).toMatch(/^[0-9a-f]{64}$/);

    // The genuine governance refusal is still there: the runner's own Stage-1 gate
    // refuses the unresolvable Skill, and the attempt fails with that code.
    expect(after.status).toBe('failed');
    const refused = await generation.startGenerationAttempt(tx(), {
      ...(await wire(item)).start,
      resumeFailedAttemptId: next.attempt.id,
    });
    const gate = await runTo(refused.attempt.id, refused.execution, first.kafuo, async (h) => {
      await h.options.validateOutlines!(h.options.correction.resumeOutlines!.outlines);
      return stop();
    });
    expectLabelled(gate.handed, first.kafuo);
    expect(gate.reads).toEqual(['refused']);
    expect(await row(refused.attempt.id)).toMatchObject({
      status: 'failed',
      error_code: 'SKILL_VERSION_UNRESOLVED',
    });
  });

  // The correction path: the SAME attempt pauses for a person and is resumed. Fails if the
  // resumed run reads another label than the first run, or loses its saved replies.
  it('a paused attempt resumed after confirmation hands the same label and reads its own saved reply', async () => {
    const generation = await import('@/lib/server/teaching-package/generation');
    const { getGenerationCorrection, resumeGenerationAttempt } =
      await import('@/lib/server/teaching-package/generation-correction');
    const first = await wire(`li-handoff-${randomUUID()}`);
    const admitted = await generation.startGenerationAttempt(tx(), first.start);
    const { id, tenantId, learningItem, requestDigest } = admitted.attempt;
    const outlines = handoffPlan();
    let stageId = '';
    const paused = await runTo(id, admitted.execution, first.kafuo, async (h) => {
      const reserved = await h.options.persistence.reserve((stage) => ({
        id: stage,
        name: 'Fixture',
        teachingMode: 'whiteboard',
        createdAt: 1,
        updatedAt: 1,
      }));
      stageId = reserved.id;
      await h.options.recovery.save('scene:1', TRANSCRIPT);
      await h.options.persistence.persist({ ...reserved, scenes: [], outlines } as never, '');
      return {
        ...reserved,
        scenes: [],
        outlines,
        pendingWhiteboard: outlines.map((outline) => ({
          outlineId: outline.id,
          completedSections: [],
          reason: 'Pending',
        })),
      };
    });
    expectLabelled(paused.handed, first.kafuo);
    const view = await getGenerationCorrection(pool as never, id, { tenantId });
    expect(view).toMatchObject({
      attemptStatus: 'awaiting_admin_correction',
      phase: 'scenes',
      canResume: true,
    });
    const confirmed = await resumeGenerationAttempt(tx(), id, {
      tenantId,
      learningItem,
      requestDigest: requestDigest!,
      actorRef: 'teacher',
      expectedRevision: view.revision,
    });
    expect(confirmed.resumed).toBe(true);

    // The default moved and the registry is down while the person's resume runs.
    vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', 'baseline');
    registry.remove();
    let found: string | null = null;
    const resumed = await runTo(
      id,
      admitted.execution,
      first.kafuo,
      async (h) => {
        found = await h.options.recovery.read('scene:1');
        return stop();
      },
      { resume: true, expectedRevision: view.revision },
    );
    expectLabelled(resumed.handed, first.kafuo);
    expect(resumed.readsBefore).toBe(0);
    expect(resumed.reads).toEqual([]);
    expect(resumed.handed.options.correction.resumeScenes).toMatchObject({
      stageId,
      regenerateOutlineIds: ['axis', 'positive-side'],
    });
    expect(found).toBe(TRANSCRIPT);
    expect((await row(id)).label).toBe(CURRENT_BOARD);
  });

  // Negative controls. Fails if a label is handed where the attempt stored none, stored
  // one this build does not know, or belongs to a lesson whose own Flow does not pin v6.
  it('hands no label where the attempt has none, an unknown one, or a Flow that does not pin v6', async () => {
    const generation = await import('@/lib/server/teaching-package/generation');
    const handedBy = async (
      prepare: (id: string) => Promise<unknown> = async () => {},
      flow: unknown = handoffFlow,
      item = `li-handoff-${randomUUID()}`,
    ) => {
      const request = await wire(item, flow);
      const admitted = await generation.startGenerationAttempt(tx(), request.start);
      const { id } = admitted.attempt;
      await prepare(id);
      const { handed } = await runTo(id, admitted.execution, request.kafuo, async (h) => {
        await h.options.recovery.save('plan', JSON.stringify({ outlines: handoffPlan() }));
        return stop();
      });
      const scope = (await scopes(id)).find(({ part }) => part === 'plan')!.scope_hash;
      return { handed, scope, ...(await row(id)) };
    };
    // The positive control: the same request, labelled.
    const item = `li-handoff-${randomUUID()}`;
    const labelled = await handedBy(undefined, handoffFlow, item);
    expect(labelled.label).toBe(CURRENT_BOARD);
    expect(labelled.handed.execution.whiteboardInstructionProfile).toBe(CURRENT_BOARD);

    // The same lesson and request admitted on the baseline, with the registry down.
    vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', 'baseline');
    registry.remove();
    const plain = await handedBy(undefined, handoffFlow, item);
    registry.intact();
    expect(plain.label).toBeNull();
    expect('whiteboardInstructionProfile' in plain.handed.execution).toBe(false);
    expect('whiteboardProfileRequirement' in plain.handed.execution).toBe(false);
    // Neither the label nor the registry is in any identity a saved reply is filed under:
    // the request digest, the Skill policy digest and the recovery scope are the same.
    expect(plain.request_digest).toBe(labelled.request_digest);
    expect(plain.skill_policy_digest).toBe(labelled.skill_policy_digest);
    expect(plain.scope).toBe(labelled.scope);
    vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', '');

    const unknown = await handedBy((id) =>
      db.query(
        `UPDATE teaching_package_generation_attempts
            SET input_snapshot = input_snapshot || $2::jsonb WHERE id = $1`,
        [id, JSON.stringify({ [KEY]: 'math-board-999' })],
      ),
    );
    expect(unknown.label).toBe('math-board-999');
    expect('whiteboardInstructionProfile' in unknown.handed.execution).toBe(false);

    // The lesson's own Flow pins another version of the Skill: stored, never in effect.
    const v5 = { ...MATH_SKILL, version: 'v5' };
    const other = (handoffFlow as unknown as { skillPolicy: unknown }[]).map((entry) => ({
      ...entry,
      skillPolicy: {
        required: [{ role: 'primary', scope: 'every_instructional_scene', skill: v5 }],
        preferred: [],
        allowed: [v5],
        combinationRestrictions: [],
      },
    }));
    const pinned = await handedBy(undefined, other);
    expect(pinned.label).toBe(CURRENT_BOARD);
    expect('whiteboardInstructionProfile' in pinned.handed.execution).toBe(false);
  });
});

// Service level: the real `regenerateSlideScene`, `insertGeneratedSlide` and package-review
// repair loop on a stored native package, down to the real writer. Only the model SDK is a
// stub. These paths keep no saved reply to look up (the writer is given no recovery
// transcript), so what is proved is the instructions sent, the single registry read behind
// them, the number of provider calls, and the refusal when that read fails.
describe('the profile hand-off of an edit to a stored package (fourth review F4-09)', () => {
  const stageId = 'handoff-edit-stage';
  const sceneId = 'slope-scene';
  const versionId = 'handoff-edit-version';
  const attemptId = 'handoff-edit-attempt';
  const reviewId = 'handoff-edit-review';
  const tenantId = 'handoff-edit-tenant';
  const item = { type: 'lesson' as const, id: 'slope-lesson' };
  const aggregate = { tenantId, learningItem: item };
  const grant = { tenantId, stageId, versionId, learnerKey: 'editor' };
  const model = { key: 'g5', version: 'g5.v16' } as const;
  const teachingStage = { key: 'explain', flowIndex: 0 };
  const unitId = 'u-book-equation';
  const quote = 'The printed equation is y=2x+3.';
  const narration = 'Read the equation on the board.';
  const editFlow = [
    {
      stage: 'explain',
      instructions: 'Explain from the pinned source.',
      scenePolicy: {
        sceneTypes: ['slide'],
        contentRoles: ['explanation'],
        cardinality: 'one_or_more',
      },
      skillPolicy: mathPolicy,
    },
  ];
  const planned = (id: string, order: number, units: string[], structural = false) =>
    ({
      id,
      type: 'whiteboard-episode',
      order,
      title: 'Slope and intercept',
      description: 'Explain the formula from the book.',
      keyPoints: ['Slope and intercept.'],
      teachingStage,
      teachingRole: structural ? 'orientation' : 'explanation',
      teachingSkills: structural
        ? { classification: 'non-instructional' }
        : { primary: MATH_SKILL, classification: 'instructional' },
      narrationBeats: ['Read the formula.'],
      boardNeeds: ['Show the equation.'],
      cameraNeeds: [],
      sourceContentUnitIds: units,
      predecessorEpisodeIds: order === 1 ? [] : ['slope'],
    }) as SceneOutline;
  const board = (episodeId: string, ops: unknown[], text = narration) => ({
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: {
      episodeId,
      title: 'Slope and intercept',
      lang: 'en',
      steps: [
        {
          id: 'step',
          title: 'Read the equation',
          say: text,
          sentences: [{ id: episodeId + '-sentence', text }],
          ops,
        },
      ],
    },
  });
  const equation = (latex: string) =>
    board('slope', [{ op: 'equation', id: 'equation', latex, x: 30, y: 40 }]);
  const placedEquation = (latex: string) =>
    board('slope', [
      {
        op: 'equation',
        id: 'equation',
        latex,
        place: { relation: 'next', target: null },
        role: 'body',
      },
    ]);
  let savedEquation = equation('y=2x+1');

  let db: PGlite | undefined;
  let pool: ConnectableQueryable;
  let registry: Registry;
  let storage: string;
  const llm = vi.fn<ModelCall>();
  const voice = vi.fn();
  const calls = () => providerCallsOf(llm);
  const writer = () => calls().filter(({ stage }) => stage === 'scene-actions');

  beforeEach(async () => {
    registry = registryCopy();
    storage = mkdtempSync(join(tmpdir(), 'wb-handoff-edit-'));
    vi.stubEnv('ASSET_S3_BUCKET', '');
    vi.stubEnv('OPENMAIC_CLASSROOMS_DIR', storage);
    vi.stubEnv('OPENMAIC_AGENT_SKILLS_DIR', registry.dir);
    voice.mockReset();
    llm.mockReset();
    llm.mockImplementation(async (params: { messages: { content: string }[] }, stage: string) => {
      const user = params.messages[1]!.content;
      const usage = { inputTokens: 10, outputTokens: 10 };
      const minted = user.match(/Set id to "(ins_[^"]+)"/)?.[1];
      const inserted = user.match(/Episode ID: (ins_\S+)/)?.[1];
      // A relational profile (math-board-8) asks for written elements with place and role:
      // the model answers in the form the request asks for, as a real one must.
      const placed = params.messages[0]!.content.includes('### Placing written elements');
      // Review repairs correct one literal in the existing board. Preserve its coordinates
      // so this fixture does not ask the static-repair guard to accept a layout change.
      const staticRepair = params.messages.some(({ content }) =>
        content.includes('Correct one existing written text or equation literal'),
      );
      const reply =
        stage === 'scene-outlines-stream' && minted
          ? { outlines: [planned(minted, 2, ['u-new'])] }
          : stage === 'scene-actions' && inserted
            ? board(inserted, [{ op: 'refer', ids: ['equation'] }], 'Compare with the equation.')
            : stage === 'scene-actions' && placed
              ? placedEquation('y=2x+3')
              : stage === 'scene-actions'
                ? staticRepair
                  ? board('slope', [
                      { ...(savedEquation.program.steps[0]!.ops[0] as object), latex: 'y=2x+3' },
                    ])
                  : equation('y=2x+3')
                : null;
      if (reply === null) throw new Error('Unexpected model call ' + stage);
      return { text: JSON.stringify(reply), finishReason: 'stop', usage, totalUsage: usage };
    });
    stubModelBoundary(llm);
  });

  afterEach(async () => {
    await db?.close();
    db = undefined;
    registry.cleanup();
    rmSync(storage, { recursive: true, force: true });
    for (const mocked of MODEL_BOUNDARY) vi.doUnmock(mocked);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  /**
   * A stored native package of one board, produced by an attempt with the given label, in
   * a new database and a new module graph (a cold process).
   */
  async function stored(options: { label?: string | null; structural?: boolean } = {}) {
    await db?.close();
    db = new PGlite();
    await db.waitReady;
    const query = db.query.bind(db);
    pool = { query, connect: async () => ({ query, release() {} }) } as never;
    vi.restoreAllMocks();
    vi.resetModules();
    const persistence = await import('@/lib/persistence/teaching-package');
    const { ensureTeachingModelAttemptsSchema } =
      await import('@/lib/persistence/teaching-model-attempts');
    const { createOwnerBoundDocumentStore } =
      await import('@/lib/persistence/owner-bound-document-store');
    const { validateAppScene, validateAppStage } = await import('@/lib/document-store/validators');
    const { TEACHING_PACKAGE_STAGE_OWNER } = await import('@/lib/server/teaching-package/owner');
    const { teachingPackageStageGuardFence } =
      await import('@/lib/server/teaching-package/stage-guard');
    const { makeScene } = await import('@/lib/types/stage');
    const { ensureDocumentSchema } = await import('@openmaic/storage/document/pg');
    const { ensureStageMetaSchema } = await import('@/lib/persistence/stage-meta');
    await ensureDocumentSchema(pool);
    await ensureStageMetaSchema(pool);
    await persistence.ensureTeachingPackageSchema(pool);
    await ensureTeachingModelAttemptsSchema(pool);
    const store = createOwnerBoundDocumentStore({
      pool: pool as never,
      ownerId: TEACHING_PACKAGE_STAGE_OWNER,
      validateScene: validateAppScene,
      validateStage: validateAppStage,
      mutationFence: teachingPackageStageGuardFence(),
    });
    const outline = planned('slope', 1, [unitId], options.structural);
    const label = options.label === undefined ? CURRENT_BOARD : options.label;
    // A real relational reply is laid out before storage. Academic review must
    // be able to change a literal in that same layout.
    const { resolveBoardPlacement } =
      await import('@/lib/server/teaching-package/whiteboard-episode/layout-engine');
    savedEquation =
      label === CURRENT_BOARD
        ? JSON.parse(
            await resolveBoardPlacement(JSON.stringify(placedEquation('y=2x+1')), {
              episodeId: 'slope',
              blockLayout: true,
              semanticFigures: true,
              semanticMarks: true,
              guidedBoard: true,
            }),
          )
        : equation('y=2x+1');
    const scene = makeScene(
      {
        id: sceneId,
        stageId,
        outlineId: outline.id,
        order: 1,
        title: outline.title,
        createdAt: 1,
        updatedAt: 1,
        teachingStage,
        teachingSkills: outline.teachingSkills,
        sourceContentUnitIds: [unitId],
        actions: [{ id: 'narration', type: 'speech', text: narration, audioId: 'synthetic-voice' }],
      } as never,
      savedEquation as never,
    );
    await store.saveDocument({
      stage: {
        id: stageId,
        name: 'Native edit',
        createdAt: 1,
        updatedAt: 1,
        teachingMode: 'whiteboard',
        language: 'en',
        subjectCode: 'MATH',
      },
      scenes: [scene],
      outline: {
        outlines: [outline],
        requirement: 'Native edit',
        generationComplete: false,
        createdAt: 1,
        updatedAt: 1,
        teachingFlow: editFlow,
      },
    } as never);
    await persistence.insertVersion(pool, {
      id: versionId,
      aggregate,
      version: 1,
      status: 'draft',
      currentStageId: stageId,
      currentAttemptId: attemptId,
      teachingModel: model,
      teachingMode: 'whiteboard',
      now: 1,
    });
    await persistence.insertAttempt(pool, {
      id: attemptId,
      aggregate,
      kind: 'initial',
      status: 'succeeded',
      requestedByActorRef: 'fixture',
      teachingModel: model,
      teachingSkillsContract: 'kafuo.teaching-skills.v1',
      now: 1,
      inputSnapshot: {
        learningItem: item,
        teachingModel: model,
        teachingFlow: editFlow,
        subjectCode: 'MATH',
        learningObjectives: [],
        contentUnitRefs: [],
        sourceRefs: [],
        generationContext: {},
        generationOptions: {},
        requirementDigest: '0'.repeat(64),
        requirementPreview: 'Slope',
        pdfContentSummary: null,
        requestedAt: 1,
        ...(label ? { [KEY]: label } : {}),
      } as never,
    });
    await persistence.upsertSourceContext(pool, {
      tenantId,
      attemptId,
      contentResourceId: 'source',
      measuredSha256: 'a'.repeat(64),
      text: quote,
      sourceKind: 'kafuo_normalized',
    });
    await persistence.upsertContentUnits(pool, {
      tenantId,
      attemptId,
      units: [
        { unitId, orderIndex: 1, title: 'Equation', role: 'CONCEPT', normalizedText: quote },
        {
          unitId: 'u-new',
          orderIndex: 2,
          title: 'New',
          role: 'CONCEPT',
          normalizedText: 'Approved new source. The line crosses the axis.',
        },
      ],
    });
    const watch = await watchRegistry(registry);
    const recovery = await import('@/lib/server/teaching-package/whiteboard-episode/recovery');
    const transcripts = vi.spyOn(recovery, 'sceneRecovery');
    const { regenerateSlideScene } =
      await import('@/lib/server/teaching-package/scene-regeneration');
    const { createRegenerationRoute } =
      await import('@/lib/server/teaching-package/routed-regeneration-call');
    let request = 0;
    const enforcedRoute = (input: Parameters<typeof createRegenerationRoute>[0]) =>
      createRegenerationRoute({ ...input, mode: 'enforced' });
    const regenerateWith = (deps: Record<string, unknown> = {}) =>
      regenerateSlideScene(
        grant,
        sceneId,
        {
          instruction: 'Correct the intercept from the book.',
          reason: 'Internal audit reason.',
          idempotencyKey: 'regenerate-' + ++request,
        },
        { pool, createRoute: enforcedRoute, voice, ...deps } as never,
      );
    const handoffs = {
      /** A teacher's edit of one board. */
      regeneration: () => regenerateWith(),
      async insertion() {
        const { insertGeneratedSlide } =
          await import('@/lib/server/teaching-package/scene-insertion');
        const { createInsertionRoute } =
          await import('@/lib/server/teaching-package/routed-insertion-call');
        return insertGeneratedSlide(
          grant,
          {
            instruction: 'Cover the omitted section.',
            reason: 'Internal insertion audit reason.',
            idempotencyKey: 'insert-' + ++request,
            afterSceneId: sceneId,
            beforeSceneId: null,
            unitIds: ['u-new'],
            teachingStage,
          } as never,
          {
            pool,
            voice,
            createRoute: (input: Parameters<typeof createInsertionRoute>[0]) =>
              createInsertionRoute({ ...input, mode: 'enforced' }),
          } as never,
        );
      },
      /** The package reviewer's own repair of a finding, through its fix loop. */
      async 'review repair'() {
        const { runPackageReview } = await import('@/lib/server/teaching-package/package-review');
        const { insertQueuedReview } =
          await import('@/lib/server/teaching-package/package-review-store');
        const { createNativePackageReviewFixLoop } =
          await import('@/lib/server/teaching-package/whiteboard-episode/review-repair');
        await insertQueuedReview(pool, {
          id: reviewId + ++request,
          aggregate,
          versionId,
          attemptId,
          stageId,
          subjectCode: 'MATH',
          now: 1,
        });
        const finding = {
          targetId: sceneId,
          check: 'S1',
          severity: 'medium',
          bookEvidence: { unitId, quote },
          whatIsWrong: 'The printed intercept differs.',
          fixNote: 'Replace the final 1 with 3 in the displayed equation.',
        };
        const result = await runPackageReview(reviewId + request, {
          pool,
          workerId: 'repair-worker',
          fixLoop: vi.fn(),
          nativeFixLoop: createNativePackageReviewFixLoop({
            regenerate: (given, id, body, deps) =>
              regenerateSlideScene(given, id, body, { ...deps, createRoute: enforcedRoute, voice }),
          }),
          loadFigures: async () => ({ figures: [], unreadable: [] }),
          callReviewer: async (asked: { focusIds?: unknown }) => ({
            answer: {
              summary: 'Fixture academic review',
              findings: asked.focusIds ? [] : [finding],
            },
            call: { provider: 'openai' as const, modelString: 'fixture-reviewer', usage: null },
          }),
        } as never);
        const refused = result?.fixes.find(({ outcome }) => outcome === 'refused');
        if (refused) {
          const { TeachingPackageError } = await import('@/lib/server/teaching-package/errors');
          throw new TeachingPackageError(
            refused.code as never,
            'the repair was refused: ' + refused.code,
          );
        }
        return result;
      },
    };
    const live = async () => (await store.loadDocument(stageId))!.scenes;
    return { watch, transcripts, handoffs, live, saved: savedEquation };
  }
  type Handoff = 'regeneration' | 'insertion' | 'review repair';
  const HANDOFFS: Handoff[] = ['regeneration', 'insertion', 'review repair'];

  const stages = (handoff: Handoff) =>
    handoff === 'insertion' ? ['scene-outlines-stream', 'scene-actions'] : ['scene-actions'];
  /** One writer call, under the profile's board rules or under the baseline's. */
  function expectWritten(handoff: Handoff, rules: 'profile' | 'baseline') {
    expect(calls().map(({ stage }) => stage)).toEqual(stages(handoff));
    expect(writer()).toHaveLength(1);
    const [sent, absent] =
      rules === 'profile' ? [PROFILE_RULE, BASELINE_RULE] : [BASELINE_RULE, PROFILE_RULE];
    expect(writer()[0]!.system).toContain(sent);
    expect(writer()[0]!.system).not.toContain(absent);
  }
  const unchanged = async (fixture: Awaited<ReturnType<typeof stored>>) =>
    expect((await fixture.live()).map(({ content }) => content)).toEqual([fixture.saved]);

  // Fails if `regenerateSlideScene` or `insertGeneratedSlide` stops handing the retained
  // label to the writer, or hands it a label the governed definitions were not read for
  // (scene-regeneration.ts and scene-insertion.ts, `whiteboardInstructionProfile:
  // retainedWhiteboardProfile(...)`; whiteboard-episode/edit.ts, the writer options).
  it.each(HANDOFFS)(
    '%s: the writer gets the stored label with the governed v6 from one registry read, in one provider call',
    async (handoff) => {
      const fixture = await stored();
      await fixture.handoffs[handoff]();
      expectWritten(handoff, 'profile');
      // A regeneration and a repair read the registry once, for the governed definitions
      // the writer is given. An insertion reads it again for its planner and its own
      // Skill checks; the first read is the governed one.
      if (handoff === 'insertion')
        expect(new Set(fixture.watch.reads)).toEqual(new Set(['resolved']));
      else expect(fixture.watch.reads).toEqual(['resolved']);
      // No saved reply exists on these paths: the writer is given no recovery transcript.
      expect(fixture.transcripts).not.toHaveBeenCalled();
      expect(voice).not.toHaveBeenCalled();
    },
  );

  // Fails if a failed registry read is answered by anything but the governed refusal: a
  // silent fall back to the baseline, a retry, or a provider call.
  it.each(HANDOFFS)(
    '%s: a failed governed read refuses with no provider call, and the next request is written under board-3',
    async (handoff) => {
      const fixture = await stored();
      // The very first read of a cold process fails.
      fixture.watch.failNext(1);
      await expect(fixture.handoffs[handoff]()).rejects.toMatchObject({
        code: 'SKILL_VERSION_UNRESOLVED',
      });
      expect(fixture.watch.reads).toEqual(['refused']);
      expect(calls()).toEqual([]);
      await unchanged(fixture);

      // The same warm process, the next request: the refusal was not remembered. (A review
      // does not repair the same finding twice, so its next request is the teacher's edit
      // of that board, through the same service.)
      const next = handoff === 'review repair' ? 'regeneration' : handoff;
      await fixture.handoffs[next]();
      expectWritten(next, 'profile');
      if (handoff !== 'regeneration') return;

      // And the reverse: after a healthy request, the next read fails.
      llm.mockClear();
      fixture.watch.failNext(1);
      await expect(fixture.handoffs.regeneration()).rejects.toMatchObject({
        code: 'SKILL_VERSION_UNRESOLVED',
      });
      expect(fixture.watch.reads).toEqual(['refused', 'resolved', 'refused']);
      expect(calls()).toEqual([]);
    },
  );

  // Fails if any path makes a registry observation for the label itself, beside the one
  // governed read (the R3-04 cause: `effectiveWhiteboardProfile` before a governed call).
  it.each(HANDOFFS)(
    '%s: a stored label adds no registry read, and no later read can take it away',
    async (handoff) => {
      const plain = await stored({ label: null });
      await plain.handoffs[handoff]();
      const unlabelled = [...plain.watch.reads];
      llm.mockClear();
      const labelled = await stored();
      // Every read a regeneration or a repair might make after its governed one fails.
      if (handoff !== 'insertion') labelled.watch.failNext(2, 3, 4, 5, 6);
      await labelled.handoffs[handoff]();
      expect(labelled.watch.reads).toEqual(unlabelled);
      expectWritten(handoff, 'profile');
    },
  );

  it('insertion: a failed read after the governed one changes neither the label nor the number of calls', async () => {
    const fixture = await stored();
    // The governed definitions resolve; the planner's own look at the registry fails once.
    fixture.watch.failNext(2);
    await fixture.handoffs.insertion();
    expect(fixture.watch.reads.slice(0, 2)).toEqual(['resolved', 'refused']);
    expectWritten('insertion', 'profile');
  });

  // Fails if profile text is sent for a package whose attempt stored no usable label, or
  // under Skill bytes that are not the approved ones.
  it.each(HANDOFFS)(
    '%s: no usable label or redeclared v6 bytes write the baseline in one call, undeclared bytes refuse, v7 beside v6 keeps board-3',
    async (handoff) => {
      for (const label of [null, 'math-board-999']) {
        llm.mockClear();
        const fixture = await stored({ label });
        await fixture.handoffs[handoff]();
        expectWritten(handoff, 'baseline');
      }
      llm.mockClear();
      const redeclared = await stored();
      await registry.change(true);
      await redeclared.handoffs[handoff]();
      expectWritten(handoff, 'baseline');
      registry.intact();

      // Undeclared bytes are refused by the registry itself: nothing is sent.
      llm.mockClear();
      const undeclared = await stored();
      await registry.change(false);
      await expect(undeclared.handoffs[handoff]()).rejects.toMatchObject({
        code: 'SKILL_VERSION_UNRESOLVED',
      });
      expect(calls()).toEqual([]);
      registry.intact();

      // A newer version beside the intact v6 changes nothing.
      llm.mockClear();
      const beside = await stored();
      await registry.addV7();
      await beside.handoffs[handoff]();
      expectWritten(handoff, 'profile');
    },
  );

  it('regeneration: a structural board of an eligible lesson, with no Skill of its own, is written under board-3', async () => {
    const fixture = await stored({ structural: true });
    await fixture.handoffs.regeneration();
    expectWritten('regeneration', 'profile');
    expect(fixture.watch.reads).toEqual(['resolved']);
  });
});
