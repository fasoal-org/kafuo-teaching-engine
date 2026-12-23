/**
 * Mathematics Planner V3: what certainly makes a question another one than its printed fact or
 * its conceptual passages.
 *
 * Both are asked in the model's own words, so most wordings can be judged by nobody here and
 * stay unproved. A few contradict their source in so many words: half of the printed value, its
 * complement, another unit, or an unrelated request behind a quoted sentence. Only these are
 * named. True is certain and false says nothing: any doubt is false.
 */
import { westernDigits } from '@/lib/server/teaching-package/math-planner-items';

// ── One spelling ────────────────────────────────────────────────────────────────────

/** Marks above and below the letters, the tatweel, and what only directs the line. */
const UNSPOKEN =
  /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640\u200B-\u200F\u202A-\u202E]/gu;

/**
 * Digits, letters and formulas in one spelling: أ is ا, ة is ه, ى and ئ are ي, ؤ is و. Every
 * pattern below is written in it. A line break stays.
 */
function folded(text: string): string {
  return westernDigits(text)
    .replace(UNSPOKEN, '')
    .replace(/…|\.{2,}|_{2,}/gu, ' ⋯ ')
    .replace(/²/gu, '^2')
    .replace(/³/gu, '^3')
    .replace(/(?=[¼-¾⅐-⅞])/gu, ' ')
    .replace(/\^\s*\{?\s*\\(?:circ|degree)(?![A-Za-z])\s*\}?|\\(?:circ|degree)(?![A-Za-z])/gu, '°')
    .replace(/\\(?:text|textbf|textrm|mathrm|mathbf)\s*\{([^{}]*)\}/gu, ' $1 ')
    .replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/gu, ' $1/$2 ')
    .replace(/\\(?:times|cdot)(?![A-Za-z])/gu, '×')
    .replace(/\\div(?![A-Za-z])/gu, '÷')
    .replace(/\\(?:[A-Za-z]+|[^A-Za-z\n])/gu, ' ')
    .replace(/[{}$]/gu, ' ')
    .normalize('NFKC')
    .replace(/⁄/gu, '/')
    .replace(/[−–—]/gu, '-')
    .replace(/(?<=\d)٫(?=\d)/gu, '.')
    .replace(/[أإآٱ]/gu, 'ا')
    .replace(/[ىئ]/gu, 'ي')
    .replace(/ة/gu, 'ه')
    .replace(/ؤ/gu, 'و')
    .replace(/،/gu, ',')
    .replace(/؛/gu, ';')
    .replace(/؟/gu, '?')
    .replace(/[^\S\n]+/gu, ' ')
    .trim();
}

const numbersIn = (text: string) =>
  (text.match(/\d+(?:\.\d+)?/gu) ?? []).map((value) => String(Number(value)));

/** The sentences of a folded text. «2.5» is one number and ends none. */
const sentencesOf = (text: string) =>
  text
    .split(/(?<!\d)\.|\.(?!\d)|[?!;:\n]+/u)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence !== '');

// ── What is asked ───────────────────────────────────────────────────────────────────

const QUESTION_WORD = '(?:ماذا|ما|كم|ايهما|ايها|ايه|اي|متي|اين|كيف|لماذا|هل|علام|بماذا)';
const ASKS = new RegExp(`(?<![^\\s,(«"“])[وف]?${QUESTION_WORD}(?!\\p{L})`, 'gu');
const ASKS_WHO = /(?:^|,\s*)من(?=\s)/u;
const COMMANDS =
  /^[وف]?(?:احسب|اوجد|جد|حدد|اذكر|اختر|اكمل|عين|استنتج|فسر|قارن|صف|وضح|اكتب|علل)(?!\p{L})/u;
/** «كل ما», «مثل ما», «ما سبق»: this «ما» asks nothing. */
const NO_QUESTION_AFTER = /(?<!\p{L})(?:كل|عند|بين|الي|حسب|وفق|مثل|اذا|في|علي|عن|من|قدر|او)\s$/u;
const NO_QUESTION_BEFORE = /^[وف]?ما\s+(?:سبق|يلي|ياتي|ذكر)(?!\p{L})/u;
const CONDITION = '(?<!\\p{L})[وف]?(?:اذا|لو|عندما|حيث|علما|بما|لان|بفرض)(?!\\p{L})';
const IS_CONDITIONAL = new RegExp(CONDITION, 'u');
/** «في درس الميل»: where the question stands, never what it asks. */
const PLACE = new RegExp(
  `(?<!\\p{L})(?:في|ضمن|خلال|حسب|بحسب|وفق|من)\\s+(?:هذا\\s+)?(?:ال)?(?:درس|موضوع|وحده|فصل|باب|سياق)(?!\\p{L})[^,?]*?(?=$|[,?]|\\s${QUESTION_WORD}(?!\\p{L}))`,
  'gu',
);

/** «احسب: 5 + 7», with numbers and signs alone after it: this colon parts no sentence. */
const BEFORE_NUMBERS =
  /(?<=(?<!\p{L})(?:احسب|اوجد|جد|اكمل|(?:ال)?ناتج|(?:ال)?فراغ|(?:احسب|اوجد|جد|ناتج)\s+ما\s+(?:يلي|ياتي))\s*):(?=\s*[^\p{L}?!;:\n]*\d[^\p{L}?!;:\n]*(?:[?!;\n]|$))\s*/gu;
/** «5 + 7 =» and «5 + 7 = □»: numbers and signs alone, and no result. */
const OPEN_NUMBERS = /^[^\p{L}=]*\d[^\p{L}=]*=[\s⋯□()[\]]*$/u;

/** One thing a stem asks. */
interface Asked {
  /** From its question word on, without the lesson it says it stands in. */
  request: string;
  /** Its own clause, with what stands before the question word and without a condition. */
  clause: string;
}

function questionAt(sentence: string): number {
  for (const found of sentence.matchAll(ASKS)) {
    const at = found.index;
    if (
      !NO_QUESTION_AFTER.test(sentence.slice(0, at)) &&
      !NO_QUESTION_BEFORE.test(sentence.slice(at))
    )
      return at;
  }
  return sentence.search(ASKS_WHO);
}

/**
 * What a folded stem asks, apart from the sentences it only quotes. A stem that asks in no word
 * listed here is a statement to complete: its last sentence is what it asks.
 */
function askedIn(stem: string): Asked[] {
  const sentences = sentencesOf(stem.replace(BEFORE_NUMBERS, ' '));
  const asking = sentences.filter(
    (sentence) =>
      questionAt(sentence) >= 0 ||
      COMMANDS.test(sentence) ||
      sentence.includes('⋯') ||
      OPEN_NUMBERS.test(sentence),
  );
  return (asking.length > 0 ? asking : sentences.slice(-1)).map((sentence) => {
    const at = Math.max(0, questionAt(sentence));
    const before = sentence.slice(0, at);
    return {
      // A condition is a part of what is asked: «إذا توازى مستقيمان، فماذا …؟».
      request: (IS_CONDITIONAL.test(before) ? sentence : sentence.slice(at))
        .replace(PLACE, ' ')
        .trim(),
      clause: sentence
        .slice(before.lastIndexOf(',') + 1)
        .replace(new RegExp(`${CONDITION}.*$`, 'u'), '')
        .trim(),
    };
  });
}

// ── What its words say ──────────────────────────────────────────────────────────────

/** Words of any question. They say nothing of what it is about. */
const FRAME = new Set(
  [
    'ما ماذا كم اي ايه ايهما ايها من متي اين كيف لماذا هل علام بماذا مما فيما',
    'هو هي هما هم هذا هذه ذلك تلك كان كانت كانا كانتا لكل كل بعض جميع نفس نفسه نفسها',
    'في علي الي عن مع بين عند حول ضمن خلال حسب بحسب وفق ضوء او ام ان لا ليس ليست غير فقط به بها له لها لهما منهما منها منه عنه عنها عليه فيه فيها',
    'الذي التي اللذان اللتان اللذين اللتين اذا لو عندما حيث علما بما لان ثم قد كما ايضا دايما ابدا',
    'احسب اوجد جد حدد اذكر اختر اكمل عين استنتج فسر قارن صف وضح اكتب علل',
    'علاقه نوع سبب تعريف معني مقصود خاصيه خصايص نتيجه استنتاج وصف حكم عباره عبارات جمله جمل اجابه اجابات جواب سوال خيار بديل صواب صحيح صحيحه خطا خاطي خاطيه',
    'مثال فكره رييسه رييسيه رييسي اهم اهميه اساسي اساسيه هدف موضوع عنوان درس مفهوم قاعده قانون نظريه شرط شروط حاله وجه شبه اختلاف تفسير دليل اسم مصطلح فايده',
    'عدد قيمه مقدار ناتج حاصل يساوي تساوي يبلغ تبلغ اكبر اصغر اكثر اقل اول اخر ممكن يمكن واحد واحده',
    'فراغ التالي التاليه الاتي الاتيه السابق السابقه المذكور المذكوره سبق ياتي يلي',
  ]
    .join(' ')
    .split(' '),
);
/** Words of a plain calculation beside its numbers. */
const CALCULATES =
  /^(?:جمع|مجموع|طرح|ضرب|قسمه|فرق|عمليه|زايد|ناقص|مضروب|مضروبا|مقسوم|مقسوما|عددين|عددان|اعداد)$/u;
/** Mathematics in words a passage may not print: such a question may well be right. */
const MATHEMATICS =
  /^(?:(?:خط|خطا|خطي|خطين|خطان|خطوط|حاد|حاده|دال|داله|دوال|مدي|مجال|قوه|اس|حل|حلول|قطر|جيب|ظل)$|(?:رقم|ارقام|اعداد|مجموع|فرق|ضرب|قسمه|جمع|طرح|معادل|متباين|متغير|ثابت|نسب|كسر|كسور|جذر|تربيع|مستقيم|زاوي|زوايا|مثلث|مربع|مستطيل|مضلع|داير|دواير|قطع|شعاع|اشعه|محيط|مساح|حجم|طول|اطوال|عرض|ارتفاع|قياس|مساف|نقط|نقاط|احداث|محور|محاور|مستوي|بياني|تمثيل|رسم|شكل|اشكال|ميل|ميول|انحدار|مقطع|توازي|متوازي|تعامد|متعامد|عمودي|تقاطع|متقاطع|تلاق|تطابق|متطابق|تشابه|متشابه|تماثل|متماثل|قايم|منفرج|افقي|راسي|درج|راديان|احتمال|متوسط|وسيط|منوال|برهان|معدل|تغير|اتجاه|موجب|سالب|صفر|تساوي|متساوي|ضلع|اضلاع|راس|رووس|متتام|متكامل|متمم|مكمل|متجاور|متقابل|هندس|جبر|رياضي|حساب|تقدير|تقريب|ترتيب|نمط|انماط|متتابع|متسلسل|اقتران|تحويل|انعكاس|ازاحه|دوران|تمدد|مصفوف|متجه))/u;

const SUFFIX = /(?:يهما|تهما|هما|تها|ها|هم|تان|تين|ان|ين|ون|ات|يه|ته|ه|ا|ي|ت)$/u;
/** A word with and without the letters Arabic joins to it. */
function formsOf(word: string): string[] {
  const forms = new Set([word]);
  const add = (form: string, least: number) => {
    if (form.length >= least) forms.add(form);
  };
  add(word.replace(/^[وف]?(?:بال|كال|لل|ال)/u, ''), 2);
  for (const form of [...forms]) add(form.replace(/^[وفبكل]/u, ''), 3);
  for (const form of [...forms]) add(form.replace(/^[يتن]/u, ''), 4);
  for (const form of [...forms]) add(form.replace(SUFFIX, ''), 3);
  return [...forms];
}

const wordsIn = (text: string) => text.match(/[\u0621-\u064A]{2,}/gu) ?? [];
// A conjunction can introduce a two-letter question word («فأي», «فما»).
// formsOf retains three letters to avoid stripping a real noun.
const isFrame = (word: string) =>
  /^[وف](?:اي|ما|هل|كم|من)$/u.test(word) || formsOf(word).some((form) => FRAME.has(form));
/** What a text is about: its Arabic words but those of any question. */
const contentOf = (text: string) => wordsIn(text).filter((word) => !isFrame(word));
const sameWord = (one: string, other: string) => {
  const others = formsOf(other);
  return formsOf(one).some((form) =>
    others.some(
      (own) =>
        own === form ||
        (form.length >= 4 && own.includes(form)) ||
        (own.length >= 4 && form.includes(own)),
    ),
  );
};
const isIn = (word: string, words: readonly string[]) =>
  words.some((other) => sameWord(word, other));

/** Distinct lesson terms shared with a live explanation. Ignore generic question wording. */
export function teachingOverlap(passage: string, spoken: string): number {
  const source = folded(passage);
  const live = folded(spoken);
  const words = contentOf(live);
  const terms = [...new Set(contentOf(source))].filter((word) => isIn(word, words));
  const notation = new Set(live.match(/[a-z]+|\d+(?:\.\d+)?/gu));
  const symbols = [...new Set(source.match(/[a-z]+|\d+(?:\.\d+)?/gu))].filter((t) =>
    notation.has(t),
  );
  return terms.length + symbols.length;
}

/** A thing's name, and no verb: «يحدث» and «نستفيد» name nothing foreign. */
const isNoun = (word: string) => /^[وف]?(?:بال|كال|لل|ال)/u.test(word) || !/^[يتن]/u.test(word);
/** «ما نوعهما؟», «هل هذا صحيح؟»: what it is about stands before it. */
const POINTS_BACK =
  /(?<!\p{L})[وفبكل]?(?:هذا|هذه|ذلك|تلك|هاتان|هاتين|هذان|هذين|السابق|السابقه|المذكور|المذكوره|سبق)(?!\p{L})/u;
const PRONOUN = /^\p{L}{2,}(?:هما|هم|ها)$/u;

/** A number, a sign of an operation and another number. */
const OPERATION = /\d\s*\)?\s*[+\-×*÷/]\s*\(?\s*-?\d/u;

const calculates = (word: string) => formsOf(word).some((form) => CALCULATES.test(form));

/** The place left for a result: «5 + 7 = ؟», «5 + 7 = كم», «⋯ = 5 + 7». It is no equation. */
const OPEN_RESULT =
  /^(?:اكمل\s+(?:الفراغ\s+)?)?[\s⋯□()[\]]*=|=[\s⋯□()[\]]*(?:كم|ماذا|ما)?[\s⋯□()[\]]*$/gu;
/** «5 + 7 يساوي كم؟»: what is calculated stands before the question word. */
const ASKS_RESULT =
  /^(?:كم|ماذا|ما)(?:\s+(?:هو\s+)?(?:[يت]ساوي|(?:ال)?(?:ناتج|قيمه|جواب)(?:ه|ها)?))?$/u;

/** Small numbers in words. «خمسة عشر» and «خمسة وعشرون» are not read. */
const NUMBER_WORDS = [
  'صفر',
  'واحد|واحده',
  'اثنان|اثنين|اثنتان|اثنتين',
  'ثلاث|ثلاثه',
  'اربع|اربعه',
  'خمس|خمسه',
  'ست|سته',
  'سبع|سبعه',
  'ثمان|ثماني|ثمانيه',
  'تسع|تسعه',
  'عشره',
].map(
  (words) => new RegExp(`(?<!\\p{L})([وب]?)(?:${words})(?!\\p{L}|\\s+عشر|\\s+و\\p{L}+ون)`, 'gu'),
);
const withDigits = (text: string) =>
  NUMBER_WORDS.reduce((read, words, value) => read.replace(words, `$1 ${value} `), text);

/** A bare calculation, on a value that the passages do not print. */
function isForeignCalculation(request: string, printed: string): boolean {
  const words = wordsIn(request);
  const isOperation =
    OPERATION.test(request) || (numbersIn(request).length >= 2 && words.some(calculates));
  if (!isOperation || /[A-Za-z=<>≤≥∠△√°]/u.test(request)) return false;
  if (words.some((word) => !isFrame(word) && !calculates(word))) return false;
  const given = new Set(numbersIn(printed));
  return numbersIn(request).some((value) => !given.has(value));
}

/** A request about a thing that the passages never name, and that is no mathematics either. */
function isUnrelated(asked: Asked, source: string): boolean {
  const read = (text: string) => withDigits(text.replace(OPEN_RESULT, ' ')).trim();
  const request = read(asked.request);
  const printed = withDigits(source);
  const calculation = ASKS_RESULT.test(asked.request)
    ? read(asked.clause.replace(PLACE, ' ').trim())
    : request;
  if (isForeignCalculation(calculation, printed)) return true;
  // A formula or another language is not read here.
  if (/[A-Za-z=<>≤≥∠△√°]/u.test(request) || POINTS_BACK.test(request)) return false;
  const [first] = contentOf(request).filter(isNoun);
  // Its first name leans on what stands before it: «ما لونها؟».
  if (first === undefined || PRONOUN.test(first)) return false;
  const known = wordsIn(source);
  // «صفر» in words is mathematics too, so the words are read as they were written.
  return !contentOf(asked.request).some(
    (word) =>
      calculates(word) || formsOf(word).some((form) => MATHEMATICS.test(form)) || isIn(word, known),
  );
}

// ── What a question does to a printed value ─────────────────────────────────────────

/** A word with what Arabic joins before it, or without its article. */
const said = (core: string) =>
  new RegExp(`(?<!\\p{L})[وف]?(?:بال|لل|ال|[بلك])?(?:${core})(?!\\p{L})`, 'u');
/** «نصف قياس …»: a part of what stands after it. «النصف» and «أي ربع» are none. */
const partOf = (core: string) =>
  new RegExp(`(?<!\\p{L})(?<!(?:اي|كيف|ان|في)\\s)[وف]?[بل]?(?:${core})(?!\\p{L})`, 'u');
/** What a power or a root is taken of. «مربع» alone is a shape. */
const OF_VALUE = '(?:ال)?(?:قياس|عدد|قيمه|ناتج|ميل|طول|مقدار|مسافه)';

/**
 * What a question can ask of a value instead of the value itself, and every way a source may
 * say that it already is that.
 */
const CHANGES: ReadonlyArray<{ asks: RegExp; states: RegExp }> = [
  {
    asks: partOf(
      'نصف(?:ه|ها|هما|ي|ا)?(?!\\s+(?:ال)?(?:قطر|قطري|قطره|قطرها|مستقيم|دايره|كره)(?!\\p{L}))',
    ),
    states: /نصف|(?<!\d)1\/2(?!\d)|0\.5(?!\d)/u,
  },
  { asks: partOf('ثلث(?:ا|ي|ه|ها)?'), states: /ثلث|\/3(?!\d)/u },
  {
    asks: partOf('ربع(?:ه|ها)?(?!\\s+(?:ال)?(?:دايره|دوره))|ارباع'),
    states: /ربع|ارباع|\/4(?!\d)|0\.25(?!\d)/u,
  },
  {
    asks: said('ضعف(?:ا|ي|ه|ها)?|اضعاف|مثلي|(?:ثلاثه|اربعه|خمسه|سته|\\d+)\\s+امثال'),
    states: /ضعف|اضعاف|مثلي|امثال|مرات|مرتين|مره|×/u,
  },
  { asks: said('متمم(?:ه|ا|ته|تها|تهما)?'), states: /متمم|متتام/u },
  { asks: said('مكمل(?:ه|ا|ته|تها|تهما)?'), states: /مكمل|متكامل/u },
  {
    asks: said('مجموع(?:ها|هما|هم|ي)?|(?:ناتج|حاصل)\\s+(?:ال)?جمع'),
    states: /مجموع|جمع|معا(?!\p{L})|قياسات|قياسيهما|قياسهما|قياسي(?!\p{L})|\+/u,
  },
  {
    asks: said('فرق|(?:ناتج|حاصل)\\s+(?:ال)?طرح'),
    states: /فرق|طرح|[يت]زيد|زياده|[يت]نقص|نقصان|اكبر|اصغر|اكثر|اقل|اعلي|ادني|-/u,
  },
  { asks: said('(?:ناتج|حاصل)\\s+(?:ال)?ضرب(?:هما|ها|ه)?'), states: /ضرب|×/u },
  { asks: said('(?:ناتج|حاصل|خارج)\\s+(?:ال)?قسمه'), states: /قسم|÷|\/|نسبه/u },
  { asks: partOf(`مربع\\s+${OF_VALUE}`), states: /مربع|تربيع|\^\s*2/u },
  { asks: partOf(`مكعب\\s+${OF_VALUE}`), states: /مكعب|تكعيب|\^\s*3/u },
  {
    asks: said(`جذر\\s+(?:تربيعي|التربيعي|تكعيبي|التكعيبي|${OF_VALUE})`),
    states: /جذر|جذور|√|تربيع|مربع|تكعيب|مكعب/u,
  },
  { asks: said('مقلوب(?:ه|ها)?|نظير(?:ه|ها)?\\s+(?:ال)?ضربي'), states: /مقلوب|ضربي/u },
  { asks: said('معكوس(?:ه|ها)?|نظير(?:ه|ها)?\\s+(?:ال)?جمعي'), states: /معكوس|جمعي|عكس/u },
];

/** «تزيد على القائمة بـ 10»: a value that far from the printed one. */
const MOVES =
  /(?<!\p{L})(?:[يت]زيد|[يت]نقص|[يت]قل|اكبر|اصغر|اقل|اكثر)\s+(?:عن|علي|من)\s+\p{L}[^,?]*?\sب(?:مقدار)?\s*-?\d/u;
const COMPARES = /[يت]زيد|[يت]نقص|[يت]قل|اكبر|اصغر|اقل|اكثر/u;

/** The units of one kind. A value printed in one of them is another number in the next. */
const UNITS: ReadonlyArray<ReadonlyArray<{ word: string; printed?: RegExp }>> = [
  [
    { word: 'درجه|درجات|تقدير\\s+(?:ال)?ستيني', printed: /°/u },
    { word: 'راديان|تقدير\\s+(?:ال)?دايري' },
  ],
  [
    { word: 'ملم|مليمتر|مليمترات', printed: /\d\s*مم(?!\p{L})/u },
    { word: 'سم|سنتيمتر|سنتيمترات|سنتمتر|سنتمترات' },
    { word: 'متر|مترا|امتار', printed: /\d\s*م(?!\p{L})/u },
    { word: 'كيلومتر|كيلومترا|كيلومترات', printed: /\d\s*كم(?!\p{L})/u },
  ],
  [
    { word: 'ثانيه|ثواني|ثوان' },
    { word: 'دقيقه|دقايق' },
    { word: 'ساعه|ساعات' },
    { word: 'يوم|يوما|ايام' },
  ],
  [
    { word: 'جرام|جراما|جرامات|غرام|غراما|غرامات', printed: /\d\s*(?:جم|غم)(?!\p{L})/u },
    {
      word: 'كيلوجرام|كيلوجراما|كيلوجرامات|كيلوغرام|كيلوغراما|كيلوغرامات',
      printed: /\d\s*(?:كجم|كغم)(?!\p{L})/u,
    },
  ],
];

/** The fact gives its value in one unit, and the question wants it in another. */
function asksOtherUnit(clause: string, fact: string): boolean {
  return UNITS.some((kind) => {
    const isPrinted = ({ word, printed }: (typeof kind)[number]) =>
      said(word).test(fact) || printed?.test(fact) === true;
    return (
      kind.some(isPrinted) &&
      kind.some(
        (unit) =>
          !isPrinted(unit) &&
          new RegExp(
            `(?<!\\p{L})(?:ب(?:وحده\\s+)?(?:ال)?|كم\\s+)(?:${unit.word})(?!\\p{L})`,
            'u',
          ).test(clause),
      )
    );
  });
}

/** Quantities of one thing that are never each other. */
const QUANTITIES: ReadonlyArray<{ asked: string; printed: RegExp }> = [
  { asked: 'ميل(?:ه|ها)?', printed: /(?<!\p{L})(?:[وف]?[بلك]?ال|لل|[وفبلك])?ميل|انحدار/u },
  { asked: 'مقطع(?:ه|ها)?', printed: /مقطع|[يت]قطع/u },
  { asked: 'مساحه|مساحته|مساحتها', printed: /مساح/u },
  { asked: 'محيط(?:ه|ها)?', printed: /محيط/u },
  { asked: 'حجم(?:ه|ها)?', printed: /حجم/u },
  { asked: 'وسيط(?:ه|ها)?', printed: /وسيط/u },
  { asked: 'منوال(?:ه|ها)?', printed: /منوال/u },
];
function asksOtherQuantity(clause: string, fact: string): boolean {
  const asked = QUANTITIES.find((quantity) =>
    new RegExp(
      `^[وف]?(?:(?:ما|كم|احسب|اوجد|جد|حدد)\\s+)?(?:(?:هو|هي|يبلغ|تبلغ|يساوي|تساوي|قيمه|مقدار)\\s+)?(?:ال)?(?:${quantity.asked})(?!\\p{L})`,
      'u',
    ).test(clause),
  );
  return (
    asked !== undefined &&
    !asked.printed.test(fact) &&
    QUANTITIES.some((quantity) => quantity.printed.test(fact))
  );
}

/** «نسبة أ إلى ب»: the words of each side that the other has not. */
function ratioIn(text: string): { of: string[]; to: string[] } | null {
  const [, of, to] = /(?<!\p{L})(?:ال)?نسبه\s+([^,]+?)\s+الي\s+([^,]+)/u.exec(text) ?? [];
  if (of === undefined || to === undefined) return null;
  const [left, right] = [contentOf(of), contentOf(to)];
  return {
    of: left.filter((word) => !isIn(word, right)),
    to: right.filter((word) => !isIn(word, left)),
  };
}
function turnsRatio(clause: string, sources: readonly string[]): boolean {
  const asked = ratioIn(clause);
  if (!asked || asked.of.length === 0 || asked.to.length === 0) return false;
  const meets = (some: readonly string[], others: readonly string[]) =>
    some.some((word) => isIn(word, others));
  const ratios = sources.flatMap((source) => ratioIn(source) ?? []);
  return (
    ratios.some(({ of, to }) => meets(asked.of, to) && meets(asked.to, of)) &&
    !ratios.some(({ of, to }) => meets(asked.of, of) && meets(asked.to, to))
  );
}

/**
 * Whether the clause asks for a value made from the printed one. What the source says itself is
 * no change: «متممة الزاوية 30° قياسها 60°» may be asked with «متممة». Another sentence of the
 * unit counts only when it prints the same value and speaks of all the question speaks of.
 */
function asksChanged(clause: string, fact: string, unit: readonly string[]): boolean {
  // «الزاوية التي نصف قياسها 45°» asks for the angle, and not for the half.
  const head = clause.replace(
    /(?<!\p{L})(?:الذي|التي|اللذان|اللتان|اللذين|اللتين)(?!\p{L}).*$/u,
    '',
  );
  const values = numbersIn(fact);
  const isStated = (states: RegExp) =>
    states.test(fact) ||
    unit.some(
      (sentence) =>
        states.test(sentence) &&
        numbersIn(sentence).some((value) => values.includes(value)) &&
        contentOf(head).every((word) => isIn(word, wordsIn(sentence))),
    );
  return (
    CHANGES.some(({ asks, states }) => asks.test(head) && !isStated(states)) ||
    (MOVES.test(clause) && !COMPARES.test(fact))
  );
}

// ── The two judgements ──────────────────────────────────────────────────────────────

/**
 * The question certainly asks something else than the fact states: a half, a double, a
 * complement, a sum or another value made from the printed one, the same in another unit,
 * another quantity, a ratio turned round, or an unrelated request put after a quoted sentence.
 *
 * `fact` is the sentence that states the fact (`BookFact.sentence`), never its value alone: a
 * value says nothing of what it belongs to.
 */
export function factConflict(stem: string, fact: string, unitText = ''): boolean {
  const printed = folded(fact);
  const unit = folded(unitText);
  const sentences = sentencesOf(unit);
  return askedIn(folded(stem)).some(
    (asked) =>
      (/(?:ناقص|انقاص|طرحنا|نطرح|اضفنا|اضافه|زدنا|زياده)\s+(?:منها?\s+|اليها?\s+)?(?:\d|عشر|خمس|ثلاث|اربع|ست|سبع|ثمان|تسع)/u.test(
        asked.request,
      ) &&
        !unit.includes(asked.request)) ||
      asksChanged(asked.clause, printed, sentences) ||
      asksOtherUnit(asked.clause, printed) ||
      asksOtherQuantity(asked.clause, printed) ||
      turnsRatio(asked.clause, [printed, ...sentences]) ||
      isUnrelated(asked, `${printed}\n${unit}`),
  );
}

/**
 * The same for a conceptual question and the passages it was authorized on: what it requests,
 * without any sentence it quotes and the lesson it says it stands in, is nothing they speak of,
 * or is a bare calculation on values they do not give.
 */
export function conceptConflict(stem: string, passages: readonly string[]): boolean {
  const printed = folded(passages.join('\n'));
  return askedIn(folded(stem)).some((asked) => {
    const at = questionAt(asked.request);
    if (
      at > 0 &&
      IS_CONDITIONAL.test(asked.request.slice(0, at)) &&
      isUnrelated({ ...asked, request: asked.request.slice(at) }, printed)
    )
      return true;
    return isUnrelated(asked, printed);
  });
}
