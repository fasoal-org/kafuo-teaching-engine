/**
 * I1 (g5.v13 chemistry review, 30 Nov 2026): cross-part duplicate mechanism / printed-fact
 * plan check and repair.
 *
 * When slide A (part P_a, unit U_a — e.g. 6808 with Figure 3-1 caption) explains a
 * mechanism or printed fact whose body text lives in unit U_b of another book part
 * (P_b !== P_a, e.g. 6810) and slide B in part P_b already teaches it, strip the
 * duplicated explanation lines from slide A while keeping slide A's book order, visual,
 * unit citations, and its own short figure/concept line.
 *
 * Strictly gated on `book.lessonBudget === true` (g5.v13 only). Does not touch P2 dedupe.
 */
import type { SceneOutline } from '@/lib/types/generation';
import type { CoverageBookStructure } from '@/lib/server/teaching-package/book-coverage';
import {
  extractBookFacts,
  FactHaystack,
  factSlidesOfOutlines,
  type BookFact,
} from '@/lib/server/teaching-package/book-fact-coverage';

export interface CrossPartDuplicateFinding {
  code: 'CROSS_PART_DUPLICATE_MECHANISM';
  fromOutlineId: string;
  ownerOutlineId: string;
  ownerUnitId: string;
  removedLine: string;
}

export interface CrossPartDedupeResult {
  outlines: SceneOutline[];
  removed: number;
  findings: CrossPartDuplicateFinding[];
}

const FIGURE_CAPTION_SENTENCE =
  /(?:^|\n|\.\s+)(?:ال)?(?:شكل|صورة|جدول)\s*[(\[]?\s*[\d٠-٩]+(?:\s*[-–—./]\s*[\d٠-٩]+)?\s*[)\]]?[^\n.]*(?:\.|$)/gu;

/** Strip figure/table caption sentences so body-text ownership is judged on body text only. */
export function bodyTextWithoutFigureCaptions(text: string): string {
  return text.replace(FIGURE_CAPTION_SENTENCE, ' ').replace(/\s+/g, ' ').trim();
}

const AR_STOPWORDS = new Set([
  'في',
  'من',
  'إلى',
  'على',
  'عن',
  'مع',
  'هذا',
  'هذه',
  'التي',
  'الذي',
  'التي',
  'عند',
  'بين',
  'حيث',
  'كما',
  'لأن',
  'ثم',
  'أو',
  'هو',
  'هي',
  'كان',
  'تكون',
  'يكون',
  'الشكل',
  'الجدول',
]);

function contentTokens(text: string): Set<string> {
  const normalized = text
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .toLowerCase()
    .trim();
  const out = new Set<string>();
  for (const tok of normalized.split(/\s+/)) {
    if (tok.length < 2 || AR_STOPWORDS.has(tok)) continue;
    out.add(tok);
  }
  return out;
}

function overlapCount(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  let count = 0;
  for (const tok of a) {
    if (b.has(tok)) count += 1;
  }
  return count;
}

/**
 * I1 (g5.v13 only): remove duplicated cross-part mechanism/fact lines from an earlier/other
 * slide when another book part's unit prints that mechanism as body text and its own slide
 * already teaches it. Preserves book order, visuals, and `sourceContentUnitIds`.
 */
export function dedupeCrossPartPrintedFacts(
  outlines: readonly SceneOutline[],
  book: CoverageBookStructure | undefined,
  unitTexts: ReadonlyMap<string, string>,
): CrossPartDedupeResult {
  if (!book || book.lessonBudget !== true || outlines.length < 2) {
    return { outlines: [...outlines], removed: 0, findings: [] };
  }

  const partOfUnit = new Map<string, number>();
  for (const unit of book.units) {
    if (unit.partIndex !== undefined) {
      partOfUnit.set(String(unit.contentUnitId), unit.partIndex);
    }
  }

  const bodyByUnit = new Map<string, string>();
  const bodyTokensByUnit = new Map<string, Set<string>>();
  const bodyFactsByUnit = new Map<string, BookFact[]>();
  for (const [unitId, rawText] of unitTexts) {
    const body = bodyTextWithoutFigureCaptions(rawText);
    bodyByUnit.set(unitId, body);
    bodyTokensByUnit.set(unitId, contentTokens(body));
    bodyFactsByUnit.set(unitId, body.length > 0 ? extractBookFacts(body) : []);
  }

  const written = factSlidesOfOutlines(outlines, { includeNarrationPoints: true });

  // Identify teaching slides with their primary book part and text/tokens.
  type TeachingEntry = {
    index: number;
    outline: SceneOutline;
    partIndex: number;
    unitIds: string[];
    text: string;
    haystack: FactHaystack;
    tokens: Set<string>;
    ownBodyHaystack: FactHaystack;
    ownBodyTokens: Set<string>;
  };

  const teachingSlides: TeachingEntry[] = [];
  outlines.forEach((outline, index) => {
    const slide = written[index];
    if (!slide?.teaches) return;
    const unitIds = (outline.sourceContentUnitIds ?? []).map(String);
    const parts = [
      ...new Set(
        unitIds
          .map((id) => partOfUnit.get(id))
          .filter((p): p is number => p !== undefined),
      ),
    ];
    if (parts.length !== 1) return;
    const ownBodies = unitIds.map((id) => bodyByUnit.get(id) ?? '').filter(Boolean);
    const ownBodyTokens = new Set<string>();
    for (const id of unitIds) {
      for (const tok of bodyTokensByUnit.get(id) ?? []) ownBodyTokens.add(tok);
    }
    const text = [
      outline.title,
      ...(outline.keyPoints ?? []),
      ...(outline.narrationPoints ?? []),
    ].join('\n');
    teachingSlides.push({
      index,
      outline,
      partIndex: parts[0]!,
      unitIds,
      text,
      haystack: new FactHaystack([text]),
      tokens: contentTokens(text),
      ownBodyHaystack: new FactHaystack(ownBodies),
      ownBodyTokens,
    });
  });

  if (teachingSlides.length < 2) {
    return { outlines: [...outlines], removed: 0, findings: [] };
  }

  const next = [...outlines];
  const findings: CrossPartDuplicateFinding[] = [];
  let removed = 0;

  for (const slideA of teachingSlides) {
    // Candidate owner slides in OTHER book parts whose unit prints body text.
    const otherOwners = teachingSlides.filter((slideB) => slideB.partIndex !== slideA.partIndex);
    if (otherOwners.length === 0) continue;

    const findOwnerForLine = (line: string): { owner: TeachingEntry; unitId: string } | null => {
      const lineHaystack = new FactHaystack([line]);
      const lineTokens = contentTokens(line);
      if (lineTokens.size < 3) return null;

      for (const owner of otherOwners) {
        for (const ownerUnitId of owner.unitIds) {
          const ownerFacts = bodyFactsByUnit.get(ownerUnitId) ?? [];
          const ownerBodyTokens = bodyTokensByUnit.get(ownerUnitId) ?? new Set<string>();

          // Criterion 1: line teaches a printed fact of owner's body text that owner's slide
          // already teaches, and slide A's own caption-stripped body text does NOT teach.
          const duplicatesBodyFact = ownerFacts.some(
            (fact) =>
              lineHaystack.taught(fact) &&
              owner.haystack.taught(fact) &&
              !slideA.ownBodyHaystack.taught(fact),
          );
          if (duplicatesBodyFact) {
            return { owner, unitId: ownerUnitId };
          }

          // Criterion 2: line explains a multi-token mechanism printed in owner's body text
          // AND already explained on owner's slide (>= 4 shared distinctive tokens), while
          // slide A's own caption-stripped body text does not contain those mechanism tokens.
          const sharedWithOwnerBody = new Set<string>();
          for (const tok of lineTokens) {
            if (ownerBodyTokens.has(tok) && owner.tokens.has(tok)) {
              sharedWithOwnerBody.add(tok);
            }
          }
          if (
            sharedWithOwnerBody.size >= 4 &&
            overlapCount(sharedWithOwnerBody, slideA.ownBodyTokens) <= 1
          ) {
            return { owner, unitId: ownerUnitId };
          }
        }
      }
      return null;
    };

    const origKp = slideA.outline.keyPoints ?? [];
    const origNp = slideA.outline.narrationPoints ?? [];
    const keptKp: string[] = [];
    const keptNp: string[] = [];
    let slideChanged = false;

    for (const line of origKp) {
      const dup = findOwnerForLine(line);
      if (dup) {
        slideChanged = true;
        removed += 1;
        findings.push({
          code: 'CROSS_PART_DUPLICATE_MECHANISM',
          fromOutlineId: slideA.outline.id,
          ownerOutlineId: dup.owner.outline.id,
          ownerUnitId: dup.unitId,
          removedLine: line,
        });
      } else {
        keptKp.push(line);
      }
    }
    for (const line of origNp) {
      const dup = findOwnerForLine(line);
      if (dup) {
        slideChanged = true;
        removed += 1;
        findings.push({
          code: 'CROSS_PART_DUPLICATE_MECHANISM',
          fromOutlineId: slideA.outline.id,
          ownerOutlineId: dup.owner.outline.id,
          ownerUnitId: dup.unitId,
          removedLine: line,
        });
      } else {
        keptNp.push(line);
      }
    }

    if (!slideChanged) continue;
    // Keep at least one short line on the slide so its visual/concept is still named.
    const finalKp = keptKp.length > 0 ? keptKp : [slideA.outline.title];
    next[slideA.index] = {
      ...slideA.outline,
      keyPoints: finalKp,
      ...(slideA.outline.narrationPoints !== undefined ? { narrationPoints: keptNp } : {}),
    };
  }

  return { outlines: next, removed, findings };
}
