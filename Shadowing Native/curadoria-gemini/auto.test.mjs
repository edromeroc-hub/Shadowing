import assert from 'node:assert/strict';
import test from 'node:test';
import { levelsForPace, prepareLesson, runAuto } from './lib/auto.mjs';
import { coverage, indexDocuments, indexRow, mergeRows, parseIndexDocuments, trendScore } from './lib/catalog-index.mjs';
import { autoPlanPhrases } from './lib/phrases.mjs';
import { channelsForToday, searchesForToday, selectCandidates, trustedChannels, viewsPerHour } from './lib/trending.mjs';
import { orderQueue, queueEntry } from './lib/state.mjs';
import { RateLimitedError } from './lib/words.mjs';

const NOW = Date.parse('2026-12-08T12:00:00Z');
const HOUR = 3600000;
const text = 'Hey, what is up? I was walking down the street today, and this guy just stopped me. He asked if I knew the way to the station. I said sure, it is right over there. Then he smiled and gave me a coffee. That made my whole day better, honestly.';
// Legenda automática com tempo por palavra, no ritmo dado (segundos por palavra).
const captions = (pace = 0.4, source = text) => ({
  manual: null,
  asr: source.split(' ').map((word, index) => ({ text: word, start: index * pace, end: (index + 1) * pace, hasWordTiming: true })),
});
const info = (videoID, extra = {}) => ({
  videoID, title: `Short ${videoID}`, channel: 'Example', channelID: 'UC0123456789012345678901',
  publishedAt: new Date(NOW - 48 * HOUR).toISOString(), views: 480000, audioLanguage: 'en',
  short: { ok: true, reason: null, seconds: 40 }, interests: ['streetInterviews'], source: 'search', ...extra,
});

test('em alta cresce com views por hora e fica entre 0 e 100', () => {
  const recent = trendScore({ views: 500000, publishedAt: new Date(NOW - 24 * HOUR).toISOString() }, NOW);
  const old = trendScore({ views: 500000, publishedAt: new Date(NOW - 24 * 400 * HOUR).toISOString() }, NOW);
  assert.ok(recent > old && recent <= 100 && old >= 0);
  assert.equal(trendScore({ views: 0, publishedAt: null }, NOW), 0);
});

test('frases automáticas terminam em pontuação e respeitam o limite do nível', () => {
  const words = captions().asr.map((word) => ({ ...word, timing: 'word' }));
  const phrases = autoPlanPhrases(words, 'beginner');
  assert.ok(phrases.length >= 5);
  for (const { from, to } of phrases) {
    assert.ok(to - from + 1 <= 9 && words[to].end - words[from].start <= 3.5 + 1e-9);
  }
  assert.equal(words[phrases[0].to].text, 'up?');
});

test('ritmo da fala define os níveis possíveis', () => {
  assert.deepEqual(levelsForPace(3.2), ['beginner', 'intermediate', 'advanced']);
  assert.deepEqual(levelsForPace(4.6), ['intermediate', 'advanced']);
  assert.deepEqual(levelsForPace(6), ['advanced']);
});

test('prepara a aula de uma legenda boa e recusa as ruins com motivo', () => {
  const good = prepareLesson({ videoID: 'abcdefghijk', info: info('abcdefghijk'), captions: captions(), interests: ['streetInterviews', 'inventado'], now: new Date(NOW) });
  assert.equal(good.ok, true);
  assert.equal(good.payload.level, 'beginner');
  assert.deepEqual(good.payload.interests, ['streetInterviews']);
  assert.equal(good.payload.source, 'auto-trending');
  assert.ok(good.payload.phrases.length >= 3);

  const short = prepareLesson({ videoID: 'abcdefghijk', info: info('abcdefghijk'), captions: captions(0.4, 'Just a few words here.'), interests: ['humor'] });
  assert.match(short.reason, /Poucas palavras/);
  const unpunctuated = prepareLesson({ videoID: 'abcdefghijk', info: info('abcdefghijk'), captions: captions(0.4, text.replace(/[.,?]/g, '')), interests: ['humor'] });
  assert.match(unpunctuated.reason, /pontuação/);
  const estimated = prepareLesson({ videoID: 'abcdefghijk', info: info('abcdefghijk'), captions: { manual: [{ text, start: 0, end: 20, hasWordTiming: false }], asr: null }, interests: ['humor'] });
  assert.match(estimated.reason, /Qualidade de legenda/);
});

test('linha do índice resume o Short e sobrevive a gravar e ler', () => {
  const { payload } = prepareLesson({ videoID: 'abcdefghijk', info: info('abcdefghijk'), captions: captions(), interests: ['streetInterviews'], now: new Date(NOW) });
  const row = indexRow(payload, { publishedAt: info('x').publishedAt, views: 480000, now: NOW });
  assert.equal(row.v, 'abcdefghijk');
  assert.equal(row.c, 'UC0123456789012345678901');
  assert.equal(row.n, payload.phrases.length);
  assert.ok(row.s > 0 && row.d > 0 && row.w > 0 && row.t > 0 && row.p > 0);

  const other = { ...row, v: 'zzzzzzzzzzz', l: 'advanced' };
  const documents = indexDocuments([row, other], 'agora');
  assert.deepEqual(documents.map((document) => document.id), ['_index_beginner_0', '_index_intermediate_0', '_index_advanced_0']);
  assert.ok(documents.every((document) => document.data.kind === 'index' && !('level' in document.data)), 'builds antigas filtram por level e não podem ver o índice');
  const parsed = parseIndexDocuments(documents.map((document) => document.data));
  assert.deepEqual(parsed.find((item) => item.v === 'abcdefghijk'), row);
  assert.equal(parsed.find((item) => item.v === 'zzzzzzzzzzz').l, 'advanced');
});

test('juntar linhas preserva o que só a atualização semanal sabe', () => {
  const merged = mergeRows([{ v: 'a', l: 'beginner', i: ['humor'], e: 7, x: true }], [{ v: 'a', l: 'beginner', i: ['humor'], t: 50 }, { v: 'b', l: 'advanced', i: ['news'] }]);
  assert.deepEqual(merged.find((row) => row.v === 'a'), { v: 'a', l: 'beginner', i: ['humor'], e: 7, x: true, t: 50 });
  assert.equal(merged.length, 2);
  assert.deepEqual(coverage(merged), { news: { beginner: 0, intermediate: 0, advanced: 1, total: 1 } }, 'indisponível não conta na cobertura');
});

test('canais confiáveis saem do índice e rodam em blocos por dia', () => {
  const channel = (letter) => `UC${letter.repeat(22)}`;
  const rows = [
    ...Array.from({ length: 6 }, (_, n) => ({ v: `a${n}`, c: channel('a'), i: n < 4 ? ['aviation'] : ['science'] })),
    ...Array.from({ length: 4 }, (_, n) => ({ v: `b${n}`, c: channel('b'), i: ['humor'] })),
    ...Array.from({ length: 5 }, (_, n) => ({ v: `c${n}`, c: channel('c'), i: ['news'] })),
    { v: 'semcanal', c: '', i: ['humor'] },
  ];
  const trusted = trustedChannels(rows);
  assert.deepEqual(trusted.map((item) => item.channelID), [channel('a'), channel('c')]);
  assert.deepEqual(trusted[0].interests, ['aviation', 'science']);
  const many = Array.from({ length: 100 }, (_, n) => ({ channelID: `c${n}` }));
  const today = channelsForToday(many, { now: NOW, perDay: 40 });
  const tomorrow = channelsForToday(many, { now: NOW + 24 * HOUR, perDay: 40 });
  assert.equal(today.length, 40);
  assert.notDeepEqual(today, tomorrow);
});

test('buscas do dia priorizam os temas mais magros', () => {
  const searches = searchesForToday({ aviation: { total: 98 }, lifestyle: { total: 1883 }, streetInterviews: { total: 127 } }, { now: NOW, perDay: 3 });
  assert.equal(searches.length, 3);
  assert.ok(!searches.some((search) => search.interest === 'lifestyle'));
  assert.ok(searches.every((search) => search.query.length > 3));
});

test('candidatos: só Short falado em inglês, inédito e em alta', () => {
  const fresh = info('aaaaaaaaaaa');
  assert.equal(Math.round(viewsPerHour(fresh, NOW)), 10000);
  const selected = selectCandidates([
    fresh,
    info('bbbbbbbbbbb', { views: 300 }),
    info('ccccccccccc', { short: { ok: true, seconds: 150 } }),
    info('ddddddddddd', { short: { ok: false, reason: 'horizontal (não é Short)', seconds: 40 } }),
    info('eeeeeeeeeee', { audioLanguage: 'pt' }),
    info('fffffffffff'),
    info('ggggggggggg'),
    info('hhhhhhhhhhh', { source: 'channel', views: 50, channelID: 'UC9999999999999999999999' }),
    info('iiiiiiiiiii', { source: 'channel', views: 50, channelID: 'UC9999999999999999999999', publishedAt: new Date(NOW - 90 * 24 * HOUR).toISOString() }),
    info('jjjjjjjjjjj', { channelID: 'UC1111111111111111111111', interests: ['aviation'], views: 20000 }),
  ], { known: new Set(['fffffffffff']), rejected: new Set(['ggggggggggg']), coverage: { aviation: { total: 98 }, streetInterviews: { total: 127 } }, now: NOW });
  assert.deepEqual(selected.map((item) => item.videoID), ['jjjjjjjjjjj', 'aaaaaaaaaaa', 'hhhhhhhhhhh'], 'tema mais magro primeiro; canal confiável dispensa estar em alta, mas precisa ser recente');
  const sameChannel = selectCandidates(Array.from({ length: 6 }, (_, n) => info(`kkkkkkkkkk${n}`)), { now: NOW });
  assert.equal(sameChannel.length, 3, 'no máximo 3 por canal por rodada');
});

test('rodada automática publica, registra recusas e para no primeiro 429', async () => {
  const calls = { published: [], rejected: [], log: [] };
  const deps = {
    fetchCaptions: async (id) => {
      if (id === 'semlegenda1') throw new Error('Sem legenda em inglês para este vídeo.');
      if (id === 'limitado429') throw new RateLimitedError();
      return captions(id === 'rapidoooooo' ? 0.2 : 0.4);
    },
    publish: async (id, document, payload) => calls.published.push({ id, document, payload }),
    reject: async (id, reason) => calls.rejected.push({ id, reason }),
    log: (line) => calls.log.push(line),
  };
  const candidates = ['boaaaaaaaaa', 'semlegenda1', 'rapidoooooo', 'limitado429', 'nuncachega1'].map((id) => info(id));
  const result = await runAuto({ candidates, deps, now: new Date(NOW) });
  assert.deepEqual(result.published.map((item) => [item.videoID, item.level]), [['boaaaaaaaaa', 'beginner'], ['rapidoooooo', 'advanced']]);
  assert.deepEqual(calls.rejected, [{ id: 'semlegenda1', reason: 'Sem legenda em inglês' }]);
  assert.equal(result.stoppedBy, 'HTTP 429');
  assert.equal(result.rows.length, 2);
  const stored = calls.published[0].document;
  assert.equal(stored.status, 'approved');
  assert.equal(stored.level, 'beginner');
  assert.equal(JSON.parse(stored.payload).videoID, 'boaaaaaaaaa');
  assert.equal(stored.views, 480000);

  const dry = { published: 0, rejected: 0 };
  const simulated = await runAuto({ candidates: candidates.slice(0, 2), dryRun: true, max: 1, now: new Date(NOW), deps: { ...deps, publish: async () => { dry.published += 1; }, reject: async () => { dry.rejected += 1; } } });
  assert.deepEqual([simulated.published.length, dry.published, dry.rejected], [1, 0, 0], 'simulação não grava nada');
  assert.equal(simulated.stoppedBy, 'limite');
});

test('bloqueio de IP: legendas que nunca baixam não viram recusa', async () => {
  const rejected = [];
  const deps = {
    fetchCaptions: async () => { throw new Error('Sem legenda em inglês'); },
    publish: async () => { throw new Error('não deveria publicar'); },
    reject: async (id) => { rejected.push(id); },
    log: () => {},
  };
  const candidates = ['bloqueado01', 'bloqueado02', 'bloqueado03', 'bloqueado04'].map((id) => info(id));
  const result = await runAuto({ candidates, deps, now: new Date(NOW) });
  assert.equal(result.stoppedBy, 'bloqueio');
  assert.deepEqual([rejected, result.rejected], [[], []]);
});

test('falhas antes da primeira legenda boa viram recusa quando uma baixa', async () => {
  const rejected = [];
  const deps = {
    fetchCaptions: async (id) => { if (id.startsWith('sem')) throw new Error('Sem legenda em inglês'); return captions(); },
    publish: async () => {},
    reject: async (id) => { rejected.push(id); },
    log: () => {},
  };
  const candidates = ['semlegenda1', 'semlegenda2', 'boaaaaaaaaa'].map((id) => info(id));
  const result = await runAuto({ candidates, deps, now: new Date(NOW) });
  assert.equal(result.stoppedBy, null);
  assert.deepEqual(rejected, ['semlegenda1', 'semlegenda2']);
  assert.deepEqual(result.published.map((item) => item.videoID), ['boaaaaaaaaa']);
});

test('fila: mais antiga primeiro, ordem da rodada mantida, vencidos e corrompidos saem', () => {
  const entry = (id, rank, ageHours) => ({ id, ...queueEntry(info(id), rank, NOW - ageHours * HOUR) });
  const { candidates, stale } = orderQueue([
    entry('hoje0000001', 1, 1), entry('hoje0000000', 0, 1), entry('ontem000000', 0, 25),
    entry('velho000000', 0, 24 * 8), { id: 'quebrado000', info: '{', rank: 0, queuedAt: NOW },
  ], { now: NOW });
  assert.deepEqual(candidates.map((item) => item.videoID), ['ontem000000', 'hoje0000000', 'hoje0000001']);
  assert.deepEqual(stale.sort(), ['quebrado000', 'velho000000']);
  assert.equal(candidates[0].interests[0], 'streetInterviews');
});
