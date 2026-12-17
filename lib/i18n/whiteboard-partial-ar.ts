// Server-rendered Arabic notes on the existing partial-whiteboard correction form.
// Resuming operates on the attempt. Never offer a scene editor for a missing scene.
const resume = 'استكمل الدرس (مدفوع عند التوليد)';
const revise = 'وضّح المطلوب في تعليمات المشهد واحفظها، ثم ' + resume;
const unavailable = 'لا يوجد إصلاح مباشر من هذه الشاشة';
const reasons = {
  rateLimit: 'بلغت خدمة التوليد حدّ الطلبات، انتظر قليلًا ثم ' + resume,
  credit: 'رصيد خدمة التوليد غير كافٍ، بعد توفير الرصيد ' + resume,
  deadline: 'انتهت المهلة قبل اكتمال المشهد، ' + resume,
  idle: 'توقّف إرسال النص قبل اكتمال المشهد، ' + resume,
  interrupted: 'انقطع الرد قبل اكتمال المشهد، ' + resume,
  transient: 'تعذّر الاتصال بخدمة التوليد مؤقتًا، انتظر قليلًا ثم ' + resume,
  empty: 'لم يصل محتوى للمشهد، ' + resume,
  structure: 'تعذّر قراءة الرد كمشهد صالح، ' + revise,
  field: 'بعض بيانات المشهد ما زالت ناقصة أو غير صالحة، ' + revise,
  tooLarge: 'الطلب أكبر من الحد المتاح للخدمة، ' + unavailable + '، ويحتاج حجم الطلب إلى مراجعة',
  invalidRequest:
    'الخدمة لم تقبل بيانات الطلب، ' + unavailable + '، ويلزم تصحيح الطلب قبل الاستكمال',
  refusal: 'خدمة التوليد رفضت طلب المشهد، ' + unavailable + '، ويلزم مراجعة الطلب قبل استكماله',
  image:
    'النموذج لا يدعم الصورة المطلوبة للشرح، ' + unavailable + '، ويلزم دعم الصورة قبل الاستكمال',
  unavailable: 'النموذج غير متاح بالإعدادات الحالية، بعد إصلاح الإعدادات ' + resume,
  jobTime:
    'الوقت المتبقي لا يكفي لمحاولة أخرى. راجع المسودة المحفوظة ثم أكّد الاستكمال اليدوي لبدء مهلة جديدة مدتها ٤٥ دقيقة. ' +
    resume,
  cost: 'تعذّر ضمان تكلفة المحاولة، بعد تأكيد الميزانية ' + resume,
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
export function pendingBoardNote(reason: PendingReason, missing: readonly number[] = []) {
  const parts = missing.filter((n) => Number.isSafeInteger(n) && n > 0);
  return (
    (parts.length ? 'الأجزاء الناقصة ' + parts.join('، ') + ' — ' : '') + reasons[reason] + '.'
  );
}
