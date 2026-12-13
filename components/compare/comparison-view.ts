import type { ComparisonCandidate } from '@/lib/persistence/teaching-package';
import type {
  readComparisonEvidence,
  readExactComparisonReview,
} from '@/lib/server/teaching-package/comparison-session';

type Review = Awaited<ReturnType<typeof readExactComparisonReview>>;
type Evidence = Awaited<ReturnType<typeof readComparisonEvidence>>;

const TEXT = {
  en: {
    title: 'Teaching package comparison',
    slide: 'Slides',
    whiteboard: 'Whiteboard',
    unavailable: 'Review unavailable for this revision.',
    passed: 'Passed',
    fixed: 'Fixed',
    needs_teacher: 'Needs teacher review',
    notes: 'Reviewer notes',
    notesUnavailable: 'No notes recorded for this revision.',
    generationSeconds: 'Generation time (seconds)',
    modelCost: 'Recorded model cost (USD)',
    generationModelCost: 'Generation model cost (USD)',
    reviewModelCost: 'Review model cost (USD)',
    correctionModelCost: 'Correction model cost (USD)',
    voiceCost: 'Recorded voice cost (USD)',
    voiceCalls: 'Recorded voice calls',
    voiceSeconds: 'Measured voice output (seconds)',
    billedCost: 'Total billed cost',
    metricUnavailable: 'Unavailable',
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
    notes: 'ملاحظات المراجع',
    notesUnavailable: 'لا توجد ملاحظات محفوظة لهذه النسخة.',
    generationSeconds: 'مدة التوليد (ثانية)',
    modelCost: 'تكلفة النماذج المسجّلة (دولار أمريكي)',
    generationModelCost: 'تكلفة نموذج التوليد (دولار أمريكي)',
    reviewModelCost: 'تكلفة نموذج المراجعة (دولار أمريكي)',
    correctionModelCost: 'تكلفة نموذج التصحيح (دولار أمريكي)',
    voiceCost: 'تكلفة الصوت المسجّلة (دولار أمريكي)',
    voiceCalls: 'استدعاءات الصوت المسجّلة',
    voiceSeconds: 'مدة الصوت المقاسة (ثانية)',
    billedCost: 'التكلفة الإجمالية حسب الفاتورة',
    metricUnavailable: 'غير متاح',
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
  panels: readonly { candidate: ComparisonCandidate; review: Review; evidence?: Evidence | null }[],
  locale: 'ar' | 'en',
): string {
  const text = TEXT[locale];
  const formatNumber = new Intl.NumberFormat(locale, { maximumFractionDigits: 6 });
  const metric = (value: number | string | null | undefined) =>
    value != null && Number.isFinite(Number(value))
      ? formatNumber.format(Number(value))
      : text.metricUnavailable;
  const sections = panels.map(({ candidate, review, evidence }) => {
    const name = text[candidate.teachingMode];
    const classroom = `/classroom/${encodeURIComponent(candidate.stageId)}`;
    const query = new URLSearchParams({
      comparisonPreview: '1',
      comparisonVersion: candidate.versionId,
      comparisonRevision: String(candidate.revision),
    });
    const location = `${classroom}?${query}`;
    const reviewLabel =
      review?.status === 'passed' ||
      review?.status === 'fixed' ||
      review?.status === 'needs_teacher'
        ? text[review.status]
        : text.unavailable;
    const notes = evidence?.notes ?? [];
    const duration = evidence?.durationMs != null ? evidence.durationMs / 1000 : null;
    return `<section aria-label="${name}">
      <h2>${name}</h2>
      <p>${reviewLabel}</p>
      ${review ? `<p>${text.findings} ${review.counts.findings} · ${text.open} ${review.counts.open} · ${text.resolved} ${review.counts.fixed}</p>` : ''}
      ${review?.summary ? `<p>${escape(review.summary)}</p>` : ''}
      <h3>${text.notes}</h3>
      ${notes.length ? `<ul>${notes.map((note) => `<li>${escape(note)}</li>`).join('')}</ul>` : `<p>${text.notesUnavailable}</p>`}
      <dl>
        <dt>${text.generationSeconds}</dt><dd>${metric(duration)}</dd>
        <dt>${text.modelCost}</dt><dd>${metric(evidence?.recordedModelUsd)}</dd>
        <dt>${text.generationModelCost}</dt><dd>${metric(evidence?.modelPhases.generation)}</dd>
        <dt>${text.reviewModelCost}</dt><dd>${metric(evidence?.modelPhases.review)}</dd>
        <dt>${text.correctionModelCost}</dt><dd>${metric(evidence?.modelPhases.corrections)}</dd>
        <dt>${text.voiceCost}</dt><dd>${metric(evidence?.voice?.recorded_cost_usd)}</dd>
        <dt>${text.voiceCalls}</dt><dd>${metric(evidence?.voice?.provider_calls)}</dd>
        <dt>${text.voiceSeconds}</dt><dd>${metric(evidence?.voice?.seconds)}</dd>
        <dt>${text.billedCost}</dt><dd>${text.metricUnavailable}</dd>
      </dl>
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
