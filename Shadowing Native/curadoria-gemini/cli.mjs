#!/usr/bin/env node
// Ferramentas do Caminho B: o Gemini no Antigravity faz a curadoria e chama estes comandos.
// Uso: node cli.mjs <comando> [...]. Veja README.md.
import { appendFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runAuto } from './lib/auto.mjs';
import { coverage, indexRow, mergeRows, trendScore } from './lib/catalog-index.mjs';
import { firestore, youtubeKey } from './lib/config.mjs';
import { appWouldAccept, buildLesson } from './lib/lesson.mjs';
import { addIndexRows, addRejected, enqueue, loadIndexRows, loadQueue, loadRejected, orderQueue, removeFromQueue, saveIndexRows } from './lib/state.mjs';
import { channelsForToday, searchesForToday, selectCandidates, trustedChannels } from './lib/trending.mjs';
import { buildTimedWords, fetchCaptions, formatWordsForReading, speechStats } from './lib/words.mjs';
import { channelShorts, findChannel, searchShorts, videoInfo } from './lib/youtube-data.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const workDirectory = path.join(root, 'trabalho');
const registryPath = path.join(root, 'registro.jsonl');
const [command, ...args] = process.argv.slice(2);
const flags = new Set(args.filter((arg) => arg.startsWith('--')));
// `--max 60`: opção com valor. O valor sai da lista de posicionais.
const valued = new Map();
for (const name of ['--max', '--buscas', '--canais']) {
  const at = args.indexOf(name);
  if (at >= 0 && /^\d+$/.test(args[at + 1] || '')) valued.set(name, Number(args[at + 1]));
}
const positional = args.filter((arg, at) => !arg.startsWith('--') && !valued.has(args[at - 1]));

const readJSON = async (file, fallback = null) => {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw new Error(`${path.relative(root, file)} não é um JSON válido: ${error.message}`);
  }
};
const writeJSON = async (file, value) => {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(value, null, 2)}\n`);
};
const itemDirectory = (id) => {
  if (!/^[A-Za-z0-9_-]{11}$/.test(id || '')) throw new Error(`ID de vídeo inválido: ${id}`);
  return path.join(workDirectory, id);
};

// Na máquina Windows dedicada, `CURADORIA_REGISTRO` manda as gravações para fora do repositório:
// o `git pull` automático não pode encontrar o `registro.jsonl` alterado. A leitura junta os dois.
const externalRegistry = process.env.CURADORIA_REGISTRO || null;

async function registry() {
  const entries = [];
  for (const file of [registryPath, externalRegistry].filter(Boolean)) {
    try {
      entries.push(...(await readFile(file, 'utf8')).split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line)));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return entries;
}
const record = (entry) => appendFile(externalRegistry || registryPath, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);

async function decided() {
  const latest = new Map();
  for (const entry of await registry()) latest.set(entry.videoID, entry.action);
  return latest;
}

async function inCatalog(ids) {
  try {
    const db = await firestore();
    const snapshots = await db.getAll(...ids.map((id) => db.collection('approvedShorts').doc(id)));
    return new Set(snapshots.filter((snapshot) => snapshot.exists).map((snapshot) => snapshot.id));
  } catch {
    return new Set();
  }
}

async function showCandidates(ids) {
  const key = await youtubeKey();
  const infos = await videoInfo(key, ids);
  const seen = await decided();
  const catalog = await inCatalog(infos.map((info) => info.videoID));
  const rows = infos.map((info) => ({
    ...info,
    status: catalog.has(info.videoID) ? 'já no catálogo' : seen.get(info.videoID) || (info.short.ok ? 'novo' : `ignorar: ${info.short.reason}`),
  }));
  await writeJSON(path.join(workDirectory, 'candidatos.json'), rows);
  for (const row of rows) {
    console.log(`${row.videoID} | ${row.status} | ${row.short.seconds}s | cat ${row.categoryId} | áudio ${row.audioLanguage || '?'} | ${row.views.toLocaleString('en-US')} views | ${row.channel} | ${row.title}`);
  }
  console.log(`\n${rows.filter((row) => row.status === 'novo').length} novo(s) de ${rows.length}. Lista salva em trabalho/candidatos.json.`);
}

// Estado da curadoria automática, igual no Mac e na nuvem: índice + recusados no Firestore, mais o registro local se houver.
async function curationState() {
  const db = await firestore();
  const rows = await loadIndexRows(db);
  if (!rows.length) throw new Error('Índice vazio. Rode antes: node cli.mjs indice --local');
  const known = new Set(rows.map((row) => row.v));
  const rejected = await loadRejected(db);
  for (const [id, action] of await decided()) (action === 'publicado' ? known : rejected).add(id);
  return { db, rows, known, rejected, cover: coverage(rows), now: Date.now() };
}

// Canais confiáveis + buscas por tema → candidatos em alta, ordenados (tema mais magro primeiro). Só API oficial.
async function discover({ rows, known, rejected, cover, now }) {
  const key = await youtubeKey();
  const tagged = new Map();
  const tag = (ids, interests, source) => {
    for (const id of ids) if (!known.has(id) && !rejected.has(id) && !tagged.has(id)) tagged.set(id, { interests, source });
  };
  let quotaHit = false;
  const guarded = async (task) => {
    if (quotaHit) return [];
    try { return await task(); } catch (error) {
      if (error.status === 403) { quotaHit = true; console.log('Cota da API do YouTube esgotada: sigo com o que já foi encontrado.'); }
      else console.log(`Aviso: ${error.message}`);
      return [];
    }
  };
  const channels = channelsForToday(trustedChannels(rows), { now, perDay: valued.get('--canais') ?? 40 });
  for (const channel of channels) tag((await guarded(() => channelShorts(key, channel.channelID, { max: 12 }))).slice(0, 12), channel.interests, 'channel');
  const searches = searchesForToday(cover, { now, perDay: valued.get('--buscas') ?? 12 });
  for (const search of searches) tag(await guarded(() => searchShorts(key, search.query, { days: 14 })), [search.interest], 'search');
  console.log(`Descoberta: ${channels.length} canais confiáveis, ${searches.length} buscas (${searches.map((search) => search.interest).join(', ')}) → ${tagged.size} vídeos inéditos.`);

  const infos = (await guarded(() => videoInfo(key, [...tagged.keys()]))).map((info) => ({ ...info, ...tagged.get(info.videoID) }));
  const candidates = selectCandidates(infos, { known, rejected, coverage: cover, now });
  console.log(`Candidatos em alta ou recentes: ${candidates.length}.`);
  return candidates;
}

// Legenda → aula → publica ou recusa. Precisa de uma máquina que consiga baixar legendas.
async function processCandidates({ db, now }, candidates) {
  const dryRun = flags.has('--dry-run');
  const { FieldValue } = await import('firebase-admin/firestore');
  const result = await runAuto({
    candidates, dryRun, max: valued.get('--max') ?? 60, now: new Date(now),
    deps: {
      fetchCaptions,
      log: (text) => console.log(text),
      reject: (videoID, reason) => record({ videoID, action: 'rejeitado', reason, by: 'auto' }),
      publish: async (videoID, document, payload) => {
        await db.collection('approvedShorts').doc(videoID).create({ ...document, verifiedAt: FieldValue.serverTimestamp() });
        await record({ videoID, action: 'publicado', level: payload.level, interests: payload.interests, title: payload.title, channel: payload.channel, updated: false, by: 'auto' });
      },
    },
  });
  if (!dryRun) {
    await addIndexRows(db, result.rows);
    await addRejected(db, result.rejected.map((entry) => entry.videoID));
  }
  console.log(`\n${dryRun ? 'Simulação' : 'Rodada'}: ${result.published.length} publicado(s), ${result.rejected.length} recusado(s)${result.stoppedBy ? `, parou por ${result.stoppedBy}` : ''}.`);
  if (result.stoppedBy === 'bloqueio') process.exitCode = 1;
  return result;
}

const commands = {
  async buscar() {
    const query = positional.join(' ').trim();
    if (!query) throw new Error('Use: node cli.mjs buscar "street interview"');
    const ids = await searchShorts(await youtubeKey(), query, { order: flags.has('--recentes') ? 'date' : 'viewCount' });
    await showCandidates(ids);
  },

  async canal() {
    const target = positional[0];
    if (!target) throw new Error('Use: node cli.mjs canal @TeamCoco  (ou o ID UC...)');
    const key = await youtubeKey();
    let channelID = target;
    if (!/^UC[A-Za-z0-9_-]{22}$/.test(target)) {
      const found = await findChannel(key, target);
      if (!found.length) throw new Error(`Canal não encontrado: ${target}`);
      channelID = found[0].channelID;
      console.log(`Canal: ${found[0].title} (${channelID}${found[0].country ? `, país ${found[0].country}` : ''})\n`);
    }
    const max = flags.has('--todos') ? 300 : 150;
    await showCandidates((await channelShorts(key, channelID, { max })).slice(0, max));
  },

  async info() {
    if (!positional.length) throw new Error('Use: node cli.mjs info ID1 ID2');
    await showCandidates(positional);
  },

  async palavras() {
    const id = positional[0];
    const directory = itemDirectory(id);
    const captions = await fetchCaptions(id);
    const timed = buildTimedWords(captions);
    if (!timed.words.length) throw new Error('A legenda veio vazia.');
    let info = { title: captions.title, channel: captions.channel, channelID: null };
    try { [info] = await videoInfo(await youtubeKey(), [id]); } catch { /* metadados opcionais */ }
    const stats = speechStats(timed.words);
    await writeJSON(path.join(directory, 'palavras.json'), { videoID: id, info, ...timed, stats, hasManual: Boolean(captions.manual), hasAsr: Boolean(captions.asr) });
    await writeFile(path.join(directory, 'leitura.txt'), `${formatWordsForReading(timed.words)}\n`);
    console.log(`${info.title} | ${info.channel}`);
    console.log(`Legenda: ${captions.manual ? 'manual' : 'sem manual'} + ${captions.asr ? 'automática' : 'sem automática'} → tempo "${timed.timingQuality}"${timed.matchRatio != null ? ` (${Math.round(timed.matchRatio * 100)}% alinhado)` : ''}`);
    console.log(`${stats.words} palavras | ${stats.durationSeconds}s | ${stats.wordsPerMinute} palavras/min | ${stats.syllablesPerSecond} sílabas/s`);
    console.log(`\nLeia trabalho/${id}/leitura.txt e escreva trabalho/${id}/decisao.json (formato no README).`);
  },

  async montar() {
    const id = positional[0];
    const directory = itemDirectory(id);
    const words = await readJSON(path.join(directory, 'palavras.json'));
    const decision = await readJSON(path.join(directory, 'decisao.json'));
    if (!words) throw new Error(`Rode antes: node cli.mjs palavras ${id}`);
    if (!decision) throw new Error(`Escreva antes trabalho/${id}/decisao.json`);
    const { payload, errors, warnings } = buildLesson({ videoID: id, info: words.info, words: words.words, timingQuality: words.timingQuality, decision });
    for (const error of errors) console.log(`ERRO   ${error}`);
    for (const warning of warnings) console.log(`AVISO  ${warning}`);
    if (!payload) { process.exitCode = 1; console.log('\nCorrija decisao.json e rode montar de novo.'); return; }
    if (!appWouldAccept(payload)) throw new Error('O documento montado não passaria na validação do app.');
    await writeJSON(path.join(directory, 'documento.json'), payload);
    console.log(`\n${payload.level} | ${payload.interests.join(', ')} | ${payload.phrases.length} frases`);
    for (const phrase of payload.phrases) {
      console.log(`${phrase.start.toFixed(2).padStart(6)}–${phrase.end.toFixed(2).padEnd(6)} ${(phrase.end - phrase.start).toFixed(1)}s ${String(phrase.sourceSegmentCount).padStart(2)}p | ${phrase.text}`);
    }
    console.log(`\nPronto para revisão. Publicar: node cli.mjs publicar ${id} --confirmado (só depois do OK do usuário).`);
  },

  async rejeitar() {
    const [id, ...reason] = positional;
    itemDirectory(id);
    if (!reason.length) throw new Error('Use: node cli.mjs rejeitar ID "motivo"');
    await record({ videoID: id, action: 'rejeitado', reason: reason.join(' ') });
    console.log(`Rejeitado ${id}: ${reason.join(' ')}`);
  },

  async publicar() {
    if (!flags.has('--confirmado')) throw new Error('Publicar altera o app real. Só rode com --confirmado depois do OK do usuário.');
    if (!positional.length) throw new Error('Use: node cli.mjs publicar ID1 ID2 --confirmado');
    const db = await firestore();
    const { FieldValue } = await import('firebase-admin/firestore');
    for (const id of positional) {
      const payload = await readJSON(path.join(itemDirectory(id), 'documento.json'));
      if (!appWouldAccept(payload)) { console.log(`PULADO ${id}: sem documento.json válido (rode montar)`); continue; }
      const reference = db.collection('approvedShorts').doc(id);
      const document = {
        status: 'approved', level: payload.level, interests: payload.interests, version: 1,
        payload: JSON.stringify(payload), verifiedAt: FieldValue.serverTimestamp(), curatedBy: 'antigravity-gemini',
      };
      const existing = await reference.get();
      if (existing.exists && !flags.has('--atualizar')) { console.log(`PULADO ${id}: já está no catálogo (use --atualizar para substituir)`); continue; }
      if (existing.exists) await reference.set(document);
      else await reference.create(document);
      await record({ videoID: id, action: 'publicado', level: payload.level, interests: payload.interests, title: payload.title, channel: payload.channel, updated: existing.exists });
      console.log(`${existing.exists ? 'ATUALIZADO' : 'PUBLICADO'} ${id} (${payload.level}) ${payload.title}`);
    }
  },

  async baixar() {
    const id = positional[0];
    const snapshot = await (await firestore()).collection('approvedShorts').doc(id).get();
    if (!snapshot.exists) throw new Error(`${id} não está no catálogo.`);
    const payload = JSON.parse(snapshot.data().payload);
    await writeJSON(path.join(itemDirectory(id), 'publicado.json'), payload);
    console.log(`${payload.title} | ${payload.level} | origem ${payload.source} | ${payload.phrases.length} frases`);
    for (const phrase of payload.phrases) console.log(`${phrase.start.toFixed(2).padStart(6)}–${phrase.end.toFixed(2).padEnd(6)} | ${phrase.text}`);
  },

  async despublicar() {
    const [id, ...reason] = positional;
    if (!flags.has('--confirmado')) throw new Error('Despublicar altera o app real. Só rode com --confirmado depois do OK do usuário.');
    itemDirectory(id);
    await (await firestore()).collection('approvedShorts').doc(id).delete();
    await record({ videoID: id, action: 'despublicado', reason: reason.join(' ') || null });
    console.log(`DESPUBLICADO ${id}`);
  },

  // Curadoria automática dos Shorts em alta, tudo numa máquina só (precisa conseguir baixar legendas: Mac, não datacenter).
  async auto() {
    const state = await curationState();
    const candidates = await discover(state);
    await processCandidates(state, candidates);
  },

  // Modo híbrido, parte da nuvem: descobre e põe na fila. Não baixa legendas.
  async descobrir() {
    const state = await curationState();
    const queued = new Set((await loadQueue(state.db)).map((entry) => entry.id));
    const candidates = (await discover(state)).filter((info) => !queued.has(info.videoID));
    if (flags.has('--dry-run')) { console.log(`Simulação: ${candidates.length} entrariam na fila.`); return; }
    await enqueue(state.db, candidates);
    console.log(`${candidates.length} vídeo(s) na fila (${queued.size} já estavam).`);
  },

  // Modo híbrido, parte do Mac: baixa as legendas da fila, publica ou recusa, e tira da fila o que foi decidido.
  async processar() {
    const state = await curationState();
    const { candidates, stale } = orderQueue(await loadQueue(state.db));
    const pending = candidates.filter((info) => !state.known.has(info.videoID) && !state.rejected.has(info.videoID));
    const done = [...stale, ...candidates.filter((info) => !pending.includes(info)).map((info) => info.videoID)];
    console.log(`Fila: ${pending.length} para processar, ${done.length} vencido(s) ou já decidido(s).`);
    if (!flags.has('--dry-run')) await removeFromQueue(state.db, done);
    if (!pending.length) return;
    const result = await processCandidates(state, pending);
    if (!flags.has('--dry-run')) await removeFromQueue(state.db, [...result.published, ...result.rejected].map((item) => item.videoID));
  },

  // Reconstrói o índice do catálogo. `--local` usa as cópias em trabalho/ (sem ler o Firestore inteiro).
  async indice() {
    const db = await firestore();
    const built = [];
    if (flags.has('--local')) {
      const latest = new Map();
      for (const entry of await registry()) latest.set(entry.videoID, entry);
      for (const entry of latest.values()) {
        if (entry.action !== 'publicado') continue;
        const payload = await readJSON(path.join(workDirectory, entry.videoID, 'documento.json'));
        if (appWouldAccept(payload)) built.push(indexRow(payload, { addedAt: entry.at }));
      }
    } else {
      const snapshot = await db.collection('approvedShorts').where('status', '==', 'approved').get();
      for (const document of snapshot.docs) {
        const data = document.data();
        let payload = null;
        try { payload = JSON.parse(data.payload); } catch { /* documento fora do formato: fica fora do índice */ }
        if (!appWouldAccept(payload) || payload.videoID !== document.id) continue;
        built.push(indexRow(payload, { publishedAt: data.publishedAt, views: data.views, addedAt: data.verifiedAt?.toMillis?.() }));
      }
    }
    // Mantém o que só a atualização semanal sabe (publicação, em alta, engajamento, indisponível).
    const previous = new Map((await loadIndexRows(db)).map((row) => [row.v, row]));
    const rows = built.map((row) => {
      const { p, t, e, x } = previous.get(row.v) || {};
      return { ...Object.fromEntries(Object.entries({ p, t, e, x }).filter(([, value]) => value != null)), ...row };
    });
    const cover = coverage(rows);
    console.log(`${rows.length} Shorts no índice. Por tema: ${Object.entries(cover).sort((a, b) => a[1].total - b[1].total).map(([interest, count]) => `${interest} ${count.total}`).join(', ')}`);
    if (flags.has('--dry-run')) return;
    const documents = await saveIndexRows(db, rows);
    for (const document of documents) console.log(`${document.id}: ${document.data.count} linhas, ${Math.round(document.data.rows.length / 1024)} KB`);
    if (flags.has('--semear-recusados')) {
      const seeded = [...await decided()].filter(([, action]) => action === 'rejeitado' || action === 'despublicado').map(([id]) => id);
      await addRejected(db, seeded);
      console.log(`${seeded.length} recusados gravados em curationState.`);
    }
  },

  // Atualização semanal: views e data de publicação de todo o catálogo, e marca o que saiu do ar. Não apaga nada.
  async refrescar() {
    const key = await youtubeKey();
    const db = await firestore();
    const rows = await loadIndexRows(db);
    const infos = new Map((await videoInfo(key, rows.map((row) => row.v))).map((info) => [info.videoID, info]));
    const now = Date.now();
    let unavailable = 0;
    const updated = rows.map((row) => {
      const info = infos.get(row.v);
      const { x, ...rest } = row;
      if (!info || info.short.reason === 'não incorporável') { unavailable += 1; return { ...rest, x: true }; }
      return { ...rest, p: Math.floor(Date.parse(info.publishedAt) / 86400000), t: trendScore(info, now) };
    });
    console.log(`${updated.length} Shorts conferidos, ${unavailable} indisponível(is) marcados no índice.`);
    if (!flags.has('--dry-run')) await saveIndexRows(db, mergeRows([], updated));
  },

  // Confere se esta máquina consegue baixar legendas (o YouTube costuma bloquear IPs de datacenter). Sem credenciais.
  async 'testar-legendas'() {
    const latest = new Map();
    for (const entry of await registry()) latest.set(entry.videoID, entry.action);
    const ids = [...latest].filter(([, action]) => action === 'publicado').map(([id]) => id).slice(-5);
    let passed = 0;
    for (const id of ids) {
      try {
        const timed = buildTimedWords(await fetchCaptions(id));
        passed += timed.words.length > 0 ? 1 : 0;
        console.log(`OK    ${id}: ${timed.words.length} palavras (${timed.timingQuality})`);
      } catch (error) {
        console.log(`FALHA ${id}: ${error.message}`);
        if (error.code === 'RATE_LIMITED') break;
      }
    }
    console.log(`\n${passed} de ${ids.length} legendas baixadas.`);
    if (passed < 3) process.exitCode = 1;
  },

  async situacao() {
    const latest = new Map();
    for (const entry of await registry()) latest.set(entry.videoID, entry);
    const published = [...latest.values()].filter((entry) => entry.action === 'publicado');
    const levels = { beginner: 0, intermediate: 0, advanced: 0 };
    for (const entry of published) levels[entry.level] = (levels[entry.level] || 0) + 1;
    const total = published.length || 1;
    console.log(`Publicados pelo Caminho B: ${published.length} → iniciante ${levels.beginner} (${Math.round(levels.beginner / total * 100)}%), intermediário ${levels.intermediate} (${Math.round(levels.intermediate / total * 100)}%), avançado ${levels.advanced} (${Math.round(levels.advanced / total * 100)}%)`);
    console.log(`Rejeitados: ${[...latest.values()].filter((entry) => entry.action === 'rejeitado').length} | Despublicados: ${[...latest.values()].filter((entry) => entry.action === 'despublicado').length}`);
    const folders = await readdir(workDirectory).catch(() => []);
    const drafts = [];
    for (const folder of folders.filter((name) => /^[A-Za-z0-9_-]{11}$/.test(name))) {
      if (latest.has(folder)) continue;
      const hasDocument = Boolean(await readJSON(path.join(workDirectory, folder, 'documento.json')));
      drafts.push(`${folder} (${hasDocument ? 'montado, aguardando publicação' : 'em análise'})`);
    }
    console.log(`Em andamento: ${drafts.length ? drafts.join(', ') : 'nenhum'}`);
  },
};

try {
  if (!commands[command]) {
    console.log(`Comandos: ${Object.keys(commands).join(', ')}. Veja README.md.`);
    process.exitCode = command ? 1 : 0;
  } else {
    await commands[command]();
  }
} catch (error) {
  console.error(`Erro: ${error.message}`);
  process.exitCode = 1;
}
