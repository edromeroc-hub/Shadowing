// Descoberta de Shorts em alta para a curadoria automática. Só funções puras: quem chama faz os pedidos à API.
import { INTERESTS } from './lesson.mjs';

// Conteúdo nativo natural (regra de ouro do AGENTS.md): entrevista, talk show, vlog, bastidor, explicação falada.
export const TOPIC_QUERIES = {
  technology: ['tech review', 'new gadget explained', 'ai news explained'],
  business: ['founder interview', 'business advice', 'startup story'],
  career: ['job interview tips', 'career advice', 'day in my life at work'],
  finance: ['personal finance tips', 'money advice', 'investing explained'],
  travel: ['travel vlog', 'travel tips', 'airport travel hacks'],
  livingAbroad: ['living in america', 'moving abroad', 'culture shock usa'],
  shopping: ['grocery haul', 'shopping vlog', 'restaurant review'],
  movies: ['actor interview', 'movie cast interview', 'late night show interview'],
  music: ['singer interview', 'musician talks about song', 'artist interview'],
  news: ['news explained', 'breaking news today', 'what happened this week'],
  history: ['history explained', 'history facts', 'geography facts'],
  lifestyle: ['day in my life', 'morning routine', 'life advice'],
  health: ['doctor explains', 'health tips', 'sleep advice doctor'],
  science: ['science explained', 'space news', 'scientist explains'],
  engineering: ['engineering explained', 'how it is built', 'construction explained'],
  cars: ['car review', 'mechanic explains', 'driving tips'],
  aviation: ['pilot explains', 'pilot vlog', 'airline pilot answers'],
  agriculture: ['farm life', 'farmer explains', 'day on the farm'],
  sports: ['athlete interview', 'post game interview', 'sports press conference'],
  humor: ['stand up comedy', 'funny interview', 'comedian story'],
  gaming: ['gaming news', 'game review', 'streamer funny moments'],
  fitness: ['workout tips', 'gym advice', 'fitness coach explains'],
  cooking: ['easy recipe', 'chef explains', 'cooking tips'],
  streetInterviews: ['street interview', 'asking strangers', 'street questions'],
};

const dayNumber = (now) => Math.floor(now / 86400000);

// Canais que já renderam bem: ≥ `minimum` Shorts no catálogo. Os temas do canal são os mais frequentes nele.
export function trustedChannels(rows, { minimum = 5 } = {}) {
  const channels = new Map();
  for (const row of rows) {
    if (!/^UC[A-Za-z0-9_-]{22}$/.test(row.c || '')) continue;
    const channel = channels.get(row.c) || { channelID: row.c, count: 0, interests: {} };
    channel.count += 1;
    for (const interest of row.i) channel.interests[interest] = (channel.interests[interest] || 0) + 1;
    channels.set(row.c, channel);
  }
  return [...channels.values()]
    .filter((channel) => channel.count >= minimum)
    .map((channel) => ({
      channelID: channel.channelID,
      count: channel.count,
      interests: Object.entries(channel.interests).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 2).map(([interest]) => interest),
    }))
    .sort((a, b) => (a.channelID < b.channelID ? -1 : 1));
}

// Um bloco diferente de canais por dia: em poucos dias todos são visitados, sem rajadas.
export function channelsForToday(channels, { now = Date.now(), perDay = 40 } = {}) {
  if (channels.length <= perDay) return channels;
  const start = (dayNumber(now) * perDay) % channels.length;
  return Array.from({ length: perDay }, (_, offset) => channels[(start + offset) % channels.length]);
}

// Temas mais magros primeiro; a consulta de cada tema roda entre as opções a cada dia.
export function searchesForToday(coverage, { now = Date.now(), perDay = 12 } = {}) {
  return [...INTERESTS]
    .sort((a, b) => (coverage[a]?.total || 0) - (coverage[b]?.total || 0) || (a < b ? -1 : 1))
    .slice(0, perDay)
    .map((interest) => {
      const queries = TOPIC_QUERIES[interest];
      return { interest, query: queries[dayNumber(now) % queries.length] };
    });
}

export function viewsPerHour(info, now = Date.now()) {
  const published = Date.parse(info.publishedAt || '');
  if (!Number.isFinite(published)) return 0;
  return info.views / Math.max(6, (now - published) / 3600000);
}

// Filtra e ordena os candidatos. `source` = 'search' exige estar em alta; 'channel' (canal confiável) só exige ser recente.
export function selectCandidates(infos, {
  known = new Set(), rejected = new Set(), coverage = {}, now = Date.now(),
  minimumViewsPerHour = 150, maximumChannelAgeDays = 45, perChannel = 3, perInterest = 8,
} = {}) {
  const seen = new Set();
  const eligible = [];
  for (const info of infos) {
    if (seen.has(info.videoID) || known.has(info.videoID) || rejected.has(info.videoID)) continue;
    seen.add(info.videoID);
    if (!info.short?.ok) continue;
    const seconds = info.short.seconds;
    if (!(seconds >= 15 && seconds <= 90)) continue;
    if (info.audioLanguage && !/^en/i.test(info.audioLanguage)) continue;
    const speed = viewsPerHour(info, now);
    const ageDays = (now - Date.parse(info.publishedAt || '')) / 86400000;
    if (info.source === 'search' ? speed < minimumViewsPerHour : !(ageDays <= maximumChannelAgeDays)) continue;
    eligible.push({ ...info, viewsPerHour: Math.round(speed) });
  }
  // Tema mais magro primeiro; dentro do tema, o mais em alta.
  const need = (info) => Math.min(...info.interests.map((interest) => coverage[interest]?.total || 0));
  eligible.sort((a, b) => need(a) - need(b) || b.viewsPerHour - a.viewsPerHour || (a.videoID < b.videoID ? -1 : 1));
  const byChannel = {};
  const byInterest = {};
  return eligible.filter((info) => {
    const channel = info.channelID || info.channel;
    const interest = info.interests[0];
    if ((byChannel[channel] || 0) >= perChannel || (byInterest[interest] || 0) >= perInterest) return false;
    byChannel[channel] = (byChannel[channel] || 0) + 1;
    byInterest[interest] = (byInterest[interest] || 0) + 1;
    return true;
  });
}
