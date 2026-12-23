// Planner V3 (22 Dec 2026): the guidance blocks a lesson gets from its approved metadata, and
// the whole guidance whenever the metadata is absent, unsure, or not proved to be about the
// approved text of today.
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { acquireNormalizedContentResource } from '@/lib/server/teaching-package/normalized-content-resource';
import {
  MATH_PLANNER_CORE_FLAGS,
  MATH_PLANNER_GUIDANCE_FLAGS,
  MATH_PLANNER_TOPIC_FLAGS,
  MATH_PLANNER_V3,
  buildMathPlannerPrompt,
  loadPrompt,
} from '@openmaic/generation';
import { mathLesson } from '../fixtures/math-planner-lesson';
import {
  continueMathGuidance,
  guidanceStillCurrent,
  mathGuidanceSourcesOf,
  parseMathGuidance,
  restoreMathGuidance,
  selectMathGuidance,
  type MathGuidanceSelection,
  type MathGuidanceUnit,
} from '@/lib/server/teaching-package/math-planner-guidance';

const ALL = [...MATH_PLANNER_GUIDANCE_FLAGS];
const textOf = (id: string) => `نص الوحدة ${id}`;
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const revisionOf = (id: string, change: object = {}) => ({
  contentUnitId: id,
  contentRevisionId: 'rev-1',
  approvedSnapshotId: 'snap-1',
  normalizedTextSha256: sha256(textOf(id)),
  ...change,
});
/** A unit of the export, with `mathGuidance` as given. */
const unit = (id: string, mathGuidance?: unknown, source: object = {}): MathGuidanceUnit => ({
  id,
  guidanceSource: {
    contentRevisionId: 'rev-1',
    approvedSnapshotId: 'snap-1',
    normalizedText: textOf(id),
    ...source,
  },
  ...(mathGuidance === undefined ? {} : { mathGuidance }),
});
const matched = (id: string, ...tags: string[]) =>
  unit(id, { status: 'matched', tags, revision: revisionOf(id) });
const none = (id: string) => unit(id, { status: 'none', tags: [], revision: revisionOf(id) });
const flagsOf = ({ guidance }: MathGuidanceSelection) => ALL.filter((flag) => guidance[flag]);
const on = (units: readonly MathGuidanceUnit[]) => flagsOf(selectMathGuidance(units));

describe('selectMathGuidance', () => {
  it('joins the tags of every unit, whatever the order or the repetition across units', () => {
    const units = [
      matched('1', 'useDefinitions', 'useNumberPatterns'),
      none('2'),
      matched('3', 'useProof', 'useDefinitions'),
    ];
    const frozen = structuredClone(units);
    expect(on(units)).toEqual(['useDefinitions', 'useProof', 'useNumberPatterns']);
    expect(selectMathGuidance([...units].reverse())).toEqual(selectMathGuidance(units));
    expect(units).toEqual(frozen);
    expect(selectMathGuidance(units).record).toMatchObject({
      basis: 'classified',
      knownTags: ['useDefinitions', 'useProof', 'useNumberPatterns'],
      uncertainUnits: [],
    });
  });

  it.each(MATH_PLANNER_GUIDANCE_FLAGS)('selects %s on its own tag', (flag) => {
    const core = (MATH_PLANNER_CORE_FLAGS as readonly string[]).includes(flag);
    expect(on([matched('1', flag)])).toEqual(core ? [flag] : [...MATH_PLANNER_CORE_FLAGS, flag]);
  });

  it('gives an untagged lesson every block and says it is a fallback', () => {
    expect(on([{ id: '1' }, { id: '2' }])).toEqual(ALL);
    expect(on([])).toEqual(ALL);
    expect(selectMathGuidance([{ id: '2' }, { id: '1' }]).record).toMatchObject({
      basis: 'fallback',
      knownTags: [],
      uncertainUnits: [
        { unitId: '1', reason: 'missing' },
        { unitId: '2', reason: 'missing' },
      ],
    });
  });

  it.each([
    ['one missing unit', undefined, 'missing'],
    ['an unsure unit', { status: 'unknown', tags: ['useGeometry'] }, 'unknown'],
    ['an unknown tag', { status: 'matched', tags: ['useAlgebra'] }, 'invalid'],
    ['a tag twice in one answer', { status: 'matched', tags: ['useProof', 'useProof'] }, 'invalid'],
    ['a confirmed match with no tag', { status: 'matched', tags: [] }, 'invalid'],
    ['a confirmed none with a tag', { status: 'none', tags: ['useProof'] }, 'invalid'],
    ['the policy header as a tag', { status: 'matched', tags: ['hasTopicRules'] }, 'invalid'],
    ['a stranger field', { status: 'none', tags: [], note: 'x' }, 'invalid'],
    ['a string', 'useProof', 'invalid'],
    ['a number JSON cannot write', { status: 'none', tags: [], size: Infinity }, 'invalid'],
  ])('keeps every block for %s beside a classified one', (_name, mathGuidance, reason) => {
    const units = [matched('1', 'useFormulas'), unit('2', mathGuidance)];
    expect(on(units)).toEqual(ALL);
    const { record } = selectMathGuidance(units);
    expect(record.basis).toBe('fallback');
    expect(record.uncertainUnits).toEqual([{ unitId: '2', reason }]);
    expect(record.knownTags).toContain('useFormulas');
    // An answer that breaks the shape confirms nothing.
    expect(record.knownTags).not.toContain('useProof');
  });

  it('turns the topic rules off only for a fully classified lesson without a topic', () => {
    const { guidance } = selectMathGuidance([matched('1', 'useFormulas'), none('2')]);
    expect(MATH_PLANNER_TOPIC_FLAGS.some((flag) => guidance[flag])).toBe(false);
    // Nothing at all applies: the seven core blocks stay, as a recorded safeguard.
    expect(on([none('1')])).toEqual([...MATH_PLANNER_CORE_FLAGS]);
    expect(selectMathGuidance([none('1')]).record.coreSafeguard).toBe(true);
  });
});

describe('a unit that is listed twice', () => {
  // The manifest reader refuses a repeated id. This holds for a caller that builds its own list.
  it.each<[string, MathGuidanceUnit[], string[]]>([
    ['two answers that differ', [matched('1', 'useProof'), none('1')], ['useProof']],
    ['an answer and none', [matched('1', 'useProof'), unit('1')], ['useProof']],
    ['none and an answer', [unit('1'), matched('1', 'useProof')], ['useProof']],
    ['the same answer', [none('1'), none('1')], []],
    [
      'another text under the id',
      [none('1'), unit('1', none('1').mathGuidance, { normalizedText: 'x' })],
      [],
    ],
  ])('keeps every block for %s', (_name, units, knownTags) => {
    expect(on([...units, matched('2', 'useFormulas')])).toEqual(ALL);
    const { record } = selectMathGuidance(units);
    expect(record).toMatchObject({
      basis: 'fallback',
      knownTags,
      uncertainUnits: [{ unitId: '1', reason: 'duplicate' }],
    });
  });
});

describe('the System message of a lesson', () => {
  const template = loadPrompt(MATH_PLANNER_V3)!.systemPrompt;
  /** The words of each guidance block, as the approved System message prints them. */
  const blocks = ALL.map(
    (flag) =>
      [
        flag,
        new RegExp(`\\{\\{#if ${flag}\\}\\}([\\s\\S]*?)\\{\\{/if\\}\\}`).exec(template)![1]!.trim(),
      ] as const,
  );
  const printed = (mathGuidance?: (id: string) => unknown) => {
    const { input } = mathLesson({ ...(mathGuidance ? { mathGuidance } : {}) }).projection;
    const { system } = buildMathPlannerPrompt(input, {
      authoritativeLanguageDirective: 'اشرح بالعربية.',
      skillPolicyText: '0. stage="lesson_opener"',
      sacredText: undefined,
      attachedFigures: [],
      maxSourceChars: 50_000,
    });
    return blocks.filter(([, words]) => system.includes(words)).map(([flag]) => flag);
  };

  it.each<[string, ((id: string) => unknown) | undefined]>([
    ['no classification at all', undefined],
    ['a classification nothing proves current', () => ({ status: 'none', tags: [] })],
    ['an unsure one', () => ({ status: 'unknown', tags: ['useGeometry'] })],
    ['one unit left out', (id) => (id === 'rule-1' ? undefined : none(id).mathGuidance)],
    ['one for another revision', (id) => matched(`old-${id}`, 'useProof').mathGuidance],
  ])('prints all 17 blocks with %s', (_name, mathGuidance) => {
    expect(new Set(blocks.map(([, words]) => words)).size).toBe(17);
    expect(printed(mathGuidance)).toEqual(ALL);
  });
});

describe('an answer that is not proved to be about the unit of today', () => {
  const bare = { status: 'none', tags: [] };
  const claimed = (change: object) => ({ ...bare, revision: revisionOf('2', change) });

  it.each([
    ['the two proposed fields alone', bare, {}, 'unbound'],
    ['an export with no snapshot id', claimed({}), { approvedSnapshotId: null }, 'unbound'],
    ['an export with no revision id', claimed({}), { contentRevisionId: null }, 'unbound'],
    ['another content revision', claimed({ contentRevisionId: 'rev-0' }), {}, 'stale'],
    ['another approved snapshot', claimed({ approvedSnapshotId: 'snap-0' }), {}, 'stale'],
    ['another unit', claimed({ contentUnitId: '1' }), {}, 'stale'],
    ['a text that changed since', claimed({}), { normalizedText: 'نص مصحح' }, 'stale'],
  ])('never leaves a block out: %s', (_name, mathGuidance, source, reason) => {
    const units = [matched('1', 'useFormulas'), unit('2', mathGuidance, source)];
    expect(on(units)).toEqual(ALL);
    expect(selectMathGuidance(units).record.uncertainUnits).toEqual([{ unitId: '2', reason }]);
  });

  it('is unbound when nothing says what the export holds', () => {
    const { mathGuidance } = matched('1', 'useProof');
    const { record } = selectMathGuidance([{ id: '1', mathGuidance, text: textOf('1') }]);
    expect(record).toMatchObject({
      basis: 'fallback',
      uncertainUnits: [{ unitId: '1', reason: 'unbound' }],
    });
  });

  it('keeps its confirmed tags', () => {
    const { record } = selectMathGuidance([
      unit('1', { status: 'matched', tags: ['useProof'] }),
      unit('2', { status: 'matched', tags: ['useGeometry'], revision: revisionOf('1') }),
    ]);
    expect(record.knownTags).toEqual(['useGeometry', 'useProof']);
  });

  it('reads the facts to compare with from the export itself', () => {
    const sources = mathGuidanceSourcesOf({
      contentRevisionId: 'rev-1',
      contentUnits: [
        { id: '1', approvedSnapshotId: 'snap-1', normalizedText: textOf('1') },
        { id: '2' },
      ],
    });
    const { mathGuidance } = matched('1', 'useProof');
    expect(on([{ id: '1', mathGuidance, guidanceSource: sources.get('1') }])).toEqual(['useProof']);
    expect(sources.get('2')).toEqual({
      contentRevisionId: 'rev-1',
      approvedSnapshotId: null,
      normalizedText: null,
    });
  });
});

describe('a run that takes over an earlier one', () => {
  const units = [matched('1', 'useFormulas'), none('2')];
  const first = selectMathGuidance(units);
  /** What the snapshot column gives back: the same values, the keys in another order. */
  const stored = (record: unknown) =>
    JSON.parse(JSON.stringify(record), (_key, value) =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).reverse())
        : value,
    ) as unknown;

  it('pins digests and ids, never the text or the raw answer', () => {
    expect(first.record.evidence).toEqual([
      {
        unitId: '1',
        text: sha256(textOf('1')),
        metadata: expect.stringMatching(/^[0-9a-f]{64}$/),
        revision: { contentRevisionId: 'rev-1', approvedSnapshotId: 'snap-1' },
      },
      expect.objectContaining({ unitId: '2' }),
    ]);
    expect(selectMathGuidance([{ id: '1', text: 'x' }]).record.evidence[0]).toMatchObject({
      text: sha256('x'),
      metadata: null,
    });
    expect(JSON.stringify(first.record)).not.toContain('نص');
  });

  it('reuses the selection while the evidence is the same', () => {
    const record = stored(first.record);
    expect(guidanceStillCurrent(record, [...units].reverse())).toBe(true);
    expect(restoreMathGuidance(record, units)).toEqual(first);
    // The seven core blocks kept without a tag come back as well.
    const safeguarded = selectMathGuidance([none('1')]);
    expect(restoreMathGuidance(stored(safeguarded.record), [none('1')])).toEqual(safeguarded);
  });

  it.each([
    [
      'the text',
      [matched('1', 'useFormulas'), unit('2', none('2').mathGuidance, { normalizedText: 'x' })],
    ],
    ['the snapshot', [units[0]!, unit('2', none('2').mathGuidance, { approvedSnapshotId: 's' })]],
    ['the answer', [units[0]!, matched('2', 'useProof')]],
    ['a unit that is gone', [units[0]!]],
    ['a unit that is new', [...units, none('3')]],
  ])('does not call it current after a change of %s', (_name, changed) => {
    expect(guidanceStillCurrent(first.record, changed)).toBe(false);
    const { guidance, record } = restoreMathGuidance(first.record, changed);
    expect(record.evidenceChanged).toBe(true);
    // Never fewer blocks than the attempt started with.
    for (const flag of flagsOf(first)) expect(guidance[flag]).toBe(true);
  });

  it('never leaves out a block the attempt started with', () => {
    // A fallback stays a fallback, even when the new metadata is complete.
    const untagged = selectMathGuidance([{ id: '1' }]);
    const later = restoreMathGuidance(untagged.record, [matched('1', 'useProof')]);
    expect(flagsOf(later)).toEqual(ALL);
    expect(later.record).toMatchObject({ basis: 'fallback', evidenceChanged: true });

    // Two proved answers join, and the core safeguard stays with them.
    const joined = restoreMathGuidance(selectMathGuidance([matched('1', 'useGeometry')]).record, [
      matched('1', 'useProof'),
    ]);
    expect(flagsOf(joined)).toEqual(['useGeometry', 'useProof']);
    const kept = restoreMathGuidance(selectMathGuidance([none('1')]).record, [
      matched('1', 'useProof'),
    ]);
    expect(flagsOf(kept)).toEqual([...MATH_PLANNER_CORE_FLAGS]);
    // The joined selection is pinned in its turn.
    expect(restoreMathGuidance(stored(kept.record), [matched('1', 'useProof')])).toEqual(kept);
  });

  it('starts from today’s selection only when nothing was retained', () => {
    expect(continueMathGuidance(undefined, first)).toBe(first);
    expect(continueMathGuidance(null, first)).toBe(first);
    const { evidence: _evidence, ...older } = first.record;
    for (const unreadable of [
      'classified',
      {},
      older,
      { ...first.record, basis: 'x' },
      { ...first.record, knownTags: ['useAlgebra'] },
      { ...first.record, uncertainUnits: [{ unitId: '9', reason: 'stale' }] },
      { ...first.record, evidence: [null] },
    ]) {
      expect(guidanceStillCurrent(unreadable, units)).toBe(false);
      expect(flagsOf(continueMathGuidance(unreadable, first))).toEqual(ALL);
    }
  });
});

describe('the field on its way from the export', () => {
  it('is carried as received when it is a small object, and never stops the lesson', async () => {
    const whole = matched('1', ...ALL).mathGuidance;
    const nested = `${'['.repeat(5000)}${']'.repeat(5000)}`;
    const sent: Record<string, string> = {
      whole: JSON.stringify(whole),
      strange: '{"status":"maybe","n":1e999}',
      text: '"useProof"',
      list: '[]',
      long: JSON.stringify({ status: 'none', tags: [], note: 'x'.repeat(5000) }),
      deep: `{"status":${nested}}`,
      empty: 'null',
    };
    const units = [...Object.entries(sent), ['absent', '']].map(
      ([id, value], orderIndex) =>
        `{"id":"${id}","orderIndex":${orderIndex},"role":"EXPLANATION","normalizedText":"نص","blocks":[]${value ? `,"mathGuidance":${value}` : ''}}`,
    );
    const lineage = {
      contentRevisionId: 'rev-1',
      parseRunId: 'run-1',
      structureProfile: { id: 'p', versionId: 'v' },
    };
    const manifest = JSON.stringify({
      schemaVersion: 'kafuo.normalized-content.v1',
      packageId: 'ncr-1',
      learningItem: { type: 'lesson', id: 'li-1' },
      contentSource: { id: 'cs-1' },
      ...lineage,
      language: 'ar',
      pageCount: 1,
      visuals: [],
      contentUnits: 'UNITS',
    }).replace('"UNITS"', () => `[${units.join(',')}]`);
    const zip = new JSZip();
    zip.file('manifest.json', manifest);
    const bytes = await zip.generateAsync({ type: 'nodebuffer' });
    const source = await acquireNormalizedContentResource(
      {
        id: 'ncr-1',
        url: 'https://r2.example.test/n.zip',
        mimeType: 'application/zip',
        schemaVersion: 'kafuo.normalized-content.v1',
        contentSourceId: 'cs-1',
        ...lineage,
        fileSizeBytes: bytes.length,
        checksumSha256: createHash('sha256').update(bytes).digest('hex'),
      },
      { type: 'lesson', id: 'li-1' },
      {
        secureFetch: (async () =>
          new Response(new Uint8Array(bytes), {
            headers: { 'content-type': 'application/zip', 'content-length': `${bytes.length}` },
          })) as never,
        dispatcher: {} as never,
      },
    );
    const received = Object.fromEntries(
      source.manifest.contentUnits.map((entry) => [entry.id, entry.mathGuidance]),
    );
    expect(received).toEqual({
      whole,
      strange: { status: 'maybe', n: Infinity },
      text: {},
      list: {},
      long: {},
      deep: {},
      empty: null,
      absent: undefined,
    });
    // What arrived unusable reads as invalid, not as something the backend never sent.
    const { record } = selectMathGuidance(
      source.manifest.contentUnits.map(({ id, mathGuidance }) => ({ id, mathGuidance })),
    );
    expect(Object.fromEntries(record.uncertainUnits.map((u) => [u.unitId, u.reason]))).toEqual({
      whole: 'unbound',
      strange: 'invalid',
      text: 'invalid',
      list: 'invalid',
      long: 'invalid',
      deep: 'invalid',
      empty: 'missing',
      absent: 'missing',
    });
  });
});

it('reads only the closed wire shape', () => {
  expect(parseMathGuidance({ status: 'matched', tags: ['useProof', 'useDefinitions'] })).toEqual({
    status: 'matched',
    tags: ['useDefinitions', 'useProof'],
  });
  const revision = revisionOf('1');
  expect(parseMathGuidance({ status: 'none', tags: [], revision })).toEqual({
    status: 'none',
    tags: [],
    revision,
  });
  const { approvedSnapshotId: _snapshot, ...partial } = revision;
  for (const raw of [
    null,
    [],
    {},
    { status: 'matched' },
    { tags: [] },
    { status: 'x', tags: [] },
    { status: 'matched', tags: ['useProof', 'useProof'] },
    ...[
      null,
      undefined,
      'rev-1',
      partial,
      { ...revision, extra: 1 },
      { ...revision, contentUnitId: 1 },
      { ...revision, contentRevisionId: ' ' },
      { ...revision, approvedSnapshotId: 'x'.repeat(201) },
      { ...revision, normalizedTextSha256: revision.normalizedTextSha256.toUpperCase() },
    ].map((broken) => ({ status: 'none', tags: [], revision: broken })),
  ])
    expect(parseMathGuidance(raw)).toBeNull();
});
