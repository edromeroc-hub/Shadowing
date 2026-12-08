// Índice leve do catálogo (`approvedShorts/_index_<nível>_<n>`): o app baixa poucas linhas por Short e escolhe
// entre o catálogo inteiro do nível, em vez de páginas sorteadas. As aulas completas continuam nos documentos.
import { speechStats } from './words.mjs';

export const INDEX_LEVELS = ['beginner', 'intermediate', 'advanced'];
export const ROWS_PER_SHARD = 2500;
const DAY = 86400000;
const epochDay = (value) => {
  const time = typeof value === 'number' ? value : Date.parse(value || '');
  return Number.isFinite(time) ? Math.floor(time / DAY) : null;
};

// Em alta = visualizações por hora desde a publicação, em escala log (0–100). Vídeo antigo com muitas views
// fica no meio da escala; vídeo novo subindo rápido fica no topo.
export function trendScore({ views, publishedAt }, now = Date.now()) {
  const published = Date.parse(publishedAt || '');
  if (!Number.isFinite(published) || !(views > 0)) return 0;
  const hours = Math.max(6, (now - published) / 3600000);
  return Math.max(0, Math.min(100, Math.round(Math.log10(1 + views / hours) * 25)));
}

// v id · l nível · i temas · c canal · p dia da publicação · a dia em que entrou no catálogo · t em alta ·
// s sílabas/s ×10 · d duração (s) · n frases · w palavras por frase ×10 · e engajamento dos alunos · x indisponível
export function indexRow(payload, { publishedAt = null, views = null, addedAt = null, now = Date.now() } = {}) {
  const stats = speechStats(payload.segments.map((segment) => ({ text: segment.text, start: segment.start, end: segment.end })));
  const phraseWords = payload.phrases.reduce((sum, phrase) => sum + phrase.text.split(/\s+/).filter(Boolean).length, 0);
  const row = {
    v: payload.videoID,
    l: payload.level,
    i: payload.interests,
    c: payload.channelID || '',
    s: Math.round(stats.syllablesPerSecond * 10),
    d: Math.round(payload.segments.at(-1).end),
    n: payload.phrases.length,
    w: Math.round(phraseWords / payload.phrases.length * 10),
    a: epochDay(addedAt ?? payload.curation?.curatedAt ?? now),
  };
  const published = epochDay(publishedAt);
  if (published != null) row.p = published;
  if (views != null && publishedAt) row.t = trendScore({ views, publishedAt }, now);
  return row;
}

// Junta linhas novas às antigas sem perder o que só a atualização semanal sabe (p, t, e, x).
export function mergeRows(existing, incoming) {
  const byID = new Map(existing.map((row) => [row.v, row]));
  for (const row of incoming) byID.set(row.v, { ...byID.get(row.v), ...row });
  return [...byID.values()];
}

// Documentos prontos para gravar: um por nível e por bloco de ROWS_PER_SHARD linhas, em ordem estável.
export function indexDocuments(rows, updatedAt = new Date().toISOString()) {
  const documents = [];
  for (const level of INDEX_LEVELS) {
    const levelRows = rows.filter((row) => row.l === level).sort((a, b) => (a.v < b.v ? -1 : 1));
    for (let offset = 0, shard = 0; offset < levelRows.length || shard === 0; offset += ROWS_PER_SHARD, shard++) {
      const slice = levelRows.slice(offset, offset + ROWS_PER_SHARD).map(({ l, ...row }) => row);
      documents.push({
        id: `_index_${level}_${shard}`,
        data: { kind: 'index', indexLevel: level, shard, count: slice.length, updatedAt, rows: JSON.stringify(slice) },
      });
    }
  }
  return documents;
}

export function parseIndexDocuments(documents) {
  const rows = [];
  for (const document of documents) {
    if (document?.kind !== 'index' || !INDEX_LEVELS.includes(document.indexLevel)) continue;
    for (const row of JSON.parse(document.rows || '[]')) rows.push({ ...row, l: document.indexLevel });
  }
  return rows;
}

// Quantos Shorts disponíveis há por tema e nível: a curadoria automática prioriza os mais magros.
export function coverage(rows) {
  const counts = {};
  for (const row of rows) {
    if (row.x) continue;
    for (const interest of row.i) {
      counts[interest] ||= { beginner: 0, intermediate: 0, advanced: 0, total: 0 };
      counts[interest][row.l] += 1;
      counts[interest].total += 1;
    }
  }
  return counts;
}
