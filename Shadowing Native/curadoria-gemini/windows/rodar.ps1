# Uma rodada da curadoria automática na máquina Windows dedicada (o Agendador de Tarefas chama a cada 3 h).
# 1. git pull (código sempre atualizado)  2. descoberta 1x por dia  3. processa a fila (legendas + publicação)
# 4. atualização semanal do índice. Tudo sequencial: nunca duas gravações do índice ao mesmo tempo.
$ErrorActionPreference = 'Continue'
$curadoria = Split-Path -Parent $PSScriptRoot
$dados = Join-Path $env:LOCALAPPDATA 'ShadowingCuradoria'
New-Item -ItemType Directory -Force -Path $dados | Out-Null
$log = Join-Path $dados 'curadoria.log'
# Registro fora do repositório: o git pull não pode encontrar arquivo alterado.
$env:CURADORIA_REGISTRO = Join-Path $dados 'registro.jsonl'

if ((Test-Path $log) -and (Get-Item $log).Length -gt 5MB) { Move-Item -Force $log "$log.old" }
function Escrever([string]$texto) { "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $texto" | Out-File -Append -Encoding utf8 $log }
function Executar([string]$programa, [string[]]$argumentos) {
  & $programa @argumentos 2>&1 | ForEach-Object { "$_" } | Out-File -Append -Encoding utf8 $log
  return $LASTEXITCODE
}
function Vencido([string]$nome, [double]$horas) {
  $marca = Join-Path $dados $nome
  return -not (Test-Path $marca) -or ((Get-Date) - (Get-Item $marca).LastWriteTime).TotalHours -ge $horas
}
function Marcar([string]$nome) { Set-Content -Path (Join-Path $dados $nome) -Value (Get-Date -Format o) }

Set-Location $curadoria
Escrever '=== início da rodada ==='

if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Escrever 'ERRO: node não está no PATH.'; exit 1 }

$antes = (Get-FileHash package-lock.json).Hash
if ((Executar 'git' @('pull', '--ff-only', '--quiet')) -ne 0) { Escrever 'Aviso: git pull falhou; sigo com o código atual.' }
$depois = (Get-FileHash package-lock.json).Hash
if ($antes -ne $depois -or -not (Test-Path 'node_modules')) {
  Escrever 'Dependências mudaram: npm ci'
  Executar 'npm' @('ci', '--no-audit', '--no-fund') | Out-Null
}

$cli = Join-Path $curadoria 'cli.mjs'

# Descoberta: ~1.250 unidades de cota do YouTube (de 10.000/dia). Uma vez por dia.
if (Vencido 'ultima-descoberta.txt' 20) {
  Escrever 'Descoberta do dia'
  if ((Executar 'node' @($cli, 'descobrir')) -eq 0) { Marcar 'ultima-descoberta.txt' }
}

# Legendas da fila: publica ou recusa. Para sozinho no HTTP 429 ou se parecer bloqueio; o resto fica para a próxima rodada.
Escrever 'Processando a fila'
Executar 'node' @($cli, 'processar') | Out-Null

# Atualização semanal: views, em alta e vídeos fora do ar no índice (~100 unidades de cota).
if (Vencido 'ultimo-refrescar.txt' (24 * 7)) {
  Escrever 'Atualização semanal do índice'
  if ((Executar 'node' @($cli, 'refrescar')) -eq 0) { Marcar 'ultimo-refrescar.txt' }
}

Escrever '=== fim da rodada ==='
