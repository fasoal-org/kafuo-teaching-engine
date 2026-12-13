import { describe, expect, it } from 'vitest';

import {
  WHITEBOARD_EPISODE_CAPABILITY,
  whiteboardRuntimeCapability,
} from '@/lib/delivery/whiteboard-episode-capability';
import { assertWhiteboardModelForMode } from '@/lib/server/teaching-package/development-visual-actions';
import {
  learnerAudienceAdmits,
  learnerDeliveryCapabilities,
} from '@/lib/server/teaching-package/learner-audience';

describe('Whiteboard-Only version scope', () => {
  it('admits the exact development lineage', () => {
    expect(() =>
      assertWhiteboardModelForMode('whiteboard', { key: 'g5', version: 'g5.v16' }),
    ).not.toThrow();
    for (const model of [
      null,
      { key: 'other', version: 'g5.v16' },
      { key: 'g5', version: 'g5.v15' },
    ]) {
      expect(() => assertWhiteboardModelForMode('whiteboard', model)).toThrow(/g5\.v16/);
      expect(() => assertWhiteboardModelForMode('slide', model)).not.toThrow();
      expect(() => assertWhiteboardModelForMode(undefined, model)).not.toThrow();
    }
  });

  it('scopes native client declarations to the development Staff Preview version', () => {
    const declared = new Set([
      'interactive_v1',
      WHITEBOARD_EPISODE_CAPABILITY,
      whiteboardRuntimeCapability('a'.repeat(64)),
    ]);
    expect(learnerDeliveryCapabilities(declared, 'g5.v16')).toBe(declared);
    expect(learnerAudienceAdmits({ purpose: 'learner' }, 'g5.v16')).toBe(false);
    expect(learnerAudienceAdmits({ purpose: 'learner', audience: 'staff_preview' }, 'g5.v16')).toBe(
      true,
    );
    for (const version of ['g5.v15', 'g5.v17', null]) {
      expect([...learnerDeliveryCapabilities(declared, version)]).toEqual(['interactive_v1']);
    }
  });
});
