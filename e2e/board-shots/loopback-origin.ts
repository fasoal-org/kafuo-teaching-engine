/**
 * The board-shots harness reads raw authoring data (see `README.md`), so it only ever
 * drives a Teaching Engine on this machine. Both the Playwright config (fail fast, before
 * any browser starts) and the spec (the origin its request guard protects) resolve the
 * origin through this one check.
 */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The origin of `value`; throws unless it is an http(s) URL on a loopback host. */
export function loopbackOrigin(value: string): string {
  let url: URL | null = null;
  try {
    url = new URL(value);
  } catch {
    url = null;
  }
  const http = url !== null && (url.protocol === 'http:' || url.protocol === 'https:');
  if (url === null || !http || !LOOPBACK_HOSTS.has(url.hostname)) {
    // The host only, never the whole value: a URL may carry credentials.
    const got = url === null ? 'a value that is not a URL' : `host "${url.hostname}"`;
    throw new Error(
      `board-shots: refusing to run. The Teaching Engine origin (TE_BASE_URL) must be a ` +
        `loopback origin (http://localhost, http://127.0.0.1 or http://[::1], any port); ` +
        `got ${got}. ` +
        `This harness reads raw authoring data without learner projection: it runs only ` +
        `against a local Teaching Engine, never staging or production ` +
        `(e2e/board-shots/README.md).`,
    );
  }
  return url.origin;
}
