import { foldBoundaryText } from '../attempt-boundary';

// Slides infer participation from speech. A board has explicit holds. Never
// infer one from ordinary classroom narration or join unrelated sentences.
const playback =
  /(?:^|[\s،,.؛:!؟?«(])(?:و?ا?وقف(?:وا|ي)?\s+(?:\S+\s+)?(?:الفيديو|المقطع|العرض|التشغيل|الشرح|الدرس|التسجيل)|توقف(?:وا|ي)?\s+(?:هنا|شوي|لحظه|قليلا|قليل|الفيديو|المقطع|العرض|التشغيل|الشرح|الدرس|التسجيل))(?![\p{L}\p{N}])|\b(?:pause|stop)\s+(?:(?:the|this|your)\s+)?(?:video|lesson|recording|playback)\b/iu;
const independent =
  /(?:^|[\s،,.؛:!؟?«(])(?:و?(?:جرب|حاول)(?:وا|ي)?\s+(?:تحل(?:ها|ون|ونها|وا|وها|ين)?|حل(?:ها)?|تحسب(?:وا|ون)?|تجاوب(?:وا|ون)?|الحل)|(?:بنفسك|بنفسكم|بانفسكم|لوحدك|لوحدكم)|قبل\s+(?:ما\s+)?(?:قراءه|كشف|اظهار|عرض|نكشف|نعرض|نشوف|تشوفون|تشوف|تتابعون|تتابع|تقرا|تكمل)\s+الحل)(?![\p{L}\p{N}])|\b(?:try (?:it |this )?(?:yourself|on your own)|(?:solve|answer) (?:it |this )?(?:yourself|on your own)|before (?:we (?:show|see)|revealing) the solution)\b/iu;

export function boardSpeechCue(text: string) {
  const folded = foldBoundaryText(text);
  if (playback.test(folded)) return 'playback';
  for (const sentence of folded.split(/[.!؟?؛]/u)) {
    if (!independent.test(sentence)) continue;
    if (
      /(?:^|\s)(?:معاي|معي|معانا|سوا|مع بعض)(?![\p{L}\p{N}])/u.test(sentence) &&
      !/بنفس|بانفس|لوحد|قبل/.test(sentence)
    )
      continue;
    return 'attempt';
  }
  return undefined;
}
