import type { ComparisonCandidate } from '@/lib/persistence/teaching-package';
import type { readExactComparisonReview } from '@/lib/server/teaching-package/comparison-session';

type Review = Awaited<ReturnType<typeof readExactComparisonReview>>;

const TEXT = {
  en: {
    title: 'Teaching package comparison',
    slide: 'Slides',
    whiteboard: 'Whiteboard',
    unavailable: 'Review unavailable for this revision.',
    passed: 'Passed',
    fixed: 'Fixed',
    needs_teacher: 'Needs teacher review',
    findings: 'Findings',
    open: 'Open',
    resolved: 'Resolved',
  },
  ar: {
    title: 'مقارنة نسختي الدرس',
    slide: 'الشرائح',
    whiteboard: 'السبورة',
    unavailable: 'نتيجة المراجعة غير متاحة لهذا الإصدار.',
    passed: 'اجتازت المراجعة',
    fixed: 'تم الإصلاح',
    needs_teacher: 'تحتاج مراجعة المعلّم',
    findings: 'الملاحظات',
    open: 'مفتوحة',
    resolved: 'تم حلها',
  },
};

function escape(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export function renderComparisonView(
  panels: readonly { candidate: ComparisonCandidate; review: Review }[],
  locale: 'ar' | 'en',
): string {
  const text = TEXT[locale];
  const sections = panels.map(({ candidate, review }) => {
    const name = text[candidate.teachingMode];
    const classroom = `/classroom/${encodeURIComponent(candidate.stageId)}`;
    const query = new URLSearchParams({
      comparisonPreview: '1',
      comparisonVersion: candidate.versionId,
      comparisonRevision: String(candidate.revision),
    });
    const location = candidate.teachingMode === 'whiteboard' ? `${classroom}?${query}` : classroom;
    const reviewLabel =
      review?.status === 'passed' ||
      review?.status === 'fixed' ||
      review?.status === 'needs_teacher'
        ? text[review.status]
        : text.unavailable;
    return `<section aria-label="${name}">
      <h2>${name}</h2>
      <p>${reviewLabel}</p>
      ${review ? `<p>${text.findings} ${review.counts.findings} · ${text.open} ${review.counts.open} · ${text.resolved} ${review.counts.fixed}</p>` : ''}
      ${review?.summary ? `<p>${escape(review.summary)}</p>` : ''}
      <iframe title="${name}" src="${escape(location)}" referrerpolicy="no-referrer"></iframe>
    </section>`;
  });
  return `<!doctype html>
<html lang="${locale}" dir="${locale === 'ar' ? 'rtl' : 'ltr'}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${text.title}</title>
<style>
  body { margin: 0; padding: 1rem; color: #17232f; background: #f5f7f9; font: 1rem system-ui, sans-serif; }
  h1 { margin-block: 0 1rem; font-size: 1.25rem; }
  h2 { margin-block: 0 .5rem; font-size: 1rem; }
  p { margin-block: 0 .5rem; }
  main { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1rem; }
  section { display: flex; flex-direction: column; background: white; border-radius: .5rem; padding: .75rem; min-width: 0; }
  iframe { flex: 1; width: 100%; min-height: 65vh; border: 1px solid #d5dde4; border-radius: .375rem; box-sizing: border-box; }
  @media (max-width: 48rem) { main { grid-template-columns: 1fr; } iframe { min-height: 28rem; } }
</style></head>
<body><h1>${text.title}</h1><main>${sections.join('')}</main></body></html>`;
}
