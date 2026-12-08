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
