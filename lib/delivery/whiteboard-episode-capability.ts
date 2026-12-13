/**
 * WB-C05 (C3): the delivery capability tokens of Whiteboard-Only teaching, in the AD-6
 * pattern of `./visual-action-compatibility` and `./interactive-compatibility`.
 *
 * | Token | Says | Form |
 * |---|---|---|
 * | {@link WHITEBOARD_EPISODE_CAPABILITY} | the client renders `whiteboard-episode` content of board program format 1 (`@openmaic/dsl` `WHITEBOARD_EPISODE_FORMAT_VERSION`) | `whiteboard_episode_v1` |
 * | runtime digest ({@link whiteboardRuntimeCapability}) | the runtime document the client embeds, by the SHA-256 of its bytes (`buildDocument()` of `@openmaic/whiteboard-runtime`) | `whiteboard_runtime_sha256:<64 hex>` |
 *
 * Both travel like every other token: in the comma-separated capability list a client
 * declares (`x-kafuo-client-capabilities`, read with `parseClientCapabilities`, which
 * lowercases). Which channel a client uses, and what an incompatible client receives (a
 * compatible authorized rendition or the supported unavailable answer, FRD FR14), are decided
 * by the delivery tasks (WB-DL01, WB-FL01); this file only states the tokens and answers
 * whether a declaration is compatible with the runtime documents a reader accepts.
 *
 * A declaration establishes compatibility, never authorization: protected content stays
 * behind the learner projection and the holds. No existing client declares either token, and
 * nothing here changes any existing delivery.
 *
 * Pure and dependency-free: the persistence route and any browser code can import it.
 */

/** The client renders board program format 1. A format change gets a new token. */
export const WHITEBOARD_EPISODE_CAPABILITY = 'whiteboard_episode_v1';
export const WHITEBOARD_SENTENCE_HOLD_CAPABILITY = 'whiteboard_sentence_hold_v1';

/** The prefix of the runtime digest token; the lowercase hex SHA-256 follows it. */
export const WHITEBOARD_RUNTIME_CAPABILITY_PREFIX = 'whiteboard_runtime_sha256:';

/** A runtime document digest: the lowercase hex SHA-256 of its bytes. */
const RUNTIME_DIGEST = /^[0-9a-f]{64}$/;

/** Whether `value` is a runtime document digest (lowercase hex SHA-256). */
export function isWhiteboardRuntimeDigest(value: unknown): value is string {
  return typeof value === 'string' && RUNTIME_DIGEST.test(value);
}

/** The token a client declares for the runtime document it embeds. */
export function whiteboardRuntimeCapability(digest: string): string {
  if (!isWhiteboardRuntimeDigest(digest)) {
    throw new Error('a runtime digest is the lowercase hex SHA-256 of the runtime document');
  }
  return `${WHITEBOARD_RUNTIME_CAPABILITY_PREFIX}${digest}`;
}

/** The runtime digests a client declared, in declaration order; a malformed token is ignored. */
export function declaredWhiteboardRuntimeDigests(capabilities: ReadonlySet<string>): string[] {
  const digests: string[] = [];
  for (const token of capabilities) {
    if (!token.startsWith(WHITEBOARD_RUNTIME_CAPABILITY_PREFIX)) continue;
    const digest = token.slice(WHITEBOARD_RUNTIME_CAPABILITY_PREFIX.length);
    if (isWhiteboardRuntimeDigest(digest) && !digests.includes(digest)) digests.push(digest);
  }
  return digests;
}

/** Why a client is not compatible with whiteboard episodes. */
export type WhiteboardEpisodeIncompatibility =
  | 'format_not_declared'
  | 'runtime_not_declared'
  | 'runtime_mismatch';

export type WhiteboardEpisodeCompatibility =
  | { compatible: true; runtimeDigest: string }
  | { compatible: false; reason: WhiteboardEpisodeIncompatibility };

/**
 * Whether a client may be given whiteboard episodes: it declares the format token and a
 * runtime digest among `acceptedRuntimeDigests` (the runtime documents the reader accepts,
 * for instance the one the package was reviewed with). The first declared digest that is
 * accepted is returned. Answers compatibility only; authorization is never implied.
 */
export function whiteboardEpisodeCompatibility(
  capabilities: ReadonlySet<string>,
  acceptedRuntimeDigests: readonly string[],
): WhiteboardEpisodeCompatibility {
  if (!capabilities.has(WHITEBOARD_EPISODE_CAPABILITY)) {
    return { compatible: false, reason: 'format_not_declared' };
  }
  const declared = declaredWhiteboardRuntimeDigests(capabilities);
  if (declared.length === 0) return { compatible: false, reason: 'runtime_not_declared' };
  const accepted = new Set(acceptedRuntimeDigests.filter(isWhiteboardRuntimeDigest));
  const runtimeDigest = declared.find((digest) => accepted.has(digest));
  return runtimeDigest === undefined
    ? { compatible: false, reason: 'runtime_mismatch' }
    : { compatible: true, runtimeDigest };
}
