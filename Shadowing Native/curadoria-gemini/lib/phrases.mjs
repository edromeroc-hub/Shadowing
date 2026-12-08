// Divisão automática em frases para a curadoria sem modelo (comando `auto`).
// Escolhe só índices de palavra; os tempos continuam saindo das palavras da legenda.
import { LEVELS } from './lesson.mjs';

const weakEndings = new Set([
  'the', 'a', 'an', 'to', 'of', 'my', 'your', 'his', 'her', 'our', 'their', 'is', 'are',
  'was', 'were', 'in', 'on', 'at', 'for', 'with', 'from', 'and', 'but', 'or', 'so', 'which', 'because', 'that',
  'i', 'we', 'they', 'he', 'she', "i'm", "it's", "don't", "didn't", 'gonna', 'wanna', 'just', 'really', 'very',
]);

const normalize = (token) => token.toLowerCase().replace(/[’]/g, "'").replace(/[^\p{L}\p{N}']/gu, '');
export const endsWithPunctuation = (text) => /[.?!,;:]["')\]]*$/.test(text);
const endsSentence = (text) => /[.?!]["')\]]*$/.test(text);
const isWeak = (text) => !endsWithPunctuation(text) && weakEndings.has(normalize(text));

// Para cada início, tenta o maior trecho dentro do limite do nível que termine em fim de sentença;
// senão em vírgula; senão em qualquer palavra que não seja fraca ("the", "to"…). Nunca cruza troca de falante.
export function autoPlanPhrases(words, level) {
  const { maxWords, maxSeconds } = LEVELS[level];
  const phrases = [];
  let from = 0;
  while (from < words.length) {
    let best = -1;
    let fallback = -1;
    const last = Math.min(words.length - 1, from + maxWords - 1);
    for (let to = last; to >= from + 1; to--) {
      if (words.slice(from + 1, to + 1).some((word) => word.speakerChange)) continue;
      if (words[to].end - words[from].start > maxSeconds) continue;
      const text = words[to].text;
      if (isWeak(text)) continue;
      if (endsSentence(text)) { best = to; break; }
      if (endsWithPunctuation(text) && best === -1) best = to;
      if (fallback === -1) fallback = to;
    }
    if (best === -1) best = fallback;
    if (best === -1) { from += 1; continue; }
    phrases.push({ from, to: best });
    from = best + 1;
  }
  return phrases;
}
