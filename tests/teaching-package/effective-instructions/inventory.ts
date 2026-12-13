/**
 * Global Teaching Performance DG2-WP1 T1: the effective-instruction inventory generator.
 * Test-time only (no runtime code imports it; no model is ever called).
 *
 * For every Teaching Model version the Backend still routes (g5.v1–g5.v14, read from the
 * DG1-WP4 shared matrix) × every routed subject, it renders the prompts each recipient
 * really receives, by running the Teaching Engine's own code:
 * - planner, slide writer, quiz writer, slide assistance, narration per slide role and quiz
 *   narration: the REAL `generateClassroom` with only the model boundary stubbed (the
 *   planner answer is the fixture plan; its prompt is rendered by the real
 *   `buildOutlinePrompt` from the exact arguments `generateClassroom` passed);
 * - the Kafuo requirement: the real `buildKafuoStartRequest` (Kafuo requirement + book
 *   rules) and the runner's real `withServerAssignedTeachingStage`, `bookPartsRequirement`
 *   and `exerciseBlockRequirement`;
 * - reviewer, trim, repair, plan review, Pi, Stage Help and the Free Chat tutor: their real
 *   builders (see the test file).
 *
 * The runner → `generateClassroom` input mapping is the one part that is mirrored, not
 * called, because `runKafuoAttempt` has no pure builder (it acquires sources and reads the
 * database inline). {@link generationInputFor} restates it field by field with the
 * `generation-runner.ts` line each field comes from, and derives every switch from the
 * runner's own exported predicates (`is*Model`), never from a copied version list.
 *
 * Snapshot format (byte-exact, deduplicated): each prompt is split at its markdown headings
 * into sections (`splitSections`; joining the sections gives back the exact bytes). The
 * manifest maps every cell key to its full-text SHA-256 and its section hashes; each unique
 * section is stored once in `sections.json`.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

import {
  exerciseBlockRequirement,
  isBoardTeachingModel,
  isBoardV16Model,
  isBookPartPlacementModel,
  isGuideAnswerModel,
  isLearnerFirstModel,
  isLessonBudgetModel,
  isOneSlideCheckLesson,
  isTeacherParityModel,
  learnerFirstVisualsOf,
  annotateBookMarkers,
  teacherParityBook,
} from '@/lib/server/teaching-package/book-coverage';
import {
  bookPartMapFor,
  bookPartsRequirement,
} from '@/lib/server/teaching-package/book-part-placement';
import { KAFUO_DEFERRED_WIDGET_TYPES } from '@/lib/server/teaching-package/kafuo-game-deferral';
import {
  buildKafuoStartRequest,
  TEACHING_SKILLS_CONTRACT_V1,
} from '@/lib/server/teaching-package/kafuo-request';
import { withServerAssignedTeachingStage } from '@/lib/server/teaching-package/kafuo-requirement';
import {
  lessonBudgetLimitsForBook,
  reservedAttemptQuizCount,
} from '@/lib/server/teaching-package/lesson-budget';
import { sacredPolicyMode } from '@/lib/server/teaching-package/sacred-text';

import {
  BOOK,
  flowFor,
  LEARNING_ITEM,
  LEARNING_OBJECTIVES,
  LESSON_LANGUAGE,
  SHARED_MATRIX,
  SOURCE_TEXT,
  UNIT_TEXTS,
} from './fixture-lesson';

export const SNAPSHOT_DIR = join(process.cwd(), 'tests/fixtures/effective-instructions');
export const MANIFEST_PATH = join(SNAPSHOT_DIR, 'manifest.json');
export const SECTIONS_PATH = join(SNAPSHOT_DIR, 'sections.json');

/** The switch profile of one version, from the runner's own exported predicates. */
export interface VersionProfile {
  version: string;
  bookStructured: boolean;
  teacherParity: boolean;
  learnerFirst: boolean;
  guideAnswer: boolean;
  bookPartPlacement: boolean;
  lessonBudget: boolean;
  subjectSkill: boolean;
}

export function versionProfile(version: string): VersionProfile {
  const model = { key: 'g5', version };
  return {
    version,
    // Backend-owned switch (the request carries a book map from g5.v7): the shared matrix.
    bookStructured: SHARED_MATRIX.switches.bookStructured!.includes(version),
    teacherParity: isTeacherParityModel(model),
    learnerFirst: isLearnerFirstModel(model),
    guideAnswer: isGuideAnswerModel(model),
    bookPartPlacement: isBookPartPlacementModel(model),
    lessonBudget: isLessonBudgetModel(model),
    // Backend-owned switch (the Flow carries the subject Skill from g5.v9): the shared matrix.
    subjectSkill: SHARED_MATRIX.switches.subjectSkill!.includes(version),
  };
}

/** The Kafuo request the Backend would send for the fixture lesson (fixture data). */
function kafuoRequestFor(version: string, subject: string): Record<string, unknown> {
  const profile = versionProfile(version);
  return {
    requestId: 'inv-request',
    actorRef: 'inv-actor',
    teachingSkillsContract: TEACHING_SKILLS_CONTRACT_V1,
    learningItem: { ...LEARNING_ITEM, subjectOffering: { code: subject } },
    learningObjectives: LEARNING_OBJECTIVES,
    teachingModel: { key: 'g5', version, flow: flowFor(version, subject) },
    contentResource: {
      id: 'inv-resource',
      mimeType: 'application/pdf',
      url: 'https://example.invalid/inv.pdf',
    },
    generation: {},
    ...(profile.bookStructured ? { bookStructure: structuredClone(BOOK) } : {}),
  };
}

/**
 * The requirement `runKafuoAttempt` sends (`generation-runner.ts:1093-1166`): the request's
 * requirement from the real `buildKafuoStartRequest`, then the runner's own pieces.
 */
export function kafuoRequirementFor(version: string, subject: string): string {
  const request = kafuoRequestFor(version, subject);
  const { kafuo } = buildKafuoStartRequest(
    request as never,
    {
      tenantId: 'inv-tenant',
      learningItem: { type: 'lesson', id: LEARNING_ITEM.id },
    } as never,
  );
  const profile = versionProfile(version);
  const model = { key: 'g5', version };
  const book = profile.bookStructured ? kafuo.bookStructure : undefined;
  // :689 — the coverage book (g5.v8+ adds the teacher-parity fields; no unit facts here).
  const coverageBook = teacherParityBook(book, model, null, null, subject);
  // :687 — the lesson parts (g5.v12+).
  const bookPartMap = bookPartMapFor(model, book, kafuo.learningObjectives, kafuo.teachingFlow);
  const isLessonBudget = profile.lessonBudget;
  const isMathLessonBudget = coverageBook?.oneSlideChecks === true;
  const caps = lessonBudgetLimitsForBook(coverageBook);
  const reserved =
    isLessonBudget && coverageBook
      ? reservedAttemptQuizCount(coverageBook, undefined, undefined, {
          oneSlideChecks: isMathLessonBudget,
        })
      : 0;
  // :1093 — the parts list.
  const lessonParts = bookPartMap
    ? bookPartsRequirement(
        bookPartMap,
        kafuo.teachingFlow,
        null,
        null,
        isLessonBudget
          ? {
              lessonBudget: true,
              ...(isMathLessonBudget ? { oneSlideChecks: true } : {}),
              reservedAttemptQuizzes: reserved,
              maxScenes: caps.maxScenes,
            }
          : {},
      )
    : '';
  // :946 — the exercises block.
  const exerciseBlock = exerciseBlockRequirement(coverageBook);
  // :1155 — C5.9: where the server assigns `teachingStage`.
  const requirement =
    isLessonBudget && bookPartMap
      ? withServerAssignedTeachingStage(kafuo.requirement)
      : kafuo.requirement;
  // :1165 — a normalized source adds the grounding sentence (no withheld visuals here).
  return `${requirement}${lessonParts}${exerciseBlock}\n\nFor every outline, return a non-empty machine-readable sourceContentUnitIds array copied exactly from the [[CONTENT_UNIT]] identifiers in the authoritative normalized source.`;
}

/**
 * The `generateClassroom` input `runKafuoAttempt` builds (`generation-runner.ts:1164-1330`),
 * restated field by field. Fields that only arm a post-generation code check and change no
 * first-call prompt are left out and named in the evidence record: `checkQuizKeys` (:1230),
 * `writtenFactUnits` (:1253), `guideAnswerGuard` (:1756), `definitionKeyConcepts` (:1300),
 * `findDuplicateSourceVisuals` (:1260). `modelPolicy`/`attribution` only route the call.
 */
export function generationInputFor(version: string, subject: string): Record<string, unknown> {
  const profile = versionProfile(version);
  const model = { key: 'g5', version };
  const flow = flowFor(version, subject);
  const book = profile.bookStructured ? structuredClone(BOOK) : undefined;
  const bookPartMap = bookPartMapFor(model, book, LEARNING_OBJECTIVES as never, flow);
  const sacredQuotes: never[] = [];
  return {
    requirement: kafuoRequirementFor(version, subject),
    // :1167 — markers carry each unit's book kind and part (g5.v7+); v10 strips figure
    // descriptions (the fixture has none).
    pdfContent: { text: annotateBookMarkers(SOURCE_TEXT, book), images: [], pdfImages: [] },
    teachingFlow: flow,
    prohibitedWidgetTypes: KAFUO_DEFERRED_WIDGET_TYPES,
    sacredText: { quotes: sacredQuotes, mode: sacredPolicyMode(sacredQuotes, subject) },
    keyedQuizzesOnly: true,
    language: LESSON_LANGUAGE,
    subjectCode: subject,
    normalizedGrounding: true,
    sourceUnits: Object.entries(UNIT_TEXTS).map(([id, text]) => ({
      id,
      title: null,
      text,
      contentRevisionId: 'inv-revision',
    })),
    // :1218 — g5.v12+ with a normalized source and a book map.
    ...(book && profile.bookPartPlacement
      ? {
          bookGroundedQuestions: {
            checkUnitIds: book.units
              .filter((unit) => unit.element === 'try_it')
              .map((unit) => String(unit.contentUnitId)),
          },
        }
      : {}),
    // :1260 — g5.v8+.
    ...(profile.teacherParity ? { visibleWorkingSteps: true } : {}),
    // :1265 — g5.v10+.
    ...(profile.learnerFirst
      ? { learnerFirst: true, learnerFirstVisuals: learnerFirstVisualsOf(book) }
      : {}),
    // :1269 — g5.v13+.
    ...(profile.lessonBudget ? { allowNarrationPoints: true } : {}),
    // :1273 — g5.v13+ with a book-part map: its presence takes `teachingStage` out of the
    // planner's contract (the identity here assigns nothing; the prompt depends only on it
    // being present).
    ...(profile.lessonBudget && bookPartMap
      ? { assignPlanFields: (outlines: readonly unknown[]) => [...outlines] }
      : {}),
    // :1323 — every Kafuo request since Module 2 carries the Teaching Skills marker.
    governed: { contract: TEACHING_SKILLS_CONTRACT_V1, teachingModel: model, flow },
    // :1328 — the lecture board's one switch (g5.v16 only since O-3 / d-10; never on a
    // pinned version, so no pinned cell changes).
    ...(isBoardTeachingModel(model, subject) ? { boardTeaching: true } : {}),
    // GTP DG4-L2 — the checked board's guard profile (no prompt change).
    ...(isBoardV16Model(model, subject) ? { boardV16: true } : {}),
  };
}

/** One-slide checks on this version × subject (`isOneSlideCheckLesson`). */
export function oneSlideChecks(version: string, subject: string): boolean {
  return isOneSlideCheckLesson({ key: 'g5', version }, subject);
}

// ── Prompt classification ──────────────────────────────────────────────────────

const RECIPIENT_BY_HEADING: ReadonlyArray<[RegExp, string]> = [
  [/^# Scene Outline Generator/m, 'planner'],
  [/^# Slide Action Generator/m, 'narration'],
  [/^# Quiz Action Generator/m, 'quiz-narration'],
  [/^# Quiz Content Generator/m, 'quiz-writer'],
  [/^# Slide Assistance Author/m, 'slide-assistance'],
  [/^# Slide Content Generator/m, 'slide-writer'],
];

/** The recipient a captured system prompt belongs to, from its first heading. */
export function recipientOf(system: string): string {
  for (const [pattern, recipient] of RECIPIENT_BY_HEADING) {
    if (pattern.test(system)) return recipient;
  }
  const heading = /^# .*$/m.exec(system)?.[0] ?? system.slice(0, 40);
  return `other:${heading}`;
}

// ── Snapshot format ────────────────────────────────────────────────────────────

/** Split at markdown headings; `sections.join('')` is the exact input. */
export function splitSections(text: string): string[] {
  const parts = text.split(/(?=^#{1,3} )/m);
  return parts.length > 0 ? parts : [''];
}

export const sha256 = (text: string): string =>
  createHash('sha256').update(text, 'utf8').digest('hex');

export interface InventorySnapshot {
  manifest: {
    contract: 'kafuo.effective-instructions.v1';
    description: string;
    profiles: Record<string, VersionProfile>;
    /** `sections`: the section ids, space-separated, in order. */
    cells: Record<string, { sha256: string; bytes: number; sections: string }>;
  };
  sections: Record<string, string>;
}

const SECTION_ID_LENGTH = 16;

export function buildSnapshot(
  cells: ReadonlyMap<string, string>,
  profiles: Record<string, VersionProfile>,
): InventorySnapshot {
  const sections: Record<string, string> = {};
  const manifestCells: InventorySnapshot['manifest']['cells'] = {};
  for (const key of [...cells.keys()].sort()) {
    const text = cells.get(key)!;
    const ids = splitSections(text).map((section) => {
      const id = sha256(section).slice(0, SECTION_ID_LENGTH);
      if (sections[id] !== undefined && sections[id] !== section) {
        throw new Error(`section id collision at ${id}`);
      }
      sections[id] = section;
      return id;
    });
    manifestCells[key] = {
      sha256: sha256(text),
      bytes: Buffer.byteLength(text, 'utf8'),
      sections: ids.join(' '),
    };
  }
  const sortedSections = Object.fromEntries(
    Object.keys(sections)
      .sort()
      .map((id) => [id, sections[id]!]),
  );
  return {
    manifest: {
      contract: 'kafuo.effective-instructions.v1',
      description:
        'Global Teaching Performance DG2-WP1 T1/T5: the effective prompts per Teaching Model version x subject x recipient, rendered by the Teaching Engine builders from one fixture lesson. Regenerate only on purpose: GTP_WRITE_EFFECTIVE_INSTRUCTIONS=1. Cell text = the listed sections joined in order; sha256 is of the full text.',
      profiles,
      cells: manifestCells,
    },
    sections: sortedSections,
  };
}

/** The exact text of one cell, rebuilt from the stored sections. */
export function cellText(snapshot: InventorySnapshot, key: string): string | undefined {
  const cell = snapshot.manifest.cells[key];
  if (!cell) return undefined;
  return cell.sections
    .split(' ')
    .map((id) => snapshot.sections[id] ?? '')
    .join('');
}

export function readSnapshot(): InventorySnapshot {
  return {
    manifest: JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')),
    sections: JSON.parse(readFileSync(SECTIONS_PATH, 'utf8')),
  };
}

/** Written in the repository's Prettier JSON shape, so a regenerated file passes `--check`. */
export function writeSnapshot(snapshot: InventorySnapshot): void {
  mkdirSync(dirname(MANIFEST_PATH), { recursive: true });
  writeFileSync(MANIFEST_PATH, `${JSON.stringify(snapshot.manifest, null, 2)}\n`, 'utf8');
  writeFileSync(SECTIONS_PATH, `${JSON.stringify(snapshot.sections, null, 2)}\n`, 'utf8');
}
