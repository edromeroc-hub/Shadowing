import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// Usa as mesmas credenciais que o Mac já tem para o curador. Nada aqui é impresso.
export const configPath = path.join(os.homedir(), '.config', 'shadowing-curator', 'curator.env');

// Na nuvem (GitHub Actions) não há curator.env: as credenciais vêm dos segredos do repositório, como variáveis de ambiente.
function environmentConfig(environment = process.env) {
  if (!environment.YOUTUBE_DATA_API_KEY && !environment.FIREBASE_SERVICE_ACCOUNT) return null;
  return {
    YOUTUBE_DATA_API_KEY: environment.YOUTUBE_DATA_API_KEY || '',
    FIREBASE_PROJECT_ID: 'shadowing-commercial-edromero',
    FIREBASE_SERVICE_ACCOUNT: environment.FIREBASE_SERVICE_ACCOUNT || '',
  };
}

export async function loadConfig() {
  const fromEnvironment = environmentConfig();
  if (fromEnvironment) return fromEnvironment;
  let text;
  try {
    text = await readFile(configPath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`Configuração não encontrada em ${configPath}. Veja curator/README.md.`);
    throw error;
  }
  const values = {};
  for (const line of text.split('\n')) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (match && !line.trim().startsWith('#')) values[match[1]] = match[2].replace(/^["']|["']$/g, '');
  }
  return values;
}

export async function youtubeKey() {
  const key = (await loadConfig()).YOUTUBE_DATA_API_KEY;
  if (!key || key.includes('COLE_')) throw new Error('YOUTUBE_DATA_API_KEY ausente no curator.env.');
  return key;
}

export async function firestore() {
  const values = await loadConfig();
  if (values.FIREBASE_PROJECT_ID !== 'shadowing-commercial-edromero' || !(values.GOOGLE_APPLICATION_CREDENTIALS || values.FIREBASE_SERVICE_ACCOUNT)) {
    throw new Error('FIREBASE_PROJECT_ID ou GOOGLE_APPLICATION_CREDENTIALS ausentes no curator.env.');
  }
  const { initializeApp, cert, getApps } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  if (!getApps().length) {
    const credential = JSON.parse(values.FIREBASE_SERVICE_ACCOUNT || await readFile(values.GOOGLE_APPLICATION_CREDENTIALS, 'utf8'));
    initializeApp({ credential: cert(credential), projectId: values.FIREBASE_PROJECT_ID });
  }
  return getFirestore();
}
