'use client';

import {
  createContext,
  memo,
  useState,
  useMemo,
  useCallback,
  useEffect,
  useRef,
  useContext,
} from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { answerIncludesOption } from '@/lib/quiz/grading';
import {
  PieChart,
  CheckCircle2,
  XCircle,
  RotateCcw,
  ChevronRight,
  Check,
  BookOpenText,
  Loader2,
  Sparkles,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useI18n } from '@/lib/hooks/use-i18n';
import { getCurrentModelConfig } from '@/lib/utils/model-config';
import { createLogger } from '@/lib/logger';

const log = createLogger('QuizView');
import type { QuizQuestion } from '@/lib/types/stage';
import { SpeechButton } from '@/components/audio/speech-button';
import { isTypedQuestionType } from '@/lib/delivery/interactive-compatibility';
import type { TypedAnswerType } from '@/lib/interaction/typed-answers';
import { TypedAnswerField, typedInputSubmittable } from './typed-answer-field';
import {
  gradeChoiceQuestions,
  gradeTypedQuestions,
  isLearnerDeliveredQuestion,
  isShortAnswer,
  learnerSafeResults,
  summarizeQuizResults,
  unavailableResult,
  type QuestionResult,
  type QuizScoreSummary,
} from '@/lib/quiz/grading';
import { isLearnerDeliveryStage } from '@/lib/classroom/stage-ownership-signal';
import {
  bindLearner,
  isLearnerBindingCurrent,
  stageLearnerKey,
  useStageLearnerKey,
} from '@/lib/classroom/learner-binding';
import {
  gradeLearnerQuizResponse,
  isTerminalLineage,
  learnerGradeRecordOf,
  learnerResultsForStorage,
  lineageRecordOf,
  quizResultsFromLearnerGrade,
  readLearnerSubmission,
  IN_PROGRESS_RECORD,
  UNCERTAIN_RECORD,
  usesLearnerStageGrading,
  type LearnerGradeRecord,
} from '@/lib/playback/attempt-hold';
import {
  isLaterQuizAttempt,
  isQuizGradeSettlementStale,
  isQuizGradeSuperseded,
  loadQuizTerminal,
  openActivityPartition,
  notePendingQuizGradeReply,
  pendingQuizGrades,
  quizGradeNeedsAnswerAgain,
  removePendingQuizGrade,
  removeUncertainQuizGrades,
  retirePendingQuizGrade,
  savePendingQuizGrade,
  saveQuizRetakeLineage,
  saveQuizTerminal,
  subscribeLearnerStorage,
  takeQuizRetakeLineage,
  type PendingQuizGrade,
} from '@/lib/interaction/activity-storage';
import { useStageStore } from '@/lib/store/stage';
import { stageFigurePath } from '@/lib/server/teaching-package/stage-figure-path';
import { renderQuizMathText } from '@/lib/quiz/math-text';
import { readProofScaffold } from '@/lib/quiz/proof-scaffold';
import { writeDraftRecovery } from '@/lib/quiz/persistence';
import { EditorQuizContext, type EditorQuizPreview } from '@/lib/quiz/editor-preview';
import {
  createQuizAttemptWriter,
  loadQuizAttemptState,
  QuizRetryProgressedError,
  rootAttemptId,
  type QuizAttemptWriter,
} from '@/lib/quiz/runtime';
import {
  createQuizViewLifetime,
  isQuizRuntimeReady,
  persistQuizReview,
  persistQuizRetry,
  persistQuizSubmission,
  quizViewStateFromAttempt,
  runQuizPersistenceTransition,
  type QuizRuntimeGate,
  type QuizViewLifetime,
} from '@/lib/quiz/view-state';

// ─── Types ──────────────────────────────────────────────────────────────────

type Phase = 'not_started' | 'answering' | 'submitting' | 'grading' | 'reviewing';

interface QuizViewProps {
  readonly inlinePractice?: boolean;
  readonly questions: QuizQuestion[];
  readonly sceneId: string;
  readonly stageId: string;
}

export const QuizMathText = memo(function QuizMathText({
  text,
  className,
  allowDisplayMode = false,
}: {
  text: string;
  className?: string;
  allowDisplayMode?: boolean;
}) {
  // Keep a whole equation (including neutral operators and signs) in one
  // bidi isolate. Do not split explicit TeX delimiters or their contents.
  const parts = useMemo(
    () =>
      /\$|\\[([]/.test(text)
        ? [text]
        : text.split(/([A-Za-z0-9(−+-][A-Za-z0-9 \t=+−*/×÷^().,<>≤≥-]*[A-Za-z0-9)])/g),
    [text],
  );
  return (
    <span className={className}>
      {parts.map((part, i) => {
        if (!part) return null;
        const content = renderFragment(part);
        return i % 2 === 1 && /[=+−*/×÷^(),<>≤≥-]/.test(part) ? (
          <bdi key={i} dir="ltr">
            {content}
          </bdi>
        ) : (
          <span key={i}>{content}</span>
        );
      })}
    </span>
  );

  function renderFragment(text: string) {
    const segments = renderQuizMathText(text);
    return (
      <>
        {segments.map((segment, index) => {
          if (segment.type === 'text') {
            return <span key={index}>{segment.value}</span>;
          }

          return (
            <span
              key={index}
              className={cn(
                allowDisplayMode && segment.displayMode
                  ? 'block my-1 overflow-x-auto [&_.katex-display]:!my-0'
                  : 'inline-block align-baseline [&_.katex-display]:!my-0',
              )}
              dir="ltr"
              dangerouslySetInnerHTML={{ __html: segment.html }}
            />
          );
        })}
      </>
    );
  }
});

/** A question's words. A proof the learner completes keeps the two columns the book prints. */
export function QuizQuestionText({ text }: { text: string }) {
  const proof = useMemo(() => readProofScaffold(text), [text]);
  if (!proof) return <QuizMathText text={text} allowDisplayMode />;
  const cell = 'border border-gray-200 px-3 py-2 align-top text-start dark:border-gray-700';
  return (
    <div dir="rtl" data-testid="proof-scaffold">
      <QuizMathText text={proof.stem} allowDisplayMode />
      <table className="my-3 w-full table-fixed border-collapse">
        <caption className="pb-1 text-start font-semibold">{proof.title}</caption>
        <thead className="bg-gray-50 dark:bg-gray-800">
          <tr>
            {proof.columns.map((name, i) => (
              <th
                key={name}
                scope="col"
                className={cn(cell, 'font-semibold', i === 0 ? 'w-[68%]' : 'w-[32%]')}
              >
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {proof.rows.map(({ label, statement }) => (
            <tr key={label}>
              <td className={cn(cell, 'overflow-x-auto')}>
                <bdi dir="ltr">({label})</bdi> <QuizMathText text={statement} />
              </td>
              <td className={cn(cell, 'text-gray-500 dark:text-gray-400')}>؟</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Whether this quiz runs under a learner grant:the server-derived stage-meta signal,
 * or the learner-delivery question shape (a learner read always strips keys). Either
 * suffices; both are server-derived.
 */
export function isLearnerQuiz(stageId: string, questions: QuizQuestion[]): boolean {
  return isLearnerDeliveryStage(stageId) || questions.some(isLearnerDeliveredQuestion);
}

/** The scenes the store holds for `stageId` (none when it holds another Stage). */
function learnerStageScenes(stageId: string): readonly unknown[] {
  const { stage, scenes } = useStageStore.getState();
  return stage?.id === stageId ? scenes : [];
}

/**
 * GTP DG5 T5 (D-9): a learner quiz graded and recorded by the backend, for a TE web learner
 * delivery. GTP final review fix 1 (c): only on a new-content Stage in the store (a held
 * marker, a pause or activity, a typed question: `usesLearnerStageGrading`); every pinned
 * and existing Stage makes no request and keeps today's grading. `null`: today's path.
 *
 * GTP final review fix 6: never graded twice. Only a refused or failed request (the backend
 * recorded nothing) falls back to today's path. Once the backend accepted the grade, results
 * it does not carry show as "grading unavailable" (`unavailableResult`), never a local
 * grade; and without the attempt there is no request at all (no key to record it under),
 * only the unavailable state.
 *
 * GTP remediation I-1 (contract delta D2) + challenge fix 2 (lead decision): the pending
 * entry (key and answers, learner-scoped) is written BEFORE the post, and every outcome the
 * backend may still record is "not saved yet / grading unavailable", never a local grade, kept
 * pending under the SAME key for {@link syncPendingQuizGrade} (retried on mount and online,
 * no timer): an uncertain refusal (409 `teaching_stage_quiz_outcome_uncertain`: a slow grader
 * may still finish), a 409 in progress, a 503, 429 or no answer (the TE gave up before the
 * backend's grader did), an unrecorded retryable grade and an unreadable accepted body. Only a
 * definitive refusal (the backend recorded nothing) removes it and keeps today's path (GTP
 * fix-plan V1.1 K1: but a staff-preview refusal is "grading unavailable", never local). A new
 * answer under a new key replaces the scene's uncertain entries. Fix 6 ("never graded
 * twice") is kept and strengthened: a lost reply is fetched again under its key, never paid
 * for twice. The first post joins the retries' in-flight map, so a reconnect during it never
 * posts the same key twice. Exported for tests.
 */
export async function remoteLearnerQuizResults(
  input: {
    stageId: string;
    sceneId: string;
    questions: QuizQuestion[];
    answers: Record<string, string | string[]>;
    attemptId: string | null | undefined;
    /** GT-13 (D2): the grade's persistence facts, when the backend answered. */
    onRecord?: (record: LearnerGradeRecord) => void;
    /**
     * GTP V1.1 P3 follow-up (GT-06): the attempt was replaced while its grade was in flight
     * (another tab's retake, as the durable lineage says), so this reply settled nothing.
     */
    onReplaced?: () => void;
    /**
     * GTP fix-plan V1.1 B2 (M03): the Stage learner key the view was mounted with. The post
     * carries it (the server refuses another learner's), and a reply whose binding is no
     * longer current is dropped: never shown, never stored.
     */
    learnerKey?: string | null;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<QuestionResult[] | null> {
  const { stageId, sceneId, questions, answers, attemptId, onRecord, onReplaced } = input;
  if (!isLearnerDeliveryStage(stageId)) return null;
  if (!usesLearnerStageGrading(stageId, learnerStageScenes(stageId))) return null;
  const unavailable = () => questions.map(unavailableResult);
  if (!attemptId) return unavailable();
  // B2: bound at mount; a view whose learner already changed posts nothing.
  const binding = bindLearner(stageId, input.learnerKey ?? null);
  if (stageLearnerKey(stageId) !== binding.learnerKey) return unavailable();
  // Challenge fix 4 (GT-04): the learner partition of THIS submission, read at submit. The
  // reply is saved into it, never into whichever learner holds the browser when it arrives
  // (the save is skipped when the partition changed meanwhile).
  const partition = binding.partition;
  // I-1: answering again under a new key replaces the scene's unconfirmed grades.
  removeUncertainQuizGrades(partition, { stageId, sceneId }, attemptId);
  // GTP fix-plan V1.1 B4 (K2): an "answer again" retake names the key it supersedes; it moves
  // onto this entry (every post of it carries it). Never the attempt's own key.
  const supersedes = takeQuizRetakeLineage(partition, { stageId, sceneId });
  // Challenge fix 2 (a): the entry exists before the post, so a reply lost to a timeout is
  // fetched again under this key, never graded again.
  const entry: PendingQuizGrade = {
    submissionKey: attemptId,
    stageId,
    sceneId,
    answers,
    ...(binding.learnerKey !== null ? { learnerKey: binding.learnerKey } : {}),
    ...(supersedes !== null && supersedes !== attemptId
      ? { supersedesSubmissionKey: supersedes }
      : {}),
  };
  savePendingQuizGrade(partition, entry);
  // B4: a reply for an entry retired meanwhile (a newer answer) writes nothing. P3 (GT-06):
  // nor one the durable lineage says another answer replaced (in this tab or another).
  const keep = (recordState: string | null) => {
    if (isQuizGradeSettlementStale(partition, entry)) return;
    savePendingQuizGrade(partition, {
      ...entry,
      ...(recordState !== null ? { recordState } : {}),
    });
  };
  let joined: PendingQuizGradeSync = { record: null, results: null };
  let settle!: (sync: PendingQuizGradeSync) => void;
  const inFlight = new Promise<PendingQuizGradeSync>((resolve) => {
    settle = resolve;
  });
  quizGradeRetries.set(attemptId, inFlight);
  const shown = (record: LearnerGradeRecord, results: QuestionResult[]) => {
    // B2: a reply for a learner who no longer holds this view is dropped.
    if (!isLearnerBindingCurrent(binding)) return unavailable();
    onRecord?.(record);
    joined = { record, results };
    return results;
  };
  try {
    const grade = await gradeLearnerQuizResponse(
      {
        stageId,
        sceneId,
        answers,
        submissionKey: attemptId,
        learnerKey: binding.learnerKey,
        ...(entry.supersedesSubmissionKey !== undefined
          ? { supersedesSubmissionKey: entry.supersedesSubmissionKey }
          : {}),
      },
      fetchImpl,
    );
    // B4 (R3-06): a late reply for a retired key neither revives nor rewrites its entry and
    // is not shown (the newer answer is the current one). GTP V1.1 P3 (GT-06): the same for a
    // key another tab's retake replaced, decided by the durable lineage.
    if (isQuizGradeSettlementStale(partition, entry)) {
      retirePendingQuizGrade(partition, entry);
      onReplaced?.();
      return unavailable();
    }
    if (!grade.ok && grade.learnerChanged) {
      // B2: refused, nothing recorded; the view re-mounts under the new learner.
      removePendingQuizGrade(partition, entry);
      return unavailable();
    }
    if (!grade.ok && grade.staffPreviewOnly) {
      // GTP fix-plan V1.1 K1: refused (403 `teaching_stage_staff_preview_only`), nothing
      // recorded: never retried and never graded locally (a g5.v16 quiz is graded only by
      // the backend), so not today's path either.
      removePendingQuizGrade(partition, entry);
      return shown({ ...STAFF_PREVIEW_REFUSED_RECORD }, unavailable());
    }
    if (!grade.ok && grade.lineage) {
      // B4 (K2): answered elsewhere / superseded / already superseded: nothing graded, never
      // retried, never graded locally. The review offers "answer again".
      retirePendingQuizGrade(partition, entry);
      noteQuizTerminal(partition, entry, lineageRecordOf(grade.lineage));
      return shown(lineageRecordOf(grade.lineage), unavailable());
    }
    if (!grade.ok) {
      if (grade.uncertain) {
        keep(UNCERTAIN_RECORD.recordState);
        notePendingQuizGradeReply(partition, entry, true);
        return shown({ ...UNCERTAIN_RECORD }, unavailable());
      }
      if (grade.inProgress || noQuizGradeAnswer(grade.status)) {
        // Challenge fix 2 (b): not saved yet, retried under the same key; never graded here.
        return shown({ ...IN_PROGRESS_RECORD }, unavailable());
      }
      // A definitive refusal: the backend recorded nothing (fix 6: today's path).
      removePendingQuizGrade(partition, entry);
      return null;
    }
    if (!grade.body) return shown({ ...IN_PROGRESS_RECORD }, unavailable());
    const record = learnerGradeRecordOf(grade.body);
    noteQuizTerminal(partition, entry, record);
    if (record.recorded || !record.retryable) removePendingQuizGrade(partition, entry);
    else {
      keep(record.recordState);
      notePendingQuizGradeReply(partition, entry, record.recordState === 'uncertain');
    }
    return shown(record, quizResultsFromLearnerGrade(questions, grade.body) ?? unavailable());
  } finally {
    settle(joined);
    if (quizGradeRetries.get(attemptId) === inFlight) quizGradeRetries.delete(attemptId);
  }
}

/**
 * B3 (M05): a settled learner grade (recorded, or a lineage refusal) leaves the scene's
 * sanitized terminal record (key, record state, lineage); a reload restores from it.
 */
function noteQuizTerminal(
  partition: string,
  entry: Pick<PendingQuizGrade, 'stageId' | 'sceneId' | 'submissionKey'>,
  record: LearnerGradeRecord,
): void {
  const lineage = isLineageRecordState(record.recordState) ? record.recordState : null;
  if (!record.recorded && !lineage) return;
  saveQuizTerminal(
    partition,
    { stageId: entry.stageId, sceneId: entry.sceneId },
    {
      submissionKey: entry.submissionKey,
      recordState: record.recorded ? 'recorded' : record.recordState,
      ...(lineage
        ? {
            lineage: {
              state: lineage,
              currentSubmissionKey: record.currentSubmissionKey ?? null,
            },
          }
        : {}),
    },
  );
}

/** B4: whether a record state is a lineage refusal's (`lineageRecordOf`). */
function isLineageRecordState(
  state: string | null,
): state is 'answered_elsewhere' | 'superseded' | 'already_superseded' | 'attempt_resolved' {
  return (
    state === 'answered_elsewhere' ||
    state === 'superseded' ||
    state === 'already_superseded' ||
    // GTP V1.1 P3 (I-1): a fresh retake of an already resolved attempt.
    state === 'attempt_resolved'
  );
}

/** K1: a definitive refusal's record (unrecorded, not retried), as a retry reports it. */
const STAFF_PREVIEW_REFUSED_RECORD: LearnerGradeRecord = {
  recorded: false,
  recordState: 'failed',
  retryable: false,
  provenance: null,
  // Lead (Phase B): a neutral copy that promises no later save.
  refusal: 'staff_preview_only',
};

/** Challenge fix 2: no answer from the backend yet (offline, a 5xx, a timeout, 429). */
function noQuizGradeAnswer(status: number): boolean {
  return status === 0 || status >= 500 || status === 429;
}

/** I-1: what one retry of a pending quiz grade showed (`null`: nothing new to show). */
export interface PendingQuizGradeSync {
  record: LearnerGradeRecord | null;
  results: QuestionResult[] | null;
}

/** Retries in flight, by submission key: mount, reconnect and a re-render never post twice. */
const quizGradeRetries = new Map<string, Promise<PendingQuizGradeSync>>();

/**
 * GTP remediation I-1 (contract delta D1/D2): retry one pending quiz grade with its SAME key
 * and exactly the answers first posted (the backend replays or finishes it; it never regrades
 * silently). Settles the entry:
 * - recorded, or answered as not retryable → removed;
 * - unrecorded and retryable → kept;
 * - uncertain (challenge fix 2: a slow grader may still finish) → kept as uncertain under the
 *   same key and retried again later (mount, online);
 * - no answer (offline, 5xx, 429), 409 in progress or an unreadable accepted body → kept,
 *   nothing new shown;
 * - any other refusal (a key conflict, a closed grant) → removed and shown as failed.
 * A post of the same key already in flight (the first post included) is joined.
 * Exported for tests.
 */
export function syncPendingQuizGrade(
  partition: string,
  entry: PendingQuizGrade,
  questions: QuizQuestion[],
  fetchImpl: typeof fetch = fetch,
): Promise<PendingQuizGradeSync> {
  const running = quizGradeRetries.get(entry.submissionKey);
  if (running) return running;
  const stale = (): boolean => isQuizGradeSettlementStale(partition, entry);
  // GTP V1.1 P3 (GT-06): a replaced attempt's entry is not retried at all (the backend answers
  // "superseded" for it): it is retired here, as the page that replaced it would have done.
  if (isQuizGradeSuperseded(partition, entry)) {
    retirePendingQuizGrade(partition, entry);
    return Promise.resolve({ record: null, results: null });
  }
  // B4: a reply for an entry retired meanwhile (a newer answer) writes nothing. P3 (GT-06):
  // nor one the durable lineage says another answer replaced (in this tab or another).
  const keep = (recordState: string | null) => {
    if (isQuizGradeSettlementStale(partition, entry)) return;
    savePendingQuizGrade(partition, {
      ...entry,
      ...(recordState !== null ? { recordState } : {}),
    });
  };
  const post = (async (): Promise<PendingQuizGradeSync> => {
    const grade = await gradeLearnerQuizResponse(
      {
        stageId: entry.stageId,
        sceneId: entry.sceneId,
        answers: entry.answers,
        submissionKey: entry.submissionKey,
        // B2: the entry's own binding (an entry from before B2: the Stage's current key,
        // whose partition holds it).
        learnerKey: entry.learnerKey ?? stageLearnerKey(entry.stageId),
        // B4 (K2): the retake's lineage, exactly as first posted.
        ...(entry.supersedesSubmissionKey !== undefined
          ? { supersedesSubmissionKey: entry.supersedesSubmissionKey }
          : {}),
      },
      fetchImpl,
    );
    // B4 (R3-06): a late reply for a retired key settles and shows nothing. GTP V1.1 P3
    // (GT-06): the durable lineage decides it for another tab's retake too.
    if (stale()) {
      // …and a reply that still came back for it leaves nothing to retry.
      retirePendingQuizGrade(partition, entry);
      return { record: null, results: null };
    }
    if (!grade.ok && grade.learnerChanged) {
      removePendingQuizGrade(partition, entry);
      return { record: null, results: null };
    }
    if (!grade.ok && grade.lineage) {
      // B4 (K2): never retried; the review offers "answer again".
      retirePendingQuizGrade(partition, entry);
      noteQuizTerminal(partition, entry, lineageRecordOf(grade.lineage));
      return { record: lineageRecordOf(grade.lineage), results: null };
    }
    if (grade.ok) {
      if (!grade.body) return { record: null, results: null };
      const record = learnerGradeRecordOf(grade.body);
      noteQuizTerminal(partition, entry, record);
      if (record.recorded || !record.retryable) removePendingQuizGrade(partition, entry);
      else {
        keep(record.recordState);
        notePendingQuizGradeReply(partition, entry, record.recordState === 'uncertain');
      }
      return {
        record,
        results:
          quizResultsFromLearnerGrade(questions, grade.body) ?? questions.map(unavailableResult),
      };
    }
    if (grade.uncertain) {
      // Challenge fix 2: still pending under the same key; retried again later.
      keep(UNCERTAIN_RECORD.recordState);
      // Round-3 fix 6: one more consecutive uncertain reply for this key.
      notePendingQuizGradeReply(partition, entry, true);
      return { record: { ...UNCERTAIN_RECORD }, results: null };
    }
    if (grade.inProgress || noQuizGradeAnswer(grade.status)) {
      return { record: null, results: null };
    }
    // Any other refusal (K1: 403 `teaching_stage_staff_preview_only` included) is definitive.
    removePendingQuizGrade(partition, entry);
    return {
      record: grade.staffPreviewOnly
        ? { ...STAFF_PREVIEW_REFUSED_RECORD }
        : {
            recorded: false,
            recordState: 'failed',
            retryable: false,
            provenance: null,
          },
      results: null,
    };
  })().finally(() => quizGradeRetries.delete(entry.submissionKey));
  quizGradeRetries.set(entry.submissionKey, post);
  return post;
}

/** Call /api/quiz-grade for a single short-answer question. Exported for tests. */
export async function gradeShortAnswerQuestion(
  q: QuizQuestion,
  userAnswer: string,
  language: string,
): Promise<QuestionResult> {
  const pts = q.points ?? 1;
  // A learner delivery carries no rubric or key (DG1-WP1 Branch A): grading the
  // text here would be an unanchored model guess, so it is not attempted.
  if (isLearnerDeliveredQuestion(q)) return unavailableResult(q);
  try {
    const modelConfig = getCurrentModelConfig();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-model': modelConfig.modelString,
      'x-api-key': modelConfig.apiKey,
    };
    if (modelConfig.baseUrl) headers['x-base-url'] = modelConfig.baseUrl;
    if (modelConfig.providerType) headers['x-provider-type'] = modelConfig.providerType;

    const res = await fetch('/api/quiz-grade', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        question: q.question,
        userAnswer,
        points: pts,
        commentPrompt: q.commentPrompt,
        language,
      }),
    });

    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { score?: unknown; comment?: unknown };
    // A reply without a finite numeric score is a grading failure, never a score (F01).
    if (typeof data.score !== 'number' || !Number.isFinite(data.score)) {
      throw new Error('unusable grade');
    }
    const earned = Math.max(0, Math.min(pts, data.score));
    return {
      questionId: q.id,
      correct: earned >= pts * 0.8,
      status: earned >= pts * 0.8 ? 'correct' : 'incorrect',
      earned,
      aiComment: typeof data.comment === 'string' ? data.comment : undefined,
    };
  } catch (err) {
    log.error('[quiz-view] AI grading failed for', q.id, err);
    // A failed grade is never scored (FR-E8-02: no fabricated grade). The
    // question shows "grading unavailable" and leaves the scored total.
    return unavailableResult(q);
  }
}

// ─── Sub-components ─────────────────────────────────────────────────────────

function QuizCover({
  questionCount,
  totalPoints,
  onStart,
}: {
  questionCount: number;
  totalPoints: number;
  onStart: () => void;
}) {
  const { t } = useI18n();

  return (
    <div className="w-full h-full flex flex-col items-center justify-center gap-4 relative overflow-hidden">
      {/* Background decoration */}
      <div className="absolute top-0 right-0 p-6 opacity-[0.03]">
        <PieChart className="w-52 h-52 text-violet-500" />
      </div>
      <div className="absolute bottom-0 left-0 p-6 opacity-[0.02]">
        <BookOpenText className="w-40 h-40 text-violet-500 rotate-12" />
      </div>

      <motion.div
        initial={{ scale: 0.8, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{ type: 'spring', stiffness: 200, damping: 20 }}
        className="w-16 h-16 bg-gradient-to-br from-violet-100 to-purple-50 dark:from-violet-900/50 dark:to-purple-900/30 rounded-2xl flex items-center justify-center shadow-lg shadow-violet-100 dark:shadow-violet-900/30 ring-1 ring-violet-200/50 dark:ring-violet-700/50"
      >
        <PieChart className="w-8 h-8 text-violet-500" />
      </motion.div>

      <motion.div
        initial={{ y: 10, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ delay: 0.1 }}
        className="text-center z-10"
      >
        <h3 className="text-xl font-bold text-gray-800 dark:text-gray-100">{t('quiz.title')}</h3>
        <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">{t('quiz.subtitle')}</p>
      </motion.div>

      <motion.div
        initial={{ y: 10, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ delay: 0.2 }}
        className="flex gap-5 text-sm z-10"
      >
        <div className="flex items-center gap-2 text-gray-500 dark:text-gray-400">
          <div className="w-7 h-7 rounded-lg bg-violet-50 dark:bg-violet-900/30 flex items-center justify-center">
            <BookOpenText className="w-3.5 h-3.5 text-violet-500" />
          </div>
          <span>
            {questionCount} {t('quiz.questionsCount')}
          </span>
        </div>
        <div className="flex items-center gap-2 text-gray-500 dark:text-gray-400">
          <div className="w-7 h-7 rounded-lg bg-violet-50 dark:bg-violet-900/30 flex items-center justify-center">
            <PieChart className="w-3.5 h-3.5 text-violet-500" />
          </div>
          <span>
            {t('quiz.totalPrefix')} {totalPoints} {t('quiz.pointsSuffix')}
          </span>
        </div>
      </motion.div>

      <motion.button
        initial={{ y: 10, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ delay: 0.3 }}
        whileHover={{ scale: 1.05 }}
        whileTap={{ scale: 0.95 }}
        onClick={onStart}
        className="mt-1 px-8 py-2.5 bg-gradient-to-r from-violet-500 to-purple-500 text-white rounded-full font-medium shadow-lg shadow-violet-200/50 dark:shadow-violet-900/50 hover:shadow-violet-300/50 transition-shadow z-10 flex items-center gap-2"
      >
        {t('quiz.startQuiz')}
        <ChevronRight className="w-4 h-4" />
      </motion.button>
    </div>
  );
}

function SingleChoiceQuestion({
  question,
  index,
  value,
  onChange,
  disabled,
  result,
}: {
  question: QuizQuestion;
  index: number;
  value?: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  result?: QuestionResult;
}) {
  const isReview = !!result;

  return (
    <QuestionCard question={question} index={index} result={result}>
      <div className="grid gap-2">
        {question.options?.map((opt) => {
          const selected = value === opt.value;
          const isCorrectOpt = isReview && answerIncludesOption(question, opt.value);
          const isWrong = isReview && selected && result?.status === 'incorrect';

          return (
            <button
              key={opt.value}
              aria-label={opt.value + ' · ' + opt.label}
              disabled={disabled}
              onClick={() => !disabled && onChange(opt.value)}
              className={cn(
                'flex items-center gap-3 px-4 py-3 rounded-xl border text-start transition-all text-sm',
                // Default state
                !isReview &&
                  !selected &&
                  'border-gray-200 dark:border-gray-600 hover:border-violet-200 dark:hover:border-violet-700 hover:bg-violet-50/50 dark:hover:bg-violet-900/30',
                !isReview &&
                  selected &&
                  'border-violet-400 bg-violet-50 dark:bg-violet-900/30 ring-1 ring-violet-200 dark:ring-violet-700',
                // Review states
                isReview &&
                  isCorrectOpt &&
                  'border-emerald-400 bg-emerald-50 dark:bg-emerald-900/30',
                isReview &&
                  isWrong &&
                  !isCorrectOpt &&
                  'border-red-300 bg-red-50 dark:bg-red-900/30',
                isReview &&
                  !isCorrectOpt &&
                  !selected &&
                  'border-gray-100 dark:border-gray-700 opacity-60',
                disabled && !isReview && 'cursor-default',
              )}
            >
              <span
                className={cn(
                  'w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold shrink-0 transition-colors',
                  !isReview &&
                    !selected &&
                    'bg-gray-100 dark:bg-gray-700 text-gray-500 dark:text-gray-400',
                  !isReview && selected && 'bg-violet-500 text-white',
                  isReview && isCorrectOpt && 'bg-emerald-500 text-white',
                  isReview && isWrong && !isCorrectOpt && 'bg-red-400 text-white',
                  isReview &&
                    !isCorrectOpt &&
                    !selected &&
                    'bg-gray-100 dark:bg-gray-700 text-gray-400 dark:text-gray-500',
                )}
              >
                {opt.value}
              </span>
              <span
                className={cn(
                  'flex-1',
                  isReview && !isCorrectOpt && !selected && 'text-gray-400 dark:text-gray-500',
                )}
              >
                <QuizMathText text={opt.label} />
              </span>
              {isReview && isCorrectOpt && (
                <CheckCircle2 className="w-5 h-5 text-emerald-500 shrink-0" />
              )}
              {isReview && isWrong && !isCorrectOpt && (
                <XCircle className="w-5 h-5 text-red-400 shrink-0" />
              )}
            </button>
          );
        })}
      </div>
    </QuestionCard>
  );
}

function MultipleChoiceQuestion({
  question,
  index,
  value,
  onChange,
  disabled,
  result,
}: {
  question: QuizQuestion;
  index: number;
  value?: string[];
  onChange: (value: string[]) => void;
  disabled?: boolean;
  result?: QuestionResult;
}) {
  const isReview = !!result;
  const selected = value ?? [];

  const toggle = (optValue: string) => {
    if (disabled) return;
    if (selected.includes(optValue)) {
      onChange(selected.filter((v) => v !== optValue));
    } else {
      onChange([...selected, optValue]);
    }
  };

  const { t } = useI18n();

  return (
    <QuestionCard question={question} index={index} result={result}>
      {!isReview && (
        <p className="text-xs text-gray-400 dark:text-gray-500 mb-2">
          {t('quiz.multipleChoiceHint')}
        </p>
      )}
      <div className="grid gap-2">
        {question.options?.map((opt) => {
          const isSelected = selected.includes(opt.value);
          const isCorrectOpt = isReview && answerIncludesOption(question, opt.value);
          const isWrong = isReview && isSelected && !isCorrectOpt;

          return (
            <button
              key={opt.value}
              aria-label={opt.value + ' · ' + opt.label}
              disabled={disabled}
              onClick={() => toggle(opt.value)}
              className={cn(
                'flex items-center gap-3 px-4 py-3 rounded-xl border text-start transition-all text-sm',
                !isReview &&
                  !isSelected &&
                  'border-gray-200 dark:border-gray-600 hover:border-violet-200 dark:hover:border-violet-700 hover:bg-violet-50/50 dark:hover:bg-violet-900/30',
                !isReview &&
                  isSelected &&
                  'border-violet-400 bg-violet-50 dark:bg-violet-900/30 ring-1 ring-violet-200 dark:ring-violet-700',
                isReview &&
                  isCorrectOpt &&
                  'border-emerald-400 bg-emerald-50 dark:bg-emerald-900/30',
                isReview && isWrong && 'border-red-300 bg-red-50 dark:bg-red-900/30',
                isReview &&
                  !isCorrectOpt &&
                  !isSelected &&
                  'border-gray-100 dark:border-gray-700 opacity-60',
                disabled && !isReview && 'cursor-default',
              )}
            >
              <span
                className={cn(
                  'w-7 h-7 rounded-lg flex items-center justify-center text-xs font-bold shrink-0 transition-colors',
                  !isReview &&
                    !isSelected &&
                    'bg-gray-100 dark:bg-gray-700 text-gray-500 dark:text-gray-400',
                  !isReview && isSelected && 'bg-violet-500 text-white',
                  isReview && isCorrectOpt && 'bg-emerald-500 text-white',
                  isReview && isWrong && 'bg-red-400 text-white',
                  isReview &&
                    !isCorrectOpt &&
                    !isSelected &&
                    'bg-gray-100 dark:bg-gray-700 text-gray-400 dark:text-gray-500',
                )}
              >
                {!isReview && isSelected ? <Check className="w-3.5 h-3.5" /> : opt.value}
              </span>
              <span
                className={cn(
                  'flex-1',
                  isReview && !isCorrectOpt && !isSelected && 'text-gray-400 dark:text-gray-500',
                )}
              >
                <QuizMathText text={opt.label} />
              </span>
              {isReview && isCorrectOpt && (
                <CheckCircle2 className="w-5 h-5 text-emerald-500 shrink-0" />
              )}
              {isReview && isWrong && <XCircle className="w-5 h-5 text-red-400 shrink-0" />}
            </button>
          );
        })}
      </div>
    </QuestionCard>
  );
}

function ShortAnswerQuestion({
  question,
  index,
  value,
  onChange,
  disabled,
  result,
}: {
  question: QuizQuestion;
  index: number;
  value?: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  result?: QuestionResult;
}) {
  const isReview = !!result;
  const { t } = useI18n();
  // Ref to track latest value for voice transcription append
  const valueRef = useRef(value);
  useEffect(() => {
    valueRef.current = value;
  }, [value]);

  return (
    <QuestionCard question={question} index={index} result={result}>
      {!isReview ? (
        <div className="relative">
          <textarea
            value={value ?? ''}
            onChange={(e) => onChange(e.target.value)}
            disabled={disabled}
            placeholder={t('quiz.inputPlaceholder')}
            className="w-full min-h-[100px] p-3 pb-10 rounded-xl border border-gray-200 dark:border-gray-600 text-sm resize-none focus:outline-none focus:border-violet-300 dark:focus:border-violet-600 focus:ring-2 focus:ring-violet-100 dark:focus:ring-violet-900/50 transition-all disabled:bg-gray-50 dark:disabled:bg-gray-800 disabled:text-gray-500 dark:bg-gray-800/50 dark:text-gray-200 dark:placeholder:text-gray-500"
          />
          <SpeechButton
            size="sm"
            disabled={disabled}
            className="absolute bottom-3 left-3"
            onTranscription={(text) => {
              const cur = valueRef.current ?? '';
              onChange(cur + (cur ? ' ' : '') + text);
            }}
          />
          <span className="absolute bottom-3 right-3 text-xs text-gray-300 dark:text-gray-600">
            {(value ?? '').length} {t('quiz.charCount')}
          </span>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="p-3 rounded-xl bg-gray-50 dark:bg-gray-800/50 border border-gray-100 dark:border-gray-700 text-sm text-gray-700 dark:text-gray-300">
            <p className="text-xs text-gray-400 dark:text-gray-500 mb-1">{t('quiz.yourAnswer')}</p>
            {value ? (
              <QuizMathText text={value} />
            ) : (
              <span className="text-gray-400 dark:text-gray-500 italic">
                {t('quiz.notAnswered')}
              </span>
            )}
          </div>
          {result.aiComment && (
            <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-violet-50 dark:bg-violet-900/30 border border-violet-100 dark:border-violet-800">
              <Sparkles className="w-4 h-4 text-violet-500 shrink-0 mt-0.5" />
              <div>
                <p className="text-xs font-medium text-violet-600 dark:text-violet-400 mb-0.5">
                  {t('quiz.aiComment')}
                </p>
                <p className="text-xs text-violet-600/80 dark:text-violet-400/80">
                  <QuizMathText text={result.aiComment} />
                </p>
              </div>
              <span className="ml-auto text-xs font-bold text-violet-600 dark:text-violet-400 shrink-0">
                {result.earned}/{question.points ?? 1}
                {t('quiz.pointsSuffix')}
              </span>
            </div>
          )}
        </div>
      )}
    </QuestionCard>
  );
}

/** GTP DG5-WP3 T5: a numeric, math-expression or true/false question. */
function TypedAnswerQuestion({
  question,
  index,
  value,
  onChange,
  disabled,
  result,
}: {
  question: QuizQuestion;
  index: number;
  value?: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  result?: QuestionResult;
}) {
  const { t } = useI18n();
  const type = question.type as TypedAnswerType;
  // The unit arrives as `unit` in a learner delivery and as `numeric.unit` for editors.
  const unit = (question as { unit?: unknown }).unit ?? question.numeric?.unit ?? undefined;
  return (
    <QuestionCard question={question} index={index} result={result}>
      {!result ? (
        <TypedAnswerField
          type={type}
          value={value}
          onChange={onChange}
          disabled={disabled}
          unit={typeof unit === 'string' ? unit : undefined}
          // D3-review-2 (m10 browser): a typed quiz question is g5.v16 only.
          gtp11
        />
      ) : (
        <div className="rounded-xl border border-gray-100 bg-gray-50 p-3 text-sm text-gray-700 dark:border-gray-700 dark:bg-gray-800/50 dark:text-gray-300">
          <p className="mb-1 text-xs text-gray-400 dark:text-gray-500">{t('quiz.yourAnswer')}</p>
          {value ? (
            <span dir="ltr">
              {type === 'true_false'
                ? value === 'true'
                  ? t('quiz.trueOption')
                  : t('quiz.falseOption')
                : value}
            </span>
          ) : (
            <span className="italic text-gray-400 dark:text-gray-500">{t('quiz.notAnswered')}</span>
          )}
        </div>
      )}
    </QuestionCard>
  );
}

function questionTypeLabel(type: QuizQuestion['type'], t: (key: string) => string): string {
  switch (type) {
    case 'single':
      return t('quiz.singleChoice');
    case 'multiple':
      return t('quiz.multipleChoice');
    case 'numeric':
      return t('quiz.numericAnswer');
    case 'math_expression':
      return t('quiz.mathExpressionAnswer');
    case 'true_false':
      return t('quiz.trueFalse');
    default:
      return t('quiz.shortAnswer');
  }
}

// Read only the stage-scoped textbook media the delivery allowlist preserves.
const QuizStage = createContext('');
export function AttemptFigures({
  question,
  stageId,
  number,
}: {
  question: QuizQuestion & { attemptFigures?: unknown };
  stageId: string;
  number: number;
}) {
  const figures = question.attemptFigures;
  if (
    !Array.isArray(figures) ||
    !figures.length ||
    figures.length > 8 ||
    !figures.every((f) => f && stageFigurePath(f.src, stageId))
  )
    return null;
  const arabic = /[ء-ي]/u.test(question.question);
  return (
    <div className="my-3 flex flex-wrap justify-center gap-3">
      {figures.map(({ src }, i) => (
        <img
          key={src + i}
          src={src}
          className="h-auto max-h-80 max-w-full object-contain rounded bg-white p-1"
          alt={
            arabic ? `رسم السؤال ${number}، الشكل ${i + 1}` : `Question ${number}, figure ${i + 1}`
          }
        />
      ))}
    </div>
  );
}

function QuestionCard({
  question,
  index,
  result,
  children,
}: {
  question: QuizQuestion;
  index: number;
  result?: QuestionResult;
  children: React.ReactNode;
}) {
  const { t } = useI18n();
  const stageId = useContext(QuizStage);
  const isReview = !!result;
  const pts = question.points ?? 1;

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: index * 0.05 }}
      className={cn(
        'bg-white dark:bg-gray-800 rounded-2xl border p-5 relative overflow-hidden',
        !isReview && 'border-gray-150 dark:border-gray-700 shadow-sm',
        isReview &&
          result.status === 'correct' &&
          'border-emerald-200 dark:border-emerald-800 shadow-sm shadow-emerald-50 dark:shadow-emerald-900/20',
        isReview &&
          result.status === 'incorrect' &&
          'border-red-200 dark:border-red-800 shadow-sm shadow-red-50 dark:shadow-red-900/20',
      )}
    >
      {/* Left accent */}
      <div
        className={cn(
          'absolute left-0 top-0 bottom-0 w-1 rounded-l-2xl',
          !isReview && 'bg-violet-400',
          isReview && result.status === 'correct' && 'bg-emerald-400',
          isReview && result.status === 'incorrect' && 'bg-red-400',
        )}
      />

      {/* Header */}
      <div className="flex items-start justify-between mb-3">
        <div className="flex items-start gap-3">
          <span
            className={cn(
              'w-7 h-7 rounded-lg flex items-center justify-center text-xs font-bold shrink-0',
              !isReview &&
                'bg-violet-100 dark:bg-violet-900/50 text-violet-600 dark:text-violet-400',
              isReview &&
                result.status === 'correct' &&
                'bg-emerald-100 dark:bg-emerald-900/50 text-emerald-600 dark:text-emerald-400',
              isReview &&
                result.status === 'incorrect' &&
                'bg-red-100 dark:bg-red-900/50 text-red-600 dark:text-red-400',
            )}
          >
            {index + 1}
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium text-gray-800 dark:text-gray-100 leading-relaxed">
              <QuizQuestionText text={question.question} />
              <AttemptFigures question={question} stageId={stageId} number={index + 1} />
            </div>
            <p className="text-xs text-gray-400 mt-0.5">
              {questionTypeLabel(question.type, t)}
              {' · '}
              {pts === 1 ? (
                t('whiteboard.onePoint')
              ) : (
                <>
                  {' '}
                  {pts} {t('quiz.pointsSuffix')}
                </>
              )}
            </p>
          </div>
        </div>
        {isReview && (
          <div className="shrink-0 ml-2">
            {result.status === 'correct' && <CheckCircle2 className="w-6 h-6 text-emerald-500" />}
            {result.status === 'incorrect' && <XCircle className="w-6 h-6 text-red-400" />}
          </div>
        )}
      </div>

      {isReview && result.status === 'unanswered' && (
        <p className="mb-3 text-xs text-gray-500 dark:text-gray-400">{t('quiz.notAnswered')}</p>
      )}
      {isReview && result.status === 'unavailable' && (
        <p className="mb-3 text-xs text-amber-700 dark:text-amber-300">
          {t('quiz.gradingUnavailable')}
        </p>
      )}

      {/* Body */}
      {children}

      {/* GTP remediation GT-13 (D4/D5): a learner's revealed answer, under the current
          reveal policy (the learner delivery carries no key of its own). */}
      {isReview && result.correctAnswer && (
        <p className="mt-3 text-xs text-gray-600 dark:text-gray-300">
          <span className="font-medium">{t('quiz.correctAnswerLabel')}</span>{' '}
          <QuizMathText
            text={result.correctAnswer
              .split(', ')
              .map(
                (value) =>
                  question.options?.find((option) => option.value === value)?.label ?? value,
              )
              .join(', ')}
          />
        </p>
      )}

      {/* Analysis (review only); a learner's comes from the backend (GT-13, D5). */}
      {isReview && (question.analysis || result.explanation) && (
        <div className="mt-3 p-3 rounded-lg bg-blue-50/70 dark:bg-blue-900/30 border border-blue-100 dark:border-blue-800 text-xs text-blue-700 dark:text-blue-300 leading-relaxed">
          <span className="font-medium">{t('quiz.analysis')}</span>
          <QuizMathText text={(question.analysis || result.explanation)!} allowDisplayMode />
        </div>
      )}
      {isReview && result.feedback && (
        <p
          className="mt-2 text-xs text-gray-700 dark:text-gray-200"
          data-testid="quiz-learner-feedback"
        >
          <QuizMathText text={result.feedback} />
        </p>
      )}
      {isReview && result.feedbackShownAtSubmission && (
        <p className="mt-2 text-[11px] text-gray-400 dark:text-gray-500">
          {t('quiz.feedbackShownAtSubmission')}
        </p>
      )}
      {isReview && result.explanationUnavailable && (
        <p
          className="mt-2 text-[11px] text-gray-400 dark:text-gray-500"
          data-testid="quiz-explanation-unavailable"
        >
          {t('quiz.explanationUnavailable')}
        </p>
      )}
    </motion.div>
  );
}

function ScoreBanner({ summary }: { summary: QuizScoreSummary }) {
  const { t } = useI18n();
  const score = summary.earned;
  const total = summary.possible;
  const pct = total > 0 ? Math.round((score / total) * 100) : 0;
  const correctCount = summary.correct;
  // A blank answer is shown with the wrong ones in the banner count; the card says "not answered".
  const incorrectCount = summary.incorrect + summary.unanswered;

  const color = pct >= 80 ? 'emerald' : pct >= 60 ? 'amber' : 'red';
  const colorMap = {
    emerald: {
      bg: 'from-emerald-500 to-teal-500',
      shadow: 'shadow-emerald-200/50 dark:shadow-emerald-900/50',
      ring: 'bg-emerald-400/30',
      text: t('quiz.excellent'),
    },
    amber: {
      bg: 'from-amber-500 to-yellow-500',
      shadow: 'shadow-amber-200/50 dark:shadow-amber-900/50',
      ring: 'bg-amber-400/30',
      text: t('quiz.keepGoing'),
    },
    red: {
      bg: 'from-red-500 to-rose-500',
      shadow: 'shadow-red-200/50 dark:shadow-red-900/50',
      ring: 'bg-red-400/30',
      text: t('quiz.needsReview'),
    },
  };
  const c = colorMap[color];

  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.95 }}
      animate={{ opacity: 1, scale: 1 }}
      className={cn('rounded-2xl p-6 bg-gradient-to-r text-white shadow-lg', c.bg, c.shadow)}
    >
      <div className="flex items-center justify-between">
        <div>
          <p className="text-white/80 text-sm font-medium">{c.text}</p>
          <div className="flex items-baseline gap-1 mt-1">
            <span className="text-4xl font-black">{score}</span>
            <span className="text-white/60 text-lg">/ {total}</span>
          </div>
          <div className="flex gap-3 mt-3 text-xs">
            <span className="flex items-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5" /> {correctCount} {t('quiz.correct')}
            </span>
            <span className="flex items-center gap-1">
              <XCircle className="w-3.5 h-3.5" /> {incorrectCount} {t('quiz.incorrect')}
            </span>
          </div>
        </div>

        {/* Percentage ring */}
        <div className="relative w-20 h-20">
          <svg className="w-20 h-20 -rotate-90" viewBox="0 0 80 80">
            <circle
              cx="40"
              cy="40"
              r="34"
              fill="none"
              stroke="rgba(255,255,255,0.2)"
              strokeWidth="6"
            />
            <motion.circle
              cx="40"
              cy="40"
              r="34"
              fill="none"
              stroke="white"
              strokeWidth="6"
              strokeLinecap="round"
              strokeDasharray={`${2 * Math.PI * 34}`}
              initial={{ strokeDashoffset: 2 * Math.PI * 34 }}
              animate={{ strokeDashoffset: 2 * Math.PI * 34 * (1 - pct / 100) }}
              transition={{ duration: 1, ease: 'easeOut', delay: 0.3 }}
            />
          </svg>
          <div className="absolute inset-0 flex items-center justify-center">
            <span className="text-lg font-black">{pct}%</span>
          </div>
        </div>
      </div>
    </motion.div>
  );
}

// ─── Main Component ─────────────────────────────────────────────────────────

/**
 * GTP fix-plan V1.1 B2 (M03): the view is keyed by the Stage's learner key (stage-meta), so a
 * new learner on this browser re-mounts it with a fresh binding; the body binds the key once.
 */
export function QuizView(props: QuizViewProps) {
  const learnerKey = useStageLearnerKey(props.stageId);
  const access = useContext(EditorQuizContext);
  if (access === undefined) return null;
  const preview =
    access?.stageId === props.stageId &&
    learnerKey === null &&
    !isLearnerDeliveryStage(props.stageId)
      ? access
      : null;
  return (
    <QuizStage.Provider value={props.stageId}>
      <QuizViewBody
        key={preview ? 'preview:' + props.stageId : (learnerKey ?? '')}
        {...props}
        learnerKey={learnerKey}
        preview={preview}
      />
    </QuizStage.Provider>
  );
}

function QuizViewBody({
  questions,
  sceneId,
  stageId,
  learnerKey,
  preview,
  inlinePractice = false,
}: QuizViewProps & {
  readonly learnerKey: string | null;
  readonly preview: EditorQuizPreview | null;
}) {
  const { t, locale } = useI18n();
  // B2: the learner this view belongs to, bound at mount (the key re-mounts on a change).
  const [boundLearnerKey] = useState(learnerKey);
  // GTP V1.1 P3 follow-up (GT-04): the same learner as a binding (key, partition, identity
  // epoch): a RETRIED grade is shown only under it, exactly like a first one.
  const [binding] = useState(() => bindLearner(stageId, learnerKey));

  const [phase, setPhase] = useState<Phase>('not_started');
  const [answers, setAnswers] = useState<Record<string, string | string[]>>({});
  const [results, setResults] = useState<QuestionResult[]>([]);
  // GT-13 (D2): the backend's persistence facts of a learner grade (memory only).
  const [learnerRecord, setLearnerRecord] = useState<LearnerGradeRecord | null>(null);
  // Round-3 fix 6: the shown pending grade got 3 consecutive uncertain replies or is older
  // than 24 h: the calm answer-again note replaces "not saved yet" (still retried, same key).
  const [answerAgain, setAnswerAgain] = useState(false);
  // Latest questions for the hydration effect without re-running it on a new array.
  const questionsRef = useRef(questions);
  questionsRef.current = questions;
  // I-1: the phase now, and the learner submission whose review this view shows (a late
  // retry result paints only that review, never a new attempt).
  const phaseRef = useRef<Phase>('not_started');
  phaseRef.current = phase;
  const shownSubmissionRef = useRef<string | null>(null);
  const [runtimeGate, setRuntimeGate] = useState<QuizRuntimeGate>({
    status: 'loading',
  });
  const [hydrationVersion, setHydrationVersion] = useState(0);
  /**
   * GTP fix-plan V1.1 B-review Major 4: "see that attempt" after an answered-elsewhere or
   * already-superseded refusal (as the activity panel): read by key (the shown attempt's own
   * key, or the lineage's newest key), shown only, never stored.
   */
  const [thatAttempt, setThatAttempt] = useState<
    null | 'loading' | 'unavailable' | QuestionResult[]
  >(null);
  const [retrying, setRetrying] = useState(false);
  /** P3 (RN-21): the resolved attempt's keyed read ran for the record on screen (once). */
  const resolvedReadRef = useRef(false);
  /**
   * GTP V1.1 P3 follow-up (GT-06): another tab changed this quiz's lineage while this view's
   * own submit or grade transition was running. The notice could not re-read then (a re-run of
   * the grading effect would persist a second review record); it is kept here, and the re-read
   * runs the moment that transition settles.
   */
  const reconcileAfterGradeRef = useRef(false);
  const viewLifetimeRef = useRef<QuizViewLifetime | null>(null);
  viewLifetimeRef.current ??= createQuizViewLifetime();
  const viewLifetime = viewLifetimeRef.current;
  const runtimeWriterRef = useRef<QuizAttemptWriter | null>(null);
  runtimeWriterRef.current ??= createQuizAttemptWriter({
    write: preview?.write,
    onError: (error) => log.warn('Failed to persist quiz runtime:', error),
    // B2: the draft writer writes to the learner bound at mount, never the write-time one.
    ...(boundLearnerKey !== null ? { learnerKey: boundLearnerKey } : {}),
  });
  const runtimeWriter = runtimeWriterRef.current;

  useEffect(() => {
    return () => {
      void runtimeWriter.flushDraft();
    };
  }, [runtimeWriter]);

  useEffect(() => {
    let cancelled = false;
    setRuntimeGate({ status: 'loading' });
    setRetrying(false);
    const loading = preview
      ? preview.load(sceneId)
      : loadQuizAttemptState(
          { stageId, sceneId },
          boundLearnerKey !== null ? { learnerKey: boundLearnerKey } : {},
        );
    void loading
      .then(({ attemptId: nextAttemptId, state }) => {
        if (cancelled) return;
        const next = quizViewStateFromAttempt(state);
        // GTP V1.1 P3 (GT-06): a re-hydration (another tab changed this quiz's lineage) shows
        // the attempt it reads NOW; nothing of the attempt shown before is carried over.
        setLearnerRecord(null);
        setAnswerAgain(false);
        setThatAttempt(null);
        shownSubmissionRef.current = null;
        resolvedReadRef.current = false;
        setPhase(inlinePractice && next.phase === 'not_started' ? 'answering' : next.phase);
        setAnswers(next.answers);
        // Under a learner grant a stored result is client-written and untrusted:
        // never shown as a score (DG1-WP1 F08).
        const learner = isLearnerQuiz(stageId, questionsRef.current);
        setResults(learner ? learnerSafeResults(questionsRef.current, next.results) : next.results);
        setRuntimeGate({ status: 'ready', attemptId: nextAttemptId });
        // GTP fix-plan V1.1 B3 (M05): a learner review whose grade was settled restores from
        // its terminal record: a lineage refusal shows its note and "answer again"; a
        // recorded grade is read back by key (the backend's results, shown and never stored),
        // also on every later reload. No record, or no answer: today's review.
        if (preview || !learner || next.phase !== 'reviewing' || !nextAttemptId) return;
        const partition = openActivityPartition();
        const terminal = loadQuizTerminal(partition, { stageId, sceneId });
        if (!terminal || terminal.submissionKey !== nextAttemptId) {
          // GTP V1.1 P3 (I-1, GT-06): the scene keeps ONE terminal record, its latest settled
          // key. When that is a LATER attempt than the review on screen, the shown attempt may
          // have been replaced (a retake in another tab or on another device): it is asked of
          // the backend by its own key. Superseded: the lineage's current attempt is shown;
          // recorded: its grade is restored; unknown: today's review. B3's rule is kept
          // otherwise: no record at all, or an older one, asks nothing.
          if (!terminal || !isLaterQuizAttempt(terminal.submissionKey, nextAttemptId)) return;
          // A live grade of this very attempt still waiting in the outbox is left to its own
          // retry (a replaced one is retired by it, never retried).
          if (
            pendingQuizGrades(partition, { stageId, sceneId }).some(
              (entry) =>
                entry.submissionKey === nextAttemptId && !isQuizGradeSuperseded(partition, entry),
            )
          ) {
            return;
          }
          const recover = async (key: string, follow: boolean): Promise<void> => {
            const result = await readLearnerSubmission({
              stageId,
              sceneId,
              submissionKey: key,
              learnerKey: boundLearnerKey,
            });
            if (cancelled) return;
            if (result.kind !== 'read' || result.read.superseded) {
              const current = result.kind === 'read' ? result.read.currentSubmissionKey : null;
              if (follow && current) await recover(current, false);
              return;
            }
            const grade = result.read.grade;
            if (result.read.recordState !== 'recorded' || !grade) return;
            const restored = quizResultsFromLearnerGrade(questionsRef.current, grade);
            if (!restored) return;
            shownSubmissionRef.current = key;
            setResults(restored);
            setLearnerRecord(learnerGradeRecordOf(grade));
          };
          void recover(nextAttemptId, true);
          return;
        }
        shownSubmissionRef.current = terminal.submissionKey;
        if (terminal.lineage) {
          setLearnerRecord(lineageRecordOf(terminal.lineage));
          return;
        }
        if (terminal.recordState !== 'recorded') return;
        void readLearnerSubmission({
          stageId,
          sceneId,
          submissionKey: terminal.submissionKey,
          learnerKey: boundLearnerKey,
        }).then((result) => {
          if (cancelled || result.kind !== 'read' || result.read.superseded) return;
          const grade = result.read.grade;
          const restored = grade ? quizResultsFromLearnerGrade(questionsRef.current, grade) : null;
          if (!grade || !restored) return;
          setResults(restored);
          setLearnerRecord(learnerGradeRecordOf(grade));
        });
      })
      .catch((error) => {
        log.warn('Failed to hydrate quiz runtime:', error);
        if (!cancelled) setRuntimeGate({ status: 'error' });
      });
    return () => {
      cancelled = true;
      viewLifetime.invalidate();
      void runtimeWriter.flushDraft();
    };
  }, [
    boundLearnerKey,
    preview,
    hydrationVersion,
    runtimeWriter,
    sceneId,
    stageId,
    viewLifetime,
    inlinePractice,
  ]);

  const attemptId = isQuizRuntimeReady(runtimeGate) ? runtimeGate.attemptId : null;

  const totalPoints = useMemo(
    () => questions.reduce((sum, q) => sum + (q.points ?? 1), 0),
    [questions],
  );

  const allAnswered = useMemo(() => {
    return questions.every((q) => {
      const a = answers[q.id];
      if (!a) return false;
      if (Array.isArray(a)) return a.length > 0;
      // GTP DG5-WP3 T5: a typed answer must be readable before it can be submitted.
      if (isTypedQuestionType(q.type)) return typedInputSubmittable(q.type as TypedAnswerType, a);
      return (a as string).trim().length > 0;
    });
  }, [questions, answers]);

  const handleSetAnswer = useCallback(
    (questionId: string, value: string | string[]) => {
      setAnswers((prev) => {
        const next = { ...prev, [questionId]: value };
        if (attemptId) {
          if (!preview) writeDraftRecovery(sceneId, attemptId, next);
          runtimeWriter.scheduleDraft({
            stageId,
            sceneId,
            attemptId,
            answers: next,
          });
        }
        return next;
      });
    },
    [attemptId, preview, runtimeWriter, sceneId, stageId],
  );

  const handleSubmit = useCallback(async () => {
    if (!attemptId) return;
    setPhase('submitting');
    await runQuizPersistenceTransition(
      () => persistQuizSubmission({ stageId, sceneId, attemptId, answers }, runtimeWriter),
      viewLifetime,
      () => setPhase('grading'),
      (error) => {
        log.warn('Failed to persist quiz submission:', error);
        setRuntimeGate({ status: 'error' });
      },
    );
  }, [attemptId, answers, runtimeWriter, sceneId, stageId, viewLifetime]);

  // When entering grading phase, grade choice questions locally + call API for short-answer
  useEffect(() => {
    if (phase !== 'grading') return;
    let cancelled = false;

    (async () => {
      // 1. Grade choice questions locally (instant)
      // Under a learner grant nothing is graded in the browser (DG1-WP1 F08).
      const learner = isLearnerQuiz(stageId, questions);
      // GTP DG5 T5 (D-9): a TE web learner delivery has the backend grade and record the
      // attempt (the record releases an exercise solution). Any failure: today's results.
      // GTP final review fix 1 (c): only on a new-content Stage (`remoteLearnerQuizResults`).
      if (learner && !preview) {
        let record: LearnerGradeRecord | null = null;
        let replaced = false;
        const remote = await remoteLearnerQuizResults({
          stageId,
          sceneId,
          questions,
          answers,
          attemptId,
          onRecord: (next) => {
            record = next;
          },
          onReplaced: () => {
            replaced = true;
          },
          learnerKey: boundLearnerKey,
        });
        if (cancelled) return;
        // GTP V1.1 P3 follow-up (GT-06): another tab's retake replaced this attempt while its
        // grade was in flight. The reply settles nothing: no review is written for the replaced
        // attempt (a late write can roll over onto the retake's own record), and the CURRENT
        // attempt is read now, by its key — the reconciliation the notice would have run, so
        // the learner needs neither a reload, nor a second notice, nor another grading post.
        // The transition is declared over first (the loading gate, not a grading phase): a
        // re-read under `grading` would run this effect again, with no attempt.
        if (replaced) {
          reconcileAfterGradeRef.current = true;
          setRuntimeGate({ status: 'loading' });
          setPhase('reviewing');
          return;
        }
        if (remote) {
          // Fix 6: the backend's results (or "grading unavailable"), never a second grade.
          if (!attemptId) {
            setRuntimeGate({ status: 'error' });
            return;
          }
          // GTP V1.1 P3 follow-up (GT-04): no record means the reply was DROPPED — the browser
          // no longer belongs to the learner this view was mounted under (a sign-out, another
          // learner), as `remoteLearnerQuizResults` decides from the cookie. Nothing of it is
          // shown or written: no review record, no "shown" attempt; its entry is left to be
          // retried under its own key, and the identity watcher re-keys the view.
          if (record === null) {
            setResults(remote);
            setPhase('reviewing');
            return;
          }
          // GT-13 (D2): an unrecorded grade is shown as "not saved yet", never as recorded.
          setLearnerRecord(record);
          shownSubmissionRef.current = attemptId;
          try {
            // GT-13 (D4): the revealed answer, explanation and feedback are shown, never kept.
            await persistQuizReview(
              {
                stageId,
                sceneId,
                attemptId,
                answers,
                results: learnerResultsForStorage(remote),
              },
              runtimeWriter,
            );
          } catch (error) {
            log.warn('Failed to persist quiz review:', error);
            if (!cancelled) setRuntimeGate({ status: 'error' });
            return;
          }
          if (cancelled) return;
          setResults(remote);
          setPhase('reviewing');
          return;
        }
      }
      const choiceResults = gradeChoiceQuestions(questions, answers, {
        learner,
      });
      // GTP DG5-WP3: typed questions by the shared evaluator (editor/preview only).
      const typedResults = gradeTypedQuestions(questions, answers, { learner });

      // 2. Grade short-answer questions via AI API (parallel)
      const shortAnswerQs = questions.filter(isShortAnswer);
      const aiResults = await Promise.all(
        shortAnswerQs.map((q) =>
          learner || preview
            ? Promise.resolve(unavailableResult(q))
            : gradeShortAnswerQuestion(q, (answers[q.id] as string) ?? '', locale),
        ),
      );

      if (cancelled) return;

      // 3. Merge results in original question order
      const allResultsMap = new Map<string, QuestionResult>();
      for (const r of [...choiceResults, ...typedResults, ...aiResults]) {
        allResultsMap.set(r.questionId, r);
      }
      const ordered = questions.map((q) => allResultsMap.get(q.id)!).filter(Boolean);

      if (!attemptId) {
        setRuntimeGate({ status: 'error' });
        return;
      }
      try {
        await persistQuizReview(
          { stageId, sceneId, attemptId, answers, results: ordered },
          runtimeWriter,
        );
      } catch (error) {
        log.warn('Failed to persist quiz review:', error);
        if (!cancelled) setRuntimeGate({ status: 'error' });
        return;
      }
      if (cancelled) return;
      setResults(ordered);
      setPhase('reviewing');
    })();

    return () => {
      cancelled = true;
    };
  }, [
    phase,
    questions,
    answers,
    locale,
    sceneId,
    stageId,
    attemptId,
    runtimeWriter,
    boundLearnerKey,
    preview,
  ]);

  const handleRetry = useCallback(async () => {
    if (!attemptId || retrying) return;
    setRetrying(true);
    runtimeWriter.cancelDraft();
    await runQuizPersistenceTransition(
      () => persistQuizRetry({ stageId, sceneId, attemptId }, runtimeWriter),
      viewLifetime,
      () => {
        // Retire the old view before hydrating its replacement. Otherwise the
        // cover can enter the exit animation queue and obscure inline practice.
        setRuntimeGate({ status: 'loading' });
        setPhase('not_started');
        setAnswers({});
        setResults([]);
        setLearnerRecord(null);
        setAnswerAgain(false);
        shownSubmissionRef.current = null;
        setRetrying(false);
        // I-1 follow-up 2: the retake is a new attempt with its own id, so its submission
        // takes a NEW key. Re-read the attempt the retry just started (the existing hydration).
        setHydrationVersion((version) => version + 1);
      },
      (error) => {
        log.warn('Failed to persist quiz retry:', error);
        setRetrying(false);
        if (error instanceof QuizRetryProgressedError) {
          setHydrationVersion((version) => version + 1);
          return;
        }
        setRuntimeGate({ status: 'error' });
      },
    );
  }, [attemptId, retrying, runtimeWriter, sceneId, stageId, viewLifetime]);

  /**
   * GTP fix-plan V1.1 B4 (K2, K6): "answer again" from an unresolved learner grade (not
   * confirmed, answered elsewhere, superseded): the shown grade's entry is retired (never
   * retried again), the key the retake supersedes is stored (the lineage's newest key on
   * `already_superseded`) and a new attempt starts; its grade posts the key as
   * `supersedesSubmissionKey`. Nothing is graded until the learner submits.
   */
  const handleAnswerAgain = useCallback(async () => {
    if (!attemptId || !learnerRecord || learnerRecord.recorded) return;
    // P3 (RN-21): a resolved attempt stands; it is seen (`seeThatAttempt`), never superseded.
    if (learnerRecord.recordState === 'attempt_resolved') return;
    const shownKey = shownSubmissionRef.current ?? attemptId;
    let current = learnerRecord.currentSubmissionKey ?? null;
    // GTP fix-plan V1.1 B-review minor 3: a "superseded" refusal names no newer key: the
    // lineage's current key is read by key (K3), never the refused key (a double 409).
    if (learnerRecord.recordState === 'superseded' && !current) {
      const read = await readLearnerSubmission({
        stageId,
        sceneId,
        submissionKey: shownKey,
        learnerKey: boundLearnerKey,
      });
      if (read.kind === 'read') current = read.read.currentSubmissionKey;
    }
    const partition = openActivityPartition();
    for (const entry of pendingQuizGrades(partition, { stageId, sceneId })) {
      if (entry.submissionKey === shownKey) retirePendingQuizGrade(partition, entry);
    }
    saveQuizRetakeLineage(partition, { stageId, sceneId }, current ?? shownKey);
    void handleRetry();
  }, [attemptId, boundLearnerKey, handleRetry, learnerRecord, sceneId, stageId]);

  // GTP remediation I-1 (D2) + challenge fix 2: a learner grade the backend has not recorded
  // yet (pending, in progress, uncertain, unanswered) is retried with its same key and answers
  // on mount (a reload) and on reconnect; no timer. No entry, no request. Its review keeps the
  // not-saved-yet note until it is recorded. A
  // resolved grade is shown, not written to the runtime store again (a second review record
  // would roll the completed attempt over into a new one).
  useEffect(() => {
    if (preview || !attemptId || !isLearnerQuiz(stageId, questionsRef.current)) return;
    const partition = openActivityPartition();
    let active = true;
    const retry = () => {
      for (const entry of pendingQuizGrades(partition, { stageId, sceneId })) {
        // Challenge fix 4 (GT-04): only this learner's attempts of this quiz (the current
        // attempt's lineage: the attempt and its retakes); never another entry of the scene.
        if (rootAttemptId(entry.submissionKey) !== rootAttemptId(attemptId)) continue;
        // GTP V1.1 P3 (GT-06): a replaced attempt's entry is retired, never noted or retried.
        if (isQuizGradeSuperseded(partition, entry)) {
          retirePendingQuizGrade(partition, entry);
          continue;
        }
        if (
          shownSubmissionRef.current === null &&
          entry.submissionKey === attemptId &&
          phaseRef.current === 'reviewing'
        ) {
          shownSubmissionRef.current = entry.submissionKey;
        }
        if (shownSubmissionRef.current === entry.submissionKey) {
          setAnswerAgain(quizGradeNeedsAnswerAgain(partition, entry));
          setLearnerRecord(
            (current) =>
              current ?? {
                recorded: false,
                recordState: entry.recordState ?? null,
                retryable: true,
                provenance: null,
              },
          );
        }
        void syncPendingQuizGrade(partition, entry, questionsRef.current).then((synced) => {
          // GTP V1.1 P3 follow-up (GT-04): a retried reply is shown only under the learner
          // this view was mounted under, exactly like a first grade — decided from the cookie
          // at reply time, before the identity watcher could notice a change.
          if (!active || !isLearnerBindingCurrent(binding)) return;
          if (shownSubmissionRef.current !== entry.submissionKey) return;
          if (phaseRef.current !== 'reviewing') return;
          setAnswerAgain(quizGradeNeedsAnswerAgain(partition, entry));
          if (synced.record) setLearnerRecord(synced.record);
          if (synced.results) setResults(synced.results);
        });
      }
    };
    retry();
    window.addEventListener('online', retry);
    return () => {
      active = false;
      window.removeEventListener('online', retry);
    };
  }, [attemptId, binding, hydrationVersion, preview, sceneId, stageId]);

  // GTP V1.1 P3 (I-1, GT-06): another tab of this browser changed this quiz's lineage (its
  // terminal record, its retake lineage, or settled/retired one of its pending grades): what
  // is shared and durable is re-read (the runtime store, the terminal record), so a replaced
  // attempt's grade and its "answer again" never linger here.
  useEffect(
    () =>
      subscribeLearnerStorage((change) => {
        if (
          preview ||
          change.partition !== openActivityPartition() ||
          change.stageId !== stageId ||
          change.sceneId !== sceneId
        ) {
          return;
        }
        if (
          change.kind !== 'quizterminal' &&
          change.kind !== 'quizlineage' &&
          change.kind !== 'syncmeta' &&
          !(change.kind === 'quizgrade' && change.removed)
        ) {
          return;
        }
        // Mid-submit, this view's own transition settles it (a re-run of the grading effect
        // would persist a second review record). GTP V1.1 P3 follow-up (GT-06): the notice is
        // KEPT, not lost, and the re-read runs the moment that transition settles.
        if (phaseRef.current === 'submitting' || phaseRef.current === 'grading') {
          reconcileAfterGradeRef.current = true;
          return;
        }
        setHydrationVersion((version) => version + 1);
      }),
    [preview, sceneId, stageId],
  );

  // GTP V1.1 P3 follow-up (GT-06): the notice kept mid-submit or mid-grade runs once this
  // view's own transition has settled. Until then the old reply could only be dropped, and
  // "grading unavailable" stayed on screen until another notice happened to arrive.
  useEffect(() => {
    if (phase === 'submitting' || phase === 'grading') return;
    if (!reconcileAfterGradeRef.current) return;
    reconcileAfterGradeRef.current = false;
    setHydrationVersion((version) => version + 1);
  }, [phase]);

  // One scoring rule (shared with completion and tutor summaries): `unavailable`
  // leaves the denominator, `unanswered` counts with 0.
  // B4: the shown grade's lineage refusal, when it is one (its note offers "answer again").
  const lineageState =
    learnerRecord && !learnerRecord.recorded && isLineageRecordState(learnerRecord.recordState)
      ? learnerRecord.recordState
      : null;

  const seeThatAttempt = useCallback(async () => {
    if (!learnerRecord || !lineageState || lineageState === 'superseded') return;
    const shownKey = shownSubmissionRef.current ?? attemptId;
    // P3: a resolved refusal, like an already-superseded one, is shown by the lineage's key.
    const key =
      lineageState === 'already_superseded' || lineageState === 'attempt_resolved'
        ? (learnerRecord.currentSubmissionKey ?? shownKey)
        : shownKey;
    if (!key) return;
    setThatAttempt('loading');
    const result = await readLearnerSubmission({
      stageId,
      sceneId,
      submissionKey: key,
      learnerKey: boundLearnerKey,
    });
    const grade = result.kind === 'read' ? result.read.grade : null;
    const shown = grade ? quizResultsFromLearnerGrade(questionsRef.current, grade) : null;
    setThatAttempt(shown ?? 'unavailable');
  }, [attemptId, boundLearnerKey, learnerRecord, lineageState, sceneId, stageId]);
  useEffect(() => {
    if (!lineageState) setThatAttempt(null);
  }, [lineageState]);

  /**
   * GTP V1.1 P3 (I-1, RN-21 server-enforced): a retake refused as `attempt_resolved` named an
   * attempt that is already resolved. That attempt is the lineage's CURRENT one: it is read by
   * key and shown in the retake's place (the learner's "see that attempt"), and nothing is
   * answered again. No answer: the note and its button stay.
   */
  useEffect(() => {
    const key = lineageState === 'attempt_resolved' ? learnerRecord?.currentSubmissionKey : null;
    if (!key || resolvedReadRef.current) return;
    let active = true;
    resolvedReadRef.current = true;
    void readLearnerSubmission({
      stageId,
      sceneId,
      submissionKey: key,
      learnerKey: boundLearnerKey,
    }).then((result) => {
      if (!active) return;
      const grade = result.kind === 'read' && !result.read.superseded ? result.read.grade : null;
      const restored = grade ? quizResultsFromLearnerGrade(questionsRef.current, grade) : null;
      if (!grade || !restored) return;
      shownSubmissionRef.current = key;
      setResults(restored);
      setLearnerRecord(learnerGradeRecordOf(grade));
      setThatAttempt(null);
    });
    return () => {
      active = false;
    };
  }, [boundLearnerKey, learnerRecord, lineageState, sceneId, stageId]);

  const scoreSummary = useMemo(
    () => summarizeQuizResults(questions, results),
    [questions, results],
  );

  const resultMap = useMemo(() => {
    const map: Record<string, QuestionResult> = {};
    results.forEach((r) => {
      map[r.questionId] = r;
    });
    return map;
  }, [results]);

  if (runtimeGate.status === 'error') {
    return (
      <div className="flex h-full w-full items-center justify-center bg-gray-50 dark:bg-gray-900">
        <button
          type="button"
          onClick={() => setHydrationVersion((version) => version + 1)}
          className="flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-violet-700"
        >
          <RotateCcw className="h-4 w-4" />
          {t('quiz.retry')}
        </button>
      </div>
    );
  }

  if (!isQuizRuntimeReady(runtimeGate)) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-gray-50 dark:bg-gray-900">
        <Loader2 className="h-6 w-6 animate-spin text-gray-400" />
      </div>
    );
  }

  return (
    <div className="w-full h-full bg-gradient-to-b from-gray-50 to-white dark:from-gray-900 dark:to-gray-900 overflow-hidden flex flex-col">
      <AnimatePresence mode="wait">
        {phase === 'not_started' && (
          <motion.div
            key="cover"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, x: -20 }}
            className="flex-1"
          >
            <QuizCover
              questionCount={questions.length}
              totalPoints={totalPoints}
              onStart={() => setPhase('answering')}
            />
          </motion.div>
        )}

        {phase === 'answering' && (
          <motion.div
            key="answering"
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -20 }}
            className="flex-1 flex flex-col min-h-0"
          >
            {/* Header bar */}
            <div className="flex items-center justify-between px-6 py-3 border-b border-gray-100 dark:border-gray-700 bg-white/80 dark:bg-gray-900/80 backdrop-blur shrink-0">
              <div className="flex items-center gap-2">
                <PieChart className="w-4 h-4 text-violet-500" />
                <span className="text-sm font-semibold text-gray-700 dark:text-gray-200">
                  {t('quiz.answering')}
                </span>
                <span dir="ltr" className="text-xs text-gray-400 ml-1">
                  {
                    Object.keys(answers).filter((k) => {
                      const a = answers[k];
                      if (Array.isArray(a)) return a.length > 0;
                      return typeof a === 'string' && a.trim().length > 0;
                    }).length
                  }{' '}
                  / {questions.length}
                </span>
              </div>
              <button
                type="button"
                onClick={() => void handleSubmit()}
                disabled={!allAnswered}
                className={cn(
                  'px-4 py-1.5 rounded-lg text-xs font-medium transition-all',
                  allAnswered
                    ? 'bg-gradient-to-r from-violet-500 to-purple-500 text-white shadow-sm hover:shadow-md hover:shadow-violet-200/50 dark:hover:shadow-violet-900/50 active:scale-[0.97]'
                    : 'bg-gray-100 dark:bg-gray-700 text-gray-400 dark:text-gray-500 cursor-not-allowed',
                )}
              >
                {t('quiz.submitAnswers')}
              </button>
            </div>

            {/* Questions */}
            <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
              {questions.map((q, i) => {
                if (q.type === 'single') {
                  return (
                    <SingleChoiceQuestion
                      key={q.id}
                      question={q}
                      index={i}
                      value={answers[q.id] as string | undefined}
                      onChange={(v) => handleSetAnswer(q.id, v)}
                    />
                  );
                }
                if (q.type === 'multiple') {
                  return (
                    <MultipleChoiceQuestion
                      key={q.id}
                      question={q}
                      index={i}
                      value={answers[q.id] as string[] | undefined}
                      onChange={(v) => handleSetAnswer(q.id, v)}
                    />
                  );
                }
                if (isTypedQuestionType(q.type)) {
                  return (
                    <TypedAnswerQuestion
                      key={q.id}
                      question={q}
                      index={i}
                      value={answers[q.id] as string | undefined}
                      onChange={(v) => handleSetAnswer(q.id, v)}
                    />
                  );
                }
                return (
                  <ShortAnswerQuestion
                    key={q.id}
                    question={q}
                    index={i}
                    value={answers[q.id] as string | undefined}
                    onChange={(v) => handleSetAnswer(q.id, v)}
                  />
                );
              })}
            </div>
          </motion.div>
        )}

        {(phase === 'submitting' || phase === 'grading') && (
          <motion.div
            key="grading"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="flex-1 flex flex-col items-center justify-center gap-5"
          >
            <motion.div
              animate={{ rotate: 360 }}
              transition={{ repeat: Infinity, duration: 1.5, ease: 'linear' }}
            >
              <Loader2 className="w-10 h-10 text-violet-500" />
            </motion.div>
            <div className="text-center">
              <p className="text-base font-semibold text-gray-700 dark:text-gray-200">
                {t('quiz.aiGrading')}
              </p>
              <p className="text-sm text-gray-400 mt-1">{t('quiz.aiGradingWait')}</p>
            </div>
            <div className="flex gap-1 mt-2">
              {[0, 1, 2].map((i) => (
                <motion.div
                  key={i}
                  className="w-2 h-2 rounded-full bg-violet-400"
                  animate={{ opacity: [0.3, 1, 0.3] }}
                  transition={{
                    repeat: Infinity,
                    duration: 1.2,
                    delay: i * 0.2,
                  }}
                />
              ))}
            </div>
          </motion.div>
        )}

        {phase === 'reviewing' && (
          <motion.div
            key="reviewing"
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            className="flex-1 flex flex-col min-h-0"
          >
            {/* Header bar */}
            <div className="flex items-center justify-between px-6 py-3 border-b border-gray-100 dark:border-gray-700 bg-white/80 dark:bg-gray-900/80 backdrop-blur shrink-0">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                <span className="text-sm font-semibold text-gray-700 dark:text-gray-200">
                  {t('quiz.quizReport')}
                </span>
              </div>
              <button
                type="button"
                onClick={() => void handleRetry()}
                disabled={retrying}
                className="flex items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400 hover:text-violet-600 dark:hover:text-violet-400 transition-colors disabled:cursor-not-allowed disabled:opacity-50"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                {t('quiz.retry')}
              </button>
            </div>

            {/* Results */}
            <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
              {scoreSummary.possible > 0 ? (
                <ScoreBanner summary={scoreSummary} />
              ) : (
                <p className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-900/30 dark:text-amber-200">
                  {t('quiz.gradingUnavailable')}
                </p>
              )}
              {learnerRecord && !learnerRecord.recorded && (
                <div className="space-y-2">
                  <p
                    className="text-xs text-amber-700 dark:text-amber-300"
                    data-testid="quiz-learner-not-saved"
                    data-record-state={learnerRecord.recordState ?? ''}
                  >
                    {t(
                      lineageState
                        ? `quiz.lineage.${lineageState}`
                        : answerAgain
                          ? 'quiz.notConfirmedAnswerAgain'
                          : learnerRecord.refusal === 'staff_preview_only'
                            ? 'quiz.cannotRecordHere'
                            : 'quiz.notSavedYet',
                    )}
                  </p>
                  {lineageState && lineageState !== 'superseded' && thatAttempt === null && (
                    <button
                      type="button"
                      onClick={() => void seeThatAttempt()}
                      className="text-xs text-violet-700 underline dark:text-violet-300"
                    >
                      {t('quiz.seeThatAttempt')}
                    </button>
                  )}
                  {thatAttempt !== null && thatAttempt !== 'loading' && (
                    <div
                      className="rounded-lg bg-gray-50 px-3 py-2 text-xs text-gray-700 dark:bg-gray-800/60 dark:text-gray-200"
                      data-testid="quiz-that-attempt"
                    >
                      {thatAttempt === 'unavailable' ? (
                        t('quiz.thatAttemptUnavailable')
                      ) : (
                        <ScoreBanner summary={summarizeQuizResults(questions, thatAttempt)} />
                      )}
                    </div>
                  )}
                  {(lineageState ? !isTerminalLineage(lineageState) : answerAgain) && (
                    <button
                      type="button"
                      onClick={() => void handleAnswerAgain()}
                      disabled={retrying}
                      className="rounded-lg border border-violet-300 px-3 py-1.5 text-xs font-medium text-violet-700 hover:bg-violet-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-violet-700 dark:text-violet-300 dark:hover:bg-violet-900/30"
                    >
                      {t('quiz.answerAgain')}
                    </button>
                  )}
                </div>
              )}

              {questions.map((q, i) => {
                const r = resultMap[q.id];
                if (q.type === 'single') {
                  return (
                    <SingleChoiceQuestion
                      key={q.id}
                      question={q}
                      index={i}
                      value={answers[q.id] as string | undefined}
                      onChange={() => {}}
                      disabled
                      result={r}
                    />
                  );
                }
                if (q.type === 'multiple') {
                  return (
                    <MultipleChoiceQuestion
                      key={q.id}
                      question={q}
                      index={i}
                      value={answers[q.id] as string[] | undefined}
                      onChange={() => {}}
                      disabled
                      result={r}
                    />
                  );
                }
                if (isTypedQuestionType(q.type)) {
                  return (
                    <TypedAnswerQuestion
                      key={q.id}
                      question={q}
                      index={i}
                      value={answers[q.id] as string | undefined}
                      onChange={() => {}}
                      disabled
                      result={r}
                    />
                  );
                }
                return (
                  <ShortAnswerQuestion
                    key={q.id}
                    question={q}
                    index={i}
                    value={answers[q.id] as string | undefined}
                    onChange={() => {}}
                    disabled
                    result={r}
                  />
                );
              })}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
