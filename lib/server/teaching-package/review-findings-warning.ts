/**
 * Decision 5 of the package auto-refusal review (owner, 28 Nov 2026; confirmed 17 Dec
 * 2026): open findings of the AI review are decided by people, never locked forever.
 *
 * Kafuo's backend used to refuse Approve outright while a finished review kept an open
 * finding (`TEACHING_PACKAGE_REVIEW_FINDINGS_OPEN`). It now leaves that case to this
 * source: ONE warning for the whole review, accepted through the existing
 * warning-acceptance path (`gate-warnings.ts`).
 *
 * - It is raised at both gates (owner, 17 Dec 2026): the teacher's approval approves the
 *   package, so the teacher decides it at Submit, in the same confirmation as every other
 *   warning. A reviewer approving a submitted package decides it at Approve.
 * - Only a finished verdict of the version's current Stage raises it. Approve refuses a
 *   stale verdict before the warnings are read (`refuseStaleReview`).
 * - Only an open HIGH finding raises it. A finding with no known severity counts as HIGH,
 *   as the backend counted it. Low and medium findings are shown, and never block
 *   (decision 5.3).
 * - The scope is the review and the exact set of its open findings: a new review, or a
 *   finding that closes or opens, asks again.
 *
 * A pure read (`gate-warning-sources.ts` rule): the review row on the caller's own
 * queryable. The message carries counts only, never lesson text.
 */
import { createHash } from 'node:crypto';

import type { WarningContext } from '@/lib/server/teaching-package/gate-warning-sources';
import type { GateWarning } from '@/lib/server/teaching-package/gate-warnings';
import { isFinishedVerdict } from '@/lib/server/teaching-package/package-review-freshness';
import { readStageReview } from '@/lib/server/teaching-package/package-review-store';

/** A finished AI review still has an open HIGH finding: the person approving decides. */
export const PACKAGE_REVIEW_FINDINGS_OPEN = 'PACKAGE_REVIEW_FINDINGS_OPEN';

const NON_HIGH_SEVERITIES: ReadonlySet<string> = new Set(['medium', 'low']);

export async function openReviewFindingsWarnings({
  gate,
  version,
  queryable,
}: Pick<WarningContext, 'gate' | 'version' | 'queryable'>): Promise<GateWarning[]> {
  const review = await readStageReview(queryable, {
    tenantId: version.tenantId,
    versionId: version.id,
    stageId: version.currentStageId,
  });
  if (!review || !isFinishedVerdict(review.status)) return [];
  const open = review.findings.filter((finding) => finding.status === 'open');
  const high = open.filter((finding) => !NON_HIGH_SEVERITIES.has(String(finding.severity)));
  if (high.length === 0) return [];
  const digest = createHash('sha256')
    .update(JSON.stringify([review.id, open.map((finding) => finding.id).sort()]))
    .digest('base64url')
    .slice(0, 22);
  return [
    {
      code: PACKAGE_REVIEW_FINDINGS_OPEN,
      gate,
      scope: { kind: 'review', sceneIds: [], unitIds: [], digest, key: review.id },
      messageKey: 'teachingPackage.warnings.reviewFindingsOpen',
      message: `مراجعة الذكاء الاصطناعي ما زالت تسجّل ${open.length} ملاحظة مفتوحة على هذه الحزمة، منها ${high.length} عالية. اقرأها في تقرير المراجعة، ثم أصلحها أو وافق على الحزمة كما هي.`,
      params: { open: open.length, high: high.length },
      accepterRole: gate === 'approve' ? 'reviewer' : 'teacher',
      reasonRequired: false,
    },
  ];
}
