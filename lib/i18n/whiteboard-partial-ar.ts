import type { BOARD_PLAN_REASONS } from '@/lib/server/teaching-package/whiteboard-episode/layout-engine';

// Server-rendered Arabic notes on the existing partial-whiteboard correction form.
// Resuming operates on the attempt. Never offer a scene editor for a missing scene.
const resume = 'استكمل الدرس (مدفوع عند التوليد)';
const revise = 'وضّح المطلوب في تعليمات المشهد واحفظها، ثم ' + resume;

const requests = {
  tooLarge: 'الطلب أكبر من الحد المتاح للخدمة',
  invalidRequest: 'لم تقبل الخدمة بيانات الطلب',
  refusal: 'رفضت الخدمة طلب المشهد',
  image: 'النموذج لا يدعم الصورة المطلوبة',
};
const reasons = {
  sourceReview:
    'راجع حدود السؤال والرسم في الكتاب واعتمد المصدر ثم أعد تصديره. لا يمكن نشر المسودة قبل إكمال السؤال ومحاولة الطالب',
  cueTiming:
    'تعذّر مزامنة الكتابة أو الإشارة مع الكلام. حدّد العبارة التي تصاحب كل حركة بالترتيب. ' +
    revise,
  penTarget: 'تعذّر تنفيذ الإشارة. حدّد العنصر المقصود وتأكد من ظهوره وقت الإشارة. ' + revise,
  extendTarget: 'حدّد المعادلة الظاهرة والجزء الجديد المطلوب إضافته إليها فقط. ' + revise,
  inlineMath: 'راجع أقواس التعبير الرياضي وعلامات بدايته ونهايته داخل النص. ' + revise,
  sourceLink: 'حدّد من أي سطر أو قيمة ظاهرة جاءت كل خطوة حسابية. ' + revise,
  guidedField: 'تعذّر قراءة طريقة عرض خطوات السبورة. ' + revise,
  rateLimit: 'بلغت خدمة التوليد حدّ الطلبات، انتظر قليلًا ثم ' + resume,
  credit: 'رصيد خدمة التوليد غير كافٍ، بعد توفير الرصيد ' + resume,
  deadline:
    'انتهت المهلة قبل اكتمال المشهد. لاستكمال المشاهد الناقصة فقط، اضغط على «' + resume + '»',
  idle: 'توقّف إرسال النص قبل اكتمال المشهد، ' + resume,
  interrupted: 'انقطع الرد قبل اكتمال المشهد، ' + resume,
  transient: 'تعذّر الاتصال بخدمة التوليد مؤقتًا، انتظر قليلًا ثم ' + resume,
  silence:
    'توقّف طلب مشاهد جديدة بعد عدم وصول ردّ لمشهدين متتاليين. حُفظ العمل المنجز. لاستكمال المشاهد الناقصة فقط، ' +
    resume,
  empty: 'لم يصل محتوى للمشهد، ' + resume,
  structure: 'تعذّر قراءة الرد كمشهد صالح، ' + revise,
  field: 'بعض بيانات المشهد ما زالت ناقصة أو غير صالحة، ' + revise,
  tooLarge: requests.tooLarge + '. اختصر تعليمات المشهد واحفظها، ثم ' + resume,
  invalidRequest: requests.invalidRequest + '. عدّل تعليمات المشهد واحفظها، ثم ' + resume,
  refusal: requests.refusal + '. عدّل تعليمات المشهد واحفظها، ثم ' + resume,
  image: requests.image + '. عدّل تعليمات المشهد واحفظها، ثم ' + resume,
  unavailable: 'النموذج غير متاح بالإعدادات الحالية. تواصل مع المشرف العام لمراجعة إعدادات النموذج',
  clock:
    'توقّف التوليد لاختلاف الوقت بين الخوادم. اطلب من المسؤول التحقّق من مزامنة الساعات، ثم ' +
    resume,
  jobTime:
    'الوقت المتبقي لا يكفي لمحاولة أخرى. راجع المسودة المحفوظة ثم أكّد الاستكمال اليدوي لبدء مهلة جديدة مدتها ٤٥ دقيقة. ' +
    resume,
  cost: 'تعذّر ضمان تكلفة المحاولة. تواصل مع المشرف العام لمراجعة الميزانية',
  cancelled:
    'أُلغي التوليد قبل اكتمال المشهد، تحقّق من آخر حفظ قبل طلب متابعة جديدة (مدفوع عند التوليد)',
  ownership: 'جلسة أخرى تتولى التوليد، حدّث الحالة وانتظر انتهاء الجلسة',
  storage: 'تعذّر تأكيد آخر حفظ، تحقّق من حالة المسودة قبل أي محاولة جديدة',
  outage: 'خدمة التوليد متوقفة مؤقتًا، بعد عودتها ' + resume,
  predecessor: 'المشهد يعتمد على مشهد سابق لم يكتمل، راجع تعليماته ثم ' + resume,
  expired:
    'تعذّر استخدام النسخة المحفوظة، راجع حالة المسودة قبل طلب توليد جديد (مدفوع عند التوليد)',
  exhausted:
    'استُنفدت محاولات كتابة المشهد، راجع تعليمات المشهد قبل بدء توليد جديد (مدفوع عند التوليد)',
  unknown: 'لم يكتمل المشهد ولم يتضح السبب، راجع التعليمات ثم ' + resume,
  measurement: 'تعذّر قياس السبورة، بعد توفر خدمة القياس ' + resume,
  equation: 'تعذّر عرض معادلة على السبورة، راجع صيغة المعادلة في التعليمات ثم ' + resume,
  geometry: 'تعذّر رسم الشكل بأبعاده المحددة، ' + revise,
  identifier: 'تعذّر تمييز عناصر الرسم عن بعضها، ' + revise,
  widget: 'تعذّر إعداد النشاط التفاعلي، ' + revise,
  target: 'تعذّر التحقق من العنصر المشار إليه على السبورة، ' + revise,
  dimensions: 'تعذّر قياس أبعاد عنصر على السبورة، ' + revise,
  reference: 'الرسم يشير إلى عنصر غير ظاهر على السبورة، ' + revise,
  overlap: 'عناصر السبورة متداخلة، وضّح ترتيبها في التعليمات واحفظها ثم ' + resume,
  bounds: 'جزء من الرسم خارج حدود السبورة، وضّح موضعه في التعليمات واحفظها ثم ' + resume,
  asset: 'الصورة المستخدمة ليست من الصور المعتمدة، حدّد الصورة المعتمدة في التعليمات ثم ' + resume,
  technical: 'تعذّر تشغيل المشهد المحفوظ، ' + revise,
  paused: 'توقّف الاستكمال مؤقتًا، تحقّق من حالة المسودة ثم ' + resume,
};
export type PendingReason = keyof typeof reasons;

/** Why the measured planner refused a board, and the one-based place it names. */
export interface BoardPlanIssue {
  reason: keyof typeof BOARD_PLAN_REASONS;
  /** The exercise of a board written in parts. Its steps are counted from one again. */
  part?: number;
  step?: number;
  operation?: number;
}
const plans: Record<BoardPlanIssue['reason'], string> = {
  width: 'عرض السبورة لا يكفي لكتابة هذا السطر بحجم مقروء',
  blockWidth: 'هذا الجدول أعرض من أن يُكتب بحجم مقروء',
  label: 'كتابة هذا الرسم لا تتسع بحجم مقروء',
  twin: 'سبورة الهاتف لا تطابق السبورة الأساسية',
  margin: 'هذا العنصر يخرج عن حدود السبورة',
  overlap: 'هذا العنصر يتداخل مع كتابة موجودة على السبورة',
  fit: 'المحتوى لا يتسع داخل الإطار المرسوم له',
  grow: 'لا توجد مساحة لتكبير هذا الإطار بقدر محتواه',
  cell: 'خلية الجدول لا تتسع لمحتواها بحجم مقروء',
  route: 'لا يوجد مسار خالٍ لعلامة المعلم بعيدًا عن بقية الكتابة',
};
export const boardPlanReason = (name: string) =>
  (Object.keys(plans) as BoardPlanIssue['reason'][]).find((key) => key.toUpperCase() === name);
function boardPlanNote({ reason, part, step, operation }: BoardPlanIssue) {
  const place = [
    part && 'الجزء ' + part,
    step && 'الخطوة ' + step,
    operation && 'العملية ' + operation,
  ].filter(Boolean);
  return (
    'تعذّر ترتيب السبورة' + (place.length ? ' عند ' + place.join('، ') : '') + ': ' + plans[reason]
  );
}
/** For one inserted or regenerated scene: there is no paused lesson to resume. */
export const boardPlanRefusal = (issue: BoardPlanIssue) =>
  boardPlanNote(issue) + '. لم يُحفظ أي تغيير، ولم تبدأ محاولة أخرى.';

export function pendingBoardNote(
  reason: PendingReason | BoardPlanIssue,
  missing: readonly number[] = [],
  repeated = false,
) {
  const message =
    typeof reason === 'object'
      ? boardPlanNote(reason) + '، ' + revise
      : repeated && reason in requests
        ? requests[reason as keyof typeof requests] +
          '. لم يكتمل المشهد بعد تعديل التعليمات. تواصل مع المشرف العام قبل أي محاولة أخرى'
        : reasons[reason];
  const parts = missing.filter((n) => Number.isSafeInteger(n) && n > 0);
  return (parts.length ? 'الأجزاء الناقصة ' + parts.join('، ') + ' — ' : '') + message + '.';
}
