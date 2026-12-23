import { describe, expect, it } from 'vitest';
import { getRuntimeDocument } from '../scripts/build-document.mjs';

// Learner clients embed these exact documents and declare their digests. A new
// capability gets its own profile: none of the earlier ones may change by a byte.
const PROFILES = [
  'default',
  'native-effects',
  'native-rasters',
  'native-widget-input',
  'native-regions',
  'semantic-marks',
  'guided-board',
] as const;

describe('approved runtime profiles', () => {
  it('keeps every earlier document byte-identical', async () => {
    const digests: Record<string, string> = {};
    for (const profile of PROFILES)
      for (const rtl of [false, true])
        for (const long of [false, true])
          for (const ink of [false, true])
            digests[
              [profile, rtl ? 'rtl' : 'ltr', long ? 'long' : 'short', ink ? 'ink' : 'still'].join(
                '/',
              )
            ] = getRuntimeDocument(profile, rtl, long, ink).sha256;
    await expect(JSON.stringify(digests, null, 2) + '\n').toMatchFileSnapshot(
      './runtime-profile-digests.snap.json',
    );
  }, 60_000);
});
