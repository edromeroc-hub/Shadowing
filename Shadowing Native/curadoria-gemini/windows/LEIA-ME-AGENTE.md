# Curadoria automática no Windows: instruções para o agente

Você é um agente (Claude Code ou similar) numa máquina Windows que fica ligada 24 h. Sua tarefa é deixar esta máquina rodando sozinha a curadoria de Shorts do app **Shadowing Native**. Leia tudo antes de começar e siga a ordem.

## O que esta máquina vai fazer

A cada 3 horas, e sempre que o Windows ligar, a tarefa agendada `ShadowingCuradoria` roda `windows/rodar.ps1`, que:

1. Atualiza o código (`git pull`). O repositório é público, então não precisa de login no GitHub.
2. Uma vez por dia, descobre Shorts em alta no YouTube pela API oficial e grava a fila `curationQueue` no Firestore (`node cli.mjs descobrir`).
3. Baixa as legendas da fila, divide em frases, publica no catálogo do app ou recusa (`node cli.mjs processar`).
4. Uma vez por semana, atualiza views, tendência e vídeos fora do ar no índice (`node cli.mjs refrescar`).

Por que no Windows e não na nuvem: o YouTube não entrega legendas para IPs de datacenter (GitHub Actions baixou 0 de 5). Uma conexão residencial baixa normalmente.

## Regras (obrigatórias)

1. **Nunca leia, imprima, copie nem envie** o conteúdo de `curator.env`, de `firebase-service-account.json` ou de qualquer chave. Só confira se os arquivos existem. Os scripts carregam as credenciais sozinhos.
2. **Não baixe vídeo nem áudio** do YouTube. Só metadados e legendas, que é o que os scripts fazem.
3. **Não faça `git commit`, `push` nem `reset`** neste repositório. Esta máquina só lê o código.
4. **Não altere o código.** Se algo falhar, pare e relate ao usuário com a mensagem de erro exata. Não improvise correções.
5. Os scripts publicam no app real. Não rode `node cli.mjs publicar`, `despublicar` nem `auto` à mão; só o que está neste guia.
6. Se aparecer **HTTP 429** do YouTube, não insista: o bloqueio dura mais de 40 min. A tarefa agendada tenta de novo sozinha.

## Passo a passo

### 1. Programas

Confira no PowerShell. Se faltar, instale com `winget`:

```powershell
node --version   # precisa ser v20 ou mais novo
git --version
winget install OpenJS.NodeJS.LTS   # só se faltar o Node
winget install Git.Git             # só se faltar o Git
```

Depois de instalar, feche e abra o PowerShell para o PATH atualizar.

### 2. Código (clone parcial, só a pasta da curadoria)

```powershell
git clone --filter=blob:none --sparse https://github.com/edromeroc-hub/Shadowing.git C:\Shadowing
cd C:\Shadowing
git sparse-checkout set "Shadowing Native/curadoria-gemini"
```

Se `C:\Shadowing` já existir, só rode `git -C C:\Shadowing pull --ff-only`.

### 3. Credenciais (o usuário copia; você só confere)

Peça ao usuário para copiar **do Mac** estes dois arquivos para `%USERPROFILE%\.config\shadowing-curator\`:

- `curator.env`
- `firebase-service-account.json`

No Mac eles ficam em `~/.config/shadowing-curator/`. Oriente o usuário a transferir por pendrive ou outro meio privado, **nunca por e-mail, chat ou git**. O caminho `GOOGLE_APPLICATION_CREDENTIALS` que está dentro do `curator.env` é do Mac; não precisa mudar: o código usa o `firebase-service-account.json` da mesma pasta.

Confira só a existência:

```powershell
Test-Path "$env:USERPROFILE\.config\shadowing-curator\curator.env"
Test-Path "$env:USERPROFILE\.config\shadowing-curator\firebase-service-account.json"
```

### 4. Instalação (PowerShell como administrador)

O registro da tarefa precisa de administrador. Se você não estiver num PowerShell elevado, peça ao usuário para abrir "Windows PowerShell (Admin)" e rodar:

```powershell
cd "C:\Shadowing\Shadowing Native\curadoria-gemini\windows"
powershell -ExecutionPolicy Bypass -File instalar.ps1
```

O instalador confere programas e credenciais, roda `npm ci` e os testes, testa se esta máquina baixa legendas, testa a leitura do Firestore e registra a tarefa. Ele para no primeiro problema com `ERRO: ...`. Todas as linhas devem sair com `OK`.

### 5. Conferência

A primeira rodada começa 2 minutos depois da instalação. Para não esperar:

```powershell
Start-ScheduledTask -TaskName ShadowingCuradoria
```

Espere alguns minutos e leia o log:

```powershell
Get-Content "$env:LOCALAPPDATA\ShadowingCuradoria\curadoria.log" -Tail 40
Get-ScheduledTaskInfo -TaskName ShadowingCuradoria   # LastTaskResult 0 = sucesso
```

Uma rodada boa tem `Descoberta: ... vídeos inéditos`, `Fila: N para processar`, linhas `PUBLICADO` ou `REJEITADO` e termina com `=== fim da rodada ===`.

Se o log estiver vazio ou não existir depois de 10 minutos, a tarefa pode não estar achando o perfil do usuário. Relate ao usuário o `LastTaskResult` e não mude o código.

### 6. Relatório ao usuário

Diga em poucas linhas: o que foi instalado, quantos Shorts a primeira rodada publicou e recusou, e onde fica o log. Se a rodada parou por `bloqueio` ou `HTTP 429`, diga isso.

## Manutenção

- Situação: `Get-ScheduledTaskInfo -TaskName ShadowingCuradoria`
- Log: `%LOCALAPPDATA%\ShadowingCuradoria\curadoria.log` (gira em 5 MB)
- Registro local das decisões desta máquina: `%LOCALAPPDATA%\ShadowingCuradoria\registro.jsonl`
- Remover: `powershell -ExecutionPolicy Bypass -File instalar.ps1 -Remover` (como administrador)
- Forçar nova descoberta hoje: apague `%LOCALAPPDATA%\ShadowingCuradoria\ultima-descoberta.txt` (só com o OK do usuário: gasta cota)
