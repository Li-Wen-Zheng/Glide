/**
 * 官网演示用的《傲慢与偏见》第七章节选（公版书，Jane Austen）。
 *
 * 书页、查词、AI、朗读、复习五个演示共用同一份文本与词条，
 * 这样「在划词区加入复习的词，会真的出现在复习区」这类跨章节体验才成立。
 */

export const BOOK = {
  title: 'Pride and Prejudice',
  author: 'Jane Austen',
  chapter: 'A note for Miss Bennet',
  chapterNo: 'CHAPTER VII',
  short: 'Pride and Prejudice · 第七章',
}

export const PARAGRAPHS: Record<string, string> = {
  p1: '“Miss Elizabeth Bennet!” repeated Miss Bingley. “I am all astonishment. How long has she been such a favourite? and pray when am I to wish you joy?”',
  p2: '“That is exactly the question which I expected you to ask. A lady’s imagination is very rapid; it jumps from admiration to love, from love to matrimony, in a moment. I knew you would be wishing me joy.”',
  p3: '“Nay, if you are so serious about it, I shall consider the matter as absolutely settled. You will have a charming mother-in-law, indeed, and of course she will be always at Pemberley with you.”',
  p4: 'He listened to her with perfect indifference, while she chose to entertain herself in this manner; and as his composure convinced her that all was safe, her wit flowed along.',
  p5: 'MR. BENNET’S property consisted almost entirely in an estate of two thousand a year, which, unfortunately for his daughters, was entailed, in default of heirs male, on a distant relation; and their mother’s fortune, though ample for her situation in life, could but ill supply the deficiency of his.',
  p6: 'She had a sister married to a Mr. Philips, who had been a clerk to their father and succeeded him in the business, and a brother settled in London in a respectable line of trade.',
  p7: 'The village of Longbourn was only one mile from Meryton; a most convenient distance for the young ladies, who were usually tempted thither three or four times a week, to pay their duty to their aunt, and to a milliner’s shop just over the way.',
  p8: 'Their visits to Mrs. Philips were now productive of the most interesting intelligence. Every day added something to their knowledge of the officers’ names and connections.',
  p9: 'They could talk of nothing but officers; and Mr. Bingley’s large fortune, the mention of which gave animation to their mother, was worthless in their eyes when opposed to the regimentals of an ensign.',
  p10: 'After listening one morning to their effusions on this subject, Mr. Bennet coolly observed,—',
  p11: '“From all that I can collect by your manner of talking, you must be two of the silliest girls in the country. I have suspected it some time, but I am now convinced.”',
  p12: 'Catherine was disconcerted, and made no answer; but Lydia, with perfect indifference, continued to express her admiration of Captain Carter.',
  p13: '“I am astonished, my dear,” said Mrs. Bennet, “that you should be so ready to think your own children silly.”',
  p14: '“If my children are silly, I must hope to be always sensible of it.”',
  p15: '“Yes; but as it happens, they are all of them very clever.”',
  p16: '“This is the only point, I flatter myself, on which we do not agree. I had hoped that our sentiments coincided in every particular.”',
  p17: '“My dear Mr. Bennet, you must not expect such girls to have the sense of their father and mother. When they get to our age, I dare say they will not think about officers any more than we do.”',
  p18: '“Mamma,” cried Lydia, “my aunt says that Colonel Forster and Captain Carter do not go so often to Miss Watson’s as they did when they first came.”',
  p19: 'Mrs. Bennet was prevented replying by the entrance of the footman with a note for Miss Bennet; it came from Netherfield, and the servant waited for an answer. Mrs. Bennet’s eyes sparkled with pleasure, and she was eagerly calling out, while her daughter read,—',
}

export type Spread = {
  left: string[]
  right: string[]
  rightHead?: boolean
  leftNo: string
  rightNo: string
}

export const SPREADS: Spread[] = [
  {
    left: ['p1', 'p2', 'p3', 'p4'],
    right: ['p5', 'p6', 'p7'],
    rightHead: true,
    leftNo: '第 3 页',
    rightNo: '第 4 页',
  },
  {
    left: ['p8', 'p9', 'p10', 'p11'],
    right: ['p12', 'p13', 'p14', 'p15'],
    leftNo: '第 5 页',
    rightNo: '第 6 页',
  },
  {
    left: ['p16', 'p17', 'p18'],
    right: ['p19'],
    leftNo: '第 7 页',
    rightNo: '第 8 页',
  },
]

export const LOOKUP_PARAGRAPHS = ['p1', 'p2', 'p3', 'p5', 'p7']

export const ALL_PARAGRAPH_IDS = Object.keys(PARAGRAPHS)

/* ------------------------------------------------------------------ */
/* 词典                                                                */
/* ------------------------------------------------------------------ */

export type Sense = { pos: string; cn: string }

export type DictEntry = {
  lemma: string
  phonetic: string
  senses: Sense[]
  freqRank?: number
  personal?: string
}

export const DICT: Record<string, DictEntry> = {
  miss: { lemma: 'miss', phonetic: '/mɪs/', senses: [{ pos: '名', cn: '小姐（用于未婚女子姓氏前）' }], freqRank: 512 },
  repeated: { lemma: 'repeat', phonetic: '/rɪˈpiːt/', senses: [{ pos: '动', cn: '重复；复述' }], freqRank: 2109 },
  astonishment: { lemma: 'astonishment', phonetic: '/əˈstɑːnɪʃmənt/', senses: [{ pos: '名', cn: '惊讶；惊愕' }], freqRank: 14206 },
  favourite: { lemma: 'favourite', phonetic: '/ˈfeɪvərɪt/', senses: [{ pos: '名', cn: '特别喜爱的人（或物）' }, { pos: '形', cn: '特别受喜爱的' }], freqRank: 3902 },
  pray: { lemma: 'pray', phonetic: '/preɪ/', senses: [{ pos: '动', cn: '请；恳求' }, { pos: '动', cn: '祈祷' }], freqRank: 6903 },
  joy: { lemma: 'joy', phonetic: '/dʒɔɪ/', senses: [{ pos: '名', cn: '喜悦；高兴' }], freqRank: 2674 },
  question: { lemma: 'question', phonetic: '/ˈkwestʃən/', senses: [{ pos: '名', cn: '问题；疑问' }, { pos: '动', cn: '询问；质疑' }], freqRank: 604 },
  expected: { lemma: 'expect', phonetic: '/ɪkˈspekt/', senses: [{ pos: '动', cn: '预料；期待' }], freqRank: 1310 },
  lady: { lemma: 'lady', phonetic: '/ˈleɪdi/', senses: [{ pos: '名', cn: '女士；淑女' }, { pos: '名', cn: '夫人；小姐（尊称）' }], freqRank: 1209 },
  imagination: { lemma: 'imagination', phonetic: '/ɪˌmædʒɪˈneɪʃn/', senses: [{ pos: '名', cn: '想象力；想象' }], freqRank: 3146 },
  rapid: { lemma: 'rapid', phonetic: '/ˈræpɪd/', senses: [{ pos: '形', cn: '迅速的；快速的' }], freqRank: 5481 },
  jumps: { lemma: 'jump', phonetic: '/dʒʌmp/', senses: [{ pos: '动', cn: '跳跃；猛然移动' }, { pos: '动', cn: '（话题）突然转变' }], freqRank: 3088 },
  admiration: { lemma: 'admiration', phonetic: '/ˌædməˈreɪʃn/', senses: [{ pos: '名', cn: '钦佩；仰慕' }], freqRank: 7192 },
  love: { lemma: 'love', phonetic: '/lʌv/', senses: [{ pos: '名', cn: '爱；爱情' }, { pos: '动', cn: '爱；热爱' }], freqRank: 381 },
  matrimony: {
    lemma: 'matrimony',
    phonetic: '/ˈmætrɪˌmoʊni/',
    senses: [
      { pos: '名', cn: '婚姻；结合' },
      { pos: '名', cn: '婚礼；婚礼仪式' },
    ],
    freqRank: 17288,
  },
  moment: { lemma: 'moment', phonetic: '/ˈmoʊmənt/', senses: [{ pos: '名', cn: '片刻；瞬间' }], freqRank: 428 },
  wishing: { lemma: 'wish', phonetic: '/wɪʃ/', senses: [{ pos: '动', cn: '希望；祝愿' }, { pos: '名', cn: '愿望' }], freqRank: 4521 },
  serious: { lemma: 'serious', phonetic: '/ˈsɪriəs/', senses: [{ pos: '形', cn: '严肃的；认真的' }, { pos: '形', cn: '严重的' }], freqRank: 2741 },
  settled: { lemma: 'settle', phonetic: '/ˈsetl/', senses: [{ pos: '动', cn: '解决；安顿' }, { pos: '动', cn: '定居' }], freqRank: 3811 },
  charming: { lemma: 'charming', phonetic: '/ˈtʃɑːrmɪŋ/', senses: [{ pos: '形', cn: '迷人的；有魅力的' }], freqRank: 5120 },
  mother: { lemma: 'mother', phonetic: '/ˈmʌðər/', senses: [{ pos: '名', cn: '母亲；妈妈' }], freqRank: 509 },
  indifference: { lemma: 'indifference', phonetic: '/ɪnˈdɪfrəns/', senses: [{ pos: '名', cn: '漠不关心；冷淡' }], freqRank: 9876 },
  composure: { lemma: 'composure', phonetic: '/kəmˈpoʊʒər/', senses: [{ pos: '名', cn: '镇静；沉着' }], freqRank: 22184 },
  safe: { lemma: 'safe', phonetic: '/seɪf/', senses: [{ pos: '形', cn: '安全的；平安的' }], freqRank: 2011 },
  wit: { lemma: 'wit', phonetic: '/wɪt/', senses: [{ pos: '名', cn: '机智；风趣' }, { pos: '名', cn: '才思' }], freqRank: 5410 },
  property: { lemma: 'property', phonetic: '/ˈprɑːpərti/', senses: [{ pos: '名', cn: '财产；地产' }, { pos: '名', cn: '性质；属性' }], freqRank: 2640 },
  estate: { lemma: 'estate', phonetic: '/ɪˈsteɪt/', senses: [{ pos: '名', cn: '庄园；地产' }, { pos: '名', cn: '遗产' }], freqRank: 3311 },
  thousand: { lemma: 'thousand', phonetic: '/ˈθaʊznd/', senses: [{ pos: '数', cn: '一千' }], freqRank: 1520 },
  unfortunately: { lemma: 'unfortunately', phonetic: '/ʌnˈfɔːrtʃənətli/', senses: [{ pos: '副', cn: '不幸地；遗憾地' }], freqRank: 4807 },
  daughters: { lemma: 'daughter', phonetic: '/ˈdɔːtər/', senses: [{ pos: '名', cn: '女儿' }], freqRank: 2311 },
  entailed: { lemma: 'entail', phonetic: '/ɪnˈteɪl/', senses: [{ pos: '动', cn: '限定继承；使必要' }], freqRank: 28733 },
  default: { lemma: 'default', phonetic: '/dɪˈfɔːlt/', senses: [{ pos: '名', cn: '默认；缺乏' }, { pos: '名', cn: '违约' }], freqRank: 6122 },
  heirs: { lemma: 'heir', phonetic: '/er/', senses: [{ pos: '名', cn: '继承人' }], freqRank: 8740 },
  distant: { lemma: 'distant', phonetic: '/ˈdɪstənt/', senses: [{ pos: '形', cn: '遥远的；疏远的' }], freqRank: 3603 },
  relation: { lemma: 'relation', phonetic: '/rɪˈleɪʃn/', senses: [{ pos: '名', cn: '亲戚；关系' }], freqRank: 2871 },
  fortune: { lemma: 'fortune', phonetic: '/ˈfɔːrtʃən/', senses: [{ pos: '名', cn: '财产；运气' }], freqRank: 2188 },
  ample: { lemma: 'ample', phonetic: '/ˈæmpl/', senses: [{ pos: '形', cn: '充足的；宽敞的' }], freqRank: 12680 },
  supply: { lemma: 'supply', phonetic: '/səˈplaɪ/', senses: [{ pos: '动', cn: '供给；补充' }, { pos: '名', cn: '供应' }], freqRank: 2410 },
  deficiency: { lemma: 'deficiency', phonetic: '/dɪˈfɪʃnsi/', senses: [{ pos: '名', cn: '缺乏；不足' }], freqRank: 10121 },
  attorney: { lemma: 'attorney', phonetic: '/əˈtɜːrni/', senses: [{ pos: '名', cn: '律师；代理人' }], freqRank: 11302 },
  sister: { lemma: 'sister', phonetic: '/ˈsɪstər/', senses: [{ pos: '名', cn: '姐姐；妹妹' }], freqRank: 1105 },
  clerk: { lemma: 'clerk', phonetic: '/klɜːrk/', senses: [{ pos: '名', cn: '职员；文书' }], freqRank: 8420 },
  succeeded: { lemma: 'succeed', phonetic: '/səkˈsiːd/', senses: [{ pos: '动', cn: '接替；继任' }, { pos: '动', cn: '成功' }], freqRank: 1970 },
  respectable: { lemma: 'respectable', phonetic: '/rɪˈspektəbl/', senses: [{ pos: '形', cn: '体面的；可敬的' }], freqRank: 8962 },
  line: { lemma: 'line', phonetic: '/laɪn/', senses: [{ pos: '名', cn: '行业；路线；行' }], freqRank: 1740 },
  trade: { lemma: 'trade', phonetic: '/treɪd/', senses: [{ pos: '名', cn: '生意；贸易' }], freqRank: 4903 },
  village: { lemma: 'village', phonetic: '/ˈvɪlɪdʒ/', senses: [{ pos: '名', cn: '村庄；村子' }], freqRank: 4210 },
  mile: { lemma: 'mile', phonetic: '/maɪl/', senses: [{ pos: '名', cn: '英里' }], freqRank: 2980 },
  convenient: { lemma: 'convenient', phonetic: '/kənˈviːniənt/', senses: [{ pos: '形', cn: '方便的；便利的' }], freqRank: 6305 },
  distance: { lemma: 'distance', phonetic: '/ˈdɪstəns/', senses: [{ pos: '名', cn: '距离；间隔' }], freqRank: 2087 },
  young: { lemma: 'young', phonetic: '/jʌŋ/', senses: [{ pos: '形', cn: '年轻的；幼小的' }], freqRank: 232 },
  usually: { lemma: 'usually', phonetic: '/ˈjuːʒuəli/', senses: [{ pos: '副', cn: '通常；经常' }], freqRank: 1877 },
  tempted: {
    lemma: 'tempt',
    phonetic: '/tempt/',
    senses: [{ pos: '动', cn: '诱使；吸引' }, { pos: '动', cn: '怂恿' }],
    freqRank: 8412,
  },
  thither: { lemma: 'thither', phonetic: '/ˈðɪðər/', senses: [{ pos: '副', cn: '到那里；向那边' }], freqRank: 30560 },
  times: { lemma: 'time', phonetic: '/taɪm/', senses: [{ pos: '名', cn: '次；倍；时间' }], freqRank: 68 },
  week: { lemma: 'week', phonetic: '/wiːk/', senses: [{ pos: '名', cn: '星期；周' }], freqRank: 663 },
  pay: { lemma: 'pay', phonetic: '/peɪ/', senses: [{ pos: '动', cn: '支付；给予' }], freqRank: 1080 },
  duty: { lemma: 'duty', phonetic: '/ˈduːti/', senses: [{ pos: '名', cn: '责任；义务；本分' }], freqRank: 3120 },
  aunt: { lemma: 'aunt', phonetic: '/ænt/', senses: [{ pos: '名', cn: '姑妈；姨妈；舅妈' }], freqRank: 5502 },
  milliner: {
    lemma: 'milliner',
    phonetic: '/ˈmɪlɪnər/',
    senses: [{ pos: '名', cn: '女帽商；女帽制造者' }],
    freqRank: 41235,
    personal: '做女帽的人；本书里指街角那家女帽店。',
  },
  shop: { lemma: 'shop', phonetic: '/ʃɑːp/', senses: [{ pos: '名', cn: '商店；店铺' }], freqRank: 1722 },
  officers: { lemma: 'officer', phonetic: '/ˈɑːfɪsər/', senses: [{ pos: '名', cn: '军官；官员' }], freqRank: 1940 },
  animation: { lemma: 'animation', phonetic: '/ˌænɪˈmeɪʃn/', senses: [{ pos: '名', cn: '活力；生气' }, { pos: '名', cn: '动画' }], freqRank: 12022 },
  silly: { lemma: 'silly', phonetic: '/ˈsɪli/', senses: [{ pos: '形', cn: '愚蠢的；傻的' }], freqRank: 4605 },
  sensible: { lemma: 'sensible', phonetic: '/ˈsensəbl/', senses: [{ pos: '形', cn: '明智的；通情达理的' }], freqRank: 4302 },
  sentiments: { lemma: 'sentiment', phonetic: '/ˈsentɪmənt/', senses: [{ pos: '名', cn: '感情；观点' }], freqRank: 7102 },
  note: { lemma: 'note', phonetic: '/noʊt/', senses: [{ pos: '名', cn: '便条；笔记' }, { pos: '动', cn: '注意到' }], freqRank: 1810 },
  servant: { lemma: 'servant', phonetic: '/ˈsɜːrvənt/', senses: [{ pos: '名', cn: '仆人；佣人' }], freqRank: 4830 },
  pleasure: { lemma: 'pleasure', phonetic: '/ˈpleʒər/', senses: [{ pos: '名', cn: '愉快；乐趣' }], freqRank: 2440 },
  daughter: { lemma: 'daughter', phonetic: '/ˈdɔːtər/', senses: [{ pos: '名', cn: '女儿' }], freqRank: 2311 },
}

/** 有些不规则词形直接给一份映射，避免启发式切错 */
export const INFLECTIONS: Record<string, string> = {
  tempted: 'tempted',
  ladies: 'lady',
  daughters: 'daughters',
  mothers: 'mother',
  'mother-in-law': 'mother',
  officers: 'officers',
  sentiments: 'sentiments',
  heirs: 'heirs',
}

export function normalizeWord(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[’']s$/u, '')
    .replace(/^[^a-z]+/u, '')
    .replace(/[^a-z-]+$/u, '')
}

/** 词形 → 词条：先查原形，再按常见屈折规则退一步 */
export function resolveEntry(raw: string): DictEntry | null {
  const word = normalizeWord(raw)
  if (!word) return null
  if (DICT[word]) return DICT[word]
  const mapped = INFLECTIONS[word]
  if (mapped && DICT[mapped]) return DICT[mapped]

  const candidates = [
    word.replace(/ies$/u, 'y'),
    word.replace(/ied$/u, 'y'),
    word.replace(/es$/u, ''),
    word.replace(/s$/u, ''),
    word.replace(/ed$/u, ''),
    word.replace(/ed$/u, 'e'),
    word.replace(/ing$/u, ''),
    word.replace(/ing$/u, 'e'),
    word.replace(/ly$/u, ''),
  ]
  for (const candidate of candidates) {
    if (candidate !== word && DICT[candidate]) return DICT[candidate]
  }
  return null
}

/* ------------------------------------------------------------------ */
/* 本书出现位置                                                        */
/* ------------------------------------------------------------------ */

export type Occurrence = { chapter: string; text: string; demo?: boolean }

/** 只收录演示中真正会点开的几个词的全书出现位置；其余词按演示文本现算 */
const EXTRA_OCCURRENCES: Record<string, Occurrence[]> = {
  matrimony: [
    {
      chapter: '第 19 章',
      text: '“My reasons for marrying are, first, that I think it a right thing for every clergyman in easy circumstances to set the example of matrimony in his parish…”',
    },
    {
      chapter: '第 19 章',
      text: '“Thus much for my general intention in favour of matrimony; it remains to be told why my views were directed to Longbourn instead of my own neighbourhood…”',
    },
    {
      chapter: '第 19 章',
      text: '“Without thinking highly either of men or of matrimony, marriage had always been her object: it was the only honourable provision for well-educated young women of small fortune…”',
    },
    {
      chapter: '第 19 章',
      text: '“She had always felt that Charlotte’s opinion of matrimony was not exactly like her own…”',
    },
    {
      chapter: '第 55 章',
      text: '“I did not know before that I had two daughters on the brink of matrimony. Let me congratulate you on a very important conquest.”',
    },
  ],
}

/** 生成一个词条在文本里可能出现的屈折形式（只覆盖常见规则） */
function surfaceForms(lemma: string): string[] {
  const forms = new Set([lemma])
  forms.add(`${lemma}s`)
  forms.add(`${lemma}es`)
  forms.add(`${lemma}ed`)
  forms.add(`${lemma}d`)
  forms.add(`${lemma}ing`)
  if (lemma.endsWith('e')) {
    forms.add(`${lemma.slice(0, -1)}ed`)
    forms.add(`${lemma.slice(0, -1)}ing`)
  }
  if (lemma.endsWith('y')) {
    forms.add(`${lemma.slice(0, -1)}ies`)
    forms.add(`${lemma.slice(0, -1)}ied`)
  }
  return [...forms].sort((a, b) => b.length - a.length)
}

function demoOccurrences(word: string): Occurrence[] {
  const pattern = surfaceForms(word)
    .map((form) => form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')
  const re = new RegExp(`\\b(?:${pattern})\\b`, 'i')
  const out: Occurrence[] = []
  Object.values(PARAGRAPHS).forEach((text) => {
    for (const sentence of text.split(/(?<=[.!?…”])\s+(?=[A-Z“])/u)) {
      if (re.test(sentence)) out.push({ chapter: '第 7 章', text: sentence, demo: true })
    }
  })
  return out
}

export function occurrencesFor(raw: string): Occurrence[] {
  const entry = resolveEntry(raw)
  if (!entry) return []
  const base = demoOccurrences(entry.lemma)
  const extras = EXTRA_OCCURRENCES[entry.lemma] ?? []
  return [...base, ...extras]
}

export function occurrencesCount(raw: string): number {
  return occurrencesFor(raw).length
}

/** 拼出完整段落（句子级检索、朗读都用同一份） */
export function paragraphText(ids: string[]): string {
  return ids.map((id) => PARAGRAPHS[id]).join(' ')
}

/* ------------------------------------------------------------------ */
/* 复习卡                                                              */
/* ------------------------------------------------------------------ */

export type ReviewCardData = {
  id: string
  kind: 'word' | 'sentence'
  label: string
  word: string
  phonetic?: string
  contextBefore?: string
  hit?: string
  contextAfter?: string
  sentence?: string
  gloss: string
  translation: string
  source: string
  tags?: string[]
}

export const REVIEW_CARDS: ReviewCardData[] = [
  {
    id: 'tempted',
    kind: 'word',
    label: '单词',
    word: 'tempted',
    phonetic: '/tempt/',
    contextBefore: 'The young ladies were usually ',
    hit: 'tempted',
    contextAfter: ' thither three or four times a week.',
    gloss: 'v. 诱使；吸引',
    translation: '年轻的小姐们通常每周被吸引去那儿三四次。',
    source: 'Pride and Prejudice · 第七章',
    tags: ['新卡'],
  },
  {
    id: 'matrimony',
    kind: 'word',
    label: '单词',
    word: 'matrimony',
    phonetic: '/ˈmætrɪˌmoʊni/',
    contextBefore: 'A lady’s imagination is very rapid; it jumps from admiration to love, from love to ',
    hit: 'matrimony',
    contextAfter: ', in a moment.',
    gloss: 'n. 婚姻；结合',
    translation: '……一瞬间就从仰慕跳到爱情，又从爱情跳到婚姻。',
    source: 'Pride and Prejudice · 第七章',
    tags: ['新卡'],
  },
  {
    id: 'composure',
    kind: 'word',
    label: '单词',
    word: 'composure',
    phonetic: '/kəmˈpoʊʒər/',
    contextBefore: 'as his ',
    hit: 'composure',
    contextAfter: ' convinced her that all was safe, her wit flowed along.',
    gloss: 'n. 镇静；沉着',
    translation: '他的镇定让她相信一切都安然无恙，于是她的话又流畅起来。',
    source: 'Pride and Prejudice · 第七章',
    tags: ['学习中'],
  },
  {
    id: 'sentence-1',
    kind: 'sentence',
    label: '句子',
    word: '句子',
    sentence:
      'A lady’s imagination is very rapid; it jumps from admiration to love, from love to matrimony, in a moment.',
    gloss: '句卡 · 原句精读',
    translation: '女士的想象力总是跑得飞快，一瞬间就从仰慕跳到爱情，又从爱情跳到婚姻。',
    source: 'Pride and Prejudice · 第七章',
    tags: ['句卡'],
  },
  {
    id: 'imagination',
    kind: 'word',
    label: '单词',
    word: 'imagination',
    phonetic: '/ɪˌmædʒɪˈneɪʃn/',
    contextBefore: 'A lady’s ',
    hit: 'imagination',
    contextAfter: ' is very rapid; it jumps from admiration to love…',
    gloss: 'n. 想象力；想象',
    translation: '女士的想象力总是跑得飞快……',
    source: 'Pride and Prejudice · 第七章',
    tags: ['学习中'],
  },
  {
    id: 'sentence-2',
    kind: 'sentence',
    label: '句子',
    word: '句子',
    sentence:
      'The village of Longbourn was only one mile from Meryton; a most convenient distance for the young ladies.',
    gloss: '句卡 · 原句精读',
    translation: '朗博恩村离梅里顿只有一英里；对年轻的小姐们来说，这是个再方便不过的距离。',
    source: 'Pride and Prejudice · 第七章',
    tags: ['句卡'],
  },
]

export function cardFromAdded(word: string): ReviewCardData {
  const entry = resolveEntry(word)
  const paragraph =
    Object.values(PARAGRAPHS).find((text) => new RegExp(`\\b${word}\\b`, 'i').test(text)) ?? ''
  const sentences = paragraph.split(/(?<=[.!?…”])\s+(?=[A-Z“])/u)
  const sentence =
    sentences.find((text) => new RegExp(`\\b${word}\\b`, 'i').test(text)) ?? paragraph
  const hitAt = Math.max(0, sentence.toLowerCase().indexOf(word.toLowerCase()))
  return {
    id: `added-${word}`,
    kind: 'word',
    label: '单词',
    word,
    phonetic: entry?.phonetic,
    contextBefore: sentence.slice(0, hitAt),
    hit: sentence.slice(hitAt, hitAt + word.length),
    contextAfter: sentence.slice(hitAt + word.length),
    gloss: entry ? `${entry.senses[0].pos}. ${entry.senses[0].cn}` : '刚收进复习的词',
    translation: '来自刚才划词的那一页。',
    source: 'Pride and Prejudice · 第七章',
    tags: ['刚加入'],
  }
}

/* ------------------------------------------------------------------ */
/* AI 演示                                                             */
/* ------------------------------------------------------------------ */

export const AI_QUOTE =
  'A lady’s imagination is very rapid; it jumps from admiration to love, from love to matrimony, in a moment.'

export type AiTemplate = 'close' | 'backbone' | 'word'

export const AI_TEMPLATES: Array<{ id: AiTemplate; label: string; hint: string }> = [
  { id: 'close', label: '逐句精读', hint: '翻译 → 结构 → 逐词' },
  { id: 'backbone', label: '拆分句子主干', hint: '先抓住骨架' },
  { id: 'word', label: '一词多义', hint: 'matrimony 在这句里' },
]

export const AI_FOLLOW_UPS = [
  {
    q: '为什么这里用 very rapid 而不是 so fast？',
    a: 'rapid 更偏「过程推进得快」，常与 imagination、change、growth 这类抽象名词搭配；fast 更口语，多指速度本身。这里用 rapid，是在评价「想象力的跳跃过程」，语气也更书面。',
  },
  {
    q: '把这句话再直译一遍',
    a: '一位女士的想象力非常迅速；它在一瞬间就从仰慕跳到爱情，又从爱情跳到婚姻。',
  },
]

export const AI_CACHE_NOTE = '答案按 prompt hash 缓存在本地；同一个词、同一段上下文，第二次打开不用再等。'
