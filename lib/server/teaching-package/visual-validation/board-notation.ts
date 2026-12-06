/**
 * DG4-WP1 V2 notation vs source and V4 unit vocabulary (GTP; DG4 TE-J prep §1.2, §1.2.3).
 *
 * The allowed notation is the source unit texts plus the slide's visible canvas lines.
 *
 * - **V2 (a):** every Latin variable symbol of a board TeX line (a letter with an optional
 *   `_n`/`_{n}`, outside `\mathrm{}` and command names) appears as a symbol in the allowed
 *   notation. Source symbols are read from Latin letter runs of at most three letters
 *   (`mx`, `kx`): longer runs are words, not formulas. No source symbol at all while the
 *   board has symbols → `WB_NOTATION_UNVERIFIED` (unverifiable).
 * - **V2 (b):** when the allowed notation writes formulas only in Latin letters, a
 *   `wb_draw_text` holding an isolated Arabic variable letter (ص س م ب ع ل) next to `=`, a
 *   digit or an operator → `WB_NOTATION_ARABIC_VARIABLE`.
 * - **V4:** every `\mathrm{U}` of a non-reaction board TeX line, and every known Latin unit
 *   symbol right after a number in a `wb_draw_text`, is in the source's unit vocabulary
 *   (the source's `\mathrm{}` contents and its known unit symbols after numbers). A source
 *   with no Latin unit → skip (prep: "If the source has no units → skip").
 *
 * Pure; codes and drawing ids only.
 */
import {
  finding,
  isLatex,
  isText,
  isTransform,
  plainText,
  type BoardFinding,
  type BoardPhase,
  type BoardValidationContext,
} from './types';

const REACTION = /\\(?:rightarrow|rightleftharpoons)(?![A-Za-z])|[→⇌]/;
const ARABIC_LETTER = /[ء-ي]/;
const ARABIC_VARIABLES = new Set(['ص', 'س', 'م', 'ب', 'ع', 'ل']);
const MATH_NEIGHBOUR = /[=+\-×÷*/^()0-9٠-٩]/;

/** Latin units the validators recognise outside `\mathrm{}` (after a number). */
export const KNOWN_UNITS: ReadonlySet<string> = new Set(
  'm cm mm km um nm s ms min h g kg mg t N kN J kJ W kW Pa kPa K mol L mL A mA V C Hz cal kcal eV'.split(
    ' ',
  ),
);

/**
 * GTP V1.1 E-review M2: the Arabic unit symbols (and spelled-out names) the textbooks
 * write, read as the {@link KNOWN_UNITS} symbol they stand for. Only unambiguous forms.
 */
const ARABIC_UNITS: Readonly<Record<string, string>> = {
  م: 'm',
  متر: 'm',
  سم: 'cm',
  مم: 'mm',
  كم: 'km',
  ث: 's',
  ثانية: 's',
  د: 'min',
  دقيقة: 'min',
  س: 'h',
  ساعة: 'h',
  جم: 'g',
  غ: 'g',
  كجم: 'kg',
  كغ: 'kg',
  ملجم: 'mg',
  ن: 'N',
  نيوتن: 'N',
  جول: 'J',
  واط: 'W',
  وات: 'W',
  باسكال: 'Pa',
  كلفن: 'K',
  مول: 'mol',
  لتر: 'L',
  مل: 'mL',
  أمبير: 'A',
  فولت: 'V',
  كولوم: 'C',
  هرتز: 'Hz',
};

/** One unit factor (`m`, `s^2`, `ث²`) as its canonical symbol, or null when unknown. */
function unitFactor(factor: string): string | null {
  const match = /^(.+?)(\^-?\d+)?$/.exec(factor);
  if (!match) return null;
  const base = KNOWN_UNITS.has(match[1]!) ? match[1]! : ARABIC_UNITS[match[1]!];
  return base ? `${base}${match[2] ?? ''}` : null;
}

/**
 * GTP V1.1 E-review M2: a unit written in text or TeX, Latin or Arabic, in one canonical
 * form (`\frac{m}{s}`, `m/s`, `م/ث` → `m/s`; `m/s²`, `m/s^{2}` → `m/s^2`), or null when a
 * factor is not in the vocabulary (the caller cannot tell two such units apart).
 */
export function normalizeUnit(unit: string): string | null {
  const text = unit
    .replace(/\\(?:mathrm|text|textrm|operatorname)\s*\{([^{}]*)\}/g, '$1')
    .replace(/\^\s*\{\s*(-?\d+)\s*\}/g, '^$1')
    .replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '$1/$2')
    .replace(/\\(?:cdot|times)(?![A-Za-z])/g, '·')
    .replace(/\\[,;:! ]/g, '')
    .replace(/[{}\s]/g, '')
    .replace(/[⋅*]/g, '·')
    .replace(/²/g, '^2')
    .replace(/³/g, '^3');
  if (text === '' || text.includes('\\')) return null;
  const parts = text.split('/');
  if (parts.length > 2) return null;
  const canonical: string[] = [];
  for (const part of parts) {
    const factors = part.split('·').map(unitFactor);
    if (factors.some((factor) => factor === null)) return null;
    canonical.push(factors.join('·'));
  }
  return canonical.join('/');
}

/** Board TeX with `\mathrm{…}` and every command name removed. */
function texSkeleton(tex: string): string {
  return tex.replace(/\\mathrm\s*\{[^{}]*\}/g, ' ').replace(/\\[A-Za-z]+/g, ' ');
}

function canonicalSymbol(letter: string, sub: string | undefined): string {
  return sub ? `${letter}_${sub.replace(/[{}\s]/g, '')}` : letter;
}

/** Every Latin variable symbol of a board TeX line. */
export function boardTexSymbols(tex: string): string[] {
  const symbols = new Set<string>();
  for (const match of texSkeleton(tex).matchAll(
    /([A-Za-z])(?:_(\{\s*[A-Za-z0-9]+\s*\}|[A-Za-z0-9]))?/g,
  ))
    symbols.add(canonicalSymbol(match[1]!, match[2]));
  return [...symbols];
}

/** The symbols of the allowed notation: letter runs of ≤ 3 letters, split letter by letter. */
export function allowedSymbols(texts: readonly string[]): Set<string> {
  const symbols = new Set<string>();
  for (const text of texts) {
    const skeleton = texSkeleton(text);
    for (const run of skeleton.matchAll(
      /(?<![A-Za-z])((?:[A-Za-z](?:_(?:\{\s*[A-Za-z0-9]+\s*\}|[A-Za-z0-9]))?){1,3})(?![A-Za-z])/g,
    )) {
      for (const match of run[1]!.matchAll(/([A-Za-z])(?:_(\{\s*[A-Za-z0-9]+\s*\}|[A-Za-z0-9]))?/g))
        symbols.add(canonicalSymbol(match[1]!, match[2]));
    }
  }
  return symbols;
}

/** An isolated Arabic variable letter next to `=`, a digit or an operator (spaces skipped). */
export function hasIsolatedArabicVariable(text: string): boolean {
  const chars = [...text];
  const neighbour = (from: number, step: 1 | -1): string => {
    let i = from + step;
    while (i >= 0 && i < chars.length && chars[i] === ' ') i += step;
    return chars[i] ?? '';
  };
  return chars.some((c, i) => {
    if (!ARABIC_VARIABLES.has(c)) return false;
    if (ARABIC_LETTER.test(chars[i - 1] ?? '') || ARABIC_LETTER.test(chars[i + 1] ?? ''))
      return false;
    return MATH_NEIGHBOUR.test(neighbour(i, -1)) || MATH_NEIGHBOUR.test(neighbour(i, 1));
  });
}

/** Whether the allowed notation writes formulas only in Latin letters. */
function latinOnlyNotation(texts: readonly string[]): boolean {
  const hasLatinFormula = texts.some(
    (text) => /[A-Za-z]/.test(texSkeleton(text)) && /[=<>]/.test(text),
  );
  return hasLatinFormula && !texts.some(hasIsolatedArabicVariable);
}

/** The latex lines of a phase: drawings and the result of each `wb_transform`. */
function latexLines(phase: BoardPhase): { id: string; latex: string }[] {
  const lines: { id: string; latex: string }[] = [];
  for (const item of phase.items) {
    if (isLatex(item)) lines.push({ id: item.id, latex: item.action.latex });
    else if (isTransform(item) && typeof item.action.latex === 'string')
      lines.push({ id: item.id, latex: item.action.latex });
  }
  return lines;
}

export function notationFindings(phase: BoardPhase, ctx: BoardValidationContext): BoardFinding[] {
  const texts = [...ctx.sourceTexts, ...(ctx.canvasLines ?? [])];
  const allowed = allowedSymbols(texts);
  const findings: BoardFinding[] = [];
  const missing: string[] = [];
  const unverified: string[] = [];
  for (const line of latexLines(phase)) {
    const symbols = boardTexSymbols(line.latex);
    if (symbols.length === 0) continue;
    if (allowed.size === 0) unverified.push(line.id);
    else if (symbols.some((symbol) => !allowed.has(symbol))) missing.push(line.id);
  }
  if (missing.length > 0)
    findings.push(finding('WB_NOTATION_SYMBOL_NOT_IN_SOURCE', 'fail', missing));
  if (unverified.length > 0)
    findings.push(finding('WB_NOTATION_UNVERIFIED', 'unverifiable', unverified));
  if (latinOnlyNotation(texts)) {
    const arabic = phase.items
      .filter(isText)
      .filter((item) => hasIsolatedArabicVariable(plainText(item.action.content)))
      .map((item) => item.id);
    if (arabic.length > 0) findings.push(finding('WB_NOTATION_ARABIC_VARIABLE', 'fail', arabic));
  }
  return findings;
}

/** Unit symbols of a TeX line (`\mathrm{…}`), or of plain text (known units after a number). */
function mathrmUnits(tex: string): string[] {
  return [...tex.matchAll(/\\mathrm\s*\{([^{}]*)\}/g)].map((match) => match[1]!.trim());
}

function textUnits(text: string): string[] {
  const units: string[] = [];
  for (const match of text.matchAll(/\d\s*([A-Za-z]+(?:\s*\/\s*[A-Za-z]+)*)/g))
    for (const token of match[1]!.split('/').map((part) => part.trim()))
      if (KNOWN_UNITS.has(token)) units.push(token);
  return units;
}

export function unitVocabulary(texts: readonly string[]): Set<string> {
  const vocabulary = new Set<string>();
  for (const text of texts) {
    for (const unit of mathrmUnits(text)) vocabulary.add(unit);
    for (const unit of textUnits(texSkeleton(text))) vocabulary.add(unit);
  }
  return vocabulary;
}

export function unitFindings(phase: BoardPhase, ctx: BoardValidationContext): BoardFinding[] {
  const vocabulary = unitVocabulary([...ctx.sourceTexts, ...(ctx.canvasLines ?? [])]);
  if (vocabulary.size === 0) return [];
  const offending: string[] = [];
  for (const line of latexLines(phase)) {
    if (REACTION.test(line.latex)) continue;
    if (mathrmUnits(line.latex).some((unit) => !vocabulary.has(unit))) offending.push(line.id);
  }
  for (const item of phase.items.filter(isText)) {
    if (textUnits(plainText(item.action.content)).some((unit) => !vocabulary.has(unit)))
      offending.push(item.id);
  }
  return offending.length > 0 ? [finding('WB_UNIT_NOT_IN_SOURCE', 'fail', offending)] : [];
}
