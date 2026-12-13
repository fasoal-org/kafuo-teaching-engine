/**
 * GTP fix-plan V1.1 F9(a): the marker of an isolated review copy (`review-copy.ts`). A copy
 * lives under its own synthetic learning item, `review-copy:<source version id>:<nonce>`.
 * Dependency-free, so the lifecycle and the webhook outbox can read it without cycles.
 */
import { TeachingPackageError } from '@/lib/server/teaching-package/errors';
import type { LearningItemRef, TeachingPackageVersion } from '@/lib/types/teaching-package';

export const REVIEW_COPY_ITEM_PREFIX = 'review-copy:';

/** The synthetic learning item id of a copy of `sourceVersionId`. */
export function reviewCopyItemId(sourceVersionId: string, nonce: string): string {
  return `${REVIEW_COPY_ITEM_PREFIX}${sourceVersionId}:${nonce}`;
}

export function isReviewCopyItem(item: Pick<LearningItemRef, 'id'>): boolean {
  return typeof item.id === 'string' && item.id.startsWith(REVIEW_COPY_ITEM_PREFIX);
}

/** The source version a copy item names, or `null` for any other item. */
export function reviewCopySourceOf(item: Pick<LearningItemRef, 'id'>): string | null {
  if (!isReviewCopyItem(item)) return null;
  const rest = item.id.slice(REVIEW_COPY_ITEM_PREFIX.length);
  const end = rest.lastIndexOf(':');
  return end > 0 ? rest.slice(0, end) : null;
}

/** For `lifecycle.ts`: a copy is never submitted (so never approved) nor discarded. */
export function refuseReviewCopy(version: TeachingPackageVersion, action: string): void {
  if (!isReviewCopyItem(version.learningItem)) return;
  throw new TeachingPackageError(
    'INVALID_TRANSITION',
    `version ${version.id} is an isolated review copy; it cannot ${action}`,
  );
}
