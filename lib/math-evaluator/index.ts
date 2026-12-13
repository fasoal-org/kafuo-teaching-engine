/**
 * The shared deterministic evaluator (GTP DG5-WP3; DG4 TE-J prep §1.2.6, condition 6).
 *
 * One tested spec for TE embedded grading (DG5), the DG4 board validators (V3, V5, V6, the
 * transform rules) and the backend bank grader, through the mirrored vector file
 * `tests/fixtures/math-evaluator-vectors.v1.json`. Pure and server-/client-safe: no Node
 * APIs, no I/O, never throws, never `eval`.
 *
 * Unwired on staging: nothing in generation, delivery or playback imports it yet.
 */
export {
  booleanFromWord,
  compareAnswer,
  normalizeDigits,
  normalizeText,
  parseSingleNumber,
  readExactNumber,
  type AnswerCode,
  type NumberForm,
  type AnswerKey,
  type AnswerOutcome,
  type AnswerVerdict,
} from './answer';
export {
  checkChain,
  compareEquations,
  compareExpressions,
  compareParsedEquations,
  compareParsedExpressions,
  evaluate,
  evaluateExact,
  MAX_VARIABLES,
  MIN_VALID_TUPLES,
  T16,
  type ChainResult,
  type Comparison,
  type ComparisonCode,
  type Verdict,
} from './evaluate';
export {
  canonicalForm,
  hasExpressionForm,
  sameWrittenStructure,
  type ExpressionForm,
} from './form';
export { equal, roundExact, toNumber, type Num } from './numbers';
export {
  isBoardTex,
  MAX_TOKENS,
  normalizePlain,
  parseMath,
  TEX_SYMBOLS,
  variablesOf,
  type MathNode,
  type ParseErrorCode,
  type ParseKind,
  type ParseResult,
  type RelOp,
  type Syntax,
  type Units,
} from './parse';
