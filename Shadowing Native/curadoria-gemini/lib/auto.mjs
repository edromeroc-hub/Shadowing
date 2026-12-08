// Curadoria automática (comando `auto`): mesmas regras da curadoria manual do Caminho B, sem modelo no meio.
// Tudo que fala com a rede ou com o Firestore entra por `deps`, para os testes rodarem sem rede.
import { indexRow } from './catalog-index.mjs';
import { INTERESTS, appWouldAccept, buildLesson } from './lesson.mjs';
import { autoPlanPhrases, endsWithPunctuation } from './phrases.mjs';
import { buildTimedWords, speechStats } from './words.mjs';

// Níveis possíveis pelo ritmo da fala (sílabas/s), do mais fácil ao mais difícil.
export function levelsForPace(syllablesPerSecond) {
  if (syllablesPerSecond <= 4.15) return ['beginner', 'intermediate', 'advanced'];
  if (syllablesPerSecond <= 5.05) return ['intermediate', 'advanced'];
  return ['advanced'];
}

// Legenda → aula pronta, ou o motivo da recusa. Só publica o que não gera ERRO nem AVISO no `buildLesson`.
export function prepareLesson({ videoID, info, captions, interests, now = new Date() }) {
  const timed = buildTimedWords(captions);
  const words = timed.words;
  if (words.length < 30) return { ok: false, reason: `Poucas palavras (${words.length} < 30)` };
  if (timed.timingQuality !== 'word' && timed.timingQuality !== 'aligned') {
    return { ok: false, reason: `Qualidade de legenda insuficiente (${timed.timingQuality})` };
  }
  const punctuated = words.filter((word) => endsWithPunctuation(word.text)).length;
  if (punctuated / words.length < 0.035) return { ok: false, reason: `Legenda sem pontuação suficiente (${punctuated}/${words.length})` };
  // A legenda automática estica a última palavra até o fim do vídeo.
  const last = words.at(-1);
  if (last.end - last.start > 1.2) last.end = Math.round((last.start + 0.8) * 1000) / 1000;

  const stats = speechStats(words);
  const valid = [...new Set(interests.filter((interest) => INTERESTS.includes(interest)))];
  if (!valid.length) valid.push('lifestyle');
  for (const level of levelsForPace(stats.syllablesPerSecond)) {
    const phrases = autoPlanPhrases(words, level);
    if (phrases.length < 3) continue;
    const pace = level === 'beginner' ? 'ritmo calmo e dicção clara' : level === 'intermediate' ? 'ritmo conversacional padrão' : 'ritmo rápido e dinâmico';
    const decision = { level, interests: valid, phrases, reason: `Fala nativa natural em ${pace} (${stats.syllablesPerSecond.toFixed(1)} sílabas/s).` };
    const { payload, errors, warnings } = buildLesson({ videoID, info, words, timingQuality: timed.timingQuality, decision, now });
    if (!payload || errors.length || warnings.length || !appWouldAccept(payload)) continue;
    payload.source = 'auto-trending';
    payload.curation.by = 'auto-trending';
    return { ok: true, payload, stats };
  }
  return { ok: false, reason: 'Não foi possível dividir em frases válidas sem erros/avisos' };
}

// Campos do documento em `approvedShorts` (sem os carimbos de data, que quem grava acrescenta).
export function catalogDocument(payload, info) {
  return {
    status: 'approved', level: payload.level, interests: payload.interests, version: 1,
    payload: JSON.stringify(payload), curatedBy: 'auto-trending',
    publishedAt: info.publishedAt || null, views: info.views ?? null,
  };
}

// Percorre os candidatos em ordem, um de cada vez (regra: no máximo 2 pedidos de legenda simultâneos),
// e para no primeiro HTTP 429. `deps`: fetchCaptions(id), publish(id, document, payload), reject(id, reason), log(text).
// Falha de legenda só vira recusa depois que alguma legenda baixou na rodada: de IP bloqueado (datacenter),
// o YouTube responde "sem legenda" para tudo, e isso não pode marcar Shorts bons como recusados.
export async function runAuto({ candidates, deps, max = 60, dryRun = false, now = new Date(), blockedAfter = 3 }) {
  const result = { published: [], rejected: [], rows: [], stoppedBy: null };
  let fetched = 0;
  const pending = [];
  const reject = async (videoID, reason) => {
    result.rejected.push({ videoID, reason });
    if (!dryRun) await deps.reject(videoID, reason);
    deps.log(`REJEITADO ${videoID}: ${reason}`);
  };
  for (const info of candidates) {
    if (result.published.length >= max) { result.stoppedBy = 'limite'; break; }
    let captions;
    try {
      captions = await deps.fetchCaptions(info.videoID);
    } catch (error) {
      if (error.code === 'RATE_LIMITED') {
        result.stoppedBy = 'HTTP 429';
        deps.log('PARADO: o YouTube limitou as legendas (HTTP 429). O resto fica para a próxima rodada.');
        break;
      }
      const reason = /sem legenda/i.test(error.message) ? 'Sem legenda em inglês' : 'Falha ao obter legendas';
      if (fetched) { await reject(info.videoID, reason); continue; }
      pending.push({ videoID: info.videoID, reason });
      if (pending.length >= blockedAfter) {
        result.stoppedBy = 'bloqueio';
        deps.log(`PARADO: ${pending.length} legendas seguidas falharam e nenhuma baixou. Parece bloqueio do YouTube; nada foi recusado.`);
        break;
      }
      continue;
    }
    if (!fetched++) for (const item of pending.splice(0)) await reject(item.videoID, item.reason);
    const prepared = prepareLesson({ videoID: info.videoID, info, captions, interests: info.interests, now });
    if (!prepared.ok) { await reject(info.videoID, prepared.reason); continue; }
    const { payload } = prepared;
    if (!dryRun) await deps.publish(info.videoID, catalogDocument(payload, info), payload);
    result.published.push({ videoID: info.videoID, level: payload.level, interests: payload.interests, title: payload.title, channel: payload.channel });
    result.rows.push(indexRow(payload, { publishedAt: info.publishedAt, views: info.views, addedAt: now.getTime(), now: now.getTime() }));
    deps.log(`${dryRun ? 'PUBLICARIA' : 'PUBLICADO'} ${info.videoID} (${payload.level}) [${payload.interests.join(', ')}] ${info.viewsPerHour ?? '?'} views/h | ${payload.channel} | ${payload.title}`);
  }
  return result;
}
