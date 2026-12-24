/** Only a materialized textbook file on the current stage. Excludes
 * teacher-guide files, off-origin URLs, query strings and path traversal. */
export function stageFigurePath(value: unknown, stage: unknown): value is string {
  if (typeof value !== 'string' || typeof stage !== 'string') return false;
  const match =
    /^\/api\/classroom-media\/([A-Za-z0-9_-]+)\/media\/src_[1-9]\d*_[0-9a-f]{8}\.(?:png|jpg|jpeg|webp)$/u.exec(
      value,
    );
  return !!match && match[1] === stage;
}
