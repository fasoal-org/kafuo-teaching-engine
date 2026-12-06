/**
 * GTP DG4-WP6 T1–T3: measured durations (provenance field, version-gated writer), the
 * flagged proportional anchor mapper, and the split-at-cue generation option (code only,
 * selectable on no version today).
 */
import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

// GT-10 (E-review minor): the authored-cue step, spied, so the pin below counts its calls.
const authoredCueCalls = vi.hoisted(() => ({ count: 0 }));
vi.mock('@/lib/choreography/authored-cues', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/choreography/authored-cues')>();
  return {
    ...actual,
    placeAuthoredCues: (...args: Parameters<typeof actual.placeAuthoredCues>) => {
      authoredCueCalls.count += 1;
      return actual.placeAuthoredCues(...args);
    },
  };
});

import type { Action, SpeechAction } from '@openmaic/dsl';
import { anchorOffsetMs, isWellFormedAnchor } from '@/lib/choreography/speech-anchor';
import { splitSpeechAtCues, wordBoundariesOf } from '@/lib/choreography/split-at-cue';
import {
  DEVELOPMENT_VISUAL_MODEL_VERSIONS,
  allowsDevelopmentVisualActions,
  recordsMeasuredSpeechDuration,
  screenDevelopmentVisualActions,
  splitAtCueSelectable,
  withMeasuredDuration,
} from '@/lib/server/teaching-package/development-visual-actions';

const PINNED = [
  'g5.v1',
  'g5.v2',
  'g5.v3',
  'g5.v4',
  'g5.v5',
  'g5.v6',
  'g5.v7',
  'g5.v8',
  'g5.v9',
  'g5.v10',
  'g5.v11',
  'g5.v12',
  'g5.v13',
  'g5.v14',
  'g5.v15',
];

describe('version gate (versions are the switch; g5.v16 only, owner batch e-22)', () => {
  it('g5.v16 generates the DG4 additions; g5.v1–g5.v15 never join the set', () => {
    expect([...DEVELOPMENT_VISUAL_MODEL_VERSIONS]).toEqual(['g5.v16']);
    for (const version of PINNED)
      expect(DEVELOPMENT_VISUAL_MODEL_VERSIONS.has(version)).toBe(false);
    const development = { key: 'g5', version: 'g5.v16' };
    expect(allowsDevelopmentVisualActions(development)).toBe(true);
    expect(recordsMeasuredSpeechDuration(development)).toBe(true);
    expect(splitAtCueSelectable(development)).toBe(true);
  });

  it('no pinned or unknown version generates any DG4 addition', () => {
    for (const version of [...PINNED, 'g5.v17', '', 'unknown']) {
      const model = { key: 'g5', version };
      expect(allowsDevelopmentVisualActions(model)).toBe(false);
      expect(recordsMeasuredSpeechDuration(model)).toBe(false);
      expect(splitAtCueSelectable(model)).toBe(false);
    }
    expect(allowsDevelopmentVisualActions(null)).toBe(false);
    expect(allowsDevelopmentVisualActions(undefined)).toBe(false);
  });
});

describe('measured durations (T1)', () => {
  const provenance = { fingerprint: 'fp1:x', providerId: 'p', modelId: 'm', voice: 'v' };

  it('adds the rounded duration in ms to the provenance (a copy)', () => {
    const out = withMeasuredDuration(provenance as never, 12.3456);
    expect(out).toEqual({ ...provenance, measuredDurationMs: 12346 });
    expect(out).not.toBe(provenance);
  });

  it('keeps the SAME provenance when there is no usable duration', () => {
    for (const duration of [null, undefined, Number.NaN, 0, -1]) {
      expect(withMeasuredDuration(provenance as never, duration)).toBe(provenance);
    }
    expect(withMeasuredDuration(undefined, 3)).toBeUndefined();
  });
});

const speech = (text: string, measuredDurationMs?: number): SpeechAction =>
  ({
    id: 's',
    type: 'speech',
    text,
    ...(measuredDurationMs === undefined
      ? {}
      : { audioProvenance: { measuredDurationMs } as SpeechAction['audioProvenance'] }),
  }) as SpeechAction;

describe('proportional anchor mapper (T2, the flagged fallback rung)', () => {
  it('maps a text offset proportionally over the measured duration, flagged', () => {
    expect(anchorOffsetMs(speech('0123456789', 10000), 5)).toEqual({
      offsetMs: 5000,
      method: 'proportional',
      flagged: true,
    });
  });

  it('never lands past the end of the segment', () => {
    expect(anchorOffsetMs(speech('0123456789', 10000), 10).offsetMs).toBe(9999);
    expect(anchorOffsetMs(speech('0123456789', 10000), 999).offsetMs).toBe(9999);
  });

  it("stays at the segment start without a measured duration (today's behaviour)", () => {
    for (const s of [speech('0123456789'), speech('', 1000)]) {
      expect(anchorOffsetMs(s, 5)).toEqual({
        offsetMs: 0,
        method: 'segment-start',
        flagged: false,
      });
    }
    expect(anchorOffsetMs(speech('0123456789', 10000), 0).method).toBe('segment-start');
  });

  it('checks the anchor shape', () => {
    expect(isWellFormedAnchor({ speechActionId: 's', textOffset: 3 })).toBe(true);
    for (const bad of [
      null,
      { speechActionId: '', textOffset: 1 },
      { speechActionId: 's', textOffset: 1.5 },
      { speechActionId: 's', textOffset: -1 },
    ]) {
      expect(isWellFormedAnchor(bad)).toBe(false);
    }
  });
});

describe('split at cue (T3, code only)', () => {
  const TEXT = 'نبدأ بالميل $m = 2$ ثم نشوف المقطع 1 000 مرة وبعدها نرسم المستقيم.';

  it('splits only at whitespace outside math and never between two digits', () => {
    const boundaries = wordBoundariesOf(TEXT);
    const inMath = TEXT.indexOf('$m = 2$');
    const thousand = TEXT.indexOf('1 000');
    expect(boundaries.some((b) => b > inMath && b < inMath + 7)).toBe(false);
    expect(boundaries).not.toContain(thousand + 1);
    for (const b of boundaries) expect(TEXT[b]).toMatch(/\s/);
  });

  it('moves each anchored cue to a part boundary, drops its anchor, loses no character', () => {
    const cueAt = TEXT.indexOf('ثم');
    const lineAt = TEXT.indexOf('نرسم');
    const actions = [
      {
        id: 'sp',
        type: 'spotlight',
        elementId: 'el-m',
        anchor: { speechActionId: 's1', textOffset: cueAt },
      },
      { id: 's1', type: 'speech', text: TEXT, voice: 'v1' },
      {
        id: 'la',
        type: 'laser',
        elementId: 'el-line',
        anchor: { speechActionId: 's1', textOffset: lineAt },
      },
      { id: 'tail', type: 'speech', text: 'انتهينا.' },
    ] as Action[];
    const out = splitSpeechAtCues(actions);
    expect(out.splitSpeeches).toBe(1);
    expect(out.movedCues).toBe(2);
    expect(out.skipped).toEqual([]);
    expect(out.actions.map((a) => a.id)).toEqual([
      's1',
      'sp',
      's1__cue1',
      'la',
      's1__cue2',
      'tail',
    ]);
    const parts = out.actions.filter(
      (a): a is SpeechAction => a.type === 'speech' && a.id.startsWith('s1'),
    );
    expect(parts.map((p) => p.text).join('')).toBe(TEXT);
    expect(parts.every((p) => p.voice === 'v1')).toBe(true);
    expect(parts[1]!.text.startsWith('ثم')).toBe(true);
    expect(parts[2]!.text.startsWith('نرسم')).toBe(true);
    for (const a of out.actions) expect('anchor' in a).toBe(false);
  });

  it('never splits a speech that already has audio, and reports what it skips', () => {
    const actions = [
      {
        id: 'sp',
        type: 'spotlight',
        elementId: 'e',
        anchor: { speechActionId: 's1', textOffset: 5 },
      },
      { id: 's1', type: 'speech', text: 'كلمة كلمة كلمة', audioId: 'a1' },
      {
        id: 'la',
        type: 'laser',
        elementId: 'e',
        anchor: { speechActionId: 'gone', textOffset: 2 },
      },
      {
        id: 'sp2',
        type: 'spotlight',
        elementId: 'e',
        anchor: { speechActionId: 's2', textOffset: 0 },
      },
      { id: 's2', type: 'speech', text: 'نص' },
    ] as Action[];
    const out = splitSpeechAtCues(actions);
    expect(out.actions).toEqual(actions);
    expect(out.skipped.map((s) => [s.actionId, s.reason])).toEqual([
      ['sp', 'speech_has_audio'],
      ['la', 'speech_not_found'],
      ['sp2', 'offset_at_edge'],
    ]);
  });

  it('is the identity for a scene without anchors', () => {
    const actions = [
      { id: 'sp', type: 'spotlight', elementId: 'e' },
      { id: 's', type: 'speech', text: 'نص عادي' },
    ] as Action[];
    expect(splitSpeechAtCues(actions).actions).toEqual(actions);
  });
});

/**
 * GT-10: split at cue and the proportional anchor mapper are intentionally dormant.
 * - Lead decision Q7 (run log R-310): speech anchors stay out of the prompt (anchor ids are
 *   minted after generation), so split at cue in generation is code only, not built.
 * - R-230: engine timing of anchors is not wired (the proportional rung missed the window).
 * This pins that no generation, server, playback or client path calls them; wiring either
 * is a later, separately approved task, never a side effect.
 */
describe('GT-10: the cue helpers have no live caller (Q7, R-230)', () => {
  const ROOT = path.resolve(__dirname, '../..');
  const HELPER_FILES = new Set([
    'lib/choreography/split-at-cue.ts',
    'lib/choreography/speech-anchor.ts',
    // The version gate defines `splitAtCueSelectable`; it is the definition, not a caller.
    'lib/server/teaching-package/development-visual-actions.ts',
  ]);
  // `isWellFormedAnchor` (speech-anchor.ts) is live on purpose: the action validator checks
  // an anchor's shape (action-validation.ts). Only the timing helpers are dormant.
  const DORMANT = [
    /\bsplitSpeechAtCues\b/,
    /\bwordBoundariesOf\b/,
    /\banchorOffsetMs\b/,
    /\bmeasuredDurationMsOf\b/,
    /\bsplitAtCueSelectable\b/,
    /choreography\/split-at-cue/,
  ];
  const sources = (dir: string): string[] =>
    fs
      .readdirSync(path.join(ROOT, dir), { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.(ts|tsx|mts|js|mjs)$/.test(file))
      .map((file) => path.join(dir, file).split(path.sep).join('/'))
      .filter((file) => !/(^|\/)(node_modules|dist|__tests__)\//.test(file))
      .filter((file) => !/\.(test|spec)\.[cm]?[jt]sx?$/.test(file));

  it('no source under lib, app, components or the packages imports or calls them', () => {
    const packages = fs
      .readdirSync(path.join(ROOT, 'packages/@openmaic'))
      .map((name) => `packages/@openmaic/${name}/src`)
      .filter((dir) => fs.existsSync(path.join(ROOT, dir)));
    const scanned = ['lib', 'app', 'components', ...packages].flatMap(sources);
    expect(scanned.length).toBeGreaterThan(100);
    const callers = scanned
      .filter((file) => !HELPER_FILES.has(file))
      .filter((file) => {
        const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
        return DORMANT.some((pattern) => pattern.test(text));
      });
    // EXPECTATION CHANGED (GTP fix-plan V1.1 E3, plan §5 E3 overturns Q7 for g5.v16): exactly
    // one caller of the split helpers, the capped authored-cue step the g5.v16 generation
    // screen runs before TTS. The proportional mapper stays dormant (next test).
    expect(callers).toEqual(['lib/choreography/authored-cues.ts']);
    const authoredCues = fs.readFileSync(
      path.join(ROOT, 'lib/choreography/authored-cues.ts'),
      'utf8',
    );
    expect(/\bsplitSpeechAtCues\b/.test(authoredCues)).toBe(true);
  });

  it('the proportional anchor mapper (R-230) still has no caller anywhere', () => {
    const packages = fs
      .readdirSync(path.join(ROOT, 'packages/@openmaic'))
      .map((name) => `packages/@openmaic/${name}/src`)
      .filter((dir) => fs.existsSync(path.join(ROOT, dir)));
    const scanned = ['lib', 'app', 'components', ...packages].flatMap(sources);
    const callers = scanned
      .filter((file) => file !== 'lib/choreography/speech-anchor.ts')
      .filter((file) =>
        /\banchorOffsetMs\b|\bmeasuredDurationMsOf\b/.test(
          fs.readFileSync(path.join(ROOT, file), 'utf8'),
        ),
      );
    expect(callers).toEqual([]);
  });

  // E-review minor: `placeAuthoredCues` runs only on the g5.v16 branch of the generation
  // screen. Static: one source names it; behavioural: the screen calls it for g5.v16 only.
  it('placeAuthoredCues is reached only from the g5.v16 branch of the generation screen', () => {
    const packages = fs
      .readdirSync(path.join(ROOT, 'packages/@openmaic'))
      .map((name) => `packages/@openmaic/${name}/src`)
      .filter((dir) => fs.existsSync(path.join(ROOT, dir)));
    const scanned = ['lib', 'app', 'components', ...packages].flatMap(sources);
    const callers = scanned
      .filter((file) => file !== 'lib/choreography/authored-cues.ts')
      .filter((file) =>
        /\bplaceAuthoredCues\b|choreography\/authored-cues/.test(
          fs.readFileSync(path.join(ROOT, file), 'utf8'),
        ),
      );
    expect(callers).toEqual(['lib/server/teaching-package/development-visual-actions.ts']);

    const anchored = () => ({
      actions: [
        { id: 'm1', type: 'annotate', elementId: 'e1', mark: 'underline', anchor: { text: 'b' } },
        { id: 's1', type: 'speech', text: 'a b' },
      ] as unknown as Action[],
    });
    const models = [
      null,
      undefined,
      { key: 'g5', version: null },
      ...PINNED.map((version) => ({ key: 'g5', version })),
    ];
    authoredCueCalls.count = 0;
    for (const model of models) screenDevelopmentVisualActions(anchored(), model);
    expect(authoredCueCalls.count).toBe(0);
    screenDevelopmentVisualActions(anchored(), { key: 'g5', version: 'g5.v16' });
    expect(authoredCueCalls.count).toBe(1);
  });
});
