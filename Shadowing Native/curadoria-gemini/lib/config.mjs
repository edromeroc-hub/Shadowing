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

// Conta de serviço ao lado do curator.env: o mesmo pacote serve no Windows, onde o caminho do Mac não existe.
const siblingCredentials = path.join(path.dirname(configPath), 'firebase-service-account.json');

async function readCredentials(values) {
  if (values.FIREBASE_SERVICE_ACCOUNT) return values.FIREBASE_SERVICE_ACCOUNT;
  for (const file of [values.GOOGLE_APPLICATION_CREDENTIALS, siblingCredentials].filter(Boolean)) {
    try { return await readFile(file, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  throw new Error(`Conta de serviço não encontrada (GOOGLE_APPLICATION_CREDENTIALS nem ${siblingCredentials}).`);
}

export async function firestore() {
  const values = await loadConfig();
  if (values.FIREBASE_PROJECT_ID !== 'shadowing-commercial-edromero') {
    throw new Error('FIREBASE_PROJECT_ID ausente ou diferente de shadowing-commercial-edromero no curator.env.');
  }
  const { initializeApp, cert, getApps } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  if (!getApps().length) {
    const credential = JSON.parse(await readCredentials(values));
    initializeApp({ credential: cert(credential), projectId: values.FIREBASE_PROJECT_ID });
  }
  return getFirestore();
}
