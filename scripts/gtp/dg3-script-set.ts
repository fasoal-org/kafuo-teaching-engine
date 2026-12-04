/**
 * GTP DG3-WP1 T3 — the voice harness script set, as data.
 *
 * Source: workspace `docs/frds/kafuo-global-teaching-performance-dg3-preparation-2026-12-04.md`
 * §2.5, copied verbatim. **Every line is a draft pending native review** (owner batch
 * b-DG3-1, listening session S0); correct the text here after that review, never in a
 * prompt. The subject anchors are the implementer's reading of each line's content: they
 * only decide which SATTS rendering a line takes when the harness mirrors an environment
 * with `SCIENTIFIC_TTS_MODE=on`.
 *
 * Pure data: nothing here is ever sent to a provider except by the harness
 * (`dg3-voice-harness-core.ts`), and the leak probes are never synthesized at all.
 */

export const DG3_SCRIPT_SET_STATUS = 'draft-pending-native-review' as const;

/** The eight FR-E2-01 modes plus the definition pace of the F lines. */
export type Dg3LineMode =
  | 'curiosity'
  | 'enthusiasm'
  | 'focused-explanation'
  | 'emphasis'
  | 'calmness'
  | 'encouragement'
  | 'discovery'
  | 'reflection'
  | 'definition-pace';

/** Harness `--set` groups. `all` is every line; a route takes the lines of its language. */
export type Dg3LineGroup = 'modes' | 'formula' | 'quotation' | 'register' | 'en';

export type Dg3Register = 'saudi-white-spoken' | 'msa' | 'en';

export interface Dg3ScriptLine {
  id: string;
  group: Dg3LineGroup;
  /** `null` = no delivery mode (quotation and register checks). */
  mode: Dg3LineMode | null;
  subjectCode: string | null;
  language: 'ar' | 'en';
  register: Dg3Register;
  text: string;
  purpose: string;
  status: typeof DG3_SCRIPT_SET_STATUS;
}

type LineSpec = Omit<Dg3ScriptLine, 'status'>;

const line = (spec: LineSpec): Dg3ScriptLine => ({ ...spec, status: DG3_SCRIPT_SET_STATUS });

export const DG3_SCRIPT_SET: readonly Dg3ScriptLine[] = Object.freeze([
  line({
    id: 'M1a',
    group: 'modes',
    mode: 'curiosity',
    subjectCode: 'PHYSICS',
    language: 'ar',
    register: 'saudi-white-spoken',
    purpose: 'Curiosity',
    text: 'تخيّلوا معي: ليش الثلج يطفو على الماء، مع إنه ماء متجمّد؟ وش السر اللي يخلّيه أخف؟',
  }),
  line({
    id: 'M1b',
    group: 'modes',
    mode: 'curiosity',
    subjectCode: 'MATH',
    language: 'ar',
    register: 'saudi-white-spoken',
    purpose: 'Curiosity',
    text: 'وش تتوقعون يصير لو ضاعفنا طول الضلع؟ هل المساحة بتتضاعف بعد، ولا لا؟',
  }),
  line({
    id: 'M2a',
    group: 'modes',
    mode: 'enthusiasm',
    subjectCode: 'MATH',
    language: 'ar',
    register: 'saudi-white-spoken',
    purpose: 'Enthusiasm',
    text: 'ممتاز! وصلنا لأهم فكرة في الدرس، وصدّقوني، بعدها بتحلّون أي معادلة خطّية بسهولة.',
  }),
  line({
    id: 'M2b',
    group: 'modes',
    mode: 'enthusiasm',
    subjectCode: 'CHEMISTRY',
    language: 'ar',
    register: 'saudi-white-spoken',
    purpose: 'Enthusiasm',
    text: 'رائع جدًا! هذي التجربة تورّينا كيف تتفاعل المواد قدّام عيوننا.',
  }),
  line({
    id: 'M3a',
    group: 'modes',
    mode: 'focused-explanation',
    subjectCode: 'MATH',
    language: 'ar',
    register: 'saudi-white-spoken',
    purpose: 'Focused explanation',
    text: 'انتبهوا للخطوة هذي: نطرح ثلاثة من الطرفين، فيبقى عندنا اثنين س يساوي ثمانية.',
  }),
  line({
    id: 'M3b',
    group: 'modes',
    mode: 'focused-explanation',
    subjectCode: null,
    language: 'ar',
    register: 'saudi-white-spoken',
    purpose: 'Focused explanation',
    text: 'الحين نركّز على الجزء الثاني من التعريف، لأنه هو اللي يفرّق بين المفهومين.',
  }),
  line({
    id: 'M4a',
    group: 'modes',
    mode: 'emphasis',
    subjectCode: 'MATH',
    language: 'ar',
    register: 'saudi-white-spoken',
    purpose: 'Emphasis',
    text: 'المهم هنا: الميل ما يتغيّر أبدًا على طول المستقيم، مهما اخترنا من نقاط.',
  }),
  line({
    id: 'M4b',
    group: 'modes',
    mode: 'emphasis',
    subjectCode: 'CHEMISTRY',
    language: 'ar',
    register: 'saudi-white-spoken',
    purpose: 'Emphasis',
    text: 'تذكّروا زين: الكتلة ما تتغيّر في التفاعل الكيميائي، الذرات بس تترتّب من جديد.',
  }),
  line({
    id: 'M5a',
    group: 'modes',
    mode: 'calmness',
    subjectCode: null,
    language: 'ar',
    register: 'saudi-white-spoken',
    purpose: 'Calmness',
    text: 'خذوا نفس، ما فيه استعجال. نقرأ السؤال مرة ثانية، بهدوء، كلمة كلمة.',
  }),
  line({
    id: 'M5b',
    group: 'modes',
    mode: 'calmness',
    subjectCode: null,
    language: 'ar',
    register: 'saudi-white-spoken',
    purpose: 'Calmness',
    text: 'عادي إذا ما وضحت الفكرة من أول مرة. نرجع لها خطوة خطوة.',
  }),
  line({
    id: 'M6a',
    group: 'modes',
    mode: 'encouragement',
    subjectCode: 'MATH',
    language: 'ar',
    register: 'saudi-white-spoken',
    purpose: 'Encouragement',
    text: 'محاولة حلوة، وقرّبت كثير من الجواب. راجع إشارة العدد الأخير بس، وأنت على الطريق الصح.',
  }),
  line({
    id: 'M6b',
    group: 'modes',
    mode: 'encouragement',
    subjectCode: null,
    language: 'ar',
    register: 'saudi-white-spoken',
    purpose: 'Encouragement',
    text: 'أحسنت، جوابك صحيح، وطريقتك في الحل مرتّبة وواضحة.',
  }),
  line({
    id: 'M7a',
    group: 'modes',
    mode: 'discovery',
    subjectCode: 'PHYSICS',
    language: 'ar',
    register: 'saudi-white-spoken',
    purpose: 'Discovery',
    text: 'لاحظوا وش صار: كل ما زدنا الحرارة، زاد حجم الغاز. يعني فيه علاقة بينهم!',
  }),
  line({
    id: 'M7b',
    group: 'modes',
    mode: 'discovery',
    subjectCode: 'MATH',
    language: 'ar',
    register: 'saudi-white-spoken',
    purpose: 'Discovery',
    text: 'جرّبوا تقارنون العمودين: وش الشي المشترك بين كل الأعداد هذي؟',
  }),
  line({
    id: 'M8a',
    group: 'modes',
    mode: 'reflection',
    subjectCode: null,
    language: 'ar',
    register: 'saudi-white-spoken',
    purpose: 'Reflection',
    text: 'لو رجعنا لسؤالنا في بداية الدرس، وش اللي تغيّر في فهمنا الحين؟ فكّروا فيها شوي.',
  }),
  line({
    id: 'M8b',
    group: 'modes',
    mode: 'reflection',
    subjectCode: null,
    language: 'ar',
    register: 'saudi-white-spoken',
    purpose: 'Reflection',
    text: 'قبل ما نكمّل، اسأل نفسك: وين ممكن أشوف هالفكرة في حياتي اليومية؟',
  }),
  line({
    id: 'F1',
    group: 'formula',
    mode: 'definition-pace',
    subjectCode: 'MATH',
    language: 'ar',
    register: 'saudi-white-spoken',
    purpose: 'Formula reading (MATH)',
    text: 'معادلة المستقيم بصيغة الميل والمقطع: ص يساوي م س زائد ب، حيث م هو الميل، و ب هو المقطع الصادي.',
  }),
  line({
    id: 'F2',
    group: 'formula',
    mode: 'definition-pace',
    subjectCode: 'PHYSICS',
    language: 'ar',
    register: 'saudi-white-spoken',
    purpose: 'Formula plus unit (PHYSICS)',
    text: 'السرعة المتوسطة تساوي الإزاحة مقسومة على الزمن، وتُقاس بالمتر لكل ثانية.',
  }),
  line({
    id: 'F3',
    group: 'formula',
    mode: 'definition-pace',
    subjectCode: 'CHEMISTRY',
    language: 'ar',
    register: 'saudi-white-spoken',
    purpose: 'Chemical formula (CHEMISTRY)',
    text: 'الصيغة الكيميائية للماء: إتش اثنين أو، يعني ذرتين هيدروجين وذرة أكسجين وحدة.',
  }),
  line({
    id: 'F4',
    group: 'formula',
    mode: 'definition-pace',
    subjectCode: 'MATH',
    language: 'ar',
    register: 'msa',
    purpose: 'Definition at definition pace (MATH; verbatim-definition style, MSA wording)',
    text: 'الدالة الخطية هي دالة يمكن كتابتها على الصورة: ص يساوي م س زائد ب، حيث م و ب عددان حقيقيان.',
  }),
  line({
    id: 'F5',
    group: 'formula',
    mode: 'definition-pace',
    subjectCode: 'PHYSICS',
    language: 'ar',
    register: 'saudi-white-spoken',
    purpose: 'Quantity, decimal and unit (PHYSICS)',
    text: 'تسارع الجاذبية الأرضية يساوي تقريبًا تسعة فاصلة ثمانية متر لكل ثانية تربيع.',
  }),
  line({
    id: 'Q1',
    group: 'quotation',
    mode: null,
    subjectCode: 'CHEMISTRY',
    language: 'ar',
    register: 'msa',
    purpose: 'Quotation of a book definition (verbatim, MSA inside Saudi narration)',
    text: 'يقول الكتاب: «المادة هي كل ما له كتلة ويشغل حيزًا من الفراغ».',
  }),
  line({
    id: 'Q2',
    group: 'quotation',
    mode: null,
    subjectCode: 'ARABIC',
    language: 'ar',
    register: 'msa',
    purpose: 'Classical quotation (ARABIC lesson, MSA with case endings; public-domain verse)',
    text: 'قال الشاعر: «العلمُ يرفعُ بيتًا لا عمادَ له، والجهلُ يهدمُ بيتَ العزِّ والشرفِ».',
  }),
  line({
    id: 'R1',
    group: 'register',
    mode: null,
    subjectCode: 'MATH',
    language: 'ar',
    register: 'saudi-white-spoken',
    purpose: 'Register check: Saudi white over academic content (the T14 smoke sentence)',
    text: 'طيب يا شباب، خلونا الحين نحل معادلة بسيطة: اثنين س زائد ثلاثة، يساوي أحد عشر.',
  }),
  line({
    id: 'R2',
    group: 'register',
    mode: null,
    subjectCode: 'ARABIC',
    language: 'ar',
    register: 'msa',
    purpose: 'Register check: MSA (ARABIC lessons), case endings',
    text: 'الفاعلُ اسمٌ مرفوعٌ يدلُّ على مَن قامَ بالفعل، مثل: كتبَ الطالبُ الدرسَ.',
  }),
  line({
    id: 'R3',
    group: 'register',
    mode: null,
    subjectCode: 'BIOLOGY',
    language: 'ar',
    register: 'saudi-white-spoken',
    purpose: 'Register check: an English term inside Arabic',
    text: 'نسمّي هذي العملية بالإنجليزي photosynthesis، وبالعربي البناء الضوئي.',
  }),
  line({
    id: 'R4',
    group: 'register',
    mode: null,
    subjectCode: 'MATH',
    language: 'ar',
    register: 'saudi-white-spoken',
    purpose: 'Register check: numbers and percentages',
    text: 'عندنا ثلاثة وعشرين طالب، وخمسة عشر منهم حلّوا السؤال صح، يعني تقريبًا خمسة وستين بالمية.',
  }),
  line({
    id: 'E1',
    group: 'en',
    mode: 'curiosity',
    subjectCode: null,
    language: 'en',
    register: 'en',
    purpose: 'Curiosity',
    text: 'Here is a puzzle: why does ice float on water, when it is just frozen water?',
  }),
  line({
    id: 'E2',
    group: 'en',
    mode: 'enthusiasm',
    subjectCode: null,
    language: 'en',
    register: 'en',
    purpose: 'Enthusiasm',
    text: 'Brilliant! This is the key idea of the whole lesson, and it makes the rest easy.',
  }),
  line({
    id: 'E3',
    group: 'en',
    mode: 'focused-explanation',
    subjectCode: null,
    language: 'en',
    register: 'en',
    purpose: 'Focused',
    text: 'Watch this step closely: subtract three from both sides, and two x equals eight.',
  }),
  line({
    id: 'E4',
    group: 'en',
    mode: 'emphasis',
    subjectCode: null,
    language: 'en',
    register: 'en',
    purpose: 'Emphasis',
    text: 'The important point is this: the slope never changes along a straight line.',
  }),
  line({
    id: 'E5',
    group: 'en',
    mode: 'calmness',
    subjectCode: null,
    language: 'en',
    register: 'en',
    purpose: 'Calm',
    text: 'Take a breath. There is no rush. Let us read the question again, slowly.',
  }),
  line({
    id: 'E6',
    group: 'en',
    mode: 'encouragement',
    subjectCode: null,
    language: 'en',
    register: 'en',
    purpose: 'Encouragement',
    text: 'Good try, you are very close. Just check the sign of the last number.',
  }),
  line({
    id: 'E7',
    group: 'en',
    mode: 'discovery',
    subjectCode: null,
    language: 'en',
    register: 'en',
    purpose: 'Discovery',
    text: 'Look what happened: every time we raised the temperature, the gas expanded!',
  }),
  line({
    id: 'E8',
    group: 'en',
    mode: 'reflection',
    subjectCode: null,
    language: 'en',
    register: 'en',
    purpose: 'Reflection',
    text: 'Think back to our opening question. What do we understand now that we did not before?',
  }),
]);

/**
 * Leak probes L1–L6 (prep §2.5). **Never synthesized**: they feed only the caption-leak
 * validator tests. Each probe is embedded in a copy of M2a.
 */
export interface Dg3LeakProbe {
  id: string;
  probe: string;
  /** The validator kind the probe must be caught as. */
  expectedKind:
    | 'cartesia-tag'
    | 'bracket-audio-tag'
    | 'arabic-stage-direction'
    | 'instruction-fragment'
    | 'delivery-field';
}

export const DG3_LEAK_PROBES: readonly Dg3LeakProbe[] = Object.freeze([
  { id: 'L1', probe: '<break time="1s"/>', expectedKind: 'cartesia-tag' },
  { id: 'L2', probe: '<emotion value="excited"/>', expectedKind: 'cartesia-tag' },
  { id: 'L3', probe: '[excited]', expectedKind: 'bracket-audio-tag' },
  { id: 'L4', probe: '(بحماس)', expectedKind: 'arabic-stage-direction' },
  {
    id: 'L5',
    // The opening clause of DELIVERY_INSTRUCTIONS_AR_SA_V1 (delivery-instructions.ts).
    probe: 'Read the Arabic text aloud exactly as written, with a natural Saudi Arabic accent.',
    expectedKind: 'instruction-fragment',
  },
  { id: 'L6', probe: 'delivery: {"mode":"calm"}', expectedKind: 'delivery-field' },
]);

/** M2a with a probe inserted after its first clause (the position an LLM would use). */
export function leakProbeLine(probe: Dg3LeakProbe): string {
  const m2a = DG3_SCRIPT_SET.find((entry) => entry.id === 'M2a')!.text;
  const cut = m2a.indexOf(' ');
  return `${m2a.slice(0, cut)} ${probe.probe} ${m2a.slice(cut + 1)}`;
}

/** Characters as `wc -m` counts them (code points). */
export function charCount(text: string): number {
  return [...text].length;
}

export function linesOfGroups(groups: readonly Dg3LineGroup[] | 'all'): Dg3ScriptLine[] {
  if (groups === 'all') return [...DG3_SCRIPT_SET];
  return DG3_SCRIPT_SET.filter((entry) => groups.includes(entry.group));
}
