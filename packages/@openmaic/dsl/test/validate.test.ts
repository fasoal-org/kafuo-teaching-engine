import { describe, it, expect } from 'vitest';
import {
  boardContractIssues,
  validateStage,
  validateScene,
  validateInteractiveContent,
  validatePBLContent,
  validateAction,
  validateRuntimeSession,
  validateRuntimeRecord,
  sanitizeAudioProvenance,
  isSpeechReadingMode,
  type ValidationResult,
} from '@openmaic/dsl';

function errors(r: ValidationResult): string[] {
  return r.valid ? [] : r.errors.map((e) => e.path);
}

describe('validateStage', () => {
  it('accepts a well-formed stage', () => {
    expect(validateStage({ id: 's', name: 'n', createdAt: 1, updatedAt: 2 })).toEqual({
      valid: true,
    });
  });
  it('collects every missing required field', () => {
    const r = validateStage({ id: 's' });
    expect(r.valid).toBe(false);
    expect(errors(r)).toEqual(expect.arrayContaining(['/name', '/createdAt', '/updatedAt']));
  });
  it('rejects non-objects', () => {
    expect(validateStage(null).valid).toBe(false);
    expect(validateStage('x').valid).toBe(false);
  });
});

describe('validateStage — speech metadata (subjectCode, speechReadingMode)', () => {
  const stage = { id: 's', name: 'n', createdAt: 1, updatedAt: 2 };

  it('accepts a legacy stage without either field', () => {
    expect(validateStage(stage)).toEqual({ valid: true });
  });
  it('accepts a subject code and both reading modes', () => {
    expect(validateStage({ ...stage, subjectCode: 'MATH' })).toEqual({ valid: true });
    expect(validateStage({ ...stage, subjectCode: 'GEOLOGY' })).toEqual({ valid: true });
    expect(validateStage({ ...stage, speechReadingMode: 'natural' })).toEqual({ valid: true });
    expect(validateStage({ ...stage, speechReadingMode: 'accessible' })).toEqual({ valid: true });
  });
  it('rejects an empty or non-string subject code', () => {
    expect(errors(validateStage({ ...stage, subjectCode: '  ' }))).toEqual(['/subjectCode']);
    expect(errors(validateStage({ ...stage, subjectCode: 7 }))).toEqual(['/subjectCode']);
  });
  it('rejects an unknown reading mode', () => {
    expect(errors(validateStage({ ...stage, speechReadingMode: 'fast' }))).toEqual([
      '/speechReadingMode',
    ]);
    expect(isSpeechReadingMode('accessible')).toBe(true);
    expect(isSpeechReadingMode('fast')).toBe(false);
  });
  it('still tolerates unknown fields', () => {
    expect(validateStage({ ...stage, subjectCode: 'PHYSICS', futureField: 1 })).toEqual({
      valid: true,
    });
  });
});

describe('validateStage — teachingMode (R1-07)', () => {
  const stage = { id: 's', name: 'n', createdAt: 1, updatedAt: 2 };

  it('accepts an absent teachingMode (legacy stage) and both valid modes', () => {
    expect(validateStage(stage)).toEqual({ valid: true });
    expect(validateStage({ ...stage, teachingMode: undefined })).toEqual({ valid: true });
    expect(validateStage({ ...stage, teachingMode: 'slide' })).toEqual({ valid: true });
    expect(validateStage({ ...stage, teachingMode: 'whiteboard' })).toEqual({ valid: true });
  });

  it.each(['automatic', '', 'video', null, 7, {}])(
    'rejects invalid teachingMode %j at /teachingMode',
    (teachingMode) => {
      expect(errors(validateStage({ ...stage, teachingMode }))).toEqual(['/teachingMode']);
    },
  );
});

describe('sanitizeAudioProvenance', () => {
  const provenance = {
    fingerprint: 'fp1:abc',
    policyVersion: null,
    originalDigest: 'd0',
    responseFormat: 'mp3',
    providerId: 'openai-tts',
    modelId: 'gpt-4o-mini-tts',
    voice: 'alloy',
    speed: 1,
    preparedDigest: 'd1',
    segments: 1,
    preparedChars: 3,
    originalChars: 3,
    warningCount: 0,
    generatedAt: '2026-09-28T00:00:00.000Z',
    reason: 'initial',
  };

  it('returns a well-formed provenance unchanged', () => {
    expect(sanitizeAudioProvenance(provenance)).toBe(provenance);
  });
  it.each(['fingerprint', 'providerId', 'modelId', 'voice', 'preparedDigest'])(
    'drops a provenance whose %s is not a string',
    (key) => {
      expect(sanitizeAudioProvenance({ ...provenance, [key]: 42 })).toBeUndefined();
      const missing: Record<string, unknown> = { ...provenance };
      delete missing[key];
      expect(sanitizeAudioProvenance(missing)).toBeUndefined();
    },
  );
  it('never throws on non-objects', () => {
    for (const value of [undefined, null, 'x', 1, [], true]) {
      expect(() => sanitizeAudioProvenance(value)).not.toThrow();
      expect(sanitizeAudioProvenance(value)).toBeUndefined();
    }
  });
  it('a malformed provenance does not fail action validation', () => {
    expect(
      validateAction({ id: 'a', type: 'speech', text: 'hi', audioProvenance: { bogus: true } }),
    ).toEqual({ valid: true });
  });
});

describe('validateScene', () => {
  const ok = {
    id: 'sc1',
    stageId: 'st1',
    type: 'slide',
    title: 'Intro',
    order: 0,
    content: { type: 'slide', canvas: { id: 'c' } },
  };
  it('accepts a well-formed slide scene', () => {
    expect(validateScene(ok)).toEqual({ valid: true });
  });
  it.each([
    ['slide', { type: 'slide', canvas: { id: 'c' } }],
    ['quiz', { type: 'quiz', questions: [] }],
    ['interactive', { type: 'interactive', html: '<!doctype html><p>Hello</p>' }],
    ['pbl', { type: 'pbl', projectConfig: { projectInfo: { title: 'Legacy' } } }],
  ])('accepts the %s content kind', (type, content) => {
    expect(validateScene({ ...ok, type, content })).toEqual({ valid: true });
  });
  it('flags an unknown content type', () => {
    const r = validateScene({ ...ok, content: { type: 'bogus' } });
    expect(errors(r)).toContain('/content/type');
  });
  it('accepts an absent or well-formed sourceContentUnitIds binding and flags a malformed one', () => {
    expect(validateScene(ok)).toEqual({ valid: true });
    expect(validateScene({ ...ok, sourceContentUnitIds: ['2900', '2901'] })).toEqual({
      valid: true,
    });
    expect(validateScene({ ...ok, sourceContentUnitIds: [] })).toEqual({ valid: true });
    for (const bad of ['2900', [2900], [''], [null], {}]) {
      expect(errors(validateScene({ ...ok, sourceContentUnitIds: bad }))).toContain(
        '/sourceContentUnitIds',
      );
    }
  });
  it('flags a quiz scene missing its questions array', () => {
    const r = validateScene({ ...ok, type: 'quiz', content: { type: 'quiz' } });
    expect(errors(r)).toContain('/content/questions');
  });
  it.each([
    [{ type: 'interactive' }, '/content'],
    [{ type: 'interactive', widgetType: 'video' }, '/content/widgetType'],
    [{ type: 'interactive', html: 42 }, '/content/html'],
    [{ type: 'interactive', widgetConfig: { type: 'video' } }, '/content/widgetConfig/type'],
  ])('rejects malformed interactive content %#', (content, path) => {
    expect(errors(validateScene({ ...ok, type: 'interactive', content }))).toContain(path);
  });
  it('accepts html-only and url-only interactive content', () => {
    expect(
      validateScene({
        ...ok,
        type: 'interactive',
        content: { type: 'interactive', html: '<div/>' },
      }),
    ).toEqual({ valid: true });
    expect(
      validateScene({
        ...ok,
        type: 'interactive',
        content: { type: 'interactive', url: 'https://example.com' },
      }),
    ).toEqual({ valid: true });
  });
  it.each([
    [{ type: 'pbl', projectV2: 'not-an-object' }, '/content/projectV2'],
    [{ type: 'pbl', projectV2: {} }, '/content/projectV2'],
    [{ type: 'pbl', projectConfig: [] }, '/content/projectConfig'],
  ])('rejects malformed PBL content %#', (content, path) => {
    expect(errors(validateScene({ ...ok, type: 'pbl', content }))).toContain(path);
  });
  it('flags a scene whose content.type disagrees with its type', () => {
    const r = validateScene({
      ...ok,
      type: 'quiz',
      content: { type: 'slide', canvas: { id: 'c' } },
    });
    expect(r.valid).toBe(false);
    expect(errors(r)).toContain('/content/type');
  });
  it('validates nested actions and points at the bad one', () => {
    const r = validateScene({
      ...ok,
      actions: [
        { id: 'a', type: 'speech', text: 'hi' },
        { id: 'b', type: 'nope' },
      ],
    });
    expect(errors(r)).toContain('/actions/1/type');
  });
});

describe('standalone promoted-content validators', () => {
  it('requires an html or url payload and accepts either one without a scene envelope', () => {
    expect(validateInteractiveContent({ type: 'interactive', html: '<div/>' })).toEqual({
      valid: true,
    });
    expect(validateInteractiveContent({ type: 'interactive', url: 'https://example.com' })).toEqual(
      {
        valid: true,
      },
    );
    expect(errors(validateInteractiveContent({ type: 'interactive' }))).toContain('/');
    expect(errors(validateInteractiveContent({ type: 'interactive', url: 42 }))).toContain('/url');
  });

  it('accepts legacy PBL and reports malformed current payloads', () => {
    expect(validatePBLContent({ type: 'pbl', projectConfig: { legacy: true } })).toEqual({
      valid: true,
    });
    expect(errors(validatePBLContent({ type: 'pbl', projectV2: null }))).toContain('/projectV2');
  });
});

describe('validateAction', () => {
  it('accepts a well-formed action (variant fields present)', () => {
    expect(validateAction({ id: 'a', type: 'spotlight', elementId: 'e' })).toEqual({ valid: true });
  });
  it('rejects an unknown action type', () => {
    const r = validateAction({ id: 'a', type: 'frobnicate' });
    expect(errors(r)).toContain('/type');
  });
  it('flags a known action type missing a variant-required field', () => {
    // A spotlight with no elementId is unusable at runtime.
    const r = validateAction({ id: 'a', type: 'spotlight' });
    expect(errors(r)).toContain('/elementId');
    const d = validateAction({ id: 'a', type: 'discussion' });
    expect(errors(d)).toContain('/topic');
  });
  it('flags a variant-required field of the wrong type', () => {
    // present but mis-typed: elementId must be a string, not a number.
    const r = validateAction({ id: 'a', type: 'spotlight', elementId: 123 });
    expect(errors(r)).toContain('/elementId');
  });
  it('requires a string id', () => {
    const r = validateAction({ type: 'laser', elementId: 'e' });
    expect(errors(r)).toContain('/id');
  });
});

describe('validateAction — the canonical stored form of the lecture board additions', () => {
  const refer = (elementIds?: unknown) => ({
    id: 'r',
    type: 'wb_refer',
    ...(elementIds === undefined ? {} : { elementIds }),
  });
  const DRAWINGS: Record<string, Record<string, unknown>> = {
    wb_draw_text: { id: 'd', type: 'wb_draw_text', content: 'x', x: 40, y: 60 },
    wb_draw_shape: {
      id: 'd',
      type: 'wb_draw_shape',
      shape: 'circle',
      x: 40,
      y: 60,
      width: 12,
      height: 12,
    },
    wb_draw_latex: { id: 'd', type: 'wb_draw_latex', latex: 'x = 2', x: 40, y: 60 },
    wb_draw_table: {
      id: 'd',
      type: 'wb_draw_table',
      x: 40,
      y: 60,
      width: 300,
      height: 90,
      data: [['a']],
    },
    wb_draw_line: { id: 'd', type: 'wb_draw_line', startX: 40, startY: 60, endX: 90, endY: 60 },
  };
  const OTHERS: Record<string, Record<string, unknown>> = {
    speech: { id: 'o', type: 'speech', text: 'x' },
    wb_open: { id: 'o', type: 'wb_open' },
    wb_transform: { id: 'o', type: 'wb_transform', elementId: 'wb_1', kind: 'geometric', dx: 4 },
    wb_delete: { id: 'o', type: 'wb_delete', elementId: 'wb_1' },
    wb_refer: { id: 'o', type: 'wb_refer', elementIds: ['wb_1'] },
    wb_draw_chart: {
      id: 'o',
      type: 'wb_draw_chart',
      chartType: 'bar',
      x: 40,
      y: 60,
      width: 300,
      height: 200,
      data: { labels: [], legends: [], series: [] },
    },
  };

  it.each([
    ['no elementIds', refer(), ['/elementIds']],
    ['a string, not a list', refer('wb_1'), ['/elementIds']],
    ['an empty list', refer([]), ['/elementIds']],
    ['an empty string item', refer(['']), ['/elementIds/0']],
    ['a Writer name, not a minted id', refer(['graph']), ['/elementIds/0']],
    ['a number item', refer(['wb_1', 7]), ['/elementIds/1']],
    ['a group id, not a drawing id', refer(['wb_1', 'wbg_1']), ['/elementIds/1']],
    ['two bad items', refer(['wb_', 'wb_2', 'WB_3']), ['/elementIds/0', '/elementIds/2']],
  ])('rejects a wb_refer with %s, once, at the list or at the item', (_name, action, paths) => {
    expect(errors(validateAction(action))).toEqual(paths);
  });

  it.each([[['wb_3']], [['wb_1', 'wb_2']], [['wb_1', 'wb_1']], [['wb_0']], [['wb_120']]])(
    'accepts a wb_refer with %j (duplicates are valid at the boundary)',
    (elementIds) => {
      expect(validateAction(refer(elementIds))).toEqual({ valid: true });
    },
  );

  it.each([[''], ['graph'], ['wbg_'], ['wbg_1a'], ['wb_1'], [' wbg_1'], [7], [null], [['wbg_1']]])(
    'rejects groupId %j on a drawing',
    (groupId) => {
      for (const drawing of Object.values(DRAWINGS)) {
        expect(errors(validateAction({ ...drawing, groupId }))).toEqual(['/groupId']);
      }
    },
  );

  it.each(Object.keys(OTHERS))('rejects groupId "wbg_1" on a %s action', (type) => {
    expect(errors(validateAction({ ...OTHERS[type], groupId: 'wbg_1' }))).toEqual(['/groupId']);
    // Without the field the same action is valid.
    expect(validateAction(OTHERS[type])).toEqual({ valid: true });
  });

  it.each(Object.keys(DRAWINGS))('accepts %s with groupId "wbg_1", and without one', (type) => {
    expect(validateAction({ ...DRAWINGS[type], groupId: 'wbg_1' })).toEqual({ valid: true });
    expect(validateAction({ ...DRAWINGS[type], groupId: 'wbg_27' })).toEqual({ valid: true });
    expect(validateAction(DRAWINGS[type])).toEqual({ valid: true });
    // A key that holds `undefined` is an absent field.
    expect(validateAction({ ...DRAWINGS[type], groupId: undefined })).toEqual({ valid: true });
    expect(validateAction({ ...OTHERS.speech, groupId: undefined })).toEqual({ valid: true });
  });

  it('a scene write reports the action and the field, and refuses the whole scene', () => {
    const scene = {
      id: 'sc1',
      stageId: 'st1',
      type: 'slide',
      title: 'Board',
      order: 0,
      content: { type: 'slide', canvas: { id: 'c' } },
      actions: [
        { ...DRAWINGS.wb_draw_text, groupId: 'wbg_1' },
        { ...OTHERS.speech, groupId: 'wbg_1' },
        refer(['wb_1', 'eq1']),
      ],
    };
    expect(errors(validateScene(scene))).toEqual(['/actions/1/groupId', '/actions/2/elementIds/1']);
    expect(
      validateScene({ ...scene, actions: [scene.actions[0], OTHERS.speech, refer(['wb_1'])] }),
    ).toEqual({ valid: true });
  });

  it('boardContractIssues states the same rules, and never quotes the stored value', () => {
    expect(boardContractIssues(refer(['wb_3']))).toEqual([]);
    expect(boardContractIssues(DRAWINGS.wb_draw_line!)).toEqual([]);
    expect(boardContractIssues({ ...OTHERS.speech, groupId: 'سرّي' })).toEqual([
      { field: 'groupId', path: '/groupId', message: 'speech action must not carry `groupId`' },
    ]);
    expect(boardContractIssues({ ...DRAWINGS.wb_draw_latex, groupId: 'سرّي' })).toEqual([
      {
        field: 'groupId',
        path: '/groupId',
        message: 'wb_draw_latex action field `groupId` must be a string matching ^wbg_[0-9]+$',
      },
    ]);
    expect(boardContractIssues(refer(['سرّي']))).toEqual([
      {
        field: 'elementIds',
        path: '/elementIds/0',
        message: 'wb_refer action field `elementIds` items must be strings matching ^wb_[0-9]+$',
      },
    ]);
    // The list itself: missing, not a list, or empty.
    for (const elementIds of [undefined, 'wb_1', {}, []]) {
      expect(boardContractIssues(refer(elementIds)).map((issue) => issue.path)).toEqual([
        '/elementIds',
      ]);
    }
    // A wb_refer is never one of the five drawing types.
    expect(
      boardContractIssues({ ...refer(['x']), groupId: 'wbg_1' }).map((issue) => issue.path),
    ).toEqual(['/elementIds/0', '/groupId']);
  });

  it('a hole in the list is refused: it would be stored as null', () => {
    // A list of length 1 with nothing in it, and one with a hole between two ids.
    const empty: unknown[] = new Array(1);
    const gap: unknown[] = ['wb_1', 'wb_2', 'wb_3'];
    delete gap[1];
    expect(boardContractIssues(refer(empty)).map((issue) => issue.path)).toEqual(['/elementIds/0']);
    expect(errors(validateAction(refer(empty)))).toEqual(['/elementIds/0']);
    expect(errors(validateAction(refer(gap)))).toEqual(['/elementIds/1']);
    // What JSON makes of them is refused at the same places.
    expect(JSON.stringify(gap)).toBe('["wb_1",null,"wb_3"]');
    expect(errors(validateAction(refer(JSON.parse(JSON.stringify(gap)))))).toEqual([
      '/elementIds/1',
    ]);
  });

  it('an id is written with the ASCII digits only', () => {
    for (const id of ['wb_١٢', 'wb_１２', 'wb_1٢']) {
      expect(errors(validateAction(refer([id]))), id).toEqual(['/elementIds/0']);
    }
    for (const groupId of ['wbg_١٢', 'wbg_１２']) {
      expect(errors(validateAction({ ...DRAWINGS.wb_draw_text, groupId })), groupId).toEqual([
        '/groupId',
      ]);
    }
  });
});

describe('validateRuntimeSession', () => {
  const good = {
    id: 's1',
    kind: 'chat',
    stageId: 'stage1',
    learnerKey: 'anon:device-1',
    status: 'active',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    // Required: sessions are born stamped, the runtime line has no unversioned epoch.
    runtimeDslVersion: '0.1.0',
  };

  it('accepts a minimal valid session', () => {
    expect(validateRuntimeSession(good)).toEqual({ valid: true });
  });

  it('accepts an app-defined kind alongside the required runtimeDslVersion', () => {
    expect(
      validateRuntimeSession({ ...good, kind: 'myWidget', runtimeDslVersion: '0.1.0' }),
    ).toEqual({
      valid: true,
    });
  });

  it('rejects a session missing runtimeDslVersion, reported once at /runtimeDslVersion', () => {
    // The stamp is required now: an absent one is a bug (a misrouted legacy
    // document or an unstamped producer write), not legacy data to lift, since
    // the runtime line has no unversioned epoch. Reported exactly once.
    const { runtimeDslVersion: _v, ...noStamp } = good;
    const result = validateRuntimeSession(noStamp);
    expect(result.valid).toBe(false);
    if (result.valid) throw new Error('unreachable');
    const stampErrors = result.errors.filter((e) => e.path === '/runtimeDslVersion');
    expect(stampErrors).toHaveLength(1);
    expect(stampErrors[0].message).toMatch(/missing/);
  });

  it('rejects non-objects', () => {
    const result = validateRuntimeSession(null);
    expect(result.valid).toBe(false);
  });

  it('reports every missing required field with a path', () => {
    const result = validateRuntimeSession({});
    expect(result.valid).toBe(false);
    if (result.valid) throw new Error('unreachable');
    const paths = result.errors.map((e) => e.path);
    for (const p of [
      '/id',
      '/kind',
      '/stageId',
      '/learnerKey',
      '/status',
      '/createdAt',
      '/updatedAt',
      // Required now: an empty session is missing the runtime stamp too.
      '/runtimeDslVersion',
    ]) {
      expect(paths).toContain(p);
    }
  });

  it('rejects an unknown status value', () => {
    const result = validateRuntimeSession({ ...good, status: 'paused' });
    expect(result.valid).toBe(false);
    if (result.valid) throw new Error('unreachable');
    expect(result.errors[0].path).toBe('/status');
  });

  it('rejects a non-string runtimeDslVersion', () => {
    const result = validateRuntimeSession({ ...good, runtimeDslVersion: 1 });
    expect(result.valid).toBe(false);
  });

  it('rejects a present-but-malformed runtimeDslVersion stamp', () => {
    // A well-formed string that is not `x.y.z` would pass the typeof check yet
    // make `migrateRuntime`/`runtimeDslVersionOf` throw downstream — reject it
    // at the door.
    const result = validateRuntimeSession({ ...good, runtimeDslVersion: 'legacy' });
    expect(result.valid).toBe(false);
    if (result.valid) throw new Error('unreachable');
    expect(result.errors.map((e) => e.path)).toContain('/runtimeDslVersion');
  });

  it('accepts a well-formed runtimeDslVersion stamp', () => {
    expect(validateRuntimeSession({ ...good, runtimeDslVersion: '0.1.0' })).toEqual({
      valid: true,
    });
  });

  it('rejects a stray document-line dslVersion on a session', () => {
    // A session versions on `runtimeDslVersion`; `dslVersion` never belongs on
    // its shape. This is the deliberate exception to the structural-subset rule:
    // a stray sibling stamp is evidence of a misrouted migration, and once
    // stored it makes the envelope ambiguous to the cross-line guard (which
    // fails loud on own-stamp-absent + sibling-stamp-present) — so reject it at
    // the door, whatever its value.
    for (const stray of ['legacy', '0.1.0']) {
      const result = validateRuntimeSession({ ...good, dslVersion: stray });
      expect(result.valid).toBe(false);
      if (result.valid) throw new Error('unreachable');
      expect(result.errors.map((e) => e.path)).toContain('/dslVersion');
    }
    // Rejected even alongside a well-formed own-line stamp: a doubly-stamped
    // session is equally the product of a misroute.
    const doubly = validateRuntimeSession({
      ...good,
      runtimeDslVersion: '0.1.0',
      dslVersion: '0.1.0',
    });
    expect(doubly.valid).toBe(false);
  });

  it('reports an empty-string createdAt exactly once, at /createdAt', () => {
    // The required-field table already flags an empty string as non-empty; the
    // ISO refinement must not fire a second error at the same path.
    const result = validateRuntimeSession({ ...good, createdAt: '' });
    expect(result.valid).toBe(false);
    if (result.valid) throw new Error('unreachable');
    const createdAtErrors = result.errors.filter((e) => e.path === '/createdAt');
    expect(createdAtErrors).toHaveLength(1);
  });

  it('rejects an empty required string (learnerKey)', () => {
    // `''` passes typeof but is useless as a partition key.
    const result = validateRuntimeSession({ ...good, learnerKey: '' });
    expect(result.valid).toBe(false);
    if (result.valid) throw new Error('unreachable');
    expect(result.errors.map((e) => e.path)).toContain('/learnerKey');
  });

  it('rejects a non-ISO-8601 createdAt / updatedAt (contract says ISO 8601)', () => {
    // These pass the `typeof === 'string'` table check but are not timestamps;
    // the contract docs call them ISO 8601, so a bare string is not enough.
    const bad = validateRuntimeSession({
      ...good,
      createdAt: 'not-a-date',
      updatedAt: 'still-bad',
    });
    expect(bad.valid).toBe(false);
    if (bad.valid) throw new Error('unreachable');
    const paths = bad.errors.map((e) => e.path);
    expect(paths).toContain('/createdAt');
    expect(paths).toContain('/updatedAt');
  });

  it('rejects a calendar-impossible ISO date (month 13)', () => {
    // Well-formed shape but not a real date: the regex alone would accept it,
    // so `Date.parse` calendar validity is what rejects it.
    const r = validateRuntimeSession({ ...good, createdAt: '2026-13-01T00:00:00.000Z' });
    expect(r.valid).toBe(false);
    if (r.valid) throw new Error('unreachable');
    expect(r.errors.map((e) => e.path)).toContain('/createdAt');
  });

  it('accepts an ISO-8601 offset timestamp form', () => {
    expect(validateRuntimeSession({ ...good, createdAt: '2026-01-01T08:00:00+08:00' })).toEqual({
      valid: true,
    });
  });
});

describe('validateRuntimeRecord', () => {
  const good = {
    id: 'r1',
    sessionId: 's1',
    seq: 0,
    createdAt: '2026-01-01T00:00:01.000Z',
    payload: { role: 'user', content: 'hi' },
  };

  it('accepts a minimal valid record (payload is opaque)', () => {
    expect(validateRuntimeRecord(good)).toEqual({ valid: true });
  });

  it('accepts optional anchors of the right shape', () => {
    expect(
      validateRuntimeRecord({ ...good, sceneId: 'sc1', actionIndex: 2, subAnchor: 'q3' }),
    ).toEqual({ valid: true });
  });

  it('rejects a record with no payload key', () => {
    const { payload: _payload, ...rest } = good;
    const result = validateRuntimeRecord(rest);
    expect(result.valid).toBe(false);
    if (result.valid) throw new Error('unreachable');
    expect(result.errors.map((e) => e.path)).toContain('/payload');
  });

  it('rejects an explicit `payload: undefined` but accepts a null payload', () => {
    // `'payload' in doc` would pass an explicit-undefined; require a real value.
    // `null` stays legal — it is a value the app may have deliberately stored.
    const undef = validateRuntimeRecord({ ...good, payload: undefined });
    expect(undef.valid).toBe(false);
    if (undef.valid) throw new Error('unreachable');
    expect(undef.errors.map((e) => e.path)).toContain('/payload');
    expect(validateRuntimeRecord({ ...good, payload: null })).toEqual({ valid: true });
  });

  it('rejects a seq that is not a non-negative integer', () => {
    // `seq` is the sole replay ordering key; NaN/Infinity/negative/fractional
    // all pass `typeof === "number"` but would corrupt ordering.
    for (const seq of [Number.NaN, Number.POSITIVE_INFINITY, -1, 1.5]) {
      const r = validateRuntimeRecord({ ...good, seq });
      expect(r.valid).toBe(false);
      if (r.valid) throw new Error('unreachable');
      expect(r.errors.map((e) => e.path)).toContain('/seq');
    }
    expect(validateRuntimeRecord({ ...good, seq: 0 })).toEqual({ valid: true });
  });

  it('rejects a negative optional actionIndex', () => {
    const r = validateRuntimeRecord({ ...good, actionIndex: -1 });
    expect(r.valid).toBe(false);
    if (r.valid) throw new Error('unreachable');
    expect(r.errors.map((e) => e.path)).toContain('/actionIndex');
  });

  it('rejects an empty required string (id)', () => {
    const r = validateRuntimeRecord({ ...good, id: '' });
    expect(r.valid).toBe(false);
    if (r.valid) throw new Error('unreachable');
    expect(r.errors.map((e) => e.path)).toContain('/id');
  });

  it('rejects wrongly-typed optional anchors', () => {
    expect(validateRuntimeRecord({ ...good, actionIndex: 'x' }).valid).toBe(false);
    expect(validateRuntimeRecord({ ...good, sceneId: 5 }).valid).toBe(false);
    expect(validateRuntimeRecord({ ...good, subAnchor: 5 }).valid).toBe(false);
  });

  it('rejects missing required fields with paths', () => {
    const result = validateRuntimeRecord({});
    expect(result.valid).toBe(false);
    if (result.valid) throw new Error('unreachable');
    const paths = result.errors.map((e) => e.path);
    for (const p of ['/id', '/sessionId', '/seq', '/createdAt', '/payload']) {
      expect(paths).toContain(p);
    }
  });

  it('rejects a non-ISO-8601 createdAt (contract says ISO 8601)', () => {
    const r = validateRuntimeRecord({ ...good, createdAt: 'not-a-date' });
    expect(r.valid).toBe(false);
    if (r.valid) throw new Error('unreachable');
    expect(r.errors.map((e) => e.path)).toContain('/createdAt');
    // A calendar-impossible but well-formed date is rejected too (Date.parse).
    expect(validateRuntimeRecord({ ...good, createdAt: '2026-13-01T00:00:00.000Z' }).valid).toBe(
      false,
    );
    // An offset form is accepted.
    expect(validateRuntimeRecord({ ...good, createdAt: '2026-01-01T08:00:00+08:00' })).toEqual({
      valid: true,
    });
  });
});
