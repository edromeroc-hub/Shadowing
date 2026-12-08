# Instala a curadoria automática como tarefa do Agendador do Windows (a cada 3 h e ao ligar a máquina).
# Rode no PowerShell como administrador:  powershell -ExecutionPolicy Bypass -File instalar.ps1
# Para tirar:                              powershell -ExecutionPolicy Bypass -File instalar.ps1 -Remover
param([switch]$Remover)
$ErrorActionPreference = 'Stop'
$nomeTarefa = 'ShadowingCuradoria'

if ($Remover) {
  Unregister-ScheduledTask -TaskName $nomeTarefa -Confirm:$false -ErrorAction SilentlyContinue
  Write-Host 'Tarefa removida. Catálogo, fila e credenciais continuam onde estavam.'
  exit 0
}

$curadoria = Split-Path -Parent $PSScriptRoot
$rodar = Join-Path $PSScriptRoot 'rodar.ps1'
$pastaConfig = Join-Path $env:USERPROFILE '.config\shadowing-curator'

function Falhar([string]$texto) { Write-Host "ERRO: $texto" -ForegroundColor Red; exit 1 }
function Ok([string]$texto) { Write-Host "OK  $texto" -ForegroundColor Green }

# 1. Programas
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Falhar 'Node.js não encontrado. Instale: winget install OpenJS.NodeJS.LTS' }
$versao = [int]((node --version).TrimStart('v').Split('.')[0])
if ($versao -lt 20) { Falhar "Node $versao é antigo; precisa do 20 ou mais novo." }
if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Falhar 'Git não encontrado. Instale: winget install Git.Git' }
Ok "Node $(node --version) e Git"

# 2. Credenciais: só confere se existem. Nada é lido para a tela.
$arquivoEnv = Join-Path $pastaConfig 'curator.env'
$conta = Join-Path $pastaConfig 'firebase-service-account.json'
if (-not (Test-Path $arquivoEnv)) { Falhar "Falta $arquivoEnv (copie do Mac)." }
if (-not (Test-Path $conta)) { Falhar "Falta $conta (copie do Mac)." }
if (-not (Select-String -Path $arquivoEnv -Pattern '^\s*YOUTUBE_DATA_API_KEY\s*=' -Quiet)) { Falhar 'curator.env sem a linha YOUTUBE_DATA_API_KEY.' }
if (-not (Select-String -Path $arquivoEnv -Pattern '^\s*FIREBASE_PROJECT_ID\s*=\s*"?shadowing-commercial-edromero' -Quiet)) { Falhar 'curator.env sem FIREBASE_PROJECT_ID=shadowing-commercial-edromero.' }
Ok 'Credenciais no lugar'

# 3. Dependências e testes
Set-Location $curadoria
npm ci --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { Falhar 'npm ci falhou.' }
npm test
if ($LASTEXITCODE -ne 0) { Falhar 'Os testes falharam.' }
Ok 'Dependências e testes'

# 4. Esta máquina consegue baixar legendas? (É o motivo de rodar aqui e não na nuvem.)
node cli.mjs testar-legendas
if ($LASTEXITCODE -ne 0) { Falhar 'Esta máquina não baixou legendas do YouTube. Não instale aqui.' }
Ok 'Legendas baixam nesta máquina'

# 5. Firestore acessível (só leitura)
node cli.mjs processar --dry-run
if ($LASTEXITCODE -ne 0) { Falhar 'Não consegui ler o Firestore com a conta de serviço.' }
Ok 'Firestore'

# 6. Tarefa agendada. S4U: roda mesmo sem ninguém logado, sem guardar senha.
$acao = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$rodar`"" -WorkingDirectory $curadoria
$gatilhos = @(
  (New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(2) -RepetitionInterval (New-TimeSpan -Hours 3) -RepetitionDuration (New-TimeSpan -Days 3650)),
  (New-ScheduledTaskTrigger -AtStartup)
)
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType S4U -RunLevel Limited
$ajustes = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit (New-TimeSpan -Hours 2) -MultipleInstances IgnoreNew -RestartCount 2 -RestartInterval (New-TimeSpan -Minutes 30)
Register-ScheduledTask -TaskName $nomeTarefa -Action $acao -Trigger $gatilhos -Principal $principal -Settings $ajustes -Force | Out-Null
Ok "Tarefa '$nomeTarefa' instalada: primeira rodada em 2 minutos, depois a cada 3 h."
Write-Host "Log: $(Join-Path $env:LOCALAPPDATA 'ShadowingCuradoria\curadoria.log')"
