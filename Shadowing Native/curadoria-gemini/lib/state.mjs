// Estado da curadoria automática no Firestore, para rodar igual no Mac e na nuvem:
// o índice (`approvedShorts/_index_*`) diz o que já está no catálogo; `curationState/rejected_*` guarda os recusados.
import { indexDocuments, mergeRows, parseIndexDocuments } from './catalog-index.mjs';

const REJECTED_PER_DOCUMENT = 20000;

export async function loadIndexRows(db) {
  const snapshot = await db.collection('approvedShorts').where('kind', '==', 'index').get();
  return parseIndexDocuments(snapshot.docs.map((document) => document.data()));
}

export async function saveIndexRows(db, rows) {
  const documents = indexDocuments(rows);
  const batch = db.batch();
  for (const document of documents) batch.set(db.collection('approvedShorts').doc(document.id), document.data);
  // Blocos que sobraram de um índice maior (catálogo encolheu) deixam de existir.
  const keep = new Set(documents.map((document) => document.id));
  const existing = await db.collection('approvedShorts').where('kind', '==', 'index').get();
  for (const document of existing.docs) if (!keep.has(document.id)) batch.delete(document.ref);
  await batch.commit();
  return documents;
}

export async function addIndexRows(db, incoming) {
  if (!incoming.length) return null;
  return saveIndexRows(db, mergeRows(await loadIndexRows(db), incoming));
}

// Fila do modo híbrido: a nuvem descobre (API oficial funciona de qualquer IP) e grava `curationQueue/{videoID}`;
// o Mac baixa as legendas (o YouTube bloqueia legendas para IPs de datacenter) e publica.
export const QUEUE_MAX_AGE_DAYS = 7;

export function queueEntry(info, rank, now = Date.now()) {
  return { info: JSON.stringify(info), rank, queuedAt: now };
}

// Mais antigo primeiro (cada rodada já vem ordenada pela descoberta); vencidos saem: o "em alta" passou.
export function orderQueue(entries, { now = Date.now(), maxAgeDays = QUEUE_MAX_AGE_DAYS } = {}) {
  const fresh = [];
  const stale = [];
  for (const entry of entries) {
    let info = null;
    try { info = JSON.parse(entry.info); } catch { /* entrada corrompida sai da fila */ }
    if (!info?.videoID || !(now - entry.queuedAt <= maxAgeDays * 86400000)) stale.push(entry.id);
    else fresh.push({ ...entry, info });
  }
  fresh.sort((a, b) => a.queuedAt - b.queuedAt || a.rank - b.rank);
  return { candidates: fresh.map((entry) => entry.info), stale };
}

export async function enqueue(db, candidates, now = Date.now()) {
  for (let offset = 0; offset < candidates.length; offset += 400) {
    const batch = db.batch();
    candidates.slice(offset, offset + 400).forEach((info, at) => {
      batch.set(db.collection('curationQueue').doc(info.videoID), queueEntry(info, offset + at, now));
    });
    await batch.commit();
  }
}

export async function loadQueue(db) {
  const snapshot = await db.collection('curationQueue').get();
  return snapshot.docs.map((document) => ({ id: document.id, ...document.data() }));
}

export async function removeFromQueue(db, ids) {
  const unique = [...new Set(ids)];
  for (let offset = 0; offset < unique.length; offset += 400) {
    const batch = db.batch();
    for (const id of unique.slice(offset, offset + 400)) batch.delete(db.collection('curationQueue').doc(id));
    await batch.commit();
  }
}

export async function loadRejected(db) {
  const snapshot = await db.collection('curationState').get();
  const ids = new Set();
  for (const document of snapshot.docs) {
    if (document.id.startsWith('rejected_')) for (const id of document.data().ids || []) ids.add(id);
  }
  return ids;
}

export async function addRejected(db, ids) {
  const fresh = [...new Set(ids)];
  if (!fresh.length) return;
  const { FieldValue } = await import('firebase-admin/firestore');
  const snapshot = await db.collection('curationState').get();
  const shards = snapshot.docs.filter((document) => document.id.startsWith('rejected_'))
    .map((document) => ({ number: Number(document.id.slice(9)), size: (document.data().ids || []).length }))
    .sort((a, b) => a.number - b.number);
  let last = shards.at(-1) || { number: 0, size: 0 };
  for (let offset = 0; offset < fresh.length;) {
    if (last.size >= REJECTED_PER_DOCUMENT) last = { number: last.number + 1, size: 0 };
    const slice = fresh.slice(offset, offset + Math.min(500, REJECTED_PER_DOCUMENT - last.size));
    await db.collection('curationState').doc(`rejected_${last.number}`).set({ ids: FieldValue.arrayUnion(...slice) }, { merge: true });
    last.size += slice.length;
    offset += slice.length;
  }
}
