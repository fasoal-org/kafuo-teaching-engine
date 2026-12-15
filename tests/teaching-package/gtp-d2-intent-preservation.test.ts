/**
 * GTP Fix Plan V1.1 D2 (teaching-intent preservation, audit GT-07): the existing lexical
 * check (`droppedIntentIds`) is the structural detector on every re-write path of the
 * development Teaching Model (g5.v16). A regenerated slide or narration that no longer
 * voices the slide's tagged question or thread carries a blocking `INTENT_DROPPED`; one
 * that voices it again clears it. Pinned g5.v15 is untouched. Spies at the writer
 * boundary, no model call.
 */
import { describe, expect, it, vi } from 'vitest';

import type { SceneOutline } from '@openmaic/generation';

import type { AppDocumentOutline, AppStage } from '@/lib/document-store/persistence-types';
import { sceneMaterialFingerprint } from '@/lib/server/teaching-package/alignment';
import { insertOneScene } from '@/lib/server/teaching-package/insert-one-scene';
import {
  INTENT_DROPPED,
  INTENT_DROPPED_AFTER_FIX,
  droppedIntentIds,
  intentDroppedAfterFixIssue,
  intentDroppedIssue,
  intentLabelText,
} from '@/lib/server/teaching-package/intent-preservation';
import { slidesNeedingRegeneration } from '@/lib/server/teaching-package/lifecycle';
import { generationIssueFindings } from '@/lib/server/teaching-package/package-review';
import { teacherOnlyReason } from '@/lib/server/teaching-package/package-review-fix-loop';
import { reviewSlidesOf } from '@/lib/server/teaching-package/package-review-input';
import { seedRefixFindings } from '@/lib/server/teaching-package/package-review-refix';
import type { StoredFinding } from '@/lib/server/teaching-package/package-review-store';
import { regenerateOneScene } from '@/lib/server/teaching-package/regenerate-one-scene';
import type { AppScene } from '@/lib/types/stage';
import { makeSlideScene } from '../agent-runtime/_stage-fixtures';

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const STAGE = 'stage-d2';
const stage = {
  id: STAGE,
  name: 'Stage',
  createdAt: 1,
  updatedAt: 1,
  language: 'ar',
  subjectCode: 'PHYSICS',
} as unknown as AppStage;

const governed = (version: string) => ({
  flowContext: {
    teachingModelKey: 'g5',
    teachingModelVersion: version,
    stageKey: 'outcome_check_understanding',
    flowIndex: 2,
    instructions: 'Check the idea.',
  } as never,
  resolvedSkills: [],
  teachingModel: { key: 'g5', version },
});

/** p1 opens Q1; p2 carries the thread T1 ("the rolling ball"). */
const PLAN: SceneOutline[] = [
  {
    id: 'p1',
    type: 'slide',
    order: 1,
    title: 'Opening',
    description: 'Open. [open Q1: why does the ball slow down?]',
    keyPoints: ['friction'],
  },
  {
    id: 'p2',
    type: 'slide',
    order: 2,
    title: 'Friction',
    description: 'Explain friction. [thread T1: the rolling ball]',
    keyPoints: ['friction opposes motion'],
    slideType: 'content',
    contentRole: 'explanation',
    contentKind: 'concept',
  },
] as unknown as SceneOutline[];

const snapshot = { outlines: PLAN, createdAt: 1, updatedAt: 1 } as unknown as AppDocumentOutline;

const KEPT = 'Friction slows the rolling ball.';
const LOST = 'Friction is a force between surfaces.';

function scenes(secondNarration: string, flagged = false): AppScene[] {
  return PLAN.map((outline, index) => ({
    id: `s${index + 1}`,
    stageId: STAGE,
    outlineId: outline.id,
    order: index + 1,
    title: outline.title,
    type: 'slide',
    createdAt: 1,
    updatedAt: 1,
    content: {
      type: 'slide',
      ...(outline.contentRole
        ? { contentRole: outline.contentRole, contentKind: outline.contentKind }
        : {}),
      canvas: { id: `c${index}`, type: 'content', elements: [], viewportSize: 1000 },
    },
    actions: [
      {
        id: `a${index}`,
        type: 'speech',
        text: index === 1 ? secondNarration : 'Look at the ball.',
      },
    ],
    ...(index === 1 && flagged ? { generationIssues: [intentDroppedIssue(['T1'])] } : {}),
  })) as unknown as AppScene[];
}

async function regenerate(options: {
  version: string;
  before: string;
  after: string;
  flagged?: boolean;
  narrationOnly?: boolean;
  intentAfterFix?: boolean;
}) {
  const all = scenes(options.before, options.flagged);
  const result = await regenerateOneScene({
    scene: all[1]!,
    scenes: all,
    stage,
    outlineSnapshot: snapshot,
    instruction: 'Rewrite the slide',
    teachingModel: { key: 'g5', version: options.version },
    governed: governed(options.version),
    aiCallFor: () => async () => '',
    registerPolicy: null,
    refuseFallbackActions: true,
    ...(options.narrationOnly ? { narrationOnly: true } : {}),
    ...(options.intentAfterFix ? { intentAfterFix: true } : {}),
    generateContent: vi.fn(async () => ({
      elements: [
        {
          id: 'text-1',
          type: 'text',
          content: '<p>Friction</p>',
          left: 10,
          top: 10,
          width: 300,
          height: 50,
          rotate: 0,
          defaultFontName: 'Inter',
          defaultColor: '#111111',
        },
      ],
    })) as never,
    generateActions: vi.fn(async () => [
      { id: 'n1', type: 'speech', text: options.after },
    ]) as never,
    now: () => 42,
  });
  if (!result.ok) throw new Error(JSON.stringify(result));
  return (result.scene.generationIssues ?? []).filter(
    (issue) => issue.code === INTENT_DROPPED || issue.code === INTENT_DROPPED_AFTER_FIX,
  );
}

describe('GTP V1.1 D2: a kept INTENT_DROPPED is a must-fix G1 for the fix loop', () => {
  it('the package review turns the mark into one G1 finding on its slide', () => {
    const all = scenes(LOST, true);
    const findings = generationIssueFindings(all, reviewSlidesOf(all));
    expect(findings.map((finding) => [finding.targetId, finding.check, finding.status])).toEqual([
      ['s2', 'G1', 'open'],
    ]);
  });

  it('a marked quiz blocks Submit and is a G1 too (no slide-only filter)', () => {
    const quiz = {
      id: 'sq',
      stageId: STAGE,
      outlineId: 'p3',
      order: 3,
      title: 'Check',
      type: 'quiz',
      createdAt: 1,
      updatedAt: 1,
      content: { type: 'quiz', questions: [{ id: 'q1', type: 'single', question: 'old' }] },
      actions: [{ id: 'aq', type: 'speech', text: 'Answer.' }],
      generationIssues: [intentDroppedIssue(['Q1'])],
    } as unknown as AppScene;
    const all = [...scenes(KEPT), quiz];
    expect(slidesNeedingRegeneration(all)).toEqual([
      { position: 3, title: 'Check', codes: [INTENT_DROPPED] },
    ]);
    const findings = generationIssueFindings(all, reviewSlidesOf(all));
    expect(findings.map((finding) => [finding.targetId, finding.check])).toEqual([['sq', 'G1']]);
  });

  it('D2-review B2: a narration a person fixed clears the mark at the gate and in the review (live word check)', () => {
    // The editor re-sends the cached mark; the narration now voices the thread.
    const fixed = scenes(KEPT, true);
    expect(fixed[1]!.generationIssues).toEqual([intentDroppedIssue(['T1'])]);
    expect(slidesNeedingRegeneration(fixed, PLAN)).toEqual([]);
    expect(generationIssueFindings(fixed, reviewSlidesOf(fixed), PLAN)).toEqual([]);
    // Still not voiced: the mark stays, at the gate and as a G1.
    const lost = scenes(LOST, true);
    expect(slidesNeedingRegeneration(lost, PLAN)).toEqual([
      { position: 2, title: 'Friction', codes: [INTENT_DROPPED] },
    ]);
    expect(generationIssueFindings(lost, reviewSlidesOf(lost), PLAN)).toHaveLength(1);
    // Nothing to check against (no plan, an untagged outline): fail closed, the mark stays.
    expect(slidesNeedingRegeneration(fixed)).toHaveLength(1);
    const untagged = PLAN.map((outline) => ({ ...outline, description: 'No tags.' }));
    expect(slidesNeedingRegeneration(fixed, untagged)).toHaveLength(1);
  });

  it('D2-rereview minor 1: a mark records the ids it names; the live clear looks at those ids only', () => {
    expect(intentDroppedIssue(['T1'])).toMatchObject({ intentIds: ['T1'] });
    expect(intentDroppedAfterFixIssue(['T1', 'Q5'])).toMatchObject({ intentIds: ['T1', 'Q5'] });
    // p2 also carries Q5 now; the narration voices T1 but not Q5.
    const plan = PLAN.map((outline) =>
      outline.id === 'p2'
        ? { ...outline, description: `${outline.description} [open Q5: where does heat go?]` }
        : outline,
    );
    const named = scenes(KEPT, true);
    expect(slidesNeedingRegeneration(named, plan)).toEqual([]);
    // A mark that names no ids (an older one): every tag counts -- fail closed.
    const unnamed = scenes(KEPT);
    unnamed[1] = {
      ...unnamed[1]!,
      generationIssues: [{ code: INTENT_DROPPED, message: 'T1' }],
    };
    expect(slidesNeedingRegeneration(unnamed, plan)).toHaveLength(1);
    // A mark naming an id the outline no longer tags: kept (nothing to check it against).
    const stale = scenes(KEPT);
    stale[1] = { ...stale[1]!, generationIssues: [intentDroppedIssue(['T9'])] };
    expect(slidesNeedingRegeneration(stale, plan)).toHaveLength(1);
  });

  it('D2-review B2: the note left after the one regeneration blocks nothing and is no G1', () => {
    const all = scenes(LOST);
    all[1] = { ...all[1]!, generationIssues: [intentDroppedAfterFixIssue(['T1'])] };
    expect(slidesNeedingRegeneration(all)).toEqual([]);
    expect(generationIssueFindings(all, reviewSlidesOf(all))).toEqual([]);
  });
});

describe('GTP V1.1 D2: the slide tags are the before-text of a narration with none', () => {
  it('lists the labels of the slide’s tagged questions and threads', () => {
    expect(intentLabelText(PLAN, 'p2')).toBe('the rolling ball');
    expect(intentLabelText(PLAN, 'p1')).toBe('why does the ball slow down?');
    expect(intentLabelText(PLAN, 'unknown')).toBe('');
  });
});

describe('GTP V1.1 D2-review B2: the intent word check ignores Arabic clitics (local)', () => {
  const ARABIC: Array<Pick<SceneOutline, 'id' | 'description'>> = [
    { id: 'a1', description: 'Opens. [thread T1: الكرة]' },
  ];
  const BEFORE = 'نلاحظ الكرة الآن';

  it.each([
    ['بالكرة'],
    ['وللكرة'],
    ['فالكرة'],
    ['والكرة'],
    ['كالكرة'],
    ['للكرة'],
    ['وبالكرة'],
    ['الكرة'],
    ['كرة'],
  ])('a narration that says «%s» keeps the thread «الكرة»', (word) => {
    expect(droppedIntentIds(ARABIC, 'a1', BEFORE, `نرى ${word} تتحرك`)).toEqual([]);
  });

  it('a different word that only shares a prefix letter is still a drop (كرة vs برة)', () => {
    const plan = [{ id: 'a1', description: 'Opens. [thread T1: كرة]' }];
    expect(droppedIntentIds(plan, 'a1', 'هذه كرة', 'هذه برة')).toEqual(['T1']);
  });

  it('a clitic-led word said before counts as said (the before side is lenient too)', () => {
    expect(droppedIntentIds(ARABIC, 'a1', 'نلاحظ بالكرة', 'نلاحظ شيئا آخر')).toEqual(['T1']);
  });

  it('a stem shorter than three letters is never matched (بحر is not حر)', () => {
    const plan = [{ id: 'a1', description: 'Opens. [thread T1: بحر]' }];
    expect(droppedIntentIds(plan, 'a1', 'هذا بحر', 'هذا حر')).toEqual(['T1']);
  });

  // D2-rereview M-A (reviewer probe): a label's own letters are never stripped as clitics,
  // and a bare narration word loses a clitic only when four letters or more remain.
  it.each([
    ['الكرة', 'نرى الكرة', 'الفكرة هنا بسيطة'],
    ['الكرة', 'نرى الكرة', 'نستخدم بكرة'],
    ['فكرة', 'هذه فكرة', 'هذه كرة'],
    ['كتلة', 'نقيس الكتلة', 'نصعد تلة'],
    ['البحار', 'نرى البحار', 'الجو حار'],
    ['وحدة', 'هذه وحدة', 'بحدة'],
    ['الطاقة', 'نرى الطاقة', 'هذه بطاقة'],
  ])('D2-rereview M-A: label «%s» said as «%s», then «%s» is a drop', (label, before, after) => {
    const plan = [{ id: 'a1', description: `Opens. [thread T1: ${label}]` }];
    expect(droppedIntentIds(plan, 'a1', before, after)).toEqual(['T1']);
  });

  it('D2-rereview M-A: a clitic before ال or لل is stripped freely; a long bare word loses one', () => {
    const plan = [{ id: 'a1', description: 'Opens. [thread T1: مغناطيس]' }];
    // «بمغناطيس»: a bare word, five letters remain after ب.
    expect(droppedIntentIds(plan, 'a1', 'هذا مغناطيس', 'نجذبه بمغناطيس')).toEqual([]);
    // A bare label is said by the definite form too.
    expect(droppedIntentIds(plan, 'a1', 'هذا مغناطيس', 'نرى المغناطيس')).toEqual([]);
  });
});

describe.each([
  ['whole slide', false],
  ['narration only', true],
])(
  'GTP V1.1 D2: %s regeneration keeps the slide’s teaching intent (g5.v16)',
  (_, narrationOnly) => {
    it('a regeneration that drops the thread is marked INTENT_DROPPED (blocking)', async () => {
      const issues = await regenerate({
        version: 'g5.v16',
        before: KEPT,
        after: LOST,
        narrationOnly,
      });
      expect(issues).toEqual([intentDroppedIssue(['T1'])]);
    });

    it('a regeneration that keeps the thread carries no mark, and clears an earlier one', async () => {
      expect(
        await regenerate({ version: 'g5.v16', before: KEPT, after: KEPT, narrationOnly }),
      ).toEqual([]);
      expect(
        await regenerate({
          version: 'g5.v16',
          before: LOST,
          after: KEPT,
          flagged: true,
          narrationOnly,
        }),
      ).toEqual([]);
    });

    it('D2-review B2: a slide already marked keeps a NOTE after its one regeneration, not a block', async () => {
      const issues = await regenerate({
        version: 'g5.v16',
        before: LOST,
        after: LOST,
        flagged: true,
        narrationOnly,
      });
      expect(issues).toEqual([intentDroppedAfterFixIssue(['T1'])]);
    });

    it('D2-review B2: a fix-loop regeneration that drops the thread writes the note at once', async () => {
      expect(
        await regenerate({
          version: 'g5.v16',
          before: KEPT,
          after: LOST,
          narrationOnly,
          intentAfterFix: true,
        }),
      ).toEqual([intentDroppedAfterFixIssue(['T1'])]);
    });

    it('D2-review B2: a later regeneration that voices the thread clears the note too', async () => {
      const all = scenes(LOST);
      all[1] = { ...all[1]!, generationIssues: [intentDroppedAfterFixIssue(['T1'])] };
      const result = await regenerateOneScene({
        scene: all[1],
        scenes: all,
        stage,
        outlineSnapshot: snapshot,
        instruction: 'Rewrite the slide',
        teachingModel: { key: 'g5', version: 'g5.v16' },
        governed: governed('g5.v16'),
        aiCallFor: () => async () => '',
        registerPolicy: null,
        refuseFallbackActions: true,
        narrationOnly: true,
        generateActions: vi.fn(async () => [{ id: 'n1', type: 'speech', text: KEPT }]) as never,
        now: () => 42,
      });
      if (!result.ok) throw new Error(JSON.stringify(result));
      expect(result.scene.generationIssues ?? []).toEqual([]);
    });

    it('g5.v15 (pinned): no intent check', async () => {
      expect(
        await regenerate({ version: 'g5.v15', before: KEPT, after: LOST, narrationOnly }),
      ).toEqual([]);
    });
  },
);

describe('GTP V1.1 D2-rereview M-C: a regeneration after an edit keeps the evidence (g5.v16)', () => {
  /** The slide as generated, with the generation baseline its run stamped. */
  const generated = (narration: string): AppScene[] => {
    const all = scenes(narration);
    const slide = all[1]!;
    all[1] = {
      ...slide,
      alignmentBaseline: {
        classification: 'instructional',
        fingerprint: sceneMaterialFingerprint(slide),
        establishedAt: 1,
        origin: 'generation',
      },
    } as AppScene;
    return all;
  };
  const regenerateFrom = async (all: AppScene[]) => {
    const result = await regenerateOneScene({
      scene: all[1]!,
      scenes: all,
      stage,
      outlineSnapshot: snapshot,
      instruction: 'Rewrite the narration',
      teachingModel: { key: 'g5', version: 'g5.v16' },
      governed: governed('g5.v16'),
      aiCallFor: () => async () => '',
      registerPolicy: null,
      refuseFallbackActions: true,
      narrationOnly: true,
      generateActions: vi.fn(async () => [{ id: 'n1', type: 'speech', text: LOST }]) as never,
      now: () => 42,
    });
    if (!result.ok) throw new Error(JSON.stringify(result));
    return (result.scene.generationIssues ?? []).map((issue) => issue.code);
  };

  it('a person edited the thread out, then regenerated: the tag labels are the before, so it is marked', async () => {
    const all = generated(KEPT);
    // The teacher's edit: the stored baseline no longer matches.
    all[1] = { ...all[1]!, actions: [{ id: 'e1', type: 'speech', text: LOST }] } as AppScene;
    expect(await regenerateFrom(all)).toEqual([INTENT_DROPPED]);
  });

  it('a slide as generated keeps the said-before rule: a thread it never voiced is not reported', async () => {
    expect(await regenerateFrom(generated(LOST))).toEqual([]);
  });
});

describe('GTP V1.1 D2: a quiz regeneration keeps the question it resolves (g5.v16)', () => {
  /** The quiz p3 resolves Q1 ("why does the ball slow down?"). */
  const QUIZ_PLAN = [
    PLAN[0]!,
    {
      id: 'p3',
      type: 'quiz',
      order: 2,
      title: 'Check',
      description: 'Check friction. [resolve Q1]',
      keyPoints: ['friction'],
      quizConfig: { questionCount: 1, difficulty: 'medium', questionTypes: ['single'] },
    },
  ] as unknown as SceneOutline[];

  async function regenerateQuiz(version: string, before: string, after: string) {
    const all = [
      scenes('unused')[0]!,
      {
        id: 's3',
        stageId: STAGE,
        outlineId: 'p3',
        order: 2,
        title: 'Check',
        type: 'quiz',
        createdAt: 1,
        updatedAt: 1,
        content: { type: 'quiz', questions: [{ id: 'q1', type: 'single', question: 'old' }] },
        actions: [{ id: 'aq', type: 'speech', text: before }],
      },
    ] as unknown as AppScene[];
    const result = await regenerateOneScene({
      scene: all[1]!,
      scenes: all,
      stage,
      outlineSnapshot: {
        outlines: QUIZ_PLAN,
        createdAt: 1,
        updatedAt: 1,
      } as unknown as AppDocumentOutline,
      instruction: 'Rewrite the check',
      teachingModel: { key: 'g5', version },
      governed: governed(version),
      aiCallFor: () => async () => '',
      registerPolicy: null,
      refuseFallbackActions: true,
      generateContent: vi.fn(async () => ({
        questions: [
          {
            id: 'q1',
            type: 'single',
            question: 'Which force opposes motion?',
            options: [
              { label: 'friction', value: 'A' },
              { label: 'gravity', value: 'B' },
            ],
            answer: ['A'],
          },
        ],
      })) as never,
      generateActions: vi.fn(async () => [{ id: 'n1', type: 'speech', text: after }]) as never,
      now: () => 42,
    });
    if (!result.ok) throw new Error(JSON.stringify(result));
    return (result.scene.generationIssues ?? []).filter((issue) => issue.code === INTENT_DROPPED);
  }

  it('a quiz narration that stops voicing the question is marked; one that keeps it is not', async () => {
    const asked = 'Now we know why the ball slows down.';
    expect(await regenerateQuiz('g5.v16', asked, 'Answer the question.')).toEqual([
      intentDroppedIssue(['Q1']),
    ]);
    expect(await regenerateQuiz('g5.v16', asked, asked)).toEqual([]);
    expect(await regenerateQuiz('g5.v15', asked, 'Answer the question.')).toEqual([]);
  });
});

describe('GTP V1.1 D2: an inserted slide voices the intents its outline tags (g5.v16)', () => {
  async function insert(version: string, description: string, narration: string) {
    const result = await insertOneScene({
      outline: {
        id: 'ins_new',
        type: 'slide',
        order: 2,
        title: 'Friction again',
        description,
        keyPoints: ['a'],
        slideType: 'content',
        contentRole: 'explanation',
        contentKind: 'concept',
        teachingStage: { key: 'explain', flowIndex: 1 },
        sourceContentUnitIds: ['u1'],
      } as unknown as SceneOutline,
      newSceneId: 'scene_new',
      scenes: [makeSlideScene('s1', STAGE, 1), makeSlideScene('s2', STAGE, 2)],
      stage,
      eligibleImages: [],
      aiCallFor: () => async () => '',
      registerPolicy: null,
      governed: governed(version),
      teachingModel: { key: 'g5', version },
      planOutlines: PLAN,
      generateContent: vi.fn(async () => ({
        elements: [
          {
            id: 'text-1',
            type: 'text',
            content: '<p>Friction</p>',
            left: 10,
            top: 10,
            width: 300,
            height: 50,
            rotate: 0,
            defaultFontName: 'Inter',
            defaultColor: '#111111',
          },
        ],
      })) as never,
      generateActions: vi.fn(async () => [{ id: 'a1', type: 'speech', text: narration }]) as never,
      now: () => 42,
    });
    if (!result.ok) throw new Error(JSON.stringify(result));
    return (result.scene.generationIssues ?? []).filter((issue) => issue.code === INTENT_DROPPED);
  }

  const TAGGED = 'brief [thread T9: the sliding sledge]';

  it('a tagged thread the new narration never voices is marked; voiced, it is not', async () => {
    expect(await insert('g5.v16', TAGGED, LOST)).toEqual([intentDroppedIssue(['T9'])]);
    expect(await insert('g5.v16', TAGGED, 'Watch the sliding sledge stop.')).toEqual([]);
  });

  it('an untagged inserted outline (the insertion planner writes no tags) has nothing to keep', async () => {
    expect(await insert('g5.v16', 'brief', LOST)).toEqual([]);
  });

  it('g5.v15 (pinned): no intent check', async () => {
    expect(await insert('g5.v15', TAGGED, LOST)).toEqual([]);
  });
});

describe('GTP V1.1 D2 follow-up: an open AP1 is a regenerable flagged slide', () => {
  const ap1 = (teacherReason: StoredFinding['teacherReason']): StoredFinding => ({
    id: 'f1',
    targetId: 's2',
    targetTitle: 'Friction',
    targetOrder: 2,
    check: 'AP1',
    severity: 'medium',
    bookEvidence: { quote: '', unitId: null },
    whatIsWrong: 'w',
    fixNote: 'answer the question',
    status: 'open',
    teacherReason,
  });

  it('the fix loop no longer routes AP1 to a teaching note', () => {
    const all = scenes(KEPT);
    expect(teacherOnlyReason(ap1(null), reviewSlidesOf(all))).toBeNull();
  });

  it('a press seeds it for one regeneration, a stored legacy teaching-note AP1 too', () => {
    const slides = reviewSlidesOf(scenes(KEPT));
    for (const reason of [null, 'TEACHING_NOTE'] as const) {
      const seed = seedRefixFindings([ap1(reason)], slides);
      expect(seed.sceneIds).toEqual(['s2']);
      expect(seed.findings[0]!.teacherReason).toBeNull();
    }
  });
});

it('allows a dialect note while retaining all mandatory approval blockers', () => {
  const all = scenes(KEPT);
  const note = { code: 'WHITEBOARD_DIALECT_NOTE', message: 'Review tone' };
  all[0]!.generationIssues = [note];
  expect(slidesNeedingRegeneration(all)).toEqual([]);
  expect(generationIssueFindings(all, reviewSlidesOf(all))).toEqual([]);
  all[0]!.generationIssues = [
    note,
    { code: 'WHITEBOARD_REGISTER_REVIEW', message: 'Review register' },
  ];
  expect(slidesNeedingRegeneration(all)[0]?.codes).toEqual(['WHITEBOARD_REGISTER_REVIEW']);
});
