/**
 * GTP DG2 C-DEC05 (owner d-8: DEC-05 rows D-1…D-F approved as written): the g5.v16
 * context-boundaries narration line per role, and the transition wording R-6/R-7. Pinned
 * versions (no `developmentModel`) keep today's transition text byte for byte.
 */
import { describe, expect, it } from 'vitest';

import { contextBoundariesFor } from '../src/context-boundaries.js';
import { describeSceneTransition } from '../src/narration-script.js';

const opening = { kind: 'opening', pageIndex: 1, totalPages: 9, title: 'الميل' } as never;
const newTopic = { kind: 'new-topic', pageIndex: 4, totalPages: 9, title: 'الميل' } as never;

describe('context boundaries (DEC-05 rows)', () => {
  it('every role line carries the fixed rules and the history, subject and humor rows', () => {
    for (const role of ['orientation', 'explanation', 'worked_example', 'summary', null]) {
      const text = contextBoundariesFor(role);
      expect(text).toContain('never fabricate a fact, name, date, statistic or quantity');
      expect(text).toContain('never an invented dialogue with a real scientist');
      expect(text).toContain("frame only the book's own example sentences");
      expect(text).toContain('is said as playful, never changes the meaning');
    }
  });

  it('role rows: opener D-1 (with the C3 hook line), explanation D-2/D-3, checks D-5, summary D-6', () => {
    expect(contextBoundariesFor('orientation')).toContain(
      "On the opener a Skill's «hook» is the book's own hook question or situation.",
    );
    expect(contextBoundariesFor('explanation')).toContain('only after the definition');
    expect(contextBoundariesFor('check_understanding')).toContain(
      "nothing imagined or real-world before the learner's attempt",
    );
    expect(contextBoundariesFor('summary')).toContain('resolves an earlier labelled thread');
    expect(contextBoundariesFor('unknown-role')).toBe(contextBoundariesFor(null));
  });
});

describe('transition wording (R-6, R-7)', () => {
  it('pinned callers keep today’s text; g5.v16 adds only the approved allowance', () => {
    const today = describeSceneTransition(opening);
    const v16 = describeSceneTransition(opening, { developmentModel: true });
    expect(v16).toBe(
      today.replace(
        'the source does not give.',
        'the source does not give, except the one everyday use the opener rule allows.',
      ),
    );
    expect(describeSceneTransition(newTopic, { developmentModel: true })).toBe(
      describeSceneTransition(newTopic).replace(
        'never invent motivation',
        'never invent motivation beyond one qualitative real use the context rules allow',
      ),
    );
    const continuation = { ...(newTopic as object), kind: 'continuation' } as never;
    expect(describeSceneTransition(continuation, { developmentModel: true })).toBe(
      describeSceneTransition(continuation),
    );
  });
});
