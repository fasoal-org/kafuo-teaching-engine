import {
  applyBoardLinksPrompt,
  compactNativeKafuoContract,
  compactRemainingEpisodeSections,
} from '@openmaic/generation';
import type { BoardFormat } from './writer-output';

// Reconstruct the compact system used by earlier strict writer checkpoints.
// Freeze the intermediate bytes for exact recovery before any newer reductions.
const hints: Record<string, string> = {
  write: 'size defaults to 40. ',
  line: 'width defaults to 5. Use arrow=true or "both" for arrowheads. ',
  rect: '',
  ellipse: 'Centre (cx,cy), radii rx,ry. ',
  path: '',
  erase: '',
  equation: '',
  table: 'size defaults to 32. ',
  connector: '',
  transform: '',
  image: '',
  refer: '',
  spotlight: '',
  laser: '',
};

// A placed write or equation has no size or coordinates: the engine owns them.
const placedHints: Record<string, string> = { ...hints, write: '', equation: '' };

const blockHints: Record<string, string> = { ...placedHints, table: '', cell: '' };

function compactOperations(block: string, placed = false, blockLayout = false) {
  const notes = blockLayout ? blockHints : placed ? placedHints : hints;
  return block
    .replaceAll('| op | fields | notes |\n| --- | --- | --- |\n', '')
    .replace(/^\| (\w+) \| [^|\n]+ \| ([^|\n]+) \|$/gm, (line, op: string, note: string) =>
      Object.hasOwn(notes, op) ? '- ' + op + ': ' + notes[op] + note : line,
    );
}

// Change only the static wire instructions. Never run substitutions over
// arbitrary lesson text, teacher revisions, the skill or the teaching flow.
export function legacyCompactEpisodeSystem(system: string, format: BoardFormat) {
  if (!format.startsWith('episode')) return system;
  const reportsEnabled = format.endsWith('reports');
  const start = system.indexOf('\n## Board operations\n');
  const end = system.indexOf('\n### Transforms\n', start);
  if (start < 0 || end < start || system.lastIndexOf('\n## Board operations\n') !== start)
    return system;
  const board = system.slice(start, end);
  if (!board.includes('\n## Native Kafuo contract\n') || !board.includes('\n### Spoken parts\n'))
    return system;
  const compact = compactOperations(
    board,
    format.startsWith('episode_placed'),
    format.startsWith('episode_placed_blocks'),
  )
    .replace('Use these drawing operations inside the native Kafuo contract below. ', '')
    .replace(
      'Every coordinate and size is a finite JSON number. Dimensions, radii, font sizes and stroke widths are positive. dash and underline are booleans.',
      'Use the supplied schema. Unused optional fields are null. Dimensions, radii, font sizes and stroke widths must be positive.',
    )
    .replace(
      'Return only one JSON object, with no code fence and no explanation:',
      'Return one JSON object:',
    )
    .replace(
      'The contract is closed: any field not named here is rejected. The only permitted additional top-level fields are "checks" and "scientificIssueReports", each included only when its instructions enable it. Never place either inside program.',
      'Include checks and scientificIssueReports beside program only when enabled.',
    )
    .replace(
      'program.steps has at least one step. Each step is {"id":"unique","title":"short title","sentences":[...]}. Give every step, sentence and board object a unique id; ids and titles are non-empty strings. Only operations that create a board object take id and groupId; erase, transform, refer, spotlight and laser take neither.',
      'Give each step a short title and each step, sentence and new board object a unique id.',
    )
    .replace(
      'A part has non-empty text and optional ops, and nothing else.',
      'Use non-empty text and ops:[] for speech without drawing.',
    )
    .replace(
      'kind "geometric" takes dx, dy or both',
      'kind "geometric" takes dx and dy (zero if unchanged)',
    )
    .replace(
      '"id":"slope_title","text"',
      '"id":"slope_title","groupId":null,"color":null,"underline":null,"text"',
    )
    .replace('"target":"slope_title"}', '"target":"slope_title","focus":null}')
    .replace(
      /^Example episode: \{"type":"whiteboard-episode","formatVersion":1,"program":(\{.+\})\}$/m,
      'Example program: $1',
    )
    .replace('{"text":"الحين نكتب"}', '{"text":"الحين نكتب","ops":[]}')
    .replace('{"text":"وش يبيّن لنا"}', '{"text":"وش يبيّن لنا","ops":[]}');
  const tail = system.lastIndexOf('\n## Before returning\n');
  if (tail < end) return system;
  const review = system
    .slice(tail)
    .replace('- Silent steps use sentences: [] and step.ops.\n', '')
    .replace('- The complete response follows the native Kafuo JSON contract.\n', '');
  const reportStart = system.lastIndexOf('\n## Scientific issue reports\n', tail);
  const reports = reportsEnabled && reportStart > end ? system.slice(reportStart, tail) : '';
  const report = reports.endsWith(
    'Never put reports, source markers or their metadata in program or in any learner-facing text.\n',
  )
    ? reports
        .replace(
          'Omit the array when there is no supported issue.',
          'Use null when there is no supported issue.',
        )
        .replace(
          'Each report is an object with only these fields:\n\n- "type": always "scientific_issue_report".\n',
          '',
        )
        .replace(
          '- "category": one of scientific_inaccuracy, formula_or_calculation_error, definition_or_concept_error, source_contradiction, visual_or_image_attribution_error, unit_or_value_error, other.\n',
          '',
        )
        .replace(
          'Any additional field, invalid category, unsupported unit ID, missing or empty required field, or more than 10 reports makes the entire response invalid. ',
          '',
        )
    : reports;
  return (
    system.slice(0, start) + compact + system.slice(end, tail - reports.length) + report + review
  );
}

// The classroom and edit dispatchers require boardContract(format) on every
// episode call. The standalone generation package has no such guarantee.
// Keep the old compact projection byte-stable for checkpoint matching.
export function strictEpisodeSystem(
  system: string,
  format: BoardFormat,
  useCompactNativeContract = false,
  useCompactRemainingSections = false,
  /** The linked board takes the approved wording, or no request is written at all. */
  boardLinks?: { substitutionExample: boolean },
) {
  const unplaced = () => {
    if (boardLinks) throw new Error('The strict board sections of a linked board are missing');
    return system;
  };
  const compact = legacyCompactEpisodeSystem(system, format);
  if (compact === system) return unplaced();

  const start = compact.indexOf('\n## Board operations\n');
  const end = compact.indexOf('\n### Transforms\n', start);
  const tail = compact.lastIndexOf('\n## Before returning\n');
  const sample = compact
    .slice(start, end)
    .match(/^Example program: (.+)\n(The example shows .+)\n\n/m);
  if (!sample || tail < end) return unplaced();
  // The enabled side channels vary by format. Keep the shared prefix cacheable.
  const example = JSON.stringify({
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: JSON.parse(sample[1]!),
    ...(format.includes('checks') && { checks: [] }),
    ...(format.endsWith('reports') && { scientificIssueReports: null }),
  });
  const board = compact
    .slice(start, end)
    .replace(
      'Use arrow=true or "both" for arrowheads.',
      'arrow defaults to false. Use true or "both" for arrowheads.',
    )
    .replace(' Dimensions, radii, font sizes and stroke widths must be positive.', '')
    .replace(/Return one JSON object:\n\n\{"type":"whiteboard-episode".+\n\n/, '')
    .replace(' Include checks and scientificIssueReports beside program only when enabled.', '')
    .replace(
      ' Do not output step.ops, step.say, sentence.text, a cue on any operation, or occurrence numbers.',
      '',
    )
    .replace(/^Each sentence is \{.+$/m, 'Each sentence is an ordered sequence of spoken parts.')
    .replace(sample[0], '');

  // Only the fixed report suffix belongs to this projection. Source and
  // skill text may quote the same field names and must survive verbatim.
  const reports = format.endsWith('reports')
    ? compact.lastIndexOf('\n## Scientific issue reports\n')
    : -1;
  const suffix = reports > end ? compact.slice(reports, tail) : '';
  const strictSystem = (
    compact.slice(0, start) +
    board +
    compact.slice(end, tail - suffix.length) +
    suffix
      .replace(
        'add a top-level "scientificIssueReports" array beside program, with at most 10 reports.',
        'report it in scientificIssueReports.',
      )
      .replace(
        '- "suspectedContent", "proposedCorrection" and "explanation": non-empty strings.\n',
        '',
      )
      .replace(
        '- "sourceEvidence" (optional, a string): only when the supplied source directly supports it.',
        'Give sourceEvidence only when directly supported.',
      )
      .replace(
        '- "sourceUnitIds" (optional, an array of strings): ids copied exactly from the [[CONTENT_UNIT …]] markers of the supplied source.',
        'Copy sourceUnitIds exactly from supplied [[CONTENT_UNIT …]] markers. Unsupported IDs invalidate the response.',
      ) +
    '\n## Example\n\nExample episode: ' +
    example +
    '\n' +
    sample[2] +
    '\n' +
    compact.slice(tail)
  );
  // The profile applies only to the final strict prompt with the approved minimal persona.
  const minimalPersona = system.startsWith(
    '# Kafuo Whiteboard Episode Writer\n\n' +
      'Write one planned whiteboard episode. Show reasoning as it unfolds, aligning each board action with the words it illustrates.\n\n' +
      '## Teacher Persona\n\n' +
      'The persona below governs the spoken text in sentence parts only. Return the full whiteboard JSON with its separate board operations.\n\n',
  );
  const native =
    useCompactNativeContract && (minimalPersona || boardLinks)
      ? compactNativeKafuoContract(strictSystem)
      : strictSystem;
  const final =
    useCompactRemainingSections && minimalPersona
      ? compactRemainingEpisodeSections(native, format.includes('checks'))
      : native;
  return boardLinks ? applyBoardLinksPrompt(final, boardLinks) : final;
}
