import type { SlideContentRole } from '@openmaic/dsl';

type FlowSectionKind =
  | 'opening'
  | 'key_concept'
  | 'worked_example'
  | 'checks'
  | 'check_solution'
  | 'visible_working'
  | 'lesson_content_rules'
  | 'exercises'
  | 'summary'
  | 'visual_rule';

interface FlowSection {
  kind: FlowSectionKind;
  text: string;
}

const OBJECTIVE_OPENER_RE = /^For Learning Objective\s+[^:]+:\s*(?:'[^']*'|"[^"]*")\.\s*/;

const MATH_ADDENDUM_MARKER =
  "MATHEMATICS (this lesson's subject; these rules add to the ones above).";

interface MarkerSpec {
  kind: FlowSectionKind;
  pattern: RegExp;
}

/**
 * Deterministic markers present in g5.v10–v12 core objective instructions.
 * Matched against the text to partition it into role-specific and
 * cross-cutting segments.
 */
const CORE_MARKERS: readonly MarkerSpec[] = [
  { kind: 'key_concept', pattern: /For each key concept[,:]/ },
  {
    kind: 'worked_example',
    pattern: /(?:A part with no key concept[^.]*\.\s+)?For each worked example:/,
  },
  {
    kind: 'checks',
    pattern: /CHECKS:|After each example that the book follows with «تحقق من فهمك»:/,
  },
  {
    kind: 'check_solution',
    pattern: /Then exactly ONE solution slide|then one solution slide/,
  },
  { kind: 'visible_working', pattern: /VISIBLE WORKING:/ },
  { kind: 'lesson_content_rules', pattern: /LESSON CONTENT RULES:/ },
  { kind: 'exercises', pattern: /EXERCISES:/ },
  {
    kind: 'summary',
    // Experiment (1 Dec 2026): g5.v13's closing reads «(role summary) that gathers …»;
    // the colon-only marker missed it, so the summary slide lost its closing paragraph.
    pattern:
      /Only in the lesson's last objective, end with one closing slide \(role summary\)(?::| that\b)/,
  },
  { kind: 'visual_rule', pattern: /Every (?:teaching )?slide needs a meaningful visual/ },
];

/** Deterministic markers inside the g5.v12 MATHEMATICS addendum. */
const MATH_MARKERS: readonly MarkerSpec[] = [
  { kind: 'key_concept', pattern: /KEY CONCEPT:/ },
  { kind: 'worked_example', pattern: /WORKED EXAMPLES:/ },
  { kind: 'checks', pattern: /CHECKS:/ },
  { kind: 'visible_working', pattern: /VISIBLE WORKING:/ },
  { kind: 'lesson_content_rules', pattern: /LESSON CONTENT RULES:/ },
  { kind: 'summary', pattern: /CLOSING:/ },
];

const KEPT_SECTIONS_BY_ROLE: Partial<Record<SlideContentRole, ReadonlySet<FlowSectionKind>>> = {
  explanation: new Set<FlowSectionKind>([
    'opening',
    'key_concept',
    'lesson_content_rules',
    'visual_rule',
  ]),
  procedure: new Set<FlowSectionKind>([
    'opening',
    'key_concept',
    'lesson_content_rules',
    'visual_rule',
  ]),
  worked_example: new Set<FlowSectionKind>([
    'opening',
    'worked_example',
    'checks',
    'check_solution',
    'visible_working',
    'lesson_content_rules',
    'exercises',
    'visual_rule',
  ]),
  example: new Set<FlowSectionKind>([
    'opening',
    'worked_example',
    'checks',
    'check_solution',
    'visible_working',
    'lesson_content_rules',
    'exercises',
    'visual_rule',
  ]),
  check_understanding: new Set<FlowSectionKind>([
    'opening',
    'checks',
    'lesson_content_rules',
    'visual_rule',
  ]),
  practice: new Set<FlowSectionKind>(['opening', 'checks', 'lesson_content_rules', 'visual_rule']),
  summary: new Set<FlowSectionKind>(['opening', 'summary', 'visual_rule']),
};

function splitByMarkers(
  text: string,
  markers: readonly MarkerSpec[],
): { sections: FlowSection[]; matchedCount: number } {
  const hits: Array<{ index: number; kind: FlowSectionKind }> = [];
  for (const { kind, pattern } of markers) {
    const m = pattern.exec(text);
    if (m && m.index !== undefined) {
      hits.push({ index: m.index, kind });
    }
  }
  if (hits.length === 0) {
    return { sections: [{ kind: 'opening', text: text.trim() }], matchedCount: 0 };
  }
  hits.sort((a, b) => a.index - b.index);

  // Deduplicate any overlapping start positions (keep first).
  const ordered: Array<{ index: number; kind: FlowSectionKind }> = [];
  for (const hit of hits) {
    if (ordered.length === 0 || hit.index > ordered[ordered.length - 1]!.index) {
      ordered.push(hit);
    }
  }

  const sections: FlowSection[] = [];
  if (ordered[0]!.index > 0) {
    const opening = text.slice(0, ordered[0]!.index).trim();
    if (opening.length > 0) {
      sections.push({ kind: 'opening', text: opening });
    }
  }
  for (let i = 0; i < ordered.length; i += 1) {
    const start = ordered[i]!.index;
    const end = i + 1 < ordered.length ? ordered[i + 1]!.index : text.length;
    const chunk = text.slice(start, end).trim();
    if (chunk.length > 0) {
      sections.push({ kind: ordered[i]!.kind, text: chunk });
    }
  }
  return { sections, matchedCount: ordered.length };
}

/**
 * Trim a Teaching Model Flow position's instruction text to the paragraphs
 * relevant to one slide role (narration-prompt-size-and-cache-plan Waves 3–4).
 *
 * - Drops the "For Learning Objective N: '…'." opener sentence (slides follow
 *   book parts, never objectives).
 * - Keeps the general opening paragraph, the role's own paragraphs, and the
 *   cross-cutting paragraphs that apply to that role.
 * - Fail-safe: when `role` is unknown/unmapped or no known section markers are
 *   present in `instructions`, returns `instructions` unchanged.
 */
export function flowInstructionsForRole(
  instructions: string,
  role: SlideContentRole | undefined,
): string {
  if (!role || !instructions) return instructions;
  const keptKinds = KEPT_SECTIONS_BY_ROLE[role];
  if (!keptKinds) return instructions;

  const mathIndex = instructions.indexOf(MATH_ADDENDUM_MARKER);
  const rawCore = mathIndex >= 0 ? instructions.slice(0, mathIndex) : instructions;
  const rawMath =
    mathIndex >= 0 ? instructions.slice(mathIndex + MATH_ADDENDUM_MARKER.length) : null;

  const strippedCore = rawCore.replace(OBJECTIVE_OPENER_RE, '');
  const coreParsed = splitByMarkers(strippedCore, CORE_MARKERS);
  if (coreParsed.matchedCount === 0) {
    return instructions;
  }

  const keptCore = coreParsed.sections.filter((s) => keptKinds.has(s.kind)).map((s) => s.text);

  if (keptCore.length === 0) {
    return instructions;
  }

  const parts: string[] = [keptCore.join(' ')];

  if (rawMath !== null) {
    const mathParsed = splitByMarkers(rawMath, MATH_MARKERS);
    if (mathParsed.matchedCount === 0) {
      parts.push(`${MATH_ADDENDUM_MARKER} ${rawMath.trim()}`);
    } else {
      const keptMath = mathParsed.sections
        .filter((s) => s.kind !== 'opening' && keptKinds.has(s.kind))
        .map((s) => s.text);
      if (keptMath.length > 0) {
        parts.push(`${MATH_ADDENDUM_MARKER} ${keptMath.join(' ')}`);
      }
    }
  }

  return parts.join(' ').trim();
}
