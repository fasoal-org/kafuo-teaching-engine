// Only the scoped Writer projection uses this classification. Coverage, the
// Planner, guide binding and extraction still use the original printed markers.
import type { SceneSourceContext } from '@openmaic/generation';
import type { SceneOutline } from '@/lib/types/generation';
import { foldBoundaryText } from '../attempt-boundary';
import { hasTaskMarker } from '../whiteboard-profile-coverage';

const concept = new Set([
  'CORE_CONCEPT',
  'KEY_CONCEPT',
  'DEFINITION',
  'FORMULA',
  'THEOREM',
  'RULE',
  'POSTULATE',
  'PROOF',
  'PROCEDURE',
]);
const example = new Set(['STANDARD_EXAMPLE', 'REAL_WORLD_EXAMPLE', 'WORKED_EXAMPLE']);
const support = new Set([
  'STUDY_GUIDANCE',
  'MATH_READING',
  'VOCABULARY_LINK',
  'LESSON_OPENER',
  'REAL_WORLD_LINK',
  'CAUTION',
  'WARNING',
  'HISTORY_NOTE',
]);
const assignment =
  /(?:^|[\s:])(?:تحقق من فهمك|اختبر (?:نفسك|فهمك)|جرب بنفسك|تدرب|تمارين|دورك|نشاط مستقل|حل بنفسك|your turn|check your understanding|practice exercises?)(?=$|[\s:؟،])/iu;
const solution =
  /^(?:البرهان|برهان حر|الحل|حل|افهم|خطط|الاجابه|التبرير|solution|proof|answer)(?:\s*[:：]|$)/iu;
const proofRows = /(?:العبارات\s+المبررات|المبررات\s+العبارات|statements?\s+(?:and\s+)?reasons?)/iu;
const teachingNumber =
  /^(?:\d+[.٫-]\d+\s+(?:نظري|مسلم|قاعد|تعريف|خاصي|theorem|postulate)|(?:نظريه|مسلمه|تعريف|قاعده|theorem|postulate)\s+\d+[.٫-]\d+)/iu;
const exerciseNumber = /^(?:\(?\d+\s*[).:-](?!\d)|\(\d+\s)/u;
const command =
  /(?:^|[،:؛.؟?!]\s*)(?:ف|و)?(?:ارسم|اوجد|احسب|استعمل|قارن|برهن|اثبت|حل|بين|حدد|فسر|calculate|draw|prove|find|compare)\s/iu;

function assignedPassage(text: string, kind: string) {
  const lines = text.split(/\n+/u).map(foldBoundaryText).filter(Boolean);
  const worked = example.has(kind);
  let inProof = kind === 'PROOF';
  let inSolution = false;
  for (const [i, line] of lines.entries()) {
    if (assignment.test(line)) return true;
    if (/^(?:لماذا|why)\s*[؟?]$/iu.test(line)) continue;
    if (solution.test(line) || proofRows.test(line)) {
      inSolution = true;
      inProof ||= /برهان|proof/iu.test(line) || proofRows.test(line);
    }
    if (!hasTaskMarker(line) && !command.test(line) && !exerciseNumber.test(line)) continue;
    const question = /[؟?]/u.test(line);
    const asks = command.test(line);
    // A fresh numbered exercise or an unanswered question after a proof is
    // still a task. A theorem number cannot license the following lines.
    if (exerciseNumber.test(line) && !teachingNumber.test(line)) {
      const body = line.replace(exerciseNumber, '').trim();
      if (!inProof || command.test(body) || question) return true;
    }
    if (!asks && !question && (teachingNumber.test(line) || inProof)) continue;
    const following = lines.slice(i + 1);
    const explained =
      /[؟?]\s*(?:لان|اذ|الجواب|الاجابه|بما ان|نلاحظ|نجد|because)/iu.test(line) ||
      /^(?:لان|اذ |الجواب|الاجابه|بما ان|نلاحظ|نجد|ذلك ان|because)/iu.test(following[0] ?? '');
    if (question && explained) continue;
    const leadsToSolution = following.some((l) => solution.test(l) || proofRows.test(l));
    if (
      worked &&
      !inSolution &&
      (leadsToSolution || following.some((l) => /[=]|بالتعويض|اذن|نعوض/u.test(l)))
    )
      continue;
    if (
      (inSolution || inProof || leadsToSolution) &&
      !question &&
      (!exerciseNumber.test(line) || !asks)
    )
      continue;
    if (question || asks || hasTaskMarker(line)) return true;
  }
  return false;
}

export function isTeachingMaterial(
  outline: SceneOutline,
  source: SceneSourceContext,
  readings?: readonly { id: string; subtype?: string | null }[],
) {
  const role = outline.teachingRole;
  const explaining = role === 'explanation' || role === 'procedure';
  if (!explaining && role !== 'worked_example' && role !== 'example') return false;
  if (outline.type !== 'whiteboard-episode' || assignment.test(foldBoundaryText(outline.title)))
    return false;
  const sections = source.bookSections;
  if (!sections || sections.length !== source.shownUnitIds.length) return false;
  let anchor = false;
  for (const [i, id] of source.shownUnitIds.entries()) {
    const kind = readings
      ?.find((u) => u.id === id)
      ?.subtype?.trim()
      .toUpperCase();
    if (!kind || !(concept.has(kind) || example.has(kind) || support.has(kind))) return false;
    const section = sections[i]!;
    const heading = section.header.split('\n')[0]!.replace(/^Source section \d+:?\s*/, '');
    if (
      !section.text.trim() ||
      assignment.test(foldBoundaryText(heading)) ||
      assignedPassage(section.text, kind)
    )
      return false;
    // A standalone, task-free mathematical reading can teach a decision
    // (e.g. choosing a theorem). It never turns an assigned exercise into exposition.
    anchor ||=
      example.has(kind) ||
      (explaining && (concept.has(kind) || kind === 'MATH_READING')) ||
      kind === 'PROOF';
  }
  return anchor;
}
