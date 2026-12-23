// Planner V3 (22 Dec 2026): a private assessment reference is for the Planner, the server and
// the person who corrects the plan. The first block is the rule's server side. The second runs
// the real runner and the real pipeline on real attempt rows, with a fake model transport, and
// reads every request, stored copy and log line a reference could have leaked into.
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { MATH_PLANNER_V3, type AICallFn, type MathPlannerV3Input } from '@openmaic/generation';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GenerateClassroomInput } from '@/lib/server/classroom-generation';
import {
  holdsReference,
  issuedReferencesOf,
  shownReferences,
  withoutReferences,
  withoutReferencesIn,
} from '@/lib/server/teaching-package/math-planner-privacy';
import { MATH_PLANNER_VERSION_ENV } from '@/lib/server/teaching-package/math-planner-version';
import { quizStageReply, v3PlanFor } from '../fixtures/math-planner-replies';
import { mathLesson, teachingModel } from '../fixtures/math-planner-lesson';
import { streamReply } from '../fixtures/whiteboard-episode/stream-reply';

const MINTED = 'q1-0a1b2c3d4e';

describe('the shared rule', () => {
  it('lists every reference offered or bound, each once', () => {
    expect(
      issuedReferencesOf({
        offered: [{ ref: 'a-1' }, { ref: 'b-2' }],
        bindings: [{ items: [{ ref: 'b-2' }, { ref: 'c-3' }] }],
      }),
    ).toEqual(['a-1', 'b-2', 'c-3']);
    for (const nothing of [undefined, null, {}]) expect(issuedReferencesOf(nothing)).toEqual([]);
  });

  it('finds one at any depth of an outline and takes it out of a text', () => {
    const outline = { id: 'x', keyPoints: ['نقطة'], hint: [{ [`س${MINTED}`]: 1 }] };
    expect(holdsReference(outline, [])).toBe(true);
    expect(holdsReference({ ...outline, hint: ['q1 - 5'] }, [MINTED])).toBe(false);
    expect(withoutReferences(`س${MINTED}ص`, [])).toBe('سrefص');
  });

  // The independent verifier's finding 11: the first form reached a lesson and its requests.
  it('refuses and cleans the same forms, and leaves the same ordinary text', () => {
    const issued = ['q1-c159e827dd'];
    for (const written of [
      'q1_c159e827dd',
      'q1c159e827dd',
      'Q1 / C159E827DD',
      'c159e827dd',
      'q١-c١٥٩e٨٢٧dd',
      'c159 e827 dd',
    ]) {
      const title = `فكرة ${written}`;
      expect(holdsReference({ title }, issued), written).toBe(true);
      expect(withoutReferences(title, issued), written).toBe('فكرة ref');
    }
    for (const title of [
      'عام 2026',
      'المنتج C159-E827',
      'q1 - 159 = 827',
      'العدد 1234567890',
      'الرمز c159e827de',
    ]) {
      expect(holdsReference({ title }, issued), title).toBe(false);
      expect(withoutReferences(title, issued)).toBe(title);
    }
  });

  // Review 3, defect 8: a TeX space between two characters hid one from both readers. The
  // package has to be built again (`P/dist`) before this says anything.
  it('R3-core reads an issued reference through formatting, and leaves the mathematics', () => {
    const issued = [MINTED, 'q2-c159e827dd'];
    const styled = 'q1-0a1b2<span dir="ltr">c3d4e</span>';
    expect(holdsReference({ analysis: styled }, issued)).toBe(true);
    expect(withoutReferences(styled, issued)).not.toMatch(/0a1b2|c3d4e/);
    for (const written of [
      ...['\\,', '\\ ', '\\;', '\\:', '\\!', '~', '\\quad ', '\\qquad ', '{}', '$', '\\(', '\\]'],
      ...['\\hspace{2pt}', '\\hspace*{0.2em}', '\\mkern3mu ', '\\text{', '\\mathrm{', '\u200b'],
    ].map((between) => `q1-0a1b2${between}c3d4e`)) {
      expect(holdsReference({ title: `فكرة ${written}` }, issued), written).toBe(true);
      expect(withoutReferences(`فكرة ${written}`, issued), written).toMatch(/^فكرة ref}?$/);
      // As a raw answer or a request in JSON spells it.
      const raw = JSON.stringify({ title: written });
      expect(holdsReference(withoutReferences(raw, issued), issued), raw).toBe(false);
      expect(withoutReferences(raw, issued), raw).toMatch(/^\{"title":"ref}?"\}$/);
    }
    for (const text of [
      'q_1 - 0.1',
      'q1\\,-\\,0.1',
      '\\frac{1}{2}\\,x + \\text{q1} = 5',
      '\\(\\nu \\neq \\theta\\)',
      'الرمز 0x0a1b2c3d4f',
      'سؤال 1-0',
      'البيانات 1234567890123',
    ]) {
      expect(holdsReference(text, issued), text).toBe(false);
      expect(withoutReferences(text, issued)).toBe(text);
    }
  });

  it('reads one with Arabic digits, attached letters and formatting at once', () => {
    for (const written of ['Xq١-٠a١b٢\\mkern3mu c٣d٤e9', 'سq1\\_0a1b2<b>c3</b>d4e', '0a1b2ـc3d4e'])
      expect(holdsReference(written, [MINTED]), written).toBe(true);
    // A command that runs into more letters is no command, and hides nothing.
    expect(holdsReference(`\\text${MINTED}`, [])).toBe(true);
    // Of one nobody issued, only the form as the server writes it.
    expect(holdsReference('q9-0a1b2\\,c3d4e', [MINTED.replace('a', 'f')])).toBe(false);
  });

  it('reads a reference split between displayed table cells', () => {
    const left = 'q1-0a1b2';
    const right = 'c3d4e';
    expect(shownReferences({ ops: [{ rows: [[left, right]] }] }, [MINTED])).toEqual([
      'ops[0].rows[0]',
    ]);
    expect(shownReferences({ data: [[{ text: left }, { text: right }]] }, [MINTED])).toEqual([
      'data[0]',
    ]);
    expect(
      shownReferences(
        {
          rows: [
            ['q1 -', '1234567890'],
            [left, 'سؤال', right],
          ],
        },
        [MINTED],
      ),
    ).toEqual([]);
  });

  it('names where a live Scene shows one, and never the private fields or the reference', () => {
    const question = {
      id: 'q-1',
      question: 'أوجد ميل المستقيم.',
      options: [
        { value: 'A', label: '3' },
        { value: 'B', label: `5 ${MINTED}` },
      ],
      analysis: `نقسم الفرقين (${MINTED}).`,
      reference: MINTED,
    };
    const scene = (questions: object[], text: string, title = 'اختبار') => ({
      id: 's-1',
      outlineId: 'o-1',
      title,
      learningObjectives: [{ note: MINTED }],
      content: { type: 'quiz', questions },
      actions: [{ id: 'a-1', type: 'speech', text }],
    });
    const at = shownReferences(scene([question], '0a1b2\\,c3d4e', `س${MINTED}`), [MINTED]);
    expect(at).toEqual([
      'title',
      'content.questions[0].options[1].label',
      'content.questions[0].analysis',
      'actions[0].text',
    ]);
    const clean = { ...question, options: [], analysis: 'نقسم \\(\\frac{6}{2}\\,\\).' };
    expect(shownReferences(scene([clean], 'q_1 - 0.1'), [MINTED])).toEqual([]);
    expect(shownReferences({ [`x${MINTED}`]: { a: MINTED } }, [])).toEqual(['(name)', '(name).a']);
  });

  it('cleans both messages of a call and nothing else of it', async () => {
    const images = [{ id: 'src-1', src: 'data:a' }];
    const aiCall = vi.fn<AICallFn>(async () => 'answer');
    const safe = withoutReferencesIn(aiCall, ['own_ref']);
    expect(await safe(`S ${MINTED}`, 'U own_ref2', images)).toBe('answer');
    expect(aiCall).toHaveBeenCalledExactlyOnceWith('S ref', 'U ref2', images);
  });
});

class PGlitePool {
  constructor(readonly db: PGlite) {}
  query(text: string, params?: unknown[]) {
    return this.db.query(text, params);
  }
  async connect() {
    return { query: (text: string, params?: unknown[]) => this.query(text, params), release() {} };
  }
}

type Request = { stage: string; system: string; user: string };
interface Snapshot {
  mathPlannerAssessment?: { offered: { ref: string }[]; bindings: { items: { ref: string }[] }[] };
  outlineAnswerDiagnostics?: { malformed: string[]; rawHead: string }[];
}
const TENANT = 'tenant-privacy';
const DIGEST = 'a'.repeat(64);
const plain = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : (content as { text?: string }[]).map((part) => part.text ?? '').join('');

describe('a real run', () => {
  const lesson = mathLesson();
  /** The references its Planner is given. The run makes the same ones from the same lesson. */
  const issued = lesson.projection.input.assessmentRecords.flatMap(({ records }) =>
    records.map(({ ref }) => ref),
  );
  const ref = issued[0]!;
  const split = [...ref].join('\u200b');
  const underscored = ref.replace('-', '_');
  const digits = ref.split('-')[1]!;
  let db: PGlite;
  let pool: PGlitePool;
  let storage: string;
  let requests: Request[];
  let logged: string[];
  let handed: MathPlannerV3Input | undefined;
  /** The Planner's whole answer, as text. */
  let planner: (input: MathPlannerV3Input) => string;

  /** The planning request. The plan repair and review share its stage, never its prompt. */
  const isPlanning = ({ stage, user }: Request) =>
    stage === 'scene-outlines-stream' && user.includes('# Mathematics lesson request');

  beforeEach(async () => {
    vi.resetModules();
    storage = mkdtempSync(join(tmpdir(), 'math-planner-privacy-'));
    vi.stubEnv('DATABASE_URL', `postgres://tp-planner-privacy-${randomUUID()}`);
    vi.stubEnv('ASSET_S3_BUCKET', '');
    vi.stubEnv('OPENMAIC_AGENT_RUNTIME_ENABLED', 'true');
    vi.stubEnv('OPENMAIC_CLASSROOMS_DIR', storage);
    vi.stubEnv('WHITEBOARD_INSTRUCTION_PROFILE', 'math-board-32');
    vi.stubEnv(MATH_PLANNER_VERSION_ENV, MATH_PLANNER_V3);
    requests = [];
    logged = [];
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const)
      vi.spyOn(console, level).mockImplementation((...parts) => {
        logged.push(parts.map((part) => (part instanceof Error ? part.stack : part)).join(' '));
      });
    handed = undefined;
    planner = (input) => JSON.stringify(v3PlanFor(input));
    const callLLM = async (params: { messages: { content: unknown }[] }, stage: string) => {
      const [system, user] = params.messages.map(({ content }) => plain(content)) as [
        string,
        string,
      ];
      const request = { stage, system, user };
      requests.push(request);
      const usage = { inputTokens: 10, outputTokens: 10 };
      const text = isPlanning(request)
        ? planner(handed!)
        : JSON.stringify(
            stage === 'scene-content:quiz'
              ? quizStageReply(system, user)
              : stage === 'scene-outlines-stream'
                ? // A repair and a review that can be read and change nothing.
                  { languageDirective: 'ar', outlines: [], ops: [] }
                : {},
          );
      return { text, finishReason: 'stop', usage, totalUsage: usage };
    };
    vi.doMock('@/lib/ai/llm', async (original) => ({
      ...(await original<object>()),
      callLLM,
      streamLLM: (params: never, stage: string) => streamReply(callLLM(params, stage)),
    }));
    vi.doMock('@/lib/ai/providers', async (original) => ({
      ...(await original<object>()),
      isProviderKeyRequired: () => false,
    }));
    vi.doMock('@/lib/server/resolve-model', () => ({
      resolveModel: async () => ({
        model: { id: 'm' },
        modelInfo: { capabilities: { vision: true } },
        modelString: 'test:model',
        providerId: 'test',
        modelId: 'model',
        apiKey: '',
      }),
    }));
    vi.doMock('@/lib/server/classroom-generation', async (original) => {
      const real = await original<typeof import('@/lib/server/classroom-generation')>();
      return {
        ...real,
        generateClassroom: (
          execution: GenerateClassroomInput,
          options: Parameters<typeof real.generateClassroom>[1],
        ) => {
          handed = execution.mathPlannerV3;
          return real.generateClassroom(execution, options);
        },
      };
    });
    const source = {
      text: lesson.input.sourceText,
      images: [],
      normalizedImages: [],
      visionImages: [],
      visionMapping: {},
      measuredBytes: 100,
      measuredSha256: 'b'.repeat(64),
      manifest: {
        contentRevisionId: 'rev-1',
        contentUnits: lesson.units.map((unit, orderIndex) => ({
          id: unit.id,
          orderIndex,
          role: 'INSTRUCTIONAL',
          ...(unit.subtype ? { subtype: unit.subtype } : {}),
          normalizedText: unit.text,
          blocks: [{ id: `block-${unit.id}`, orderIndex: 0, text: unit.text }],
        })),
        visuals: [],
      },
      blockCount: lesson.units.length,
      pages: [],
    };
    vi.doMock('@/lib/server/teaching-package/content-resource', () => ({
      acquireContentResource: async () => ({ ...source, manifest: undefined }),
      ContentResourceAcquisitionError: class extends Error {},
      recordPdfContentSummary: (snapshot: unknown) => snapshot,
    }));
    vi.doMock(
      '@/lib/server/teaching-package/normalized-content-resource',
      async (importOriginal) => ({
        ...(await importOriginal<object>()),
        acquireNormalizedContentResource: async () => source,
      }),
    );
    db = new PGlite();
    await db.waitReady;
    pool = new PGlitePool(db);
    const { getServerPersistenceProvider } = await import('@/lib/persistence/server-provider');
    await getServerPersistenceProvider(process.env.DATABASE_URL!, () => pool as never);
    const layout = await import('@/lib/server/teaching-package/whiteboard-episode/measured-layout');
    vi.spyOn(layout, 'requireBoardRenderer').mockResolvedValue(undefined);
  });

  afterEach(async () => {
    await db.close();
    rmSync(storage, { recursive: true, force: true });
    for (const mocked of [
      '@/lib/ai/llm',
      '@/lib/ai/providers',
      '@/lib/server/resolve-model',
      '@/lib/server/classroom-generation',
      '@/lib/server/teaching-package/content-resource',
      '@/lib/server/teaching-package/normalized-content-resource',
    ])
      vi.doUnmock(mocked);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function generate(resumeFailedAttemptId?: string) {
    const { startGenerationAttempt } = await import('@/lib/server/teaching-package/generation');
    const { runGenerationAttempt } =
      await import('@/lib/server/teaching-package/generation-runner');
    const { TEACHING_SKILLS_CONTRACT_V1: teachingSkillsContract } =
      await import('@/lib/server/teaching-package/kafuo-request');
    const learningItem = { type: 'lesson' as const, id: 'li-privacy' };
    const { teachingFlow, learningObjectives, bookStructure } = {
      teachingFlow: lesson.flow,
      learningObjectives: lesson.objectives,
      bookStructure: lesson.input.book,
    };
    const shared = {
      teachingSkillsContract,
      teachingFlow,
      teachingModel,
      learningObjectives,
      subjectCode: 'MATH',
      teachingMode: 'whiteboard',
      bookStructure,
      teacherGuide: lesson.guide ?? undefined,
    };
    const { attempt, execution } = await startGenerationAttempt(
      pool as never,
      {
        ...shared,
        tenantId: TENANT,
        learningItem,
        resolvedTeachingMode: 'whiteboard',
        normalizedContentResource: { id: 'ncr-1' },
        generation: { requirement: 'req', teachingFlow },
        actorRef: 'actor-1',
        requestId: `privacy-${randomUUID()}`,
        requestDigest: DIGEST,
        contentResource: { id: 'cs-1', mimeType: 'application/pdf' },
        ...(resumeFailedAttemptId ? { resumeFailedAttemptId } : {}),
      } as never,
    );
    requests = [];
    logged = [];
    await runGenerationAttempt(attempt.id, execution, {
      ...shared,
      aggregate: { tenantId: TENANT, learningItem },
      requirement: 'req',
      language: 'ar-SA',
      lesson: { title: 'ميل المستقيم' },
      contentResource: {
        id: 'cs-1',
        url: 'https://r2.example.test/lesson.pdf?sig=abc',
        mimeType: 'application/pdf',
      },
      normalizedContentResource: {
        id: 'ncr-1',
        url: 'https://r2.example.test/n.zip?sig=secret',
        mimeType: 'application/zip',
        schemaVersion: 'kafuo.normalized-content.v1',
        contentSourceId: 'cs-1',
        contentRevisionId: 'rev-1',
        parseRunId: 'run-1',
        structureProfile: { id: 'p-1', versionId: 'pv-1' },
        fileSizeBytes: 100,
        checksumSha256: 'b'.repeat(64),
      },
      generation: {},
      versionId: null,
    } as never);
    const { rows } = await db.query<{ status: string; error: string; input_snapshot: Snapshot }>(
      'SELECT status, error, input_snapshot FROM teaching_package_generation_attempts WHERE id = $1',
      [attempt.id],
    );
    const { status, error, input_snapshot: snapshot } = rows[0]!;
    return { id: attempt.id, status, error, snapshot };
  }

  /** What the attempt keeps beside its private binding record. */
  const kept = ({ mathPlannerAssessment: _private, ...rest }: Snapshot) => rest;

  it('gives the references to the Planner alone', async () => {
    const { snapshot } = await generate();
    const [planning, ...rest] = requests;
    expect(isPlanning(planning!)).toBe(true);
    expect(issuedReferencesOf(snapshot.mathPlannerAssessment).sort()).toEqual([...issued].sort());
    for (const reference of issued) expect(planning!.user).toContain(reference);
    // Quizzes, their checks and boards were asked for, and no request names one.
    expect(new Set(rest.map(({ stage }) => stage)).size).toBeGreaterThan(1);
    for (const { stage, system, user } of rest)
      expect(holdsReference([system, user], issued), stage).toBe(false);
    expect(holdsReference(kept(snapshot), issued)).toBe(false);
    expect(logged.length).toBeGreaterThan(0);
    expect(holdsReference(logged, issued)).toBe(false);
  });

  it('refuses an answer that hides one, and stores and logs it without the reference', async () => {
    planner = (input) => {
      const plan = v3PlanFor(input);
      Object.assign(plan.outlines[1]!, { title: `درس X${ref}`, narrationBeats: [split] });
      // As a model may also write it: the invisible character as an escape.
      return JSON.stringify(plan).replaceAll('\u200b', '\\u200b');
    };
    const { snapshot, error } = await generate();
    const stored = snapshot.outlineAnswerDiagnostics!;
    expect(stored.length).toBeGreaterThan(0);
    for (const { malformed, rawHead } of stored) {
      expect(malformed).toEqual(['entry #2: stray_reference']);
      expect(rawHead).toContain('درس Xref');
    }
    expect(holdsReference([kept(snapshot), error, logged], issued)).toBe(false);
    // Refused before anything was written from it.
    expect(requests.every(isPlanning)).toBe(true);
  });

  it.each([
    ['an underscore for its hyphen', underscored],
    ['its digits alone', digits],
  ])('refuses a title with %s, so no lesson and no later request holds it', async (_name, form) => {
    planner = (input) => {
      const plan = v3PlanFor(input);
      plan.outlines[1]!.title = `فكرة ${form}`;
      return JSON.stringify(plan);
    };
    const { snapshot, error } = await generate();
    const stored = snapshot.outlineAnswerDiagnostics!;
    expect(stored.length).toBeGreaterThan(0);
    for (const { malformed, rawHead } of stored) {
      expect(malformed).toEqual(['entry #2: stray_reference']);
      expect(rawHead).toContain('فكرة ref');
    }
    expect(requests.every(isPlanning)).toBe(true);
    expect(JSON.stringify([kept(snapshot), error, logged])).not.toContain(digits);
  });

  it('repairs and reviews a plan that holds one without sending it', async () => {
    const first = await generate();
    expect(first.status).toBe('failed');
    // The saved plan, as if an earlier build had let the reference through, with a gap that
    // the repair and then the review are asked about.
    const { rows } = await db.query<{ scope_hash: string; payload: string }>(
      `SELECT scope_hash, payload FROM teaching_whiteboard_recovery WHERE attempt_id = $1 AND part = 'plan'`,
      [first.id],
    );
    const plan = JSON.parse(rows[0]!.payload) as {
      outlines: { id: string; type: string; title: string; keyPoints: string[] }[];
    };
    plan.outlines = plan.outlines
      .filter(({ id }) => id !== 'u-example-1')
      .map((outline) =>
        outline.type === 'quiz'
          ? outline
          : { ...outline, title: `عنوان X${ref}`, keyPoints: [split, underscored, digits] },
      );
    const payload = JSON.stringify(plan);
    await db.query(
      `UPDATE teaching_whiteboard_recovery SET payload = $2, checksum = $3 WHERE attempt_id = $1 AND part = 'plan'`,
      [
        first.id,
        payload,
        createHash('sha256')
          .update(JSON.stringify([rows[0]!.scope_hash, 'plan', payload]))
          .digest('hex'),
      ],
    );

    const second = await generate(first.id);
    const repair = requests.filter(({ user }) => !user.includes('Review round'));
    const review = requests.filter(({ user }) => user.includes('Review round'));
    expect(repair.length).toBeGreaterThan(0);
    expect(review.length).toBeGreaterThan(0);
    for (const { system, user } of requests) {
      expect(user).toContain('عنوان Xref');
      expect(holdsReference([system, user], issued)).toBe(false);
      expect(system + user).not.toContain(digits);
    }
    // The plan waits for a person, and what they read of each finding names no reference but
    // the items they may choose from.
    expect(second.status, `${second.error}`).toBe('awaiting_admin_correction');
    const { rows: paused } = await db.query<{
      diagnostics: { code: string; message: string; allowedValues?: string[] }[];
    }>('SELECT diagnostics FROM teaching_package_generation_checkpoints WHERE attempt_id = $1', [
      second.id,
    ]);
    const { diagnostics } = paused[0]!;
    expect(diagnostics.map(({ message }) => message).join('\n')).toContain('stray_reference');
    expect(
      holdsReference(
        diagnostics.map(({ allowedValues: _offered, ...rest }) => rest),
        issued,
      ),
    ).toBe(false);
    expect(holdsReference([kept(second.snapshot), logged], issued)).toBe(false);
  });
});
