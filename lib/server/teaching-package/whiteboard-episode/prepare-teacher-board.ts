import { findInternalLeaks } from '@openmaic/generation';
import { stripDeliveryCueLeaks } from '@/lib/server/speech/delivery-cue-leak';
import type { TeacherCode } from './teacher-review';

const learnerFields = new Set(['text', 'say', 'title', 'label', 'alt', 'rows', 'caption']);
function clean(value: string) {
  let text = stripDeliveryCueLeaks(value).text;
  // Keep the parser's independent check. Never alter equations, keys, references or IDs.
  for (let pass = 0; pass < 24; pass++) {
    const leaks = findInternalLeaks([text]);
    if (!leaks.length) break;
    for (const token of leaks) text = text.replaceAll(token, '');
  }
  return text === value ? value : text.trim();
}

export function prepareTeacherBoard(
  body: string, approved: ReadonlySet<string>, warnings: Set<TeacherCode>,
): string {
  let envelope;
  try {
    envelope = JSON.parse(body.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ''));
  } catch {
    return body;
  }
  if (!Array.isArray(envelope?.program?.steps)) return body;
  let changed = false;
  function visit(value: unknown, key: string, depth: number): unknown {
    if (depth > 20) return value;
    if (typeof value === 'string' && learnerFields.has(key)) {
      const next = clean(value);
      if (value !== next) {
        changed = true;
        warnings.add('WB_REVIEW_DIRECTIONS');
      }
      return next;
    }
    if (Array.isArray(value))
      return value.map(item => visit(item, key, depth + 1));
    if (value && typeof value === 'object') {
      const row = value as Record<string, unknown>;
      if (Array.isArray(row.ops)) {
        row.ops = row.ops.filter(op => {
          if (op?.op !== 'image' || typeof op.src !== 'string' || approved.has(op.src))
            return true;
          // Never fetch a writer-supplied URL. A dangling pen target still fails validation.
          changed = true;
          warnings.add('WB_REVIEW_IMAGE');
          return false;
        });
      }
      for (const name of Object.keys(row)) row[name] = visit(row[name], name, depth + 1);
    }
    return value;
  }
  visit(envelope.program, '', 0);
  return changed ? JSON.stringify(envelope) : body;
}
