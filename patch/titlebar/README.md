# titlebar

Porta em Go do patch que faz o OpenCode Desktop no Linux se comportar
como no Windows (janela sem frame nativo + barra do próprio app com
`titleBarOverlay`). Origem: `EmanuProds/opencode-desktop-titlebar`
(script Python, mantido como referência/legado).

## O que faz

Sete trocas de **mesmo tamanho em bytes** dentro do `app.asar`
(main + renderer), trocando testes `win32`/`windows` por checagens
equivalentes que incluem o Linux. A sétima oculta o botão de update
embutido esvaziando a lista de itens da titlebar (o registry
`titlebar-item` só carrega esse item; updates chegam pelo rebuild
da imagem). Sem rebuild de asar, sem deslocar offsets. Se um
snippet não é encontrado (bundle mudou), **aborta sem tocar em
nada**. Depois de patchear, valida a sintaxe do trecho do
overlay com `node --check` — sem node ou com erro de parse, sai
com erro (nunca instala cego).

## Build

```bash
go build -o titlebar .
```

## Uso

```bash
titlebar            # aplica (idempotente)
titlebar --check    # exit 0 se tudo patcheado, 1 senão
titlebar --revert   # volta aos trechos originais
```

Pré-requisitos: escrever no `app.asar` (sudo no `/usr/lib` ou
`/opt`) e `node` no PATH (ou em mise) só para a validação final.

Localiza o `app.asar` via `rpm -ql opencode-desktop`, `pacman -Ql
opencode-desktop-bin` ou fallbacks (`/usr/lib/opencode-desktop`,
`/opt/opencode-desktop`, `/opt/OpenCode`).

Variáveis: `OPENCODE_ASAR_OVERRIDE` (caminho direto, p/ testes),
`OPENCODE_PATCH_HOME` (base do estado em
`<home>/.local/state/opencode-desktop-titlebar/`; sob sudo usa o
home do `SUDO_USER`).

Códigos de saída: `0` ok · `1` asar não encontrado ou `--check`
não totalmente patcheado · `2` falha de patch/uso.

## Paridade com o Python

Mesma tabela de patches, mesmas âncoras (incl. regex estrutural do
memo de largura reservada), mesma ordem de busca de variantes e
mesmos prints. Verificação feita na migração: binário Go e script
Python produziram `app.asar` **byte a byte idênticos** a partir da
mesma cópia original (bundle 2.5.1), e o `--revert` em Go volta ao
estado não-patcheado byte a byte igual ao `--revert` do Python.
Testes: `go test ./...`.

## Uso na ISO imutável (fedorapi)

Em distro imutável não existe patch em runtime (hook/systemd):
a fonte Go é vendorizada em `/opt/fedorapi/titlebar` na imagem
e um script de build a compila e roda **depois** de instalar o RPM
oficial do Desktop. Se um update do OpenCode quebrar uma âncora,
o script aborta intocado e o build apenas avisa (fail-soft) — a
ISO sai sem o patch, mas funcionando. Correção = commit aqui;
o próximo build já sai corrigido.
