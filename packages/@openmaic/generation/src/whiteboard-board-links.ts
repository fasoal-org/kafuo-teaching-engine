import { createHash } from 'node:crypto';
import { readPromptAssetBytes } from './prompts/loader.js';

/**
 * The approved wording of the linked board (B+ Mark). It is owned outside the code: the
 * asset is copied byte for byte and pinned by its digest. Nothing here rewrites it. A
 * correction is a new asset with its own digest, never an edit of this one.
 */
export const BOARD_LINKS_PROMPT_SHA256 =
  '5aa7961ef4efecfc14e24911320c99cdd6f3130a7aa78d5e2087843a99fdb5d1';
const ASSET = 'templates/whiteboard-episode/board-links-b-plus-mark.json';

export interface BoardLinksPrompt {
  readonly systemSections: {
    readonly placement: string;
    readonly substitutionExample: string;
    readonly penRules: string;
    readonly episodeExample: string;
  };
  readonly schemaDescriptions: {
    readonly simpleStyles: string;
    readonly arrow: string;
    readonly cancel: string;
    readonly laser: string;
    readonly brace: string;
    readonly distribution: string;
    readonly from: string;
  };
}

let loaded: BoardLinksPrompt | undefined;

/** The approved values. A missing or changed asset stops the new path, never another one. */
export function boardLinksPrompt(): BoardLinksPrompt {
  if (loaded) return loaded;
  const bytes = readPromptAssetBytes(ASSET);
  if (createHash('sha256').update(bytes).digest('hex') !== BOARD_LINKS_PROMPT_SHA256)
    throw new Error('The approved linked board wording does not match its digest');
  loaded = JSON.parse(bytes.toString('utf8')) as BoardLinksPrompt;
  return loaded;
}

export interface BoardLinksSystemOptions {
  /**
   * Whether the lesson uses the mathematical substitution example. The slot is removed for
   * every other subject: one subject's example is not a rule for the others.
   */
  readonly substitutionExample: boolean;
}

/**
 * Put the approved values in their existing places of one final strict system message.
 * Each place must exist exactly once before the episode contract: the lesson data after it
 * may quote the same words and is never touched.
 */
export function applyBoardLinksPrompt(system: string, options: BoardLinksSystemOptions): string {
  const { systemSections: approved } = boardLinksPrompt();
  const contract = system.lastIndexOf('\n## Episode contract\n');
  const boundary = contract < 0 ? system.length : contract;
  let rules = system.slice(0, boundary);
  const put = (slot: string, place: RegExp, value: string) => {
    const found = Array.from(rules.matchAll(place));
    if (found.length !== 1)
      throw new Error('Cannot place the approved linked board wording: ' + slot);
    const { index } = found[0]!;
    rules = rules.slice(0, index) + value + rules.slice(index + found[0]![0].length);
  };
  put(
    'placement',
    /(?<=^### Placing written elements\n\n)[^\n]+(?=\n\nplace is \{)/gm,
    approved.placement,
  );
  if (options.substitutionExample)
    put(
      'substitutionExample',
      /(?<=^Substitution below existing equation eq1\n)\{"op":"equation","id":"eq2",[^\n]+$/gm,
      approved.substitutionExample,
    );
  else
    put(
      'substitutionExample',
      /^Substitution below existing equation eq1\n\{"op":"equation","id":"eq2",[^\n]+\n\n/gm,
      '',
    );
  put(
    'penRules',
    /^- Use mark at the spoken cue\. [^\n]+\n- Temporary marks fade\. [^\n]+$/gm,
    approved.penRules,
  );
  put('episodeExample', /^Example episode: \{[^\n]+$/gm, approved.episodeExample);
  return rules + system.slice(boundary);
}
