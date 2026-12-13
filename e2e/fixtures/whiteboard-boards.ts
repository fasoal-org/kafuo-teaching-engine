/**
 * Vertical expandable whiteboard, plan v1.4, phase PI (integration): the fixtures of the
 * integration test series. TEST-ONLY.
 *
 * Read by the two integration tests (`tests/teaching-package/whiteboard-integration*.test.ts`)
 * and by the Staff Preview journeys (`e2e/tests/whiteboard-staff-preview.spec.ts`).
 *
 * What is here:
 * - the Writer-shaped replies W1 to W7 (what the model writes: authored names, authored
 *   group names, `wb_refer` by name) and, for each, what the `g5.v16` guard, the Whiteboard
 *   Checker, the standalone check, the state fold and the player must give. EVERY expected
 *   value is stated by hand: its derivation from the plan's rule stands in the comment
 *   beside it. None is the output of a run pasted back;
 * - the five Writer replies of the provider workload comparison (plan §7.5, runs A to E);
 * - the code table of plan §4.5 (routine and non-routine), by hand;
 * - builders, seeding and the stored-row export and load, on any pool (PGlite in the
 *   tests, the private `gtp11_te` database in the journeys).
 *
 * This file must load in every code state of plan §9.2: it imports nothing that the P7b
 * commit or the guard series adds, and names their strings as literals.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

import type { AppDocument, AppStage } from '../../lib/document-store/persistence-types';
import { validateAppScene, validateAppStage } from '../../lib/document-store/validators';
import { createOwnerBoundDocumentStore } from '../../lib/persistence/owner-bound-document-store';
import {
  insertAttempt,
  insertVersion,
  upsertContentUnits,
  upsertSourceContext,
} from '../../lib/persistence/teaching-package';
import {
  buildEditorGrantPayload,
  STAFF_PREVIEW_AUDIENCE,
  TEACHING_PACKAGE_GRANT_COOKIE,
  type EditorGrantPayload,
} from '../../lib/server/teaching-package/editor-grant';
import { TEACHING_PACKAGE_STAGE_OWNER } from '../../lib/server/teaching-package/owner';
import { teachingPackageStageGuardFence } from '../../lib/server/teaching-package/stage-guard';
import type { AppScene } from '../../lib/types/stage';

// ── The three strings of the delivery, as literals ─────────────────────────────────────

/** The response header of a read that may carry the lecture board (plan §4.14). */
export const WB_RUNTIME_HEADER = 'x-kafuo-lecture-board-runtime';
export const WB_RUNTIME_EXPANDABLE = 'expandable';
/** The capability token a client that can play a board declares (plan §4.10). */
export const WB_CAPABILITY_TOKEN = 'lecture_board_v1';
export const WB_CAPABILITIES_HEADER = 'x-kafuo-client-capabilities';

export const V16 = { key: 'g5', version: 'g5.v16' } as const;
export const V15 = { key: 'g5', version: 'g5.v15' } as const;
export const WB_NOW = 1_785_900_000_000;
/** The window the fold and the player are stated for: the base sheet's height. */
export const WB_WINDOW = { height: 562.5 } as const;

// ── Writer-shaped replies ───────────────────────────────────────────────────────────────

type Params = Record<string, unknown>;
export type WriterItem =
  | { type: 'text'; content: string }
  | { type: 'action'; name: string; params: Params };

const say = (content: string): WriterItem => ({ type: 'text', content });
const act = (name: string, params: Params): WriterItem => ({ type: 'action', name, params });
const formula = (elementId: string, latex: string, x: number, y: number, extra: Params = {}) =>
  act('wb_draw_latex', { elementId, latex, x, y, width: 400, height: 80, ...extra });
const line = (elementId: string, content: string, x: number, y: number, extra: Params = {}) =>
  act('wb_draw_text', { elementId, content, x, y, width: 400, height: 60, ...extra });

/** One stored drawing, as it must stand after the guard. */
export interface ExpectedDrawing {
  /** The name the Writer gave it. */
  name: string;
  elementId: string;
  groupId: string;
  type: 'wb_draw_text' | 'wb_draw_latex';
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The board's state with every action before `at` landed (`boardStateAt(actions, at)`). */
export interface ExpectedState {
  /** Index in the STORED action list: a speech, so its whole step has landed. */
  at: number;
  lifecycle: 'open' | 'closed';
  live: string[];
  deleted: string[];
  extent: number;
  view: number;
}

export interface WriterFixture {
  id: 'W1' | 'W2' | 'W3' | 'W4' | 'W5' | 'W6' | 'W7';
  sceneId: string;
  title: string;
  /** The book text the generation call saw. */
  source: string;
  reply: WriterItem[];
  expected: {
    /** The stored action types, in order. */
    types: string[];
    drawings: ExpectedDrawing[];
    /** The stored references, in order, each with the minted ids it names. */
    references: string[][];
    guard: {
      /** What the guard REMOVED. Empty on every fixture: nothing is dropped for layout. */
      codes: string[];
      /** One entry for each code: the exact count and the rules, as a set. */
      summary: Record<string, { count: number; rules: string[] }>;
      /** Every detail as `[code, rule, outcome]`, in any order. */
      details: [string, string, string][];
    };
    screen: {
      outcome: 'pass' | 'corrected' | 'flagged';
      /** The codes of the stored board record (the Whiteboard Checker's flags). */
      boardCodes: string[];
      standalone: { state: 'complete' | 'unknown' | 'dependent'; codes: string[] };
    };
    /** The material unintended pairs left on the STORED board, as `[earlier, later]`. */
    materialPairs: [string, string][];
    states: ExpectedState[];
  };
}

/**
 * W1: one derivation, one named group, written past the bottom of the base sheet.
 *
 * Layout (plan §4.4.2). Every drawing names the group `deriv`, so there is one group and no
 * detection. Its rows are written 20 or more apart (40–100, 120–200, 220–300, 320–400,
 * 420–480, 600–680, 800–880, 900–960): no row starts above the bottom of the row before
 * it, so movement (iii) moves none. The group stands inside x 20–980 with its top at 40,
 * so movement (iv) does not act. Nothing moves and nothing is reported: the findings are
 * `{ codes: [] }` exactly (every drawing is named, so no `WB_GROUP_FALLBACK`).
 *
 * Ids: `wb_N` in authored order of the drawings; the one group is `wbg_1`.
 * References: `e1` is the second drawing (`wb_2`), `e3` the fourth (`wb_4`).
 *
 * States (plan §4.6, §4.7; window 562.5; the height is the lowest bottom + 20.5, never
 * less than 562.5 and never lowered; a drawing below the window moves the view to
 * `bottom + 24 − 562.5`, one above it to `top − 24`, kept inside `0 … height − 562.5`):
 * - after `wb_5` (bottom 480): 480 + 20.5 = 500.5 < 562.5, so 562.5 and view 0;
 * - `wb_6` (600–680): height 700.5; view 680 + 24 − 562.5 = 141.5, limited to
 *   700.5 − 562.5 = 138;
 * - the step of `wb_7`, the reference and `wb_8`: `wb_7` (800–880) raises the height to
 *   900.5 and `wb_8` (900–960) to 980.5. `wb_7`: 880 + 24 − 562.5 = 341.5. The reference
 *   names `wb_2` (120–200); its group as drawn so far is 40–880, higher than the window,
 *   so the named drawing is framed: 120 − 24 = 96. `wb_8`: 960 + 24 − 562.5 = 421.5,
 *   limited to 980.5 − 562.5 = 418;
 * - the last reference names `wb_4` (320–400), above the view: 320 − 24 = 296.
 *
 * Standalone (plan §4.11): the board holds formulas (`WB_STANDALONE_NOT_TEXT_ONLY`) and
 * references (`WB_STANDALONE_BOARD_CHANGES`), and no text is said whole in its own
 * sentence (`WB_STANDALONE_TEXT_NOT_SPOKEN`): `unknown`.
 */
const W1: WriterFixture = {
  id: 'W1',
  sceneId: 'scene-w1',
  title: 'حل معادلة خطية',
  source: 'حل المعادلة 2x + 6 = 20. نطرح 6 من الطرفين: 2x = 14، إذن x = 7.',
  reply: [
    say('نحل اليوم معادلة من الدرجة الأولى خطوة بعد خطوة.'),
    line('title', 'حل المعادلة', 60, 40, { groupId: 'deriv' }),
    say('نكتب عنوان المسألة أولا.'),
    formula('e1', '2x + 6 = 20', 60, 120, { groupId: 'deriv' }),
    say('هذه هي المعادلة المطلوب حلها.'),
    formula('e2', '2x = 14', 60, 220, { groupId: 'deriv' }),
    say('نطرح ستة من الطرفين.'),
    formula('e3', 'x = 7', 60, 320, { groupId: 'deriv' }),
    say('ثم نقسم الطرفين على اثنين.'),
    line('check', 'التحقق من الناتج', 60, 420, { groupId: 'deriv' }),
    say('نتأكد الآن من صحة الناتج.'),
    formula('c1', '2(7) + 6 = 20', 60, 600, { groupId: 'deriv' }),
    say('نعوض بسبعة مكان المجهول.'),
    formula('c2', '14 + 6 = 20', 60, 800, { groupId: 'deriv' }),
    act('wb_refer', { elementId: 'e1' }),
    line('done', 'الطرفان متساويان', 60, 900, { groupId: 'deriv' }),
    say('الناتج عشرون كما في المعادلة الأولى.'),
    act('wb_refer', { elementId: 'e3' }),
    say('إذن قيمة المجهول سبعة.'),
  ],
  expected: {
    types: [
      'speech',
      'wb_open',
      'wb_draw_text',
      'speech',
      'wb_draw_latex',
      'speech',
      'wb_draw_latex',
      'speech',
      'wb_draw_latex',
      'speech',
      'wb_draw_text',
      'speech',
      'wb_draw_latex',
      'speech',
      'wb_draw_latex',
      'wb_refer',
      'wb_draw_text',
      'speech',
      'wb_refer',
      'speech',
      'wb_clear',
      'wb_close',
    ],
    drawings: [
      {
        name: 'title',
        elementId: 'wb_1',
        groupId: 'wbg_1',
        type: 'wb_draw_text',
        x: 60,
        y: 40,
        width: 400,
        height: 60,
      },
      {
        name: 'e1',
        elementId: 'wb_2',
        groupId: 'wbg_1',
        type: 'wb_draw_latex',
        x: 60,
        y: 120,
        width: 400,
        height: 80,
      },
      {
        name: 'e2',
        elementId: 'wb_3',
        groupId: 'wbg_1',
        type: 'wb_draw_latex',
        x: 60,
        y: 220,
        width: 400,
        height: 80,
      },
      {
        name: 'e3',
        elementId: 'wb_4',
        groupId: 'wbg_1',
        type: 'wb_draw_latex',
        x: 60,
        y: 320,
        width: 400,
        height: 80,
      },
      {
        name: 'check',
        elementId: 'wb_5',
        groupId: 'wbg_1',
        type: 'wb_draw_text',
        x: 60,
        y: 420,
        width: 400,
        height: 60,
      },
      {
        name: 'c1',
        elementId: 'wb_6',
        groupId: 'wbg_1',
        type: 'wb_draw_latex',
        x: 60,
        y: 600,
        width: 400,
        height: 80,
      },
      {
        name: 'c2',
        elementId: 'wb_7',
        groupId: 'wbg_1',
        type: 'wb_draw_latex',
        x: 60,
        y: 800,
        width: 400,
        height: 80,
      },
      {
        name: 'done',
        elementId: 'wb_8',
        groupId: 'wbg_1',
        type: 'wb_draw_text',
        x: 60,
        y: 900,
        width: 400,
        height: 60,
      },
    ],
    references: [['wb_2'], ['wb_4']],
    guard: { codes: [], summary: {}, details: [] },
    screen: {
      outcome: 'pass',
      boardCodes: [],
      standalone: {
        state: 'unknown',
        codes: [
          'WB_STANDALONE_NOT_TEXT_ONLY',
          'WB_STANDALONE_BOARD_CHANGES',
          'WB_STANDALONE_TEXT_NOT_SPOKEN',
        ],
      },
    },
    materialPairs: [],
    states: [
      { at: 3, lifecycle: 'open', live: ['wb_1'], deleted: [], extent: 562.5, view: 0 },
      { at: 5, lifecycle: 'open', live: ['wb_1', 'wb_2'], deleted: [], extent: 562.5, view: 0 },
      {
        at: 7,
        lifecycle: 'open',
        live: ['wb_1', 'wb_2', 'wb_3'],
        deleted: [],
        extent: 562.5,
        view: 0,
      },
      {
        at: 9,
        lifecycle: 'open',
        live: ['wb_1', 'wb_2', 'wb_3', 'wb_4'],
        deleted: [],
        extent: 562.5,
        view: 0,
      },
      {
        at: 11,
        lifecycle: 'open',
        live: ['wb_1', 'wb_2', 'wb_3', 'wb_4', 'wb_5'],
        deleted: [],
        extent: 562.5,
        view: 0,
      },
      {
        at: 13,
        lifecycle: 'open',
        live: ['wb_1', 'wb_2', 'wb_3', 'wb_4', 'wb_5', 'wb_6'],
        deleted: [],
        extent: 700.5,
        view: 138,
      },
      {
        at: 17,
        lifecycle: 'open',
        live: ['wb_1', 'wb_2', 'wb_3', 'wb_4', 'wb_5', 'wb_6', 'wb_7', 'wb_8'],
        deleted: [],
        extent: 980.5,
        view: 418,
      },
      {
        at: 19,
        lifecycle: 'open',
        live: ['wb_1', 'wb_2', 'wb_3', 'wb_4', 'wb_5', 'wb_6', 'wb_7', 'wb_8'],
        deleted: [],
        extent: 980.5,
        view: 296,
      },
    ],
  },
};

/**
 * W2: two named groups; the second is written over the last row of the first.
 *
 * Layout. Group `first`: rows 40–100 and 120–200, nothing moves; its bounds end at 200.
 * Group `second`: `b1` is written at y 160–220 and shares 400 × 40 with `a2` (120–200),
 * far above the thresholds of the box rule (8 wide, 8 high, 100 square units). The later
 * group moves, as ONE unit, straight down under the group it covers (movement iv): its top
 * goes to 200 + 8 = 208, so the vector is (0, 48). `b1` 160 → 208, `b2` 240 → 288; the
 * offset inside the group stays 80. One routine record on the group's first drawing:
 * `WB_LAYOUT_GROUP_MOVE` / `layout.group-down`. Nothing is left covered.
 *
 * Standalone: formulas, and texts not said whole; no transform, delete or reference.
 */
const W2: WriterFixture = {
  id: 'W2',
  sceneId: 'scene-w2',
  title: 'طريقتان للحل',
  source: 'حل المعادلة 3x = 12 بطريقتين: القسمة المباشرة، فيكون x = 4.',
  reply: [
    say('نقارن بين طريقتين لحل المعادلة نفسها.'),
    line('a1', 'الطريقة الأولى', 60, 40, { groupId: 'first' }),
    formula('a2', '3x = 12', 60, 120, { groupId: 'first' }),
    say('في الأولى نقسم الطرفين على ثلاثة مباشرة.'),
    line('b1', 'الطريقة الثانية', 60, 160, { groupId: 'second' }),
    formula('b2', 'x = 4', 60, 240, { groupId: 'second' }),
    say('وفي الثانية نصل إلى الناتج نفسه وهو أربعة.'),
  ],
  expected: {
    types: [
      'speech',
      'wb_open',
      'wb_draw_text',
      'wb_draw_latex',
      'speech',
      'wb_draw_text',
      'wb_draw_latex',
      'speech',
      'wb_clear',
      'wb_close',
    ],
    drawings: [
      {
        name: 'a1',
        elementId: 'wb_1',
        groupId: 'wbg_1',
        type: 'wb_draw_text',
        x: 60,
        y: 40,
        width: 400,
        height: 60,
      },
      {
        name: 'a2',
        elementId: 'wb_2',
        groupId: 'wbg_1',
        type: 'wb_draw_latex',
        x: 60,
        y: 120,
        width: 400,
        height: 80,
      },
      {
        name: 'b1',
        elementId: 'wb_3',
        groupId: 'wbg_2',
        type: 'wb_draw_text',
        x: 60,
        y: 208,
        width: 400,
        height: 60,
      },
      {
        name: 'b2',
        elementId: 'wb_4',
        groupId: 'wbg_2',
        type: 'wb_draw_latex',
        x: 60,
        y: 288,
        width: 400,
        height: 80,
      },
    ],
    references: [],
    guard: {
      codes: [],
      summary: { WB_LAYOUT_GROUP_MOVE: { count: 1, rules: ['layout.group-down'] } },
      details: [['WB_LAYOUT_GROUP_MOVE', 'layout.group-down', 'corrected']],
    },
    screen: {
      outcome: 'pass',
      boardCodes: [],
      standalone: {
        state: 'unknown',
        codes: ['WB_STANDALONE_NOT_TEXT_ONLY', 'WB_STANDALONE_TEXT_NOT_SPOKEN'],
      },
    },
    materialPairs: [],
    states: [
      { at: 4, lifecycle: 'open', live: ['wb_1', 'wb_2'], deleted: [], extent: 562.5, view: 0 },
      {
        at: 7,
        lifecycle: 'open',
        live: ['wb_1', 'wb_2', 'wb_3', 'wb_4'],
        deleted: [],
        extent: 562.5,
        view: 0,
      },
    ],
  },
};

/**
 * W3: the reference cases of plan §4.3 on one board.
 *
 * - `ghost` names no drawing: the reference leaves the list, `WB_REF_UNKNOWN` /
 *   `ref.unknown`;
 * - `later` is drawn AFTER the reference that names it, in the same step: `WB_REF_FORWARD` /
 *   `ref.forward`;
 * - `rule` is on the board: the reference stays, stored as `elementIds: ['wb_1']`;
 * - the last one names two drawings and carries an anchor: it stays with both ids, and the
 *   anchor is left out, `WB_REFER_ANCHOR_DROPPED` / `refer.anchor` (routine).
 * A reference that leaves removes no content: each is a `corrected` detail and adds no code
 * (plan §11.4, item 23). Two findings are not routine, so the slide is `corrected`.
 *
 * Layout: one named group, rows 40–120, 140–220, 240–320, nothing moves.
 * States: everything stands inside the base sheet, so the height stays 562.5 and the view 0.
 */
const W3: WriterFixture = {
  id: 'W3',
  sceneId: 'scene-w3',
  title: 'نظرية فيثاغورس',
  source: 'في المثلث القائم a^2 + b^2 = c^2. مثال: 3^2 + 4^2 = c^2 فيكون c = 5.',
  reply: [
    say('نراجع القاعدة ثم نطبقها على مثال.'),
    formula('rule', 'a^2 + b^2 = c^2', 60, 40, { groupId: 'law' }),
    say('هذه هي القاعدة التي نعتمد عليها.'),
    act('wb_refer', { elementId: 'ghost' }),
    formula('use', '3^2 + 4^2 = c^2', 60, 140, { groupId: 'law' }),
    act('wb_refer', { elementId: 'rule' }),
    say('نعوض بطولي الضلعين في القاعدة نفسها.'),
    act('wb_refer', { elementId: 'later' }),
    formula('later', 'c = 5', 60, 240, { groupId: 'law' }),
    say('فيكون طول الوتر خمسة.'),
    act('wb_refer', { elementIds: ['rule', 'use'], anchor: { text: 'القاعدة' } }),
    say('وهكذا طبقنا القاعدة على المثال.'),
  ],
  expected: {
    types: [
      'speech',
      'wb_open',
      'wb_draw_latex',
      'speech',
      'wb_draw_latex',
      'wb_refer',
      'speech',
      'wb_draw_latex',
      'speech',
      'wb_refer',
      'speech',
      'wb_clear',
      'wb_close',
    ],
    drawings: [
      {
        name: 'rule',
        elementId: 'wb_1',
        groupId: 'wbg_1',
        type: 'wb_draw_latex',
        x: 60,
        y: 40,
        width: 400,
        height: 80,
      },
      {
        name: 'use',
        elementId: 'wb_2',
        groupId: 'wbg_1',
        type: 'wb_draw_latex',
        x: 60,
        y: 140,
        width: 400,
        height: 80,
      },
      {
        name: 'later',
        elementId: 'wb_3',
        groupId: 'wbg_1',
        type: 'wb_draw_latex',
        x: 60,
        y: 240,
        width: 400,
        height: 80,
      },
    ],
    references: [['wb_1'], ['wb_1', 'wb_2']],
    guard: {
      codes: [],
      summary: {
        WB_REF_UNKNOWN: { count: 1, rules: ['ref.unknown'] },
        WB_REF_FORWARD: { count: 1, rules: ['ref.forward'] },
        WB_REFER_ANCHOR_DROPPED: { count: 1, rules: ['refer.anchor'] },
      },
      details: [
        ['WB_REF_UNKNOWN', 'ref.unknown', 'corrected'],
        ['WB_REF_FORWARD', 'ref.forward', 'corrected'],
        ['WB_REFER_ANCHOR_DROPPED', 'refer.anchor', 'corrected'],
      ],
    },
    screen: {
      outcome: 'corrected',
      boardCodes: [],
      standalone: {
        state: 'unknown',
        codes: ['WB_STANDALONE_NOT_TEXT_ONLY', 'WB_STANDALONE_BOARD_CHANGES'],
      },
    },
    materialPairs: [],
    states: [
      { at: 3, lifecycle: 'open', live: ['wb_1'], deleted: [], extent: 562.5, view: 0 },
      { at: 6, lifecycle: 'open', live: ['wb_1', 'wb_2'], deleted: [], extent: 562.5, view: 0 },
      {
        at: 8,
        lifecycle: 'open',
        live: ['wb_1', 'wb_2', 'wb_3'],
        deleted: [],
        extent: 562.5,
        view: 0,
      },
      {
        at: 10,
        lifecycle: 'open',
        live: ['wb_1', 'wb_2', 'wb_3'],
        deleted: [],
        extent: 562.5,
        view: 0,
      },
    ],
  },
};

/**
 * W4: a pair no movement may settle: kept as written and reported, by the guard and, on
 * the same stored board, by the Whiteboard Checker.
 *
 * Layout. Group `eq`: one formula, 60–460 × 40–120. Group `wide`: two texts in one row,
 * x 30–430 and x 600–1000. The group reaches past x 980, so it must be brought inside; it is
 * 1000 − 30 = 970 wide, more than the 960 a group may be, so no single vector can do it:
 * `layout.group-too-wide`, and nothing of a move is applied, the move down included.
 * `b1` (30–430 × 80–140) shares 370 × 40 with the formula: a material pair that stays.
 * Two records, both `WB_LAYOUT_UNRESOLVED` / `layout.group-too-wide`: the group itself (it
 * stays outside the board), and the pair with the placed group. Not routine.
 *
 * Checker: the two stored content boxes overlap by the box rule: `WB_LAYOUT_OVERLAP`, the
 * slide is `flagged`, nothing is moved.
 */
const W4: WriterFixture = {
  id: 'W4',
  sceneId: 'scene-w4',
  title: 'معادلة المستقيم',
  source: 'معادلة المستقيم y = 2x + 1 ميله 2 ومقطعه 1.',
  reply: [
    say('نكتب معادلة المستقيم ثم نقرأ منها الميل.'),
    formula('a1', 'y = 2x + 1', 60, 40, { groupId: 'eq' }),
    say('هذه معادلة المستقيم.'),
    line('b1', 'الميل اثنان', 30, 80, { groupId: 'wide' }),
    line('b2', 'المقطع واحد', 600, 80, { groupId: 'wide' }),
    say('نقرأ الميل والمقطع من المعادلة.'),
  ],
  expected: {
    types: [
      'speech',
      'wb_open',
      'wb_draw_latex',
      'speech',
      'wb_draw_text',
      'wb_draw_text',
      'speech',
      'wb_clear',
      'wb_close',
    ],
    drawings: [
      {
        name: 'a1',
        elementId: 'wb_1',
        groupId: 'wbg_1',
        type: 'wb_draw_latex',
        x: 60,
        y: 40,
        width: 400,
        height: 80,
      },
      {
        name: 'b1',
        elementId: 'wb_2',
        groupId: 'wbg_2',
        type: 'wb_draw_text',
        x: 30,
        y: 80,
        width: 400,
        height: 60,
      },
      {
        name: 'b2',
        elementId: 'wb_3',
        groupId: 'wbg_2',
        type: 'wb_draw_text',
        x: 600,
        y: 80,
        width: 400,
        height: 60,
      },
    ],
    references: [],
    guard: {
      codes: [],
      summary: { WB_LAYOUT_UNRESOLVED: { count: 2, rules: ['layout.group-too-wide'] } },
      details: [
        ['WB_LAYOUT_UNRESOLVED', 'layout.group-too-wide', 'corrected'],
        ['WB_LAYOUT_UNRESOLVED', 'layout.group-too-wide', 'corrected'],
      ],
    },
    screen: {
      outcome: 'flagged',
      boardCodes: ['WB_LAYOUT_OVERLAP'],
      standalone: {
        state: 'unknown',
        codes: ['WB_STANDALONE_NOT_TEXT_ONLY', 'WB_STANDALONE_TEXT_NOT_SPOKEN'],
      },
    },
    materialPairs: [['wb_1', 'wb_2']],
    states: [
      { at: 3, lifecycle: 'open', live: ['wb_1'], deleted: [], extent: 562.5, view: 0 },
      {
        at: 6,
        lifecycle: 'open',
        live: ['wb_1', 'wb_2', 'wb_3'],
        deleted: [],
        extent: 562.5,
        view: 0,
      },
    ],
  },
};

/**
 * W5: no group name at all. Detection (plan §4.4.1): a drawing with no name joins a group
 * by the first signal that yields a candidate; the last one is "same board step, same
 * half". Here each drawing stands alone in its step and none is a heading of the next
 * (a heading and its formula are one step), so each is a group of its own: `wbg_1`,
 * `wbg_2`, `wbg_3`. The three are counted, never listed: one summary entry,
 * `WB_GROUP_FALLBACK` / `group.missing`, count 3, routine. Nothing moves.
 */
const W5: WriterFixture = {
  id: 'W5',
  sceneId: 'scene-w5',
  title: 'حل معادلة بلا أسماء',
  source: 'حل المعادلة 2x + 6 = 20. نطرح 6 من الطرفين: 2x = 14.',
  reply: [
    say('نحل المعادلة نفسها مرة أخرى.'),
    line('title', 'حل المعادلة', 60, 40),
    say('نكتب العنوان.'),
    formula('e1', '2x + 6 = 20', 60, 120),
    say('ثم المعادلة.'),
    formula('e2', '2x = 14', 60, 220),
    say('ثم نطرح ستة من الطرفين.'),
  ],
  expected: {
    types: [
      'speech',
      'wb_open',
      'wb_draw_text',
      'speech',
      'wb_draw_latex',
      'speech',
      'wb_draw_latex',
      'speech',
      'wb_clear',
      'wb_close',
    ],
    drawings: [
      {
        name: 'title',
        elementId: 'wb_1',
        groupId: 'wbg_1',
        type: 'wb_draw_text',
        x: 60,
        y: 40,
        width: 400,
        height: 60,
      },
      {
        name: 'e1',
        elementId: 'wb_2',
        groupId: 'wbg_2',
        type: 'wb_draw_latex',
        x: 60,
        y: 120,
        width: 400,
        height: 80,
      },
      {
        name: 'e2',
        elementId: 'wb_3',
        groupId: 'wbg_3',
        type: 'wb_draw_latex',
        x: 60,
        y: 220,
        width: 400,
        height: 80,
      },
    ],
    references: [],
    guard: {
      codes: [],
      summary: { WB_GROUP_FALLBACK: { count: 3, rules: ['group.missing'] } },
      details: [],
    },
    screen: {
      outcome: 'pass',
      boardCodes: [],
      standalone: {
        state: 'unknown',
        codes: ['WB_STANDALONE_NOT_TEXT_ONLY', 'WB_STANDALONE_TEXT_NOT_SPOKEN'],
      },
    },
    materialPairs: [],
    states: [
      { at: 3, lifecycle: 'open', live: ['wb_1'], deleted: [], extent: 562.5, view: 0 },
      { at: 5, lifecycle: 'open', live: ['wb_1', 'wb_2'], deleted: [], extent: 562.5, view: 0 },
      {
        at: 7,
        lifecycle: 'open',
        live: ['wb_1', 'wb_2', 'wb_3'],
        deleted: [],
        extent: 562.5,
        view: 0,
      },
    ],
  },
};

/**
 * W6: growth, a transform of a drawing above the view, and a delete of the lowest drawing
 * (the shape of AC-06 that a Writer can write: a slide has one board phase, so no clear and
 * reopen).
 *
 * Layout. Group `work`: rows 40–120, 500–580 and 620–700, nothing moves. Group `aside`:
 * one text at x 560–940, which shares no horizontal space with `work`. Nothing is reported.
 *
 * States (window 562.5):
 * - `wb_2` (500–580): height 600.5; view 580 + 24 − 562.5 = 41.5, limited to 38;
 * - `wb_3` (700–760): height 780.5; view 760 + 24 − 562.5 = 221.5, limited to 218;
 * - the transform of `wb_1` (40–120), above the view: 40 − 24 = 16;
 * - the delete of `wb_3`: its box before it goes (700–760) is framed: 221.5, limited to
 *   218. The height stays 780.5: it is a high-water mark;
 * - `wb_4` (620–700) lies inside 218–780.5: the view holds.
 */
const W6: WriterFixture = {
  id: 'W6',
  sceneId: 'scene-w6',
  title: 'تبسيط ثم حل',
  source: 'المعادلة 2x + 6 = 20 تكافئ x + 3 = 10، ومنها 2x = 14 ثم x = 7.',
  reply: [
    say('نبسط المعادلة ثم نحلها.'),
    formula('f1', '2x + 6 = 20', 60, 40, { groupId: 'work' }),
    say('نبدأ بالمعادلة كما هي.'),
    formula('f2', '2x = 14', 60, 500, { groupId: 'work' }),
    say('نطرح ستة من الطرفين.'),
    act('wb_draw_text', {
      elementId: 'note',
      groupId: 'aside',
      content: 'ملاحظة مؤقتة',
      x: 560,
      y: 700,
      width: 380,
      height: 60,
    }),
    say('نكتب ملاحظة جانبية صغيرة.'),
    act('wb_transform', { elementId: 'f1', kind: 'equivalence', latex: 'x + 3 = 10' }),
    say('يمكن أن نقسم المعادلة الأولى على اثنين.'),
    act('wb_delete', { elementId: 'note' }),
    say('لم نعد نحتاج الملاحظة.'),
    formula('f3', 'x = 7', 60, 620, { groupId: 'work' }),
    say('فيكون الناتج سبعة.'),
  ],
  expected: {
    types: [
      'speech',
      'wb_open',
      'wb_draw_latex',
      'speech',
      'wb_draw_latex',
      'speech',
      'wb_draw_text',
      'speech',
      'wb_transform',
      'speech',
      'wb_delete',
      'speech',
      'wb_draw_latex',
      'speech',
      'wb_clear',
      'wb_close',
    ],
    drawings: [
      {
        name: 'f1',
        elementId: 'wb_1',
        groupId: 'wbg_1',
        type: 'wb_draw_latex',
        x: 60,
        y: 40,
        width: 400,
        height: 80,
      },
      {
        name: 'f2',
        elementId: 'wb_2',
        groupId: 'wbg_1',
        type: 'wb_draw_latex',
        x: 60,
        y: 500,
        width: 400,
        height: 80,
      },
      {
        name: 'note',
        elementId: 'wb_3',
        groupId: 'wbg_2',
        type: 'wb_draw_text',
        x: 560,
        y: 700,
        width: 380,
        height: 60,
      },
      {
        name: 'f3',
        elementId: 'wb_4',
        groupId: 'wbg_1',
        type: 'wb_draw_latex',
        x: 60,
        y: 620,
        width: 400,
        height: 80,
      },
    ],
    references: [],
    guard: { codes: [], summary: {}, details: [] },
    screen: {
      outcome: 'pass',
      boardCodes: [],
      standalone: {
        state: 'unknown',
        codes: [
          'WB_STANDALONE_NOT_TEXT_ONLY',
          'WB_STANDALONE_BOARD_CHANGES',
          'WB_STANDALONE_TEXT_NOT_SPOKEN',
        ],
      },
    },
    materialPairs: [],
    states: [
      { at: 3, lifecycle: 'open', live: ['wb_1'], deleted: [], extent: 562.5, view: 0 },
      { at: 5, lifecycle: 'open', live: ['wb_1', 'wb_2'], deleted: [], extent: 600.5, view: 38 },
      {
        at: 7,
        lifecycle: 'open',
        live: ['wb_1', 'wb_2', 'wb_3'],
        deleted: [],
        extent: 780.5,
        view: 218,
      },
      {
        at: 9,
        lifecycle: 'open',
        live: ['wb_1', 'wb_2', 'wb_3'],
        deleted: [],
        extent: 780.5,
        view: 16,
      },
      {
        at: 11,
        lifecycle: 'open',
        live: ['wb_1', 'wb_2'],
        deleted: ['wb_3'],
        extent: 780.5,
        view: 218,
      },
      {
        at: 13,
        lifecycle: 'open',
        live: ['wb_1', 'wb_2', 'wb_4'],
        deleted: ['wb_3'],
        extent: 780.5,
        view: 218,
      },
    ],
  },
};

/**
 * W7: a board of texts only, each said whole in its own sentence, with no transform, delete
 * or reference: the one shape whose standalone state is `complete` (plan §4.11).
 */
const W7: WriterFixture = {
  id: 'W7',
  sceneId: 'scene-w7',
  title: 'الميل والمقطع',
  source: 'الميل يساوي ٢ والمقطع يساوي ٣.',
  reply: [
    say('نراجع تعريفين من الدرس.'),
    line('d1', 'الميل يساوي ٢', 60, 40, { groupId: 'defs' }),
    say('نبدأ بالقاعدة: الميل يساوي ٢.'),
    line('d2', 'المقطع يساوي ٣', 60, 140, { groupId: 'defs' }),
    say('ثم المقطع يساوي ٣.'),
  ],
  expected: {
    types: [
      'speech',
      'wb_open',
      'wb_draw_text',
      'speech',
      'wb_draw_text',
      'speech',
      'wb_clear',
      'wb_close',
    ],
    drawings: [
      {
        name: 'd1',
        elementId: 'wb_1',
        groupId: 'wbg_1',
        type: 'wb_draw_text',
        x: 60,
        y: 40,
        width: 400,
        height: 60,
      },
      {
        name: 'd2',
        elementId: 'wb_2',
        groupId: 'wbg_1',
        type: 'wb_draw_text',
        x: 60,
        y: 140,
        width: 400,
        height: 60,
      },
    ],
    references: [],
    guard: { codes: [], summary: {}, details: [] },
    screen: { outcome: 'pass', boardCodes: [], standalone: { state: 'complete', codes: [] } },
    materialPairs: [],
    states: [
      { at: 3, lifecycle: 'open', live: ['wb_1'], deleted: [], extent: 562.5, view: 0 },
      { at: 5, lifecycle: 'open', live: ['wb_1', 'wb_2'], deleted: [], extent: 562.5, view: 0 },
    ],
  },
};

export const WRITER_FIXTURES: readonly WriterFixture[] = [W1, W2, W3, W4, W5, W6, W7];
export const writerFixture = (id: WriterFixture['id']): WriterFixture =>
  WRITER_FIXTURES.find((fixture) => fixture.id === id)!;

/** The fixtures whose stored documents are exported at S2 and loaded in every state. */
export const EXPORTED_FIXTURES: readonly WriterFixture['id'][] = ['W1', 'W3', 'W6'];

/** A reply with every `groupId` and every `wb_refer` taken out: what the trunk asks for. */
export function withoutBoardAdditions(reply: readonly WriterItem[]): WriterItem[] {
  return reply.flatMap((item): WriterItem[] => {
    if (item.type !== 'action') return [item];
    if (item.name === 'wb_refer') return [];
    const { groupId: _groupId, ...params } = item.params;
    return [{ ...item, params }];
  });
}

/** The outline of a board slide: the planner asked for the board (`[board: …]`). */
export function boardOutlineOf(fixture: { sceneId: string; title: string }, order = 1) {
  return {
    id: `outline-${fixture.sceneId}`,
    type: 'slide' as const,
    slideType: 'content' as const,
    contentRole: 'explanation' as const,
    title: fixture.title,
    description: 'Explain the idea step by step on the board. [board: the worked steps]',
    keyPoints: [fixture.title],
    order,
  };
}

/** The slide a board is taught beside. */
export function boardSlideContentOf(fixture: { title: string }) {
  return {
    elements: [
      {
        id: 'title',
        type: 'text',
        content: `<p><strong>${fixture.title}</strong></p>`,
        left: 100,
        top: 60,
        width: 800,
        height: 80,
      },
    ],
    background: { type: 'solid' as const, color: '#ffffff' },
  };
}

export const boardFlowContext = (version = V16.version) => ({
  teachingModelKey: 'g5',
  teachingModelVersion: version,
  stageKey: 'outcome_visual_explanations',
  flowIndex: 1,
  instructions: 'Teach the idea.',
});

// ── Plan §7.5: the provider workload comparison, runs A to E ────────────────────────────

/**
 * The narration of the workload slide: four sentences. The third is cut twice, once at each
 * anchored drawing of its step: two cuts, the limit of one slide
 * (`MAX_CUE_SPLITS_PER_SCENE`, `lib/choreography/authored-cues.ts`).
 */
export const WORKLOAD_SPEECH = [
  'نحل المعادلة على مراحل قصيرة واضحة.',
  'نكتب المعادلة أولا ثم نطرح ستة من الطرفين.',
  'نقسم الطرفين على اثنين فيكون الناتج سبعة وهو الحل المطلوب.',
  'نتحقق أخيرا بالتعويض في المعادلة الأولى.',
] as const;
/** The words each anchored drawing is cut at: copied from the third sentence. */
export const WORKLOAD_ANCHORS = ['فيكون الناتج سبعة', 'وهو الحل المطلوب'] as const;

export type WorkloadRun = 'A' | 'B' | 'C' | 'D' | 'E';
export const WORKLOAD_RUNS: readonly WorkloadRun[] = ['A', 'B', 'C', 'D', 'E'];

/**
 * Run A is the base: a long board (its last formula stands below the base sheet) whose
 * second step holds the two anchored drawings; no reference and no group name. B adds a
 * group name to every drawing. C adds a reference at the start of a sentence. D adds a
 * reference right after an anchored drawing of its step. E adds a reference between the two
 * anchored drawings of one step. The narration and the anchors are the same in all five.
 */
export function workloadReply(run: WorkloadRun): WriterItem[] {
  const group: Params = run === 'B' ? { groupId: 'steps' } : {};
  const refer = (name: string): WriterItem => act('wb_refer', { elementId: name });
  const [s0, s1, s2, s3] = WORKLOAD_SPEECH;
  const [first, second] = WORKLOAD_ANCHORS;
  return [
    say(s0),
    // Step 1: the equation and the result of the subtraction.
    formula('e1', '2x + 6 = 20', 60, 40, group),
    formula('e2', '2x = 14', 60, 140, group),
    say(s1),
    // Step 2: two drawings, each anchored at its own words of the sentence.
    formula('e3', 'x = 7', 60, 240, { ...group, anchor: { text: first } }),
    ...(run === 'E' ? [refer('e2')] : []),
    line('e4', 'الناتج سبعة', 60, 340, { ...group, anchor: { text: second } }),
    ...(run === 'D' ? [refer('e2')] : []),
    say(s2),
    // Step 3: the check, far down the board.
    ...(run === 'C' ? [refer('e1')] : []),
    formula('e5', '2(7) + 6 = 20', 60, 620, group),
    say(s3),
  ];
}

/** The narration and the anchors of a reply, for the check that the five runs share them. */
export function workloadNarrationOf(reply: readonly WriterItem[]) {
  return {
    speech: reply.flatMap((item) => (item.type === 'text' ? [item.content] : [])),
    anchors: reply.flatMap((item) =>
      item.type === 'action' && item.params.anchor !== undefined
        ? [[item.params.elementId, item.params.anchor]]
        : [],
    ),
  };
}

// ── Plan §4.5: the two classes of guard codes, by hand ──────────────────────────────────

/** Recorded, the status is not changed. */
export const ROUTINE_GUARD_CODES: readonly string[] = [
  'WB_LAYOUT_REFLOW',
  'WB_FORMATION_CAP',
  'WB_FORMATION_MISMATCH',
  'WB_FORMATION_PREFIX',
  'WB_FORMATION_TYPE',
  'WB_LAYOUT_GROUP_MOVE',
  'WB_GROUP_FALLBACK',
  'WB_REFER_ANCHOR_DROPPED',
  'WB_CAMERA_TARGET_OVERSIZED',
];
/** The outcome is at least `corrected`, or a flag. */
export const NON_ROUTINE_GUARD_CODES: readonly string[] = [
  'WB_LAYOUT_UNRESOLVED',
  'WB_REGION_UNKNOWN',
  'WB_REF_UNKNOWN',
  'WB_REF_FORWARD',
  'WB_REF_DELETED',
  'WB_REF_DUPLICATE',
  'WB_GROUP_ID_INVALID',
  'WB_GROUP_AMBIGUOUS',
  'WB_LAYOUT_OCCLUSION',
  'WB_REFER_TARGET_INVALID',
  'WB_GROUP_INVALID',
];
/**
 * The other codes the guard's source names, and why the table of §4.5 does not list them:
 * each removes something (a drawing or the whole board) or refuses a phase, so it is never
 * a correction that could be routine. The screen and the guard both read them as not
 * routine.
 */
export const GUARD_CODES_OUTSIDE_THE_TABLE: readonly string[] = [
  'WB_CONNECTOR_SELF',
  'WB_DELETE_FINAL',
  'WB_GUARD_AFTER_CUE',
  'WB_GUARD_EMPTY',
  'WB_GUARD_INELIGIBLE',
  'WB_GUARD_INTERNAL',
  'WB_GUARD_NON_FINITE',
  'WB_GUARD_NO_SPEECH',
  'WB_GUARD_PROJECTION',
  'WB_GUARD_SEQUENCE_INVALID',
  'WB_GUARD_VIDEO_BEFORE',
  'WB_PHASE_AFTER_VIDEO',
  'WB_PHASE_BOUNDS',
  'WB_PHASE_CAP',
  'WB_PHASE_CLEAR',
  'WB_PHASE_FOREIGN_ACTION',
  'WB_PHASE_ID',
];

// ── Stages, scenes and documents ────────────────────────────────────────────────────────

export const WB_TENANT = 'tenant-wbpi';
/** The three stored Stages every state check reads. */
export const WB_STAGES = {
  /** A DRAFT `g5.v16` package: authoring reads, edits and saves. */
  draft: { tenantId: WB_TENANT, versionId: 'tpv-wbpi-draft', stageId: 'stage-wbpi-draft' },
  /** An APPROVED `g5.v16` package: Staff Preview and learner reads. */
  approved: {
    tenantId: WB_TENANT,
    versionId: 'tpv-wbpi-approved',
    stageId: 'stage-wbpi-approved',
  },
  /** An APPROVED pinned package (`g5.v15`) with a legacy-format board and no media. */
  pinned: { tenantId: WB_TENANT, versionId: 'tpv-wbpi-pinned', stageId: 'stage-wbpi-pinned' },
} as const;
export type WbTarget = { tenantId: string; versionId: string; stageId: string };

export const LEGACY_SCENE_ID = 'scene-legacy-336';
export const PINNED_SCENE_ID = 'scene-pinned';

type Action = Record<string, unknown>;

/** A slide scene that holds `actions`, stored as generation stores one. */
export function boardSceneOf(
  stageId: string,
  sceneId: string,
  order: number,
  title: string,
  actions: readonly Action[],
  record?: unknown,
): AppScene {
  return {
    id: sceneId,
    stageId,
    order,
    title,
    type: 'slide',
    createdAt: WB_NOW,
    updatedAt: WB_NOW,
    content: {
      type: 'slide',
      canvas: {
        id: `canvas-${sceneId}`,
        viewportSize: 1000,
        viewportRatio: 0.5625,
        theme: {
          backgroundColor: '#ffffff',
          themeColors: ['#5b9bd5'],
          fontColor: '#333333',
          fontName: 'Microsoft Yahei',
        },
        elements: [
          {
            type: 'text',
            id: 'el-title',
            content: `<p>${title}</p>`,
            left: 50,
            top: 40,
            width: 900,
            height: 80,
            rotate: 0,
            defaultFontName: 'Microsoft Yahei',
            defaultColor: '#333333',
          },
        ],
      },
    },
    actions,
    ...(record ? { visualValidation: record } : {}),
  } as unknown as AppScene;
}

export function boardDocumentOf(stageId: string, name: string, scenes: AppScene[]): AppDocument {
  return {
    stage: {
      id: stageId,
      name,
      language: 'ar',
      subjectCode: 'MATH',
      createdAt: WB_NOW,
      updatedAt: WB_NOW,
    } as AppStage,
    scenes,
    outline: {
      outlines: [],
      requirement: name,
      generationComplete: true,
      createdAt: WB_NOW,
      updatedAt: WB_NOW,
    },
  } as unknown as AppDocument;
}

/**
 * The pinned package's board: a legacy-format board written by hand (no group field, no
 * reference, nothing below the base sheet), as every stored board was before the feature.
 */
export const PINNED_BOARD_ACTIONS: readonly Action[] = [
  { id: 'p-s0', type: 'speech', text: 'نبدأ بالقاعدة.' },
  { id: 'p-open', type: 'wb_open' },
  {
    id: 'p-wb_1',
    type: 'wb_draw_latex',
    elementId: 'wb_1',
    latex: 'y = 2x + 3',
    x: 60,
    y: 40,
    width: 400,
    height: 80,
  },
  { id: 'p-s1', type: 'speech', text: 'هذه معادلة مستقيم ميله اثنان.' },
  {
    id: 'p-wb_2',
    type: 'wb_draw_text',
    elementId: 'wb_2',
    content: 'الميل اثنان',
    x: 60,
    y: 160,
    width: 400,
    height: 100,
    fontSize: 24,
  },
  { id: 'p-s2', type: 'speech', text: 'والمقطع ثلاثة.' },
  { id: 'p-clear', type: 'wb_clear' },
  { id: 'p-close', type: 'wb_close' },
  { id: 'p-s3', type: 'speech', text: 'انتهينا من القاعدة.' },
];

export function pinnedDocument(): AppDocument {
  const { stageId } = WB_STAGES.pinned;
  return boardDocumentOf(stageId, 'WB pinned', [
    boardSceneOf(stageId, PINNED_SCENE_ID, 1, 'قاعدة المستقيم', PINNED_BOARD_ACTIONS),
  ]);
}

// ── Seeding (any pool) ──────────────────────────────────────────────────────────────────

/** What every seeding function needs of a pool: PGlite in the tests, `pg` in the journeys. */
export interface WbPool {
  query(text: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
}

/** The Teaching Package service's own document store (no editor fence), as generation writes. */
export function serviceDocumentStore(pool: WbPool) {
  return createOwnerBoundDocumentStore<AppScene, AppStage>({
    pool: pool as never,
    ownerId: TEACHING_PACKAGE_STAGE_OWNER,
    validateScene: validateAppScene,
    validateStage: validateAppStage,
    mutationFence: teachingPackageStageGuardFence(),
  });
}

/**
 * The version row of a stored Stage, with the retained run a learner read needs: the
 * attempt hold of `g5.v16` is computed from it and fails closed without it.
 */
export async function seedPackageVersion(
  pool: WbPool,
  target: WbTarget,
  options: { model: { key: string; version: string }; status: 'draft' | 'approved' },
): Promise<void> {
  const learningItem = { type: 'lesson' as const, id: `li-${target.versionId}` };
  const attemptId = `tpa-${target.versionId}`;
  await insertVersion(pool as never, {
    id: target.versionId,
    aggregate: { tenantId: target.tenantId, learningItem },
    version: 1,
    status: options.status,
    currentStageId: target.stageId,
    teachingModel: options.model,
    now: 1,
  });
  await insertAttempt(pool as never, {
    id: attemptId,
    aggregate: { tenantId: target.tenantId, learningItem },
    kind: 'initial',
    status: 'succeeded',
    requestedByActorRef: 'actor-wbpi',
    teachingModel: options.model,
    inputSnapshot: {
      learningItem,
      teachingModel: options.model,
      learningObjectives: [],
      contentUnitRefs: [],
      sourceRefs: [],
      generationContext: {},
      generationOptions: {},
      requirementDigest: '0'.repeat(64),
      requirementPreview: 'wb pi',
      pdfContentSummary: null,
      requestedAt: 1,
      subjectCode: 'MATH',
      bookStructure: { templateVersionId: '3', rules: [], units: [] },
    } as never,
    now: 1,
  });
  await pool.query('UPDATE teaching_package_versions SET current_attempt_id = $2 WHERE id = $1', [
    target.versionId,
    attemptId,
  ]);
  await pool.query(
    'UPDATE teaching_package_generation_attempts SET version_id = $2 WHERE id = $1',
    [attemptId, target.versionId],
  );
  await upsertSourceContext(pool as never, {
    tenantId: target.tenantId,
    attemptId,
    contentResourceId: `cr-${target.versionId}`,
    measuredSha256: '0'.repeat(64),
    text: 'wb pi',
    sourceKind: 'kafuo_normalized',
    normalizedPackageId: `np-${target.versionId}`,
    normalizedSchemaVersion: '1',
  });
  await upsertContentUnits(pool as never, {
    tenantId: target.tenantId,
    attemptId,
    units: [{ unitId: 'u-1', orderIndex: 0, role: 'explanation', normalizedText: 'wb pi' }],
  });
}

// ── Stored rows: the export of the documents written at S2, and their load ──────────────

export interface StoredRows {
  document_stages: Record<string, unknown>[];
  document_scenes: Record<string, unknown>[];
  document_outlines: Record<string, unknown>[];
  /** Who owns each Stage: the row the owner-bound store reads before it serves one. */
  stage_meta: Record<string, unknown>[];
}

/** In load order: a scene, an outline and an owner row each name their Stage. */
const STORED_TABLES = [
  'document_stages',
  'document_scenes',
  'document_outlines',
  'stage_meta',
] as const;

/** The stored rows of the named Stages, as the database holds them. */
export async function exportStoredRows(
  pool: WbPool,
  stageIds: readonly string[],
): Promise<StoredRows> {
  const read = async (table: string, key: string, order: string) =>
    (
      await pool.query(
        `SELECT to_jsonb(t) AS row FROM ${table} t WHERE t.${key} = ANY($1) ORDER BY ${order}`,
        [[...stageIds]],
      )
    ).rows.map((entry) => {
      const { row } = entry as { row: unknown };
      return (typeof row === 'string' ? JSON.parse(row) : row) as Record<string, unknown>;
    });
  return {
    document_stages: await read('document_stages', 'id', 't.id'),
    document_scenes: await read('document_scenes', 'stage_id', 't.stage_id, t.scene_order, t.id'),
    document_outlines: await read('document_outlines', 'stage_id', 't.stage_id'),
    stage_meta: await read('stage_meta', 'stage_id', 't.stage_id'),
  };
}

/**
 * Stored rows into a database, as ROWS: no store, so no validator runs at the load. That is
 * how a rollback finds data written before it.
 */
export async function loadStoredRows(pool: WbPool, rows: StoredRows): Promise<void> {
  for (const table of STORED_TABLES) {
    for (const row of rows[table]) {
      await pool.query(
        `INSERT INTO ${table} SELECT * FROM jsonb_populate_record(null::${table}, $1::jsonb)`,
        [JSON.stringify(row)],
      );
    }
  }
}

/** A value as JSON with every object's keys in one order. */
export const canonicalJson = (value: unknown): string =>
  JSON.stringify(value, (_key, member: unknown) =>
    member !== null && typeof member === 'object' && !Array.isArray(member)
      ? Object.fromEntries(Object.entries(member).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : member,
  );

// ── Grants (the real grant code, the current secret) ────────────────────────────────────

export interface WbGrant {
  token: string;
  payload: EditorGrantPayload;
}

const syntheticRef = (label: string) =>
  `wbpi_${label}_${randomBytes(9).toString('base64url')}`.slice(0, 64);

const syntheticStudent = (studentRef: string) => ({
  studentRef,
  academic: {
    curriculumName: 'Synthetic curriculum',
    curriculumVersionLabel: 'synthetic',
    gradeLabel: 'Grade 10',
  },
  subject: { code: 'MATH', nameAr: null, nameEn: 'Mathematics', academicLanguage: 'ar' },
  entitlements: { help: true },
});

/**
 * A Staff Preview learner grant in the shape a redeemed handoff has: the signed audience
 * and the signed Teaching Model claim. `model` null: a grant without the claim.
 */
export function mintStaffPreviewClaimGrant(
  target: WbTarget,
  model: string | null = V16.version,
): WbGrant {
  return buildEditorGrantPayload({
    ...target,
    capability: 'read',
    purpose: 'learner',
    learnerRef: syntheticRef('staff'),
    student: syntheticStudent(syntheticRef('staff')) as never,
    audience: STAFF_PREVIEW_AUDIENCE,
    ...(model ? { teachingModelVersion: model } : {}),
  });
}

/** An ordinary learner grant (no audience), with the signed Teaching Model claim. */
export function mintLearnerClaimGrant(target: WbTarget, model: string = V16.version): WbGrant {
  return buildEditorGrantPayload({
    ...target,
    capability: 'read',
    purpose: 'learner',
    learnerRef: syntheticRef('learner'),
    student: syntheticStudent(syntheticRef('learner')) as never,
    teachingModelVersion: model,
  });
}

/** An authoring grant: `edit` (write) or `preview` (read). */
export function mintAuthoringGrantFor(target: WbTarget, purpose: 'edit' | 'preview'): WbGrant {
  return buildEditorGrantPayload({
    ...target,
    capability: purpose === 'edit' ? 'write' : 'read',
    purpose,
  });
}

/** The `Cookie` header value that carries these grants, as a browser sends it. */
export const grantCookieOf = (...grants: WbGrant[]): string =>
  `${TEACHING_PACKAGE_GRANT_COOKIE}=${encodeURIComponent(
    JSON.stringify(grants.map((grant) => grant.token)),
  )}`;

// ── The tree probe: which of the four code states of plan §9.2 this checkout is ─────────

export type WbState = 'S1' | 'S2' | 'S3' | 'S4';

export interface WbTreeProbe {
  /** P7a: the stage-meta selection and its one reader. In every state. */
  p7a: boolean;
  /** The three marks of the ONE P7b commit. All three, or none. */
  p7b: boolean[];
  /** One mark of P2b, P2c and P3 each. All three, or none. */
  guard: boolean[];
  /** The loaded (built) generation package holds the guard series' export. */
  builtGuard: boolean | null;
  /** `node_modules/@openmaic/generation` is this checkout's own package. */
  ownPackages: boolean;
  /** The state, or `null` when the marks disagree. */
  state: WbState | null;
  /** Why there is no state, or what else is wrong with the checkout. Empty when sound. */
  problems: string[];
}

/**
 * Reads the working tree, never the behaviour: a broken delivery must not be read as "the
 * delivery was reverted" and passed. `generationModule` is the loaded package namespace,
 * when the caller has one: a reverted or restored guard series needs a rebuilt `dist`, and
 * a stale one is told here.
 */
export function probeWhiteboardTree(
  root: string,
  generationModule?: Record<string, unknown>,
): WbTreeProbe {
  const holds = (file: string, text: string): boolean => {
    const path = join(root, file);
    return existsSync(path) && readFileSync(path, 'utf8').includes(text);
  };
  const p7a = holds('lib/classroom/stage-ownership-signal.ts', 'lectureBoardRuntimeFor');
  const p7b = [
    existsSync(join(root, 'lib/persistence/lecture-board-runtime-fetch.ts')),
    holds('lib/playback/attempt-hold.ts', WB_CAPABILITY_TOKEN),
    holds('lib/server/teaching-package/learner-audience.ts', 'lectureBoardDeliveryFor'),
  ];
  const generation = 'packages/@openmaic/generation';
  const guard = [
    holds(`${generation}/src/action-parser.ts`, 'admitByName'),
    holds(`${generation}/src/index.ts`, 'isRoutineBoardGuardCode'),
    holds(`${generation}/src/scene-generator.ts`, 'BOARD_STEP_RULE_V16'),
  ];
  const builtGuard = generationModule ? 'isRoutineBoardGuardCode' in generationModule : null;
  let ownPackages = false;
  try {
    ownPackages =
      realpathSync(join(root, 'node_modules/@openmaic/generation')) ===
      realpathSync(join(root, generation));
  } catch {
    ownPackages = false;
  }

  const problems: string[] = [];
  const all = (marks: boolean[]) => marks.every(Boolean);
  const none = (marks: boolean[]) => marks.every((mark) => !mark);
  if (!p7a) {
    problems.push(
      'P7a is not in this tree (no lectureBoardRuntimeFor): this is the trunk before Landing 1, where the integration test series does not run.',
    );
  }
  if (!all(p7b) && !none(p7b)) {
    problems.push(`Half a P7b commit: its three marks are ${JSON.stringify(p7b)}.`);
  }
  if (!all(guard) && !none(guard)) {
    problems.push(
      `Part of the guard series only: the marks of P2b, P2c and P3 are ${JSON.stringify(guard)}. The series is reverted whole or not at all.`,
    );
  }
  if (builtGuard !== null && all(guard) !== builtGuard && (all(guard) || none(guard))) {
    problems.push(
      `The built generation package is stale: the source ${all(guard) ? 'holds' : 'does not hold'} the guard series and the loaded package ${builtGuard ? 'does' : 'does not'}. Rebuild it: pnpm --filter @openmaic/generation run build.`,
    );
  }
  if (!ownPackages) {
    problems.push(
      'node_modules/@openmaic/generation is not this checkout’s own package: tests here would run another checkout’s build.',
    );
  }
  const decided = (all(p7b) || none(p7b)) && (all(guard) || none(guard));
  const state: WbState | null = !decided
    ? null
    : all(p7b)
      ? all(guard)
        ? 'S2'
        : 'S1'
      : all(guard)
        ? 'S3'
        : 'S4';
  return { p7a, p7b, guard, builtGuard, ownPackages, state, problems };
}

/** `WB_PI_STATE`, when the caller declared one. It must equal the probed state. */
export function declaredWhiteboardState(): string | null {
  const declared = process.env.WB_PI_STATE?.trim().toUpperCase();
  return declared ? declared : null;
}
