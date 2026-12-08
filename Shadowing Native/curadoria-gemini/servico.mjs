#!/usr/bin/env node
// Modo híbrido, parte do Mac: agenda `node cli.mjs processar` no launchd (a cada 3 h e ao ligar/acordar o Mac).
// O GitHub Actions descobre os Shorts e enche `curationQueue`; daqui saem as legendas, que o YouTube bloqueia em datacenter.
// Uso: node servico.mjs instalar | situacao | remover
import { execFileSync } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const label = 'com.edromeroc.shadowing-curadoria-fila';
const agentPath = path.join(os.homedir(), 'Library', 'LaunchAgents', `${label}.plist`);
const logs = path.join(os.homedir(), 'Library', 'Logs');
const domain = `gui/${process.getuid()}`;
const INTERVAL_SECONDS = 3 * 3600;

const escapeXML = (value) => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const launchctl = (...args) => execFileSync('/bin/launchctl', args, { stdio: 'pipe', encoding: 'utf8' });

const action = process.argv[2];
if (action === 'instalar') {
  await mkdir(path.dirname(agentPath), { recursive: true });
  await mkdir(logs, { recursive: true });
  // caffeinate -i: o Mac não dorme no meio de uma rodada.
  const program = ['/usr/bin/caffeinate', '-i', process.execPath, path.join(root, 'cli.mjs'), 'processar'];
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array>${program.map((item) => `<string>${escapeXML(item)}</string>`).join('')}</array>
<key>WorkingDirectory</key><string>${escapeXML(root)}</string>
<key>RunAtLoad</key><true/>
<key>StartInterval</key><integer>${INTERVAL_SECONDS}</integer>
<key>StandardOutPath</key><string>${escapeXML(path.join(logs, 'ShadowingCuradoriaFila.log'))}</string>
<key>StandardErrorPath</key><string>${escapeXML(path.join(logs, 'ShadowingCuradoriaFila.error.log'))}</string>
</dict></plist>
`;
  try { launchctl('bootout', domain, agentPath); } catch { /* não estava instalado */ }
  await writeFile(agentPath, plist, { mode: 0o644 });
  launchctl('bootstrap', domain, agentPath);
  console.log(`Instalado: ${agentPath}\nRoda a cada 3 h. Log: ~/Library/Logs/ShadowingCuradoriaFila.log`);
} else if (action === 'situacao') {
  try { console.log(launchctl('print', `${domain}/${label}`).split('\n').filter((line) => /state|last exit|runs/.test(line)).join('\n')); } catch { console.log('Não instalado.'); }
} else if (action === 'remover') {
  try { launchctl('bootout', domain, agentPath); } catch { /* já parado */ }
  await rm(agentPath, { force: true });
  console.log('Removido. A fila e o catálogo continuam no Firestore.');
} else {
  console.log('Use: node servico.mjs instalar | situacao | remover');
  process.exitCode = 1;
}
