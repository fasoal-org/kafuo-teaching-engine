// The board capability of an attempt: who is admitted, what a resume keeps, what turning it
// off leaves, and what each subject's Writer request then carries.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import type { ConnectableQueryable } from '@openmaic/storage/server/reference';
import {
  boardLinksPrompt,
  whiteboardBoardCapabilities,
  whiteboardBoardFeatures,
  whiteboardInstructionFeatures,
  whiteboardInstructionProfiles,
} from '@openmaic/generation';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  admissionWhiteboardBoardCapability,
  retainedWhiteboardBoardCapability,
} from '@/lib/server/teaching-package/whiteboard-board-capability';
import { resolveSpeechRegisterPolicy } from '@/lib/server/speech/register-policy';

class PGlitePool {
  constructor(readonly db: PGlite) {}
  query(text: string, params?: unknown[]) {
    return this.db.query(text, params);
  }
  async connect() {
    return { query: (text: string, params?: unknown[]) => this.query(text, params), release() {} };
  }
}

const LABEL = 'board-links-1';
const KEY = 'whiteboardBoardCapability';
const v16 = { key: 'g5', version: 'g5.v16' };

describe('the label', () => {
  it('is off by default, and only a known value turns it on', () => {
    expect(whiteboardBoardCapabilities()).toEqual([LABEL]);
    const read = (value?: string) =>
      admissionWhiteboardBoardCapability({ WHITEBOARD_BOARD_CAPABILITY: value });
    expect([undefined, '', 'baseline', 'board-links-9', 'true'].map(read)).toEqual(
      Array(5).fill(null),
    );
    expect(read(' board-links-1 ')).toBe(LABEL);
  });

  it('applies to a whiteboard attempt of the released Flow only', () => {
    const at = (label: unknown, teachingMode: string | null, teachingModel = v16) =>
      retainedWhiteboardBoardCapability(label, { teachingModel, teachingMode });
    expect(at(LABEL, 'whiteboard')).toBe(LABEL);
    expect(at(LABEL, 'slide')).toBeUndefined();
    expect(at(LABEL, null)).toBeUndefined();
    expect(at(LABEL, 'whiteboard', { key: 'g5', version: 'g5.v15' })).toBeUndefined();
    for (const label of [undefined, null, '', true, 'board-links-9'])
      expect(at(label, 'whiteboard')).toBeUndefined();
  });
});

describe('what each subject may use', () => {
  const subjects = ['PHYSICS', 'CHEMISTRY', 'BIOLOGY', 'ARABIC', 'HISTORY', 'GEOGRAPHY', 'ENGLISH'];

  it('gives every other subject the board alone, never mathematics teaching', () => {
    for (const subject of subjects) {
      expect(whiteboardBoardFeatures(undefined, null, subject)).toBeUndefined();
      expect(whiteboardBoardFeatures(undefined, LABEL, subject)).toMatchObject({
        boardLinks: true,
        boardOnly: true,
        teaching: false,
        thinkingStops: false,
      });
    }
    for (const subject of ['MATH', 'math', '', null, undefined])
      expect(whiteboardBoardFeatures(undefined, LABEL, subject)).toBeUndefined();
  });

  it('adds sources to the mathematics profile the approved wording fits, and to no older one', () => {
    const linked = whiteboardInstructionProfiles().filter((profile) => {
      const features = whiteboardInstructionFeatures(profile);
      expect(whiteboardBoardFeatures(features, null, 'MATH')).toBe(features);
      const with_ = whiteboardBoardFeatures(features, LABEL, 'MATH');
      if (with_?.boardLinks) {
        expect(with_).toEqual({ ...features, boardLinks: true });
        return true;
      }
      expect(with_).toBe(features);
      return false;
    });
    expect(linked).toContain('math-board-32');
    expect(linked).toContain('math-board-34');
    expect(linked).toContain('math-board-35');
    expect(linked).toContain('math-board-36');
    expect(linked).toContain('math-board-37');
    expect(linked).toContain('math-board-38');
    expect(linked).toContain('math-board-39');
    expect(linked).toContain('math-board-40');
    expect(linked).toContain('math-board-41');
    expect(linked).toContain('math-board-42');
    expect(linked).toContain('math-board-43');
    expect(linked).not.toContain('math-board-22');
    expect(linked).not.toContain('math-board-12');
  });
});

describe('the attempt row', () => {
  let db: PGlite;
  let pool: PGlitePool;
  const tx = () => pool as unknown as ConnectableQueryable;

  beforeEach(async () => {
    vi.resetModules();
    vi.stubEnv('DATABASE_URL', `postgres://tp-board-${randomUUID()}`);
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

  it('keeps its own label through a resume, whatever the switch says by then', async () => {
    const generation = await import('@/lib/server/teaching-package/generation');
    const start = async (id: string, overrides: Record<string, unknown> = {}) => {
      const { attempt } = await generation.startGenerationAttempt(tx(), {
        tenantId: 'tenant-board',
        learningItem: { type: 'lesson' as const, id },
        teachingModel: v16,
        generation: { requirement: 'Teach the lesson' },
        actorRef: 'actor-1',
        requestDigest: 'b'.repeat(64),
        ...overrides,
      });
      const { rows } = await db.query<{ input_snapshot: Record<string, unknown> }>(
        'SELECT input_snapshot FROM teaching_package_generation_attempts WHERE id = $1',
        [attempt.id],
      );
      return {
        id: attempt.id,
        label: rows[0]!.input_snapshot[KEY],
        has: KEY in rows[0]!.input_snapshot,
      };
    };
    const persistence = await import('@/lib/persistence/teaching-package');
    const { openRecovery } =
      await import('@/lib/server/teaching-package/whiteboard-episode/recovery');
    const resume = async (id: string, from: string) => {
      // A resume needs one saved piece of the failed attempt.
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

    const before = await start('off');
    expect(before.has).toBe(false);
    vi.stubEnv('WHITEBOARD_BOARD_CAPABILITY', LABEL);
    const fresh = await start('on');
    expect(fresh.label).toBe(LABEL);
    // An attempt of the time before the switch does not change in the middle.
    expect((await resume('off', before.id)).has).toBe(false);
    expect((await start('old-flow', { teachingModel: { key: 'g5', version: 'g5.v15' } })).has).toBe(
      false,
    );
    // Rollback: no new admissions, and the admitted attempt goes on as it was.
    vi.stubEnv('WHITEBOARD_BOARD_CAPABILITY', 'baseline');
    expect((await start('after')).has).toBe(false);
    expect((await resume('on', fresh.id)).label).toBe(LABEL);
  });
});

describe('the Writer request', () => {
  const read = (path: string) => readFileSync(path, 'utf8');
  /** The side channels of an ordinary governed lesson. */
  const both = { checks: true, reports: true };
  async function request(subject: string, capability?: string, profile?: string, side = both) {
    const { generateClassroomWhiteboardEpisode } =
      await import('@/lib/server/classroom-generation');
    const primary = { skillId: 'mathematics-academic-teaching', version: 'v6' };
    const sent: { system: string; user: string; format: string }[] = [];
    await generateClassroomWhiteboardEpisode(
      {
        id: 'e',
        title: 'الحرارة',
        order: 1,
        type: 'whiteboard-episode',
        description: 'شرح الحرارة',
        keyPoints: [],
        sourceContentUnitIds: ['unit'],
        teachingRole: 'explanation',
        ...(profile && { teachingSkills: { classification: 'instructional', primary } }),
      },
      async (_stage, system, user, format) => {
        sent.push({ system, user, format: String(format) });
        throw new Error('sent');
      },
      {
        episodeId: 'e',
        language: 'ar-SA',
        digitStyle: 'western',
        subjectCode: subject,
        registerPolicy: resolveSpeechRegisterPolicy({
          language: 'ar',
          subjectCode: subject,
          teachingModelVersion: v16.version,
        }),
        whiteboardBoardCapability: capability,
        ...(side.checks && { questions: { required: false, items: [], subject } }),
        scientificIssueReporting: side.reports,
        ...(profile && {
          whiteboardInstructionProfile: profile,
          resolvedSkills: [
            {
              ...primary,
              definition: read(
                'skills/agent-runtime/mathematics-academic-teaching/versions/v6/SKILL.md',
              ),
            },
          ],
        }),
        flowContext: {
          teachingModelKey: v16.key,
          teachingModelVersion: v16.version,
          stageKey: 'outcome_visual_explanations',
          flowIndex: 1,
          instructions: profile ? read('tests/fixtures/whiteboard-writer/g5-v16-math.txt') : '',
        },
      },
    ).catch((error: Error) => {
      if (error.message !== 'sent') throw error;
    });
    expect(sent).toHaveLength(1);
    return sent[0]!;
  }

  it.each(['PHYSICS', 'ARABIC', 'HISTORY'])(
    'carries the approved board wording for %s, without the mathematics example',
    async (subject) => {
      const approved = boardLinksPrompt().systemSections;
      const [off, on] = [await request(subject), await request(subject, LABEL)];
      expect(off.format).not.toContain('linked');
      expect(off.system).not.toContain(approved.penRules);
      expect(on.format).toContain('_guided_linked');
      for (const section of [approved.placement, approved.penRules, approved.episodeExample])
        expect(on.system.split(section)).toHaveLength(2);
      expect(on.system).not.toContain(approved.substitutionExample);
      expect(on.user).toBe(off.user);
      // Turned off again, or a label this build does not know: the request of before.
      expect(await request(subject, 'board-links-9')).toEqual(off);
    },
  );

  // Owner decision 3C: the approved example is never edited. A format it does not fit keeps
  // the existing board until it has an approved example of its own.
  it.each([
    ['PHYSICS', undefined],
    ['MATH', 'math-board-32'],
    ['MATH', 'math-board-34'],
    ['MATH', 'math-board-35'],
    ['MATH', 'math-board-36'],
    ['MATH', 'math-board-37'],
    ['MATH', 'math-board-38'],
    ['MATH', 'math-board-39'],
    ['MATH', 'math-board-40'],
    ['MATH', 'math-board-41'],
    ['MATH', 'math-board-42'],
    ['MATH', 'math-board-43'],
  ])(
    'gives %s (%s) the approved example as written, or the existing board',
    async (subject, profile) => {
      const { episodeExample } = boardLinksPrompt().systemSections;
      for (const checks of [true, false])
        for (const reports of [true, false]) {
          const side = { checks, reports };
          const off = await request(subject, undefined, profile, side);
          const on = await request(subject, LABEL, profile, side);
          if (profile === 'math-board-42') {
            expect(on.system).toContain('then immediately resume Najdi');
            expect(on.system).toContain('Give the statement its own sentence ID');
          }
          if (profile === 'math-board-43') {
            expect(on.system).toContain('Never recite the formal textbook statement');
            expect(on.system).not.toContain('then immediately resume Najdi');
          }
          if (checks && reports) {
            expect(on.format).toMatch(/_linked_checks_reports$/);
            expect(on.system.split('\n').filter((row) => row === episodeExample)).toHaveLength(1);
            expect(on.system.match(/^Example episode: /gm)).toHaveLength(1);
          } else expect([side, on]).toEqual([side, off]);
          expect(off.format).not.toContain('linked');
          expect(off.system).not.toContain(episodeExample);
        }
    },
  );

  it('leaves an older mathematics profile exactly as it was', async () => {
    expect(await request('MATH', LABEL, 'math-board-12')).toEqual(
      await request('MATH', undefined, 'math-board-12'),
    );
  });
});
