import type { BoardFormat } from './writer-output';

// The generation package also serves callbacks without constrained output.
// Only the strict episode route can delegate field lists to boardContract.
// Keep the original input available for exact checkpoint lookup.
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

function compactOperations(block: string) {
  return block
    .replaceAll('| op | fields | notes |\n| --- | --- | --- |\n', '')
    .replace(/^\| (\w+) \| [^|\n]+ \| ([^|\n]+) \|$/gm, (line, op: string, note: string) =>
      Object.hasOwn(hints, op) ? '- ' + op + ': ' + hints[op] + note : line,
    );
}

// Change only the static wire instructions. Never run substitutions over
// arbitrary lesson text, teacher revisions, the skill or the teaching flow.
export function strictEpisodeSystem(system: string, format: BoardFormat) {
  if (!format.startsWith('episode')) return system;
  const reportsEnabled = format.endsWith('reports');
  const start = system.indexOf('\n## Board operations\n');
  const end = system.indexOf('\n### Transforms\n', start);
  if (start < 0 || end < start || system.lastIndexOf('\n## Board operations\n') !== start)
    return system;
  const board = system.slice(start, end);
  if (!board.includes('\n## Native Kafuo contract\n') || !board.includes('\n### Spoken parts\n'))
    return system;
  const compact = compactOperations(board)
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
