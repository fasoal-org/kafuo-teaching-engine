import { describe, expect, it } from 'vitest';
import { teacherSpeech } from '@/lib/server/speech/book-readings';
import { formalPassages, whiteboardRegisterDrift } from '@/lib/server/speech/whiteboard-saudi';
import { boardSpeechCue } from '@/lib/server/teaching-package/whiteboard-episode/participation-speech';
import { saudiSpeechPatch } from '@/lib/server/teaching-package/whiteboard-episode/writer-repair';

/**
 * P4-T06. The teaching-move exemplars of the approved plan (section 11.6), each as the
 * sentences a writer would emit, inside the units a real episode puts around it. The
 * existing register meter judges them unchanged. No dialect word is added to satisfy
 * it: an exemplar that flags is reworded, and the rewording is the text kept here.
 */

// Two solution lines with no spoken marker, as a worked step usually reads.
const neutral = ['قياس الزاوية واحد يساوي خمسين درجة.', 'نكتب النتيجة تحت الشكل مباشرة.'];

const readings = {
  inequality:
    'لأي عددين حقيقيين إيه وبي، يكون إيه أكبر من بي إذا وفقط إذا وجد عدد حقيقي موجب سي بحيث إيه يساوي بي زائد سي.',
  transitive: 'إذا كان إيه أصغر من بي، وبي أصغر من سي، فإن إيه أصغر من سي.',
  addition: 'إذا كان إيه أكبر من بي، فإن إيه زائد سي أكبر من بي زائد سي.',
  slopeIntercept:
    'صيغة الميل والمقطع لمعادلة المستقيم هي واي يساوي إم إكس زائد بي، حيث إم الميل وبي المقطع الصادي.',
  congruence: 'يتطابق مضلعان إذا وفقط إذا كانت عناصرهما المتناظرة متطابقة.',
};

type Exemplar = { id: string; before?: string[]; units: string[] };

const transitivity = [
  'نجرّبها بأرقام: اثنين أصغر من ثلاثة، وثلاثة أصغر من خمسة.',
  'الثلاثة هي اللي ربطت بينهم.',
  'فنقدر نقول مباشرة: اثنين أصغر من خمسة.',
];

const exemplars: Exemplar[] = [
  {
    id: '1 opening',
    units: [
      'السلام عليكم ورحمة الله.',
      'درسنا اليوم: المتباينات في المثلث.',
      'شوفوا هالغرفة: المصمّم حاط الطاولتين واللوحة على شكل مثلث، وعنده شرط على زواياه.',
      'كيف نتأكد من شرط زي هذا من المعطيات؟',
      'هذا اللي بنتعلمه اليوم: نقارن زوايا المثلث وأضلاعه.',
    ],
  },
  {
    id: '2 a difficult definition',
    units: [
      'تذكرون علامتَي أكبر من وأصغر من؟',
      'اليوم بندقّق في معنى أكبر من.',
      'التعريف شكله طويل شوي.',
      'بنقراه كامل، وبعدين نفكّه حبة حبة.',
      readings.inequality,
      // Reworded: the meaning is asked, then given, so a split reading does not flag.
      'نفكّه: وش معنى إيه أكبر من بي؟ معناها إن إيه تساوي بي زائد عدد موجب.',
      'والعكس صحيح.',
    ],
  },
  {
    id: '3 a new symbol',
    units: [
      'حرف الإم قدّام الزاوية معناه قياس.',
      'الزاوية نفسها شكل، وقياسها عدد.',
      'والمتباينة تقارن أعداد، عشان كذا نكتب الإم دايم.',
      'والواحد والاثنين والثلاثة هنا أسماء للزوايا، مو قياساتها.',
    ],
  },
  { id: '4 simplifying a property', before: [readings.transitive], units: transitivity },
  {
    id: '5 asking for a prediction',
    before: [readings.addition],
    units: [
      'خمسة أكبر من اثنين.',
      'لو زدنا ثلاثة على الطرفين، يصير عندنا ثمانية وخمسة.',
      'قبل ما أكتبها: أي واحد أكبر؟',
      'ثمانية أكبر من خمسة.',
      'نفس الاتجاه.',
      'إذا جمعنا نفس العدد على الطرفين، اتجاه المتباينة ما يتغيّر.',
    ],
  },
  {
    // Reworded: the last line asks why the construction is possible before saying it.
    id: '6 why a step is needed',
    units: [
      'المعطى مقارنة بين ضلعين، والمطلوب مقارنة بين زاويتين.',
      'والأدوات اللي معنا لمقارنة الزوايا ثنتين: زاويتي القاعدة في المثلث المتطابق الضلعين، والزاوية الخارجية.',
      'فنصنع مثلث متطابق الضلعين داخل الشكل: ناخذ على الضلع إيه بي نقطة دي، بحيث بي دي يساوي بي سي.',
      'وهذا ممكن، ليش؟ لأن إيه بي أطول من بي سي.',
    ],
  },
  {
    id: '7 a possible confusion',
    units: [
      'خلّونا نتأكد من شي: الضلع المقابل للزاوية هو اللي قدّامها، وما يمرّ برأسها.',
      'والضلعين اللي يكوّنون الزاوية، ولا واحد منهم مقابل لها.',
    ],
  },
  {
    id: '8 an independent attempt',
    units: [
      'دوركم الحين، وخذوا وقتكم: اكتبوا زوايا المثلث إيه بي سي مرتبة من الأصغر إلى الأكبر.',
      'الأطوال مكتوبة على الشكل.',
    ],
  },
  {
    // Reworded: the plan's draft had five sentences in a row with no spoken marker.
    id: '9 a difficult proof',
    units: [
      'البرهان ثلاث خطوات، وكل خطوة لها سبب.',
      'قياس الزاوية بي سي إيه أكبر من قياس اثنين، لأن اثنين جزء منها.',
      'وقياس اثنين يساوي قياس واحد، عشان هم زاويتي قاعدة.',
      'وقياس واحد أكبر من قياس الزاوية إيه، لأن واحد خارجية للمثلث إيه دي سي.',
      'نربطهم بالتعدّي، وش يطلع معنا؟',
      'قياس الزاوية بي سي إيه أكبر من قياس الزاوية إيه.',
    ],
  },
  {
    id: '10 a playful observation',
    before: [readings.transitive, ...transitivity],
    units: ['والثلاثة؟ ربطت بين الاثنين والخمسة وخلّصت شغلها.'],
  },
  {
    id: '11 a callback',
    units: [
      'شكل هالمعادلة شفناه اليوم: واحد يساوي الثاني زائد مقدار موجب.',
      'وبالتعريف اللي في الصندوق، الأول أكبر.',
      'والزاوية اثنين هنا مثل الثلاثة قبل شوي: تربط وتخلّص شغلها.',
    ],
  },
  {
    id: '12 the conclusion',
    units: [
      'نرجع للغرفة اللي بدأنا فيها.',
      'الحين نقدر نتأكد من شرط المصمّم من المعطيات.',
      'اللي أخذناه اليوم: الزاوية الخارجية أكبر من كل داخلية بعيدة عنها، والضلع الأطول قدّامه الزاوية الأكبر، والعكس.',
      'بالتوفيق.',
    ],
  },
  {
    // Reworded: with the formal reading counted, five units passed with no spoken marker.
    id: '13 a definition by formula',
    units: [
      'شوفوا عرض الشركة: فيه مبلغ ثابت تدفعه كل شهر، ومبلغ يزيد مع كل دقيقة.',
      'وش المعادلة اللي تجمع المبلغين؟',
      readings.slopeIntercept,
      'يعني إم هو معدّل الزيادة مع كل دقيقة، وبي هو المبلغ الثابت اللي تدفعه كل شهر.',
    ],
  },
  {
    // Reworded: the last line now asks before it answers.
    id: '14 congruence',
    units: [
      'تذكرون التناظر: كل رأس له نظيره.',
      readings.congruence,
      'يعني تحت تناظر واحد: كل ضلع يطابق نظيره، وكل زاوية تطابق نظيرتها.',
      'ولو ركّبنا واحد على الثاني بدون تكبير ولا تصغير، وش يصير؟ ينطبقون.',
    ],
  },
];

// The profile's own classroom examples in the writer instructions.
const instructionExamples = [
  'التعريف شكله طويل شوي، بنقراه كامل وبعدين نفكّه حبة حبة.',
  'قبل ما أكتبها: أي واحد أكبر؟',
  'والثلاثة؟ ربطت بين الاثنين والخمسة وخلّصت شغلها.',
  'المحيط هو المسافة حول الشكل. طيب، أنا لفيت حول الملعب وتعبت، وآخرتها تقولون لي احسب المساحة؟ عطوني فرصة أدخل أول! اللي مشيته وش يمثّل؟ المحيط.',
  'وش يسوي العازل؟ يبطّئ انتقال الحرارة. لو يوقفها تمامًا، كان قهوتي من أمس للحين تحرق لساني! يعني بتبرد، بس على مهلها.',
  'تعبنا ندور على إكس، ويوم لقيناه قلنا له ارجع مكانك! ليه؟ نبي نعوّض بالقيمة اللي طلعت لنا ونشوف، يطلع لنا نفس العدد في الطرفين؟',
  'ليش نطرح ثلاثة من الطرفين؟ عشان تظل المعادلة متوازنة.',
];

const flagged = (units: readonly string[]) => Array.from(formalPassages(units));

/** A writer may emit one sentence as two: split each unit once at its first clause break. */
const split = (units: readonly string[]) =>
  units.flatMap((unit) => {
    const at = unit.search(/[،:؟]\s/u);
    return at > 0 && at < unit.length - 2 ? [unit.slice(0, at + 1), unit.slice(at + 2)] : [unit];
  });

describe('teaching-move exemplars under the existing register meter', () => {
  it.each(exemplars)('$id does not flag on its own', ({ units }) => {
    expect(flagged(units)).toEqual([]);
  });

  it.each(exemplars)('$id does not flag inside its surrounding units', ({ before, units }) => {
    expect(flagged([...(before ?? []), ...units, ...neutral])).toEqual([]);
    expect(flagged([...neutral, ...(before ?? []), ...units])).toEqual([]);
  });

  it.each(exemplars)('$id does not flag when sentences are split', ({ before, units }) => {
    expect(flagged(split([...(before ?? []), ...units, ...neutral]))).toEqual([]);
  });

  it('keeps a verbatim reading followed by its explanation unflagged, counted or not', () => {
    const definition = exemplars[1]!.units;
    expect(flagged(definition)).toEqual([]);
    // The recognised reading is left out of the judged speech, as in generation.
    const speech = teacherSpeech(definition, [
      { id: 'unit', subtype: 'DEFINITION', text: readings.inequality },
    ]);
    expect(speech).toContain('');
    expect(flagged(speech)).toEqual([]);
    expect(flagged([...speech, ...neutral])).toEqual([]);
  });

  it('never needs a hold to be said, except the invitation that is given one', () => {
    // None of these lines is read as a spoken invitation to attempt or as a playback order.
    for (const { units } of exemplars)
      for (const unit of units) expect(boardSpeechCue(unit)).toBeUndefined();
    // The wording the board text reserves for a step that carries a hold.
    expect(boardSpeechCue('جرّبوا تحلّونها بنفسكم قبل ما نشوف الحل.')).toBe('attempt');
  });

  it('keeps the instruction examples of the profile unflagged', () => {
    for (const line of instructionExamples) {
      expect(boardSpeechCue(line)).toBeUndefined();
      expect(flagged([...neutral, line, ...neutral])).toEqual([]);
    }
    expect(flagged(instructionExamples)).toEqual([]);
    expect(flagged([...neutral, ...instructionExamples, ...neutral])).toEqual([]);
  });

  it('still flags the same reasoning written as formal narration', () => {
    expect(whiteboardRegisterDrift(formalProof)?.code).toBe('FORMAL_NARRATION');
  });
});

const formalProof = [
  'البرهان ثلاث خطوات، وكل خطوة لها سبب.',
  'قياس الزاوية بي سي إيه أكبر من قياس اثنين، وذلك لأن اثنين جزء منها.',
  'قياس اثنين يساوي قياس واحد، حيث إنهما زاويتا قاعدة.',
  'قياس واحد أكبر من قياس الزاوية إيه، لأن واحد زاوية خارجية للمثلث إيه دي سي.',
  'بالتالي قياس الزاوية بي سي إيه أكبر من قياس الزاوية إيه.',
];

describe('a repaired speech patch in the exemplar style', () => {
  const episode = JSON.stringify({
    type: 'whiteboard-episode',
    formatVersion: 1,
    program: {
      episodeId: 'episode',
      lang: 'ar-SA',
      title: 'برهان النظرية',
      steps: [
        {
          title: 'البرهان',
          say: formalProof.join(' '),
          sentences: formalProof.map((text, i) => ({ id: 's' + i, text })),
          ops: [{ op: 'write', x: 20, y: 40, text: 'm∠BCA > m∠A' }],
        },
      ],
    },
  });

  it('passes the patch checks and leaves no flagged window', () => {
    const patch = saudiSpeechPatch(episode, [])!;
    expect(patch).toBeDefined();
    const repaired = patch.apply(
      JSON.stringify({
        edits: [
          { index: 1, text: 'قياس الزاوية بي سي إيه أكبر من قياس اثنين، ليش؟ لأن اثنين جزء منها.' },
          { index: 2, text: 'وقياس اثنين يساوي قياس واحد، عشان هم زاويتي قاعدة.' },
          {
            index: 4,
            text: 'نربطهم بالتعدّي، وش يطلع معنا؟ قياس الزاوية بي سي إيه أكبر من قياس الزاوية إيه.',
          },
        ],
      }),
    );
    const sentences = (
      JSON.parse(repaired) as { program: { steps: { sentences: { text: string }[] }[] } }
    ).program.steps[0]!.sentences.map((sentence) => sentence.text);
    expect(sentences[0]).toBe(formalProof[0]);
    expect(flagged(sentences)).toEqual([]);
    expect(flagged([...neutral, ...sentences, ...neutral])).toEqual([]);
  });

  it('refuses a patch that changes a value while making the speech friendlier', () => {
    const patch = saudiSpeechPatch(episode, [])!;
    expect(() =>
      patch.apply(
        JSON.stringify({
          edits: [{ index: 2, text: 'وقياس اثنين يساوي قياس ثلاثة، عشان هم زاويتي قاعدة.' }],
        }),
      ),
    ).toThrow();
  });
});
