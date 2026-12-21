import { expect } from 'vitest';
import { kafuoTeacherIdentityFor } from '@openmaic/generation';
import { ORIGINAL_BOARD_TEACHER } from '@/packages/@openmaic/generation/src/whiteboard-writer';

// The baseline pins predate the shared persona. Require the entire current subject
// persona exactly once, then check every other byte against the original pins.
// Never apply this to recovery keys or to a labelled profile.
export function beforeTeacherUpdate(system: string, subject: string) {
  const identity = kafuoTeacherIdentityFor('g5.v16', subject)!.core;
  expect(system.split(identity)).toHaveLength(2);
  expect(system).not.toContain(ORIGINAL_BOARD_TEACHER);
  return system.replace(identity, ORIGINAL_BOARD_TEACHER);
}
