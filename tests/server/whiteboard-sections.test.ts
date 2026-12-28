import { readFileSync } from 'node:fs';
import { it, expect, vi } from 'vitest';
import { generateClassroomWhiteboardEpisode } from '@/lib/server/classroom-generation';
import { exerciseSections } from '@/lib/server/teaching-package/whiteboard-episode/sections';
import { sceneRecovery } from '@/lib/server/teaching-package/whiteboard-episode/recovery';
import { cleanHoldSpeech } from '@/lib/server/teaching-package/whiteboard-episode/writer-repair';
import type { SceneOutline } from '@/lib/types/generation';

const keys = ['الحرارة', 'الزمن', 'السرعة'];
const outline: SceneOutline = {
  id: 'science',
  type: 'whiteboard-episode',
  order: 1,
  title: 'تدريبات',
  description: 'تطبيقات',
  teachingRole: 'explanation',
  sourceContentUnitIds: ['a'],
  keyPoints: keys,
  cameraNeeds: keys,
  boardNeeds: keys.map((k) => 'اعرض ' + k),
  narrationBeats: keys.map((k) => 'اعرض سؤال ' + k + ' ثم الحل بعد المحاولة'),
};
const options = {
  episodeId: outline.id,
  language: 'ar',
  registerPolicy: null,
  sacredText: { mode: 'short' as const, quotes: [] },
  digitStyle: 'western' as const,
  questions: { required: false, items: [] },
};
function reply(i: number) {
  const steps = ['ask', 'solve'].map((id, j) => {
    const text = (j ? 'نشرح ' : 'ما ') + keys[i] + (j ? '.' : '؟');
    return {
      id,
      title: text,
      sentences: [{ id, text }],
      ops: [
        {
          op: 'write',
          id,
          x: 600,
          y: 100 + j * 120,
          text,
          cue: { sentenceId: id, text, occurrence: 1 },
        },
        ...(j
          ? [{ op: 'spotlight', target: 'ask', cue: { sentenceId: id, text, occurrence: 1 } }]
          : []),
      ],
    };
  });
  return JSON.stringify({
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: { episodeId: outline.id, lang: 'ar', title: outline.title, steps },
    checks: [{ afterStepId: 'ask', think: true }],
  });
}
it('requires aligned independent tasks and unambiguous figure ownership', () => {
  expect(exerciseSections(outline)).toHaveLength(3);
  for (const extra of [
    { cameraNeeds: ['a'] },
    { predecessorEpisodeIds: ['a'] },
    { sourceFigureIds: ['missing'] },
    { boardNeeds: ['اعرض الرسم السابق', ...outline.boardNeeds!.slice(1)] },
    { narrationBeats: keys },
    { sourceContentUnitIds: ['a', 'b'] },
  ])
    expect(exerciseSections({ ...outline, ...extra })).toEqual([]);
});
function sectionStore() {
  const rows = new Map<string, string>();
  const recovery = () =>
    sceneRecovery(
      {
        read: async (k) => rows.get(k) ?? null,
        save: async (k, v) => {
          rows.set(k, v);
        },
        discard: async (k) => {
          rows.delete(k);
        },
      },
      0,
      'stage',
    );
  return { rows, recovery };
}

it.runIf(process.env.WHITEBOARD_RTL_BROWSER === '1')(
  'places each math-board-8 exercise once across partial retry, assembly and replay',
  async () => {
    const { recovery } = sectionStore();
    const primary = { skillId: 'mathematics-academic-teaching', version: 'v6' };
    const calls: number[] = [];
    let fail = true;
    const run = async () => {
      const recoveryScene = recovery();
      const result = await generateClassroomWhiteboardEpisode(
        { ...outline, teachingSkills: { classification: 'instructional', primary } },
        async (_, system, user, format) => {
          expect(format).toBe('episode_placed_checks');
          const i = Number((system + user).match(/Independent exercise (\d+)/)?.[1]) - 1;
          calls.push(i);
          if (fail && i === 1) throw Error('interrupted');
          const part = JSON.parse(reply(i));
          part.program.steps = ['ask', 'solve'].map((id, j) => {
            const text = part.program.steps[j].title;
            const op = {
              op: 'write',
              id,
              text,
              role: 'body',
              color: null,
              underline: null,
              place: j ? { relation: 'below', target: 'ask' } : { relation: 'next', target: null },
            };
            return { id, title: text, sentences: [{ id, parts: [{ text, ops: [op] }] }] };
          });
          return JSON.stringify(part);
        },
        {
          ...options,
          recoveryScene,
          subjectCode: 'MATH',
          questions: { ...options.questions, subject: 'MATH' },
          whiteboardInstructionProfile: 'math-board-8',
          resolvedSkills: [
            {
              ...primary,
              definition: readFileSync(
                'skills/agent-runtime/mathematics-academic-teaching/versions/v6/SKILL.md',
                'utf8',
              ),
            },
          ],
          flowContext: {
            teachingModelKey: 'g5',
            teachingModelVersion: 'g5.v16',
            stageKey: 'outcome_visual_explanations',
            flowIndex: 1,
            instructions: readFileSync('tests/fixtures/whiteboard-writer/g5-v16-math.txt', 'utf8'),
          },
        },
      );
      await recoveryScene.commit();
      return result;
    };
    await expect(run()).rejects.toThrow('interrupted');
    calls.length = 0;
    fail = false;
    const result = await run();
    expect(calls).toEqual([1]);
    expect(result.checks?.size).toBe(3);
    const ink = result.content.program.steps.flatMap((step) => step.ops);
    expect(ink.map((op) => op.op === 'write' && op.text)).toEqual(
      keys.flatMap((k) => ['ما ' + k + '؟', 'نشرح ' + k + '.']),
    );
    expect(new Set(ink.map((op) => op.op === 'write' && op.y)).size).toBe(6);
    calls.length = 0;
    expect((await run()).content).toEqual(result.content);
    expect(calls).toEqual([]);
  },
);

it('checkpoints siblings, retries only the failed task, and reassembles in order', async () => {
  const { rows, recovery } = sectionStore();
  let fail = true,
    active = 0,
    peak = 0;
  const calls: number[] = [];
  const run = (o = outline) =>
    generateClassroomWhiteboardEpisode(
      o,
      async (_, system, user) => {
        const i = Number((system + user).match(/Independent exercise (\d+)/)?.[1]) - 1;
        if (!Number.isInteger(i)) throw Error('unexpected whole episode');
        calls.push(i);
        active++;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, i === 0 ? 10 : 1));
        active--;
        if (fail && i === 1) throw Error('interrupted');
        return reply(i);
      },
      { ...options, recoveryScene: recovery() },
    );
  vi.stubEnv('TE_SCENE_CONTENT_CONCURRENCY', '4');
  try {
    await expect(run()).rejects.toThrow('interrupted');
    expect(peak).toBe(2);
    expect([...rows.keys()].sort()).toEqual(['section:0:0', 'section:0:2']);
    calls.length = 0;
    fail = false;
    const result = await run();
    expect(calls).toEqual([1]);
    expect(result.content.program.steps.map((s) => s.say)).toEqual(
      keys.flatMap((k) => ['ما ' + k + '؟', 'نشرح ' + k + '.']),
    );
    expect(result.checks?.size).toBe(3);
    const steps = result.content.program.steps;
    expect(new Set(steps.map((s) => s.id)).size).toBe(6);
    for (let i = 0; i < 3; i++) {
      const op = steps[i * 2]!.ops[0]!;
      expect(op).toMatchObject({ cue: { sentenceId: steps[i * 2]!.sentences[0]!.id } });
      expect(steps[i * 2 + 1]!.ops[1]).toMatchObject({ target: 'id' in op ? op.id : null });
    }
    calls.length = 0;
    await run({ ...outline, keyPoints: [keys[0]!, 'الزمن الجديد', keys[2]!] });
    expect(calls).toEqual([1]);
  } finally {
    vi.unstubAllEnvs();
  }
});
it.each(['wrong', 'missing'])(
  'keeps a %s check on the correct merged step and on checkpoint replay',
  async (kind) => {
    const call = vi.fn(async (_stage: string, _system: string, user: string) => {
      const i = Number(user.match(/Independent exercise (\d+)/)?.[1]) - 1;
      const part = JSON.parse(reply(i));
      if (i === 1)
        part.checks =
          kind === 'missing'
            ? []
            : [{ afterStepId: 'ask', seconds: 30, prompt: 'احسب 2 + 3', answer: '6' }];
      return JSON.stringify(part);
    });
    let saved: string | null = null;
    const recoveryScene = {
      reuse: async () => saved,
      replayQuizCall: vi.fn(),
      record: (_input: unknown, raw: string) => {
        saved = raw;
      },
      commit: async () => {},
    };
    for (let i = 0; i < 2; i++) {
      const result = await generateClassroomWhiteboardEpisode(outline, call, {
        ...options,
        recoveryScene,
      });
      expect(result.questionWarning?.message).toContain('الخطوة 3');
      expect([...result.checks!.values()].map((hold) => hold.type)).toEqual([
        'pause',
        'pause',
        'pause',
      ]);
      expect(result.content).not.toHaveProperty('checks');
    }
    expect(call).toHaveBeenCalledTimes(3);
  },
);
it('keeps a required question on the ordinary route', async () => {
  const call = vi.fn(async () => reply(0));
  await generateClassroomWhiteboardEpisode(outline, call, {
    ...options,
    questions: { required: true, requireAnswer: false, items: [] },
  });
  expect(call).toHaveBeenCalledTimes(1);
});
it('keeps academic work and never strips an anchor or unpaired speech', () => {
  const data = JSON.parse(reply(0));
  const step = data.program.steps[0];
  step.sentences[0].text += ' جرّب الأجزاء الثلاثة.';
  const raw = JSON.stringify(data);
  expect(cleanHoldSpeech(raw)).toBe(raw);
  step.ops[0].cue.text = 'جرّب';
  expect(cleanHoldSpeech(JSON.stringify(data))).toBe(JSON.stringify(data));
  data.checks = [];
  step.ops = [];
  expect(cleanHoldSpeech(JSON.stringify(data))).toBe(JSON.stringify(data));
});

it('keeps full protection and any quoted content on the ordinary route', async () => {
  for (const sacredText of [
    { mode: 'full' as const, quotes: [] },
    { mode: 'short' as const, quotes: [{ kind: 'hadith' as const, text: 'protected' }] },
  ]) {
    const call = vi.fn(async () => reply(0));
    await generateClassroomWhiteboardEpisode(outline, call, { ...options, sacredText });
    expect(call).toHaveBeenCalledTimes(1);
  }
});

it('preserves the academic instruction, justification and original cues around a native pause', () => {
  const data = JSON.parse(reply(0));
  const step = data.program.steps[0];
  step.sentences.push(
    { id: 'work', text: 'ارسموا وسمّوا المثلثات، وبعدها جرّبوا إيجاد القيم في المسألتين.' },
    { id: 'justify', text: 'جرّبوا الأجزاء الأربعة مع التبرير.' },
    { id: 'pause', text: 'جرّبوا الأجزاء الثلاثة قبل عرض الحل.' },
    { id: 'final', text: 'أوجد القيم. خذ وقتك وحاول في الطلبين.' },
  );
  const cleaned = cleanHoldSpeech(JSON.stringify(data));
  const result = JSON.parse(cleaned).program.steps[0];
  expect(result.sentences).toEqual(step.sentences);
  expect(result.ops).toEqual(step.ops);
  expect(cleanHoldSpeech(cleaned)).toBe(cleaned);
});

it('preserves provisional timing positions through section merge and checkpoint replay', async () => {
  const rows = new Map<string, string>();
  const recovery = () =>
    sceneRecovery(
      {
        read: async (k) => rows.get(k) ?? null,
        save: async (k, v) => {
          rows.set(k, v);
        },
        discard: async (k) => {
          rows.delete(k);
        },
      },
      0,
      'stage',
    );
  const call = vi.fn(async (_: string, system: string, user: string) => {
    if (system.includes('Timing Correction')) return '{"edits":[]}';
    const i = Number(user.match(/Independent exercise (\d+)/)?.[1]) - 1;
    const data = JSON.parse(reply(i));
    if (i === 1) data.program.steps[1].ops[1].cue.text = 'غائب';
    return JSON.stringify(data);
  });
  const recoveryScene = recovery();
  const first = await generateClassroomWhiteboardEpisode(outline, call, {
    ...options,
    recoveryScene,
  });
  expect(first.timingReview).toEqual([{ step: 4, operations: [2] }]);
  expect(first.checks?.size).toBe(3);
  await recoveryScene.commit();
  call.mockClear();
  const replay = await generateClassroomWhiteboardEpisode(outline, call, {
    ...options,
    recoveryScene: recovery(),
  });
  expect(call).not.toHaveBeenCalled();
  expect(replay.timingReview).toEqual(first.timingReview);
  expect(replay.content).toEqual(first.content);
});

it('math-board-37 scopes each independent Writer to its own time, depth and mark', () => {
  const examples = keys.map((key, i) => ({
    sourceContentUnitId: 'a',
    exampleGroupId: 'g1',
    exampleIndex: i + 1,
    explanationDepth: i ? ('concise' as const) : ('detailed' as const),
    targetDurationSeconds: i ? 20 : 70,
    focusOn: key,
    highlight: { kind: 'text' as const, target: key },
  }));
  const pacing: NonNullable<SceneOutline['pacing']> = {
    examples,
    explanationDepth: 'detailed',
    targetDurationSeconds: 110,
    focusOn: 'مقارنة',
    highlight: { kind: 'text', target: 'التدريبات' },
  };
  const parts = exerciseSections({ ...outline, pacing });
  const planned = { ...pacing, thinkingPauses: [{ kind: 'relationship' as const, decision: 'العلاقة' }] };
  expect(exerciseSections({ ...outline, pacing: planned })).toEqual([]);
  const split = exerciseSections({ ...outline, pacing: {
    ...pacing, thinkingPauses: [], examples: examples.map((item, i) => ({
      ...item, thinkingPauses: i === 1 ? planned.thinkingPauses : [],
    })),
  } });
  expect(split.map((o) => o.pacing!.examples[0]!.thinkingPauses)).toEqual([[], planned.thinkingPauses, []]);
  expect(parts).toHaveLength(3);
  parts.forEach((part, i) => {
    const { targetDurationSeconds, explanationDepth, focusOn, highlight } = examples[i]!;
    expect(part.pacing).toEqual({
      targetDurationSeconds,
      explanationDepth,
      focusOn,
      highlight,
      examples: [examples[i]],
    });
  });
  expect(
    exerciseSections({ ...outline, pacing: { ...pacing, examples: examples.slice(1) } }),
  ).toEqual([]);
});
