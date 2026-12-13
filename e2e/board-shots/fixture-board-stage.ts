/**
 * Synthetic lecture-board Stage for proving the capture method (`BOARD_FIXTURE=1`).
 *
 * Never stored: the capture spec answers the browser's document read for this id from
 * memory (`page.route`), so no database row and no file is written. The envelope and the
 * `wb_*` parameter shapes are the stored ones (`GET /api/persistence/documents/<id>`,
 * `packages/@openmaic/dsl/src/action.ts`).
 *
 * Board of scene 2 (one phase, four steps, 9 drawings): a text heading, a LaTeX fraction,
 * a table, two axes with arrows, a line through two points, a point, and its label.
 */
export const FIXTURE_STAGE_ID = 'stage-board-shots-fixture';

const NOW = 1_796_000_000_000;

const theme = {
  backgroundColor: '#ffffff',
  themeColors: ['#5b9bd5', '#ed7d31', '#a5a5a5', '#ffc000', '#4472c4'],
  fontColor: '#333333',
  fontName: 'Microsoft Yahei',
};

const slide = (sceneId: string, title: string) => ({
  type: 'slide',
  canvas: {
    id: `canvas-${sceneId}`,
    viewportSize: 1000,
    viewportRatio: 0.5625,
    theme,
    elements: [
      {
        type: 'text',
        id: `${sceneId}-title`,
        content: `<p><strong>${title}</strong></p>`,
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
});

const speech = (id: string, text: string) => ({ id, type: 'speech', text });

export const FIXTURE_BOARD_SCENE_ID = 'fx-scene-board';

const boardActions = [
  speech('fx-s0', 'طيب، خلونا نحسب ميل المستقيم على السبورة.'),
  { id: 'fx-open', type: 'wb_open' },
  // Step 1: heading (text)
  {
    id: 'fx-d1',
    type: 'wb_draw_text',
    elementId: 'wb_1',
    // Plain text, as stored lecture boards hold it (the lecture board never renders HTML).
    content: 'ميل المستقيم المار بالنقطتين (١، ٢) و (٣، ٦)',
    x: 480,
    y: 20,
    width: 480,
    height: 60,
    fontSize: 22,
    color: '#1f2937',
  },
  speech('fx-s1', 'عندنا نقطتين، ونبغى الميل بينهم.'),
  // Step 2: the rule and the substitution (LaTeX fractions)
  {
    id: 'fx-d2',
    type: 'wb_draw_latex',
    elementId: 'wb_2',
    latex: 'm = \\frac{y_2 - y_1}{x_2 - x_1}',
    x: 40,
    y: 30,
    width: 300,
    height: 90,
  },
  {
    id: 'fx-d3',
    type: 'wb_draw_latex',
    elementId: 'wb_3',
    latex: 'm = \\frac{6 - 2}{3 - 1} = \\frac{4}{2} = 2',
    x: 40,
    y: 140,
    width: 380,
    height: 90,
  },
  speech('fx-s2', 'الميل يساوي فرق الصادات على فرق السينات، يطلع معنا اثنين.'),
  // Step 3: a table of values
  {
    id: 'fx-d4',
    type: 'wb_draw_table',
    elementId: 'wb_4',
    x: 40,
    y: 270,
    width: 380,
    height: 150,
    data: [
      ['x', '1', '2', '3'],
      ['y', '2', '4', '6'],
    ],
  },
  speech('fx-s3', 'وهذا جدول القيم للمستقيم نفسه.'),
  // Step 4: two axes, the line, a point and its label
  {
    id: 'fx-d5',
    type: 'wb_draw_line',
    elementId: 'wb_5',
    startX: 540,
    startY: 500,
    endX: 940,
    endY: 500,
    color: '#333333',
    width: 2,
    style: 'solid',
    points: ['', 'arrow'],
  },
  {
    id: 'fx-d6',
    type: 'wb_draw_line',
    elementId: 'wb_6',
    startX: 580,
    startY: 530,
    endX: 580,
    endY: 120,
    color: '#333333',
    width: 2,
    style: 'solid',
    points: ['', 'arrow'],
  },
  {
    id: 'fx-d7',
    type: 'wb_draw_line',
    elementId: 'wb_7',
    startX: 580,
    startY: 500,
    endX: 804,
    endY: 155,
    color: '#2563eb',
    width: 3,
    style: 'solid',
    points: ['', ''],
  },
  {
    id: 'fx-d8',
    type: 'wb_draw_shape',
    elementId: 'wb_8',
    shape: 'circle',
    x: 771,
    y: 191,
    width: 18,
    height: 18,
    fillColor: '#dc2626',
  },
  {
    id: 'fx-d9',
    type: 'wb_draw_text',
    elementId: 'wb_9',
    content: '(٣، ٦)',
    x: 800,
    y: 175,
    width: 110,
    height: 44,
    fontSize: 20,
    color: '#dc2626',
  },
  speech('fx-s4', 'وهذي النقطة ثلاثة وستة على المستقيم.'),
  { id: 'fx-clear', type: 'wb_clear' },
  { id: 'fx-close', type: 'wb_close' },
  speech('fx-s5', 'نرجع الحين للشريحة.'),
];

/** The document read's body for the fixture Stage (the stored envelope). */
export function fixtureBoardDocument() {
  return {
    dslVersion: '0.3.0',
    stage: {
      id: FIXTURE_STAGE_ID,
      name: 'Board shots fixture',
      style: 'interactive',
      language: 'ar',
      textDirection: 'rtl',
      createdAt: NOW,
      updatedAt: NOW,
      generatedAgentConfigs: [{ id: 'agent-1', name: 'Agent 1', priority: 1 }],
    },
    outline: {
      createdAt: NOW,
      updatedAt: NOW,
      generationComplete: true,
      outlines: [],
    },
    scenes: [
      {
        id: 'fx-scene-plain',
        stageId: FIXTURE_STAGE_ID,
        type: 'slide',
        title: 'شريحة بدون سبورة',
        order: 1,
        createdAt: NOW,
        updatedAt: NOW,
        content: slide('fx-scene-plain', 'شريحة بدون سبورة'),
        actions: [speech('fx-p0', 'هذي شريحة عادية بدون سبورة.')],
      },
      {
        id: FIXTURE_BOARD_SCENE_ID,
        stageId: FIXTURE_STAGE_ID,
        type: 'slide',
        title: 'ميل المستقيم',
        order: 2,
        createdAt: NOW,
        updatedAt: NOW,
        content: { ...slide(FIXTURE_BOARD_SCENE_ID, 'ميل المستقيم'), contentRole: 'explanation' },
        actions: boardActions,
      },
    ],
  };
}
