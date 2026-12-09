/**
 * WB-C05 (C3): the capability tokens for the whiteboard episode format and for the runtime
 * document digest. They follow the AD-6 token pattern and change no existing delivery.
 */
import { describe, expect, it } from 'vitest';
import { WHITEBOARD_EPISODE_FORMAT_VERSION } from '@openmaic/dsl';

import { parseClientCapabilities } from '@/lib/delivery/visual-action-compatibility';
import {
  WHITEBOARD_EPISODE_CAPABILITY,
  WHITEBOARD_RUNTIME_CAPABILITY_PREFIX,
  declaredWhiteboardRuntimeDigests,
  isWhiteboardRuntimeDigest,
  whiteboardEpisodeCompatibility,
  whiteboardRuntimeCapability,
} from '@/lib/delivery/whiteboard-episode-capability';
import {
  TE_WEB_DOCUMENT_CAPABILITIES,
  TE_WEB_LEARNER_CAPABILITIES,
} from '@/lib/playback/attempt-hold';

const DIGEST_A = 'a'.repeat(64);
const DIGEST_B = `${'0123456789abcdef'.repeat(4)}`;

describe('the whiteboard episode capability tokens', () => {
  it('names the board program format it covers', () => {
    expect(WHITEBOARD_EPISODE_CAPABILITY).toBe(
      `whiteboard_episode_v${WHITEBOARD_EPISODE_FORMAT_VERSION}`,
    );
  });

  it('builds the runtime digest token from a SHA-256 hex digest only', () => {
    expect(whiteboardRuntimeCapability(DIGEST_B)).toBe(
      `${WHITEBOARD_RUNTIME_CAPABILITY_PREFIX}${DIGEST_B}`,
    );
    for (const bad of ['', 'abc', 'A'.repeat(64), 'g'.repeat(64), `${DIGEST_A}0`, ` ${DIGEST_A}`]) {
      expect(isWhiteboardRuntimeDigest(bad)).toBe(false);
      expect(() => whiteboardRuntimeCapability(bad)).toThrow(/lowercase hex SHA-256/);
    }
    expect(isWhiteboardRuntimeDigest(7)).toBe(false);
  });

  it('survives the capability header as every token does (comma list, lowercased)', () => {
    const header = ` WHITEBOARD_EPISODE_V1 , whiteboard_runtime_sha256:${DIGEST_B.toUpperCase()},pause_v1`;
    const declared = parseClientCapabilities(header);
    expect(declared.has(WHITEBOARD_EPISODE_CAPABILITY)).toBe(true);
    expect(declared.has(whiteboardRuntimeCapability(DIGEST_B))).toBe(true);
    expect(declaredWhiteboardRuntimeDigests(declared)).toEqual([DIGEST_B]);
  });

  it('reads declared runtime digests in order, once each, ignoring malformed tokens', () => {
    const declared = new Set([
      `${WHITEBOARD_RUNTIME_CAPABILITY_PREFIX}${DIGEST_B}`,
      `${WHITEBOARD_RUNTIME_CAPABILITY_PREFIX}not-a-digest`,
      WHITEBOARD_RUNTIME_CAPABILITY_PREFIX,
      `${WHITEBOARD_RUNTIME_CAPABILITY_PREFIX}${DIGEST_A}`,
      'whiteboard_runtime_sha512:' + DIGEST_A,
    ]);
    expect(declaredWhiteboardRuntimeDigests(declared)).toEqual([DIGEST_B, DIGEST_A]);
    expect(declaredWhiteboardRuntimeDigests(new Set())).toEqual([]);
  });
});

describe('whiteboardEpisodeCompatibility', () => {
  const format = WHITEBOARD_EPISODE_CAPABILITY;
  const runtime = (digest: string) => whiteboardRuntimeCapability(digest);

  it('needs the format token first', () => {
    expect(whiteboardEpisodeCompatibility(new Set([runtime(DIGEST_A)]), [DIGEST_A])).toEqual({
      compatible: false,
      reason: 'format_not_declared',
    });
    expect(whiteboardEpisodeCompatibility(new Set(), [DIGEST_A])).toEqual({
      compatible: false,
      reason: 'format_not_declared',
    });
  });

  it('then a declared runtime digest', () => {
    expect(whiteboardEpisodeCompatibility(new Set([format]), [DIGEST_A])).toEqual({
      compatible: false,
      reason: 'runtime_not_declared',
    });
  });

  it('then a runtime the reader accepts', () => {
    expect(
      whiteboardEpisodeCompatibility(new Set([format, runtime(DIGEST_B)]), [DIGEST_A]),
    ).toEqual({ compatible: false, reason: 'runtime_mismatch' });
    expect(whiteboardEpisodeCompatibility(new Set([format, runtime(DIGEST_B)]), [])).toEqual({
      compatible: false,
      reason: 'runtime_mismatch',
    });
    // A malformed accepted digest never matches.
    expect(
      whiteboardEpisodeCompatibility(new Set([format, runtime(DIGEST_B)]), [
        DIGEST_B.toUpperCase(),
      ]),
    ).toEqual({ compatible: false, reason: 'runtime_mismatch' });
  });

  it('is compatible with the first declared runtime the reader accepts', () => {
    expect(
      whiteboardEpisodeCompatibility(new Set([format, runtime(DIGEST_B), runtime(DIGEST_A)]), [
        DIGEST_A,
        DIGEST_B,
      ]),
    ).toEqual({ compatible: true, runtimeDigest: DIGEST_B });
    expect(
      whiteboardEpisodeCompatibility(new Set([format, runtime(DIGEST_A)]), [DIGEST_B, DIGEST_A]),
    ).toEqual({ compatible: true, runtimeDigest: DIGEST_A });
  });
});

describe('no existing client declares the new tokens', () => {
  it('leaves the TE web player declarations unchanged', () => {
    for (const declaration of [TE_WEB_LEARNER_CAPABILITIES, TE_WEB_DOCUMENT_CAPABILITIES]) {
      const declared = parseClientCapabilities(declaration);
      expect(declared.has(WHITEBOARD_EPISODE_CAPABILITY)).toBe(false);
      expect(declaredWhiteboardRuntimeDigests(declared)).toEqual([]);
      expect(whiteboardEpisodeCompatibility(declared, [DIGEST_A]).compatible).toBe(false);
    }
  });
});
