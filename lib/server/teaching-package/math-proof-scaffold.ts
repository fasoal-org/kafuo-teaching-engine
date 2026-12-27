/**
 * In a two-column completion exercise the flattened table can appear after
 * a standalone heading. The generic numbered reader (correctly for shared
 * instructions) ends the assignment at that heading. Restore only a table
 * whose *blank* reasons can be proved. Do not treat its a/b labels as
 * separate exercises, or attach an adjacent worked solution.
 */
export function proofScaffold(stem: string, source: string): string | null | undefined {
  if (!/[اأ]كمل\s+(?:ال)?برهان/u.test(stem)) return;
  const flat = (s: string) => s.replace(/\s+/gu, ' ').trim();
  const text = flat(source);
  const head = flat(stem);
  const at = text.indexOf(head);
  if (!head || at < 0 || text.lastIndexOf(head) !== at) return null;
  const rest = text.slice(at + head.length).trimStart();
  if (!/^البرهان\s*[:：]/u.test(rest)) return;
  const header = /^البرهان\s*[:：]\s*المبررات\s+العبارات\s*/u.exec(rest);
  if (!header) return null;
  const body = rest.slice(header[0].length);
  // RTL extraction emits the empty reason, then the two copies of its row letter.
  const pieces = body.split(/[؟?]\s*\(\s*([a-z])\s+\1\s*\)/gu);
  if (pieces[0] || pieces.length < 5 || pieces.length > 53) return null;
  const lines = [head, 'البرهان:', 'العبارات | المبررات'];
  for (let i = 1; i < pieces.length; i += 2) {
    const label = pieces[i]!;
    const statement = pieces[i + 1]!.trim();
    if (
      label !== String.fromCharCode(97 + (i - 1) / 2) ||
      !statement ||
      /[؟?:：]|\(\s*[a-z]\s+[a-z]\s*\)|(?:^|\s)\(?[0-9٠-٩]+\)\s|(?:^|\s)(?:الحل|المبررات|المثال|وبالتالي|بالتعويض|بالتبسيط|خاصية|تعريف|نظرية)(?:\s|$)/u.test(
        statement,
      )
    )
      return null;
    // A provider may concatenate two equalities (\circm\angle) in a single cell.
    const cells = statement.replace(/(\\circ)(?=m\\angle\b)/gu, '$1 ، ');
    lines.push('(' + label + ') ' + cells + ' | ؟');
  }
  return lines.join('\n');
}
