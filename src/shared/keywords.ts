/**
 * Local keyword extraction. RAKE (Rapid Automatic Keyword Extraction) is used
 * instead of YAKE/TF-IDF because it needs no model, is deterministic, and works
 * on a single transcript. Per-segment TF-IDF for the assistant digest lives in
 * `digest.ts`.
 */

export const STOPWORDS = new Set([
  'a', 'about', 'above', 'after', 'again', 'against', 'all', 'am', 'an', 'and', 'any', 'are', 'aren',
  'as', 'at', 'be', 'because', 'been', 'before', 'being', 'below', 'between', 'both', 'but', 'by',
  'can', 'cannot', 'could', 'couldn', 'did', 'didn', 'do', 'does', 'doesn', 'doing', 'don', 'down',
  'during', 'each', 'few', 'for', 'from', 'further', 'had', 'hadn', 'has', 'hasn', 'have', 'haven',
  'having', 'he', 'her', 'here', 'hers', 'herself', 'him', 'himself', 'his', 'how', 'i', 'if', 'in',
  'into', 'is', 'isn', 'it', 'its', 'itself', 'just', 'let', 'me', 'more', 'most', 'mustn', 'my',
  'myself', 'no', 'nor', 'not', 'now', 'of', 'off', 'on', 'once', 'only', 'or', 'other', 'ought',
  'our', 'ours', 'ourselves', 'out', 'over', 'own', 'same', 'shan', 'she', 'should', 'shouldn',
  'so', 'some', 'such', 'than', 'that', 'the', 'their', 'theirs', 'them', 'themselves', 'then',
  'there', 'these', 'they', 'this', 'those', 'through', 'to', 'too', 'under', 'until', 'up', 'very',
  'was', 'wasn', 'we', 'were', 'weren', 'what', 'when', 'where', 'which', 'while', 'who', 'whom',
  'why', 'will', 'with', 'won', 'would', 'wouldn', 'you', 'your', 'yours', 'yourself', 'yourselves',
  'also', 'really', 'actually', 'basically', 'literally', 'like', 'get', 'got', 'go', 'going', 'goes',
  'one', 'two', 'three', 'thing', 'things', 'stuff', 'okay', 'ok', 'yeah', 'yes', 'right', 'well',
  'know', 'think', 'want', 'need', 'make', 'made', 'way', 'lot', 'much', 'many', 'good', 'great'
]);

const WORD_PATTERN = /[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu;

export function normalizeKeyword(value: string): string {
  return value
    .toLowerCase()
    .replace(/[’']s\b/g, '')
    .replace(/[^a-z0-9\s'-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Content words in order, with stopwords and punctuation removed. */
export function contentWords(text: string): string[] {
  const words = text.match(WORD_PATTERN) ?? [];
  return words
    .map(word => word.toLowerCase().replace(/^[-_']+|[-_']+$/g, ''))
    .filter(word => word.length > 1 && !STOPWORDS.has(word));
}

interface PhraseEntry {
  phrase: string;
  words: string[];
  hits: number;
  score: number;
}

function splitPhrases(text: string): string[][] {
  // Sentences/commas are separators just like stopwords for RAKE.
  const clauses = text
    .toLowerCase()
    .split(/[.!?;:,\n()[\]{}"“”«»/\\|]+/)
    .map(clause => clause.trim())
    .filter(Boolean);

  const phrases: string[][] = [];
  for (const clause of clauses) {
    let current: string[] = [];
    for (const raw of clause.split(/\s+/)) {
      const word = raw.replace(/^[^a-z0-9]+|[^a-z0-9'-]+$/g, '').replace(/[’']s$/, '');
      if (!word || word.length < 2 || STOPWORDS.has(word)) {
        if (current.length) phrases.push(current);
        current = [];
        continue;
      }
      current.push(word);
    }
    if (current.length) phrases.push(current);
  }
  return phrases;
}

/**
 * Score candidate phrases with RAKE. Returns normalized 0..1 scores sorted by
 * score, then alphabetically so repeated runs are identical.
 */
export function extractKeywords(text: string, limit = 12): Array<{ phrase: string; score: number }> {
  if (!text.trim() || limit <= 0) return [];
  const phrases = splitPhrases(text);
  if (!phrases.length) return [];

  const wordFrequency = new Map<string, number>();
  const wordDegree = new Map<string, number>();
  for (const words of phrases) {
    for (const word of words) {
      wordFrequency.set(word, (wordFrequency.get(word) ?? 0) + 1);
      wordDegree.set(word, (wordDegree.get(word) ?? 0) + Math.max(0, words.length - 1));
    }
  }

  const entries = new Map<string, PhraseEntry>();
  for (const words of phrases) {
    if (!words.length) continue;
    const phrase = words.join(' ');
    let score = 0;
    for (const word of words) {
      const frequency = wordFrequency.get(word) ?? 1;
      const degree = (wordDegree.get(word) ?? 0) + frequency;
      score += degree / frequency;
    }
    const existing = entries.get(phrase);
    if (existing) {
      existing.hits += 1;
      existing.score += score;
    } else {
      entries.set(phrase, { phrase, words: [...new Set(words)], hits: 1, score });
    }
  }

  const ranked = [...entries.values()].sort((a, b) =>
    b.score - a.score || b.words.length - a.words.length || a.phrase.localeCompare(b.phrase)
  );

  // Deduplicate phrases that are word-subset/superset of a stronger phrase.
  const kept: PhraseEntry[] = [];
  for (const entry of ranked) {
    if (entry.words.length === 0) continue;
    const near = kept.some(other => {
      const small = entry.words.length <= other.words.length ? entry.words : other.words;
      const large = small === entry.words ? other.words : entry.words;
      return small.every(word => large.includes(word));
    });
    if (!near) kept.push(entry);
    if (kept.length >= limit) break;
  }

  const top = kept.slice(0, limit);
  const max = Math.max(...top.map(entry => entry.score), 0.0001);
  return top
    .map(entry => ({ phrase: entry.phrase, score: entry.score / max }))
    .sort((a, b) => b.score - a.score || a.phrase.localeCompare(b.phrase));
}

/** One or two-word title phrase from a sentence, never empty for real text. */
export function titleFromText(text: string, maxWords = 8): string {
  const words = contentWords(text).slice(0, maxWords);
  if (!words.length) return text.trim().split(/\s+/).slice(0, maxWords).join(' ');
  const title = words.join(' ');
  return title.charAt(0).toUpperCase() + title.slice(1);
}
