/**
 * Does a prompt talk about the thing a rule is for? Compared by shared words,
 * in any script: Intl.Segmenter finds the words of languages written without
 * spaces (Chinese, Japanese, Thai) as well as the ones written with them.
 */
const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });

// Words that carry grammar or politeness, not a subject. They appear in most
// prompts, so sharing one says nothing about what the prompt is about.
const STOP_WORDS = new Set(`
  the an to of in on for with by is are be it its this that these those when while then and or not no do does did can
  could should would will shall may might must always never use using make get set run you your my me we our us they
  their please help want need have has had from into about only just like also if but so as at before after than
  what which who how why where all any each every some there here
  le la les un une des du de et ou en dans pour par sur avec est sont ce cette ces il elle je tu nous vous pas ne que
  qui quand toujours jamais lors au aux mon ma mes votre vos
  der die das den dem des ein eine einen und oder nicht mit auf für von zu im ist sind wenn immer nie bitte ich du
  wir sie bei beim
  el los las una unos unas del al y con por para es son cuando siempre nunca no se su sus mi mis favor
  os um uma uns umas do da dos das e em no na nos nas com sem quando sempre nunca não ao aos meu minha seu sua
  bir bu şu ve veya ile için her zaman asla lütfen ne de mi mı olarak olan
  и в во на не но что как это для при по из от до за или если когда чтобы все всегда никогда нужно надо пожалуйста мы вы
  он она они его ее их мой ваш
  في من على إلى عن مع هذا هذه ذلك عند عندما أن إن لا ما كل أو ثم هو هي دائما أبدا يجب
  可以 需要 进行 一个 一些 这个 那个 我们 你们 他们 自己 什么 怎么 如何 为什么 因为 所以 如果 但是 然后 或者 以及 并且
  已经 还是 一下 一起 不要 不能 必须 应该 尽量 直接 时候
  時 場合 必要 今回 下さい
  할 때 하는 그리고 또는 항상 절대 해줘 해주세요 작업을
  เมื่อ ให้ ของ และ หรือ ที่ ใน เป็น ไม่ ต้อง การ
`.split(/\s+/).filter(Boolean));

const HAN_OR_KANA = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]+$/u;

/** One form for the spellings the same word takes: tests/test, 테스트를/테스트, التقرير/تقرير. Both sides go through it. */
function wordStem(word: string): string {
  if (/^[a-z]{4,}$/.test(word) && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word
    .replace(/^(\p{Script=Hangul}{2,}?)(?:에서|으로|[을를이가은는에의로와과도만])$/u, '$1')
    .replace(/^و?ال(?=\p{Script=Arabic}{3,}$)/u, '');
}

/** The words of a text that say what it is about. */
export function subjectWords(text: string): Set<string> {
  const words = new Set<string>();
  // Lower-casing the Turkish İ leaves a combining dot on the i, so İstemci would not equal istemci.
  const lowerCased = text.normalize('NFC').toLowerCase().replaceAll('i\u0307', 'i');
  for (const { segment: written, isWordLike } of segmenter.segment(lowerCased)) {
    if (!isWordLike) continue;
    // After segmenting: NFKC takes Thai vowels apart, and the segmenter then misses the word.
    const segment = written.normalize('NFKC');
    // `work_state` and `node.js` are one segment each. A person may type only a part of them.
    for (const part of new Set([segment, ...segment.split(/[._]/)])) {
      // A single letter, digit or character is too common to be a subject, and
      // a Japanese word written only in hiragana is nearly always grammar.
      if ([...part].length < 2 || STOP_WORDS.has(part)) continue;
      if (HAN_OR_KANA.test(part) && /^\p{Script=Hiragana}+$/u.test(part)) continue;
      words.add(wordStem(part));
    }
  }
  return words;
}

/**
 * How many subject words of `ruleText` the prompt shares, or 0 when that is not
 * enough to apply the rule. One shared word is not: "after" or "money" alone
 * pulled unrelated rules into prompts. It takes two, or every word of a trigger
 * that has only one.
 */
export function sharedSubjectWords(ruleText: string, promptWords: ReadonlySet<string>): number {
  const ruleWords = subjectWords(ruleText);
  let shared = 0;
  for (const word of ruleWords) if (promptWords.has(word)) shared++;
  return shared >= 2 || (shared === 1 && ruleWords.size === 1) ? shared : 0;
}
