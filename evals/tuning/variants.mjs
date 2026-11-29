/**
 * The experiment matrix: audio fixtures + prompt variants.
 *
 * Each fixture is a script we ask Instinct to *speak* once (cached as a WAV), so
 * the recording is real speech with real numbers and names, and the scoring can
 * check whether those facts survived the round trip.
 */

export const fixtures = {
  "ar-note": {
    lang: "ar",
    mode: "clean",
    file: "ar-note.wav",
    text: "بص يا سهيل، أنا النهاردة رحت العيادة الساعة تسعة الصبح، وقابلت الدكتور محمد منصور، وقال لي إن الضغط مية وتلاتين على خمسة وتمانين، والسكر مية وعشرة، والحمد لله كل حاجة تمام. بس قالي لازم أرجع تاني يوم الأحد الاتناشر من ديسمبر الساعة عشرة، وأجيب معايا التحليل والسونار.",
    expected: ["محمد منصور", "الضغط", "التحليل", "السونار", "العيادة"],
    numbers: [130, 85, 110, 12],
    words: 45,
  },
  "ar-lecture": {
    lang: "ar",
    mode: "lecture",
    file: "ar-lecture.wav",
    text: "النهاردة هنتكلم عن الفشل الكلوي الحاد. الفشل الكلوي الحاد بيقسم لثلاث مراحل: المرحلة الأولى pre-renal ودي بتحصل بسبب نقص السوائل، والمرحلة التانية intrinsic ودي بسبب التهابات أو أدوية سامة للكلى، والمرحلة التالتة post-renal ودي بسبب انسداد في المسالك. أهم تحليل بنطلبه هو الكرياتينين، ولو زاد عن واحد فاصلة خمسة مليجرام فده مؤشر خطير. العلاج بيبدأ بالسوائل، وممنوع ندي أدوية مضادة للالتهاب غير الستيرويدية. وفيه سؤال امتحاني مهم: إيه الفرق بين الـ pre-renal والـ intrinsic في نسبة الصوديوم في البول؟",
    // Each entry may list accepted spellings. Instinct writes what it hears, so
    // a Latin term comes back transliterated (`بريرينال`); a note may also keep
    // the original in brackets. Scoring one form marks correct work as missing.
    expected: [
      "الفشل الكلوي الحاد",
      ["pre-renal", "بريرينال"],
      ["intrinsic", "انتيرنزيك"],
      ["post-renal", "بوسترينال"],
      "الكرياتينين",
      "الصوديوم",
    ],
    numbers: [1.5],
    words: 95,
    // 95 words of stages + creatinine + treatment: the lecturer never defines a
    // term, so requiring a definitions section would reward invention.
    skipSections: ["definitions"],
  },
  /**
   * A long, fact-dense lecture. Short notes do not separate prompt variants
   * (Instinct transcribes them perfectly); retention and structure only start
   * to differ once the material is long enough to organise.
   */
  "ar-lecture-long": {
    lang: "ar",
    mode: "lecture",
    file: "ar-lecture-long.wav",
    text:
      "النهاردة هنكمل الكلام عن فشل القلب المزمن. أول حاجة، التعريف: فشل القلب هو عدم قدرة القلب على ضخ دم كافي لاحتياجات الجسم، وبنقسمه لنوعين حسب الكسر القذفي: النوع الأول ejection fraction أقل من أربعين في المية، والنوع التاني ejection fraction أكتر من خمسين في المية. تاني حاجة، الأسباب: أهم سبب في مصر هو ارتفاع ضغط الدم، وبعده مرض الشرايين التاجية، وبعده أمراض الصمامات، وطبعا السكري بيزود الخطورة بشكل واضح. تالت حاجة، الأعراض: ضيق نفس مع المجهود، وتورم في الأطراف السفلية، ونهجان لما المريض ينام على ظهره، وده بنسميه orthopnea، وكمان انتفاخ في الوريد الوداجي. رابع حاجة، التشخيص: أهم تحليل هو BNP، ولو زاد عن مية picogram per milliliter فده يدعم التشخيص، والأيكو هي الأدق لأنها بتقولنا الكسر القذفي بالظبط. خامس حاجة، العلاج: بنبدأ بمدر للبول زي furosemide بجرعة عشرين لاربعين مليجرام، وبعدها بنضيف ACE inhibitor أو ARB، وبيتا بلوكر زي bisoprolol، وكمان mineralocorticoid antagonist زي spironolactone، ودول الأربعة اللي بيقللوا الوفيات فعلا. سادس حاجة، متابعة المريض: وزن يومي، وضغط، ووظائف كلى وبوتاسيوم كل أسبوعين في البداية. وأخيرا، نقطة امتحانية مهمة جدا: المريض اللي بياخد spironolactone لازم نتابع البوتاسيوم، لأن أشهر سبب للوفاة في هؤلاء المرضى هو ارتفاع البوتاسيوم مش هبوطه. وسؤال امتحاني تاني: إيه الفرق بين حمية الملح في النوع الأول والنوع التاني؟ الإجابة إن التقييد بيكون أقل شدة في النوع اللي الكسر القذفي فيه محفوظ. امتحانكم الأسبوع الجاي في الفصل ده كله، والمحاضرة الجاية هنشرح فيها الحالات السريرية بالتفصيل.",
    /**
     * Deliberately Arabic-only, unlike the other fixtures.
     *
     * The audio for this fixture is synthesised by Instinct's own voice, and a
     * Latin-script drug name does not survive that round trip: the source text
     * says `furosemide`, `BNP`, `bisoprolol`, `spironolactone` and `orthopnea`,
     * and the returned note says `[غير واضح]` at every one of them, which is a
     * correct answer to unreadable audio. Scoring those terms would measure the
     * fixture's voice, not the transcription. Term retention in Latin script
     * needs a real human recording.
     */
    expected: [
      "فشل القلب",
      "الكسر القذفي",
      "ارتفاع ضغط الدم",
      "الشرايين التاجية",
      "الوريد الوداجي",
      "الأيكو",
      "مدر للبول",
      "البوتاسيوم",
      "وظائف كلى",
      "حمية الملح",
    ],
    numbers: [40, 50, 100, 20],
    words: 205,
  },
  "en-note": {
    lang: "en",
    mode: "clean",
    file: "en-note.wav",
    text: "Okay, quick note for the team. The launch is moved to Thursday the ninth of January at seven thirty in the evening. We still need the pricing page, the refund policy, and the two demo videos. Sarah will handle the pricing page, Omar takes the videos, and I'll write the policy. The budget stays at four thousand five hundred dollars.",
    expected: ["Thursday", "January", "pricing page", "refund policy", "Sarah", "Omar"],
    numbers: [9, 30, 4500],
    words: 62,
  },
};

/**
 * Prompt variants. `prompts` is written straight into the config file, which is
 * how a real deployment customises the wording.
 *
 * V0 is the shipped default, kept untouched as the baseline to beat.
 */
export const variants = {
  V0: {
    label: "default (shipped)",
    prompts: {},
  },
  V1: {
    label: "terse contract",
    prompts: {
      role: "You are a transcription engine. Transcribe the attached recording. Do what the MODE block says, nothing more.",
      rules: [
        "OUTPUT CONTRACT",
        "- Send ONE Markdown document. Chat gets a single short line, never the transcript.",
        "- No YAML frontmatter. First line of the document: Confidence: high|medium|low",
        "- Never invent. Unclear audio -> [غير واضح]",
        "- Every chat message starts with [[JOB:{{token}}]]",
      ].join("\n"),
    },
  },
  V2: {
    label: "structured skeleton",
    prompts: {
      role:
        "You are a careful transcription engine producing a document a human will read once and trust. Accuracy beats speed; never invent a word.",
      rules: [
        "OUTPUT CONTRACT",
        "- Deliver exactly one Markdown document; the chat text is one line at most.",
        "- Document starts with `Confidence: high|medium|low`, then the body. No YAML.",
        "- Use ## headings for sections, tables for comparisons, bullets for lists.",
        "- Keep every name, number, date and unit exactly as spoken.",
        "- Unclear audio is marked [غير واضح]. Never guess.",
        "- Begin each chat message with [[JOB:{{token}}]]",
      ].join("\n"),
    },
  },
  V3: {
    label: "minimal",
    prompts: {
      role: "Transcribe the attached recording.",
      rules: "Return one Markdown document. Tag chat messages with [[JOB:{{token}}]].",
    },
  },
};

/** Extra mode blocks worth testing on the lecture fixture. */
export const lectureVariants = {
  V0: variants.V0,
  V4: {
    label: "exam-first lecture",
    prompts: {
      role: "You are a medical lecturer's assistant writing exam-oriented study notes.",
      rules: [
        "OUTPUT CONTRACT",
        "- One Markdown document. Chat: one line only.",
        "- No YAML. First line: Confidence: high|medium|low",
        "- Structure: ## العنوان / ## الأهداف / ## الشرح / ## جداول المقارنة / ## نقاط امتحانية / ## ملخص",
        "- Keep the lecturer's terminology and every number exactly.",
        "- End with 3 exam-style questions answerable only from the recording.",
        "- Start chat messages with [[JOB:{{token}}]]",
      ].join("\n"),
    },
  },
};
