// Writer output and checked recovery transcripts share this parser. KaTeX
// has no \polygon. Use the standard vertex-name notation only for a whole
// polygon congruence with matching arity. Never infer or reorder vertices.
export function normalizeBoardLatex(source: string) {
  const wrapped = /^\s*(?:\$\$([^$]+)\$\$|\$([^$]+)\$|\\\((.+)\\\)|\\\[(.+)\\\])\s*$/u.exec(source);
  const latex = wrapped?.slice(1).find(Boolean)?.trim() || source;
  const pair =
    /^\s*\\polygon(?:\s*\{([A-Z]{3,})\}|\s+([A-Z]{3,}))\s*\\cong\s*\\polygon(?:\s*\{([A-Z]{3,})\}|\s+([A-Z]{3,}))\s*$/u.exec(
      latex,
    );
  if (!pair) return latex;
  const left = pair[1] ?? pair[2]!;
  const right = pair[3] ?? pair[4]!;
  return left.length === right.length ? left + ' \\cong ' + right : latex;
}
