# ModuDock

Barra de tarefas e menu de aplicativos do **Zorin OS 18**, tirados da ISO
oficial, com os **Módulos Extras** — agora sob o nome **ModuDock**.

O instalador padrão instala **uma extensão** — barra de tarefas e menu de
aplicativos juntos, como no Zorin — e três chaves de configuração.
Ele **não** troca o seu tema, os ícones, as fontes, o papel de parede, os sons,
os atalhos nem as preferências de mouse/touchpad: o resto do desktop continua
exatamente como está.

## O que é instalado (padrão)

| O quê | Onde | Origem |
| --- | --- | --- |
| **Uma** extensão com barra + menu, "**ModuDock**" em Extensões | `zorin-taskbar@zorinos.com` (v71) | `extension/`, montada das duas da ISO |
| Barra de tarefas | `extension/` (raiz) | `zorin-taskbar@zorinos.com` v70 da ISO |
| Menu de aplicativos | `extension/menu/` | `zorin-menu@zorinos.com` da ISO |
| Schemas dos dois | `org.gnome.shell.extensions.zorin-{taskbar,menu}` | `/usr/share/glib-2.0/schemas/` da ISO |

As duas extensões do Zorin viram uma só: no Zorin o menu é uma extensão separada
que encontra a barra pelo UUID `zorin-taskbar@zorinos.com` e pelo
`global.zorinTaskbar`. Mantendo esse UUID e movendo o menu para dentro da barra,
o código do menu roda sem alterações e você vê um item só em Extensões.

Uma consequência útil: o menu se prende aos painéis da própria extensão, sem
depender do estado de outra (`isExtensionEnabled` só aceita `ACTIVE`, e durante o
nosso próprio `enable()` a extensão ainda está `ACTIVATING` — era isso que fazia
o menu cair no painel padrão do GNOME).

## Módulos Extras

Os módulos do **ModuDock** vêm junto: player de música (MPRIS),
previsão do tempo, finanças, alertas de live, pomodoro, histórico da área de
transferência, seletor de emojis, encurtador/QR, assistente de IA, leitor RSS,
gerenciador de tarefas, rede e velocidade, lançador de comandos e conta-gotas/régua.
São **quatorze botões opcionais** na barra, todos **desligados por padrão**,
ligados em Preferências → **Módulos Extras**. O **Celular**, sozinho, não é um
módulo: o botão dele fica fixo na barra, ao lado dos indicadores de rede, Wi‑Fi
e energia, e se configura em Preferências → **Connect**.

| Onde | O quê |
| --- | --- |
| `extension/modules/` | o código dos módulos e o `manager.js`, que os prende nas caixas da barra |
| `extension/schemas/org.gnome.shell.extensions.zorin-modules.gschema.xml` | as chaves (`*-enabled`, e as do módulo) |
| Preferências → Módulos Extras | interruptor de cada módulo e as configurações dele |

Desligado, o módulo é destruído por inteiro (nenhum timeout, sinal ou ator fica
para trás). Cada módulo escolhe o lado da barra (`right`, `center`, `left`) e em
quais monitores aparece (`-1` em todos, `0` no primeiro…), nas linhas
**Posição na barra** e **Monitores** de Preferências → Módulos Extras.

As três posições são relativas ao menu e à bandeja, não ao layout escolhido no
Zorin: **antes do menu** (canto esquerdo), **depois do menu** (entre o menu e os
apps) e **junto dos indicadores** do sistema (volume, internet, energia). Com o
menu e as janelas centralizados, o conjunto todo é que fica no centro, mas a
ordem se mantém.
O padrão é a direita, antes da bandeja e do relógio. Nada de cor fixa: os
módulos usam os widgets nativos
(`.panel-button`, `.system-status-icon`, `PopupMenu`), então seguem o tema
claro/escuro e a cor de destaque do sistema. Os textos são em pt-BR.

O **Player de Música** (`music`) segue o MPRIS de qualquer player aberto
(Spotify, YouTube Music, VLC, Rhythmbox): pílula colorida pela capa, letra
sincronizada e controles. A chave do **TMDB (v3)** em Preferências → Módulos
Extras → Player de Música é **opcional e puramente estética**: com ela, o
popover mostra o pôster, o nome da obra e a temporada/episódio quando o título
traz marcas como `S02E05`, `2x05` ou `Temporada 2, Episódio 5`; sem ela, o
módulo funciona exatamente como antes. A chave do **YouTube Data API v3**, no
mesmo lugar, também é opcional e estética: quando o player expõe um vídeo do
YouTube (título, álbum ou nome do player), o popover mostra o canal, o ano e o
pôster do vídeo. A consulta usa a cota do YouTube Data API: quando a URL do
vídeo está disponível, custa 1 unidade; sem ela, a busca custa 100 por vídeo.

O **Gerenciador de Tarefas** (`taskmanager`) é o resumo do monitor do sistema
na barra: CPU e memória em porcentagem, e um popover com o processador, a
memória, o swap e os processos que mais consomem — ordenados por CPU, memória
ou nome, com busca e botão **×** para encerrar (SIGTERM). Os números saem de
`/proc` (`stat`, `meminfo`, `<pid>/stat`), sem libgtop, então funciona em
qualquer distro com GNOME. O processo do próprio Shell nunca ganha o botão de
encerrar.

O **Rede & Velocidade** (`netmon`) mostra o tráfego de download e upload na
barra a partir de `/proc/net/dev` (interface padrão por `/proc/net/route`) e o
popover tem duas abas:

- **Teste** — botão circular INICIAR/RETESTAR (o anel mostra Ping, Download e
  Upload e cancela com um clique), download em ciano e upload em roxo, os três
  pings (ocioso, sob download e sob upload, com jitter), e quatro notas de 0% a
  100%: **Navegar**, **Jogar**, **Assistir** e **Chamada**. A sanfona **Mais
  detalhes técnicos** mostra tráfego ao vivo, interface, IP local e público,
  provedor, datacenter do Cloudflare, jitter, as outras interfaces e o botão
  **Testar apenas ping** (1–2 s, menos de 100 kB).
- **Histórico** — média de download, upload e ping, lista dos testes salvos
  (clique expande os pings, o provedor e as quatro notas; a lixeira exclui),
  **Exportar PDF**, **Exportar TXT** e **Limpar** (com confirmação). Os
  relatórios vão para `~/Documentos` (ou `~/Downloads`) como
  `ModuDock_Velocidade_AAAA-MM-DD.pdf/.txt`.

O teste mede ping ocioso, jitter, download e upload contra o
`speed.cloudflare.com` (o mesmo servidor do `1.1.1.1`), sem chave e sem binário
proprietário:

- **Ping** — 11 amostras numa conexão keep-alive já aquecida (as duas primeiras,
  que pagam TCP e TLS, são descartadas). O número é a mediana e o jitter é a
  média das diferenças entre amostras seguidas. O alvo é o `/cdn-cgi/trace`,
  porque o `/__down?bytes=0` gasta ~20 ms a mais de processamento.
- **Vazão** — 5 conexões TCP independentes por 7 s em cada sentido, a partir de
  blocos de 5 MB; os primeiros 1,5 s (TCP slow start) ficam fora da conta e o
  resultado é a taxa de janelas deslizantes de 1 s no regime estável, com média
  aparada nos extremos. O Cloudflare recusa bloco grande em paralelo (429); o
  motor então corta para 1 MB e espera 400 ms, em vez de falhar.
- **Ping sob carga** — sondas de RTT a cada 280 ms numa conexão separada e
  aquecida, o que mede o bufferbloat da rede e não a fila do cliente HTTP.

Os metadados vêm do `/meta` do Cloudflare; quando ele recusa a consulta, o
`/cdn-cgi/trace` entrega IP e datacenter e o `ipwho.is` completa provedor e
cidade. O cabeçalho mostra `Cabo · provedor` (ou `Wi-Fi · SSID`) e só usa o nome
do perfil do NetworkManager quando o provedor ainda não chegou. As notas usam
curvas contínuas (netQuality) e o histórico fica em
`~/.local/share/modudock/speedtest-history.json`, até 500 testes.

Os testes do módulo rodam sem o Shell: `make test-net` (ou
`gjs -m tests/net/run-tests.js`).

O **Lançador de Comandos** (`launcher`) guarda favoritos em `launcher-commands`
no formato `Nome | comando | 1` (o `1` abre num terminal), com busca, execução
por clique, edição e remoção no próprio popover. O comando roda por
`/bin/sh -c`, então pipes e redirecionamentos funcionam.

O **Conta-Gotas & Régua** (`colorpicker`) usa o seletor nativo do Shell
(`org.gnome.Shell.Screenshot.PickColor`, com lupa e Esc para cancelar), copia a
cor em hex/RGB/HSL e guarda as recentes; a régua é um overlay no monitor
principal onde clique e arraste medem a distância em pixels.

O **Celular** é a Etapa 1 da sincronização com o celular, inteira na rede local
— sem nuvem, sem conta e sem servidor externo. Não é um módulo de Preferências:
o botão fica **fixo na barra, em todos os monitores**, no começo da caixa da
direita, encostado nos indicadores de rede, Wi‑Fi e energia (o mesmo lugar do
Wi‑Fi e do Bluetooth do Shell), e as opções dele ficam em Preferências →
**Connect**. Cada monitor ganha a sua instância — criada e removida junto com a
dock quando um monitor entra ou sai —, e todas espelham o mesmo estado
(`:checked`, nome e bateria) do núcleo compartilhado. É uma pílula nativa (`:checked` do tema quando
conectado, ícone apagado quando não) e o popover segue o desenho do Quick
Settings: nome, tipo, bateria e endereço do
aparelho conectado; a lista de celulares pareados e dos que apareceram na rede,
com **Conectar**/**Desconectar** em um clique e **esquecer** para apagar a
chave; e o pareamento com **PIN de 6 dígitos** (vale 5 minutos, uso único) mais
um **QR Code** desenhado localmente que carrega host, porta e PIN
(`modudock://pair?host=…&port=…&pin=…`).

Por baixo, `modules/phoneLinkCore.js` é o núcleo (só Gio/GLib/Soup, testável com
`gjs` puro):

- **descoberta UDP** — socket datagrama em `0.0.0.0:53319`, grupo multicast
  `224.0.0.167` e broadcast `255.255.255.255`; cada aparelho anuncia a cada 5 s
  e quem fica 20 s sem falar sai da lista. O IP vem do próprio socket
  (`receive_bytes_from`), não do JSON;
- **servidor WebSocket/TCP** em todas as interfaces, porta `53320`:
  `GET /api/info` (identidade), `POST /api/pair` (pareamento com PIN, devolve a
  chave) e `GET /ws` (sessão `modudock.hello` → `modudock.welcome`). O desktop
  também é cliente: **Conectar** abre um WebSocket para o celular;
- **persistência** — identidade do desktop e celulares pareados em
  `~/.local/share/modudock/phone-devices.json` (0600), com a chave compartilhada;
  quem não a apresenta no hello é recusado;
- **estado e barramento** — `isDeviceConnected`, `devices`, `pairing` e
  `bus.on(tipo, cb)` com eventos JSON (`device.connected`, `device.battery`,
  `peer.found`…), também copiados para os celulares conectados como
  `modudock.event`. Fica em `global.modudockPhone` e `global.modudockPhoneBus`.

A página **Connect** é a casa dos módulos de celular (sem interruptor para o
botão fixo) e dos **oito recursos** da sincronização. Cada recurso é um módulo
opcional da barra, com botão e popover próprios, interruptor individual,
posição na barra e escolha de monitores — desligado, ele não ocupa espaço. Os
que só fazem sentido com o aparelho declaram
`static get requiresPhone() { return true }`: o gerenciador os deixa apagados e
sem clique, com o aviso "conecte um celular", e os libera sozinhos no
`device.connected`.

As portas podem ser trocadas em Preferências → **Connect** (`53319`/`53320` por
padrão, para conviver com o LocalSend na `53317`); o nome deste computador na
rede também. O pareamento e a sessão funcionam sem internet,
com a ressalva óbvia de que o firewall precisa liberar as duas portas.

## Módulos do Connect (Fases 1 a 4)

Cada um dos oito recursos da aba Connect é um **módulo normal da barra**
(`modules/connectModule.js` é a base comum): interruptor individual em
Preferências → **Connect**, botão próprio junto dos indicadores e popover
próprio com o que aquele recurso faz — nada disso mora no popover do Celular,
que só trata da conexão. Todos começam desligados, aceitam posição na barra e
escolha de monitores (como os demais módulos) e os sete que dependem do
aparelho ficam bloqueados sem celular conectado. A arquitetura segue a do LocalSend (oferta com os metadados,
conteúdo cru, descoberta na rede local) e a do Sefirah (nada entra sem a chave
do pareamento), mas o protocolo é próprio do ModuDock — feito para o app
Android do ModuDock, que ainda vem.

### 1. Transferência de Arquivos P2P (`connect-files-*`)

Usa a **sessão WebSocket já autenticada** do pareamento, sem porta extra e sem
compressão: vários arquivos, pastas inteiras (a estrutura é preservada) e APKs
passam byte a byte. O aparelho manda uma oferta (`modudock.file.offer`), o
receptor aceita, e os pedaços de 32 KiB viajam como quadros binários até
`modudock.file.done` (o protocolo inteiro está no cabeçalho de
`modules/phoneFiles.js`).

- **Pasta de destino** — padrão `~/Downloads/ModuDock` (a chave vazia significa
esse caminho), com nome livre quando já existe um arquivo igual;
- **Recebimento Rápido** — ligado, aceita sozinho o que vem de celular
pareado; desligado, a oferta aparece no popover com **Aceitar**/**Recusar**;
- **Histórico** — as últimas transferências (nome, tamanho, direção e hora)
em `~/.local/share/modudock/phone-transfers.json` (0600), com resumo no popover
e nas Preferências;
- **Enviar do PC** — o Shell não abre seletor de arquivos, então a escolha é
feita em Preferências → Connect: a lista vai para `connect-files-outbox` e a
extensão envia quando houver celular conectado.

Sem celular conectado o módulo fica bloqueado (o aviso "conecte um celular"
no popover e o estado nas Preferências), porque a transferência depende do app
ModuDock do outro lado.

### 2. Envio via Navegador (`connect-browser-*`)

Um servidor HTTP temporário só na rede local, com token aleatório no caminho,
uma página em pt-BR e **QR Code** desenhado no popover. Quem estiver na mesma
rede abre o link e baixa os arquivos — ou envia outros para a pasta de
destino — **sem instalar nada**.

- **Duração** (1–180 min, padrão 15) e **porta** (padrão `53321`; ocupada, o
sistema escolhe outra e o link mostra qual);
- **Arquivos compartilhados** — escolhidos nas Preferências; pastas entram
inteiras (até 200 arquivos, 512 MB por download/upload neste primeiro módulo);
- o link e o QR aparecem no popover do Celular, com **Copiar link** e **Parar**.

Este módulo **não depende do celular**: funciona com qualquer navegador na
mesma rede, por isso não tem `requiresPhone`.

### 3. Área de Transferência e Texto Rápido (`connect-clipboard-*`)

Sincronização **opcional e bidirecional** do texto copiado, na mesma sessão
autenticada do pareamento (`modudock.clipboard.sync`), mais um campo de envio
rápido no popover e nas Preferências (`modudock.clipboard.set`).

- **Sincronização automática** — ligada, o PC observa a própria área de
transferência e manda o texto quando ela muda; o que chega do celular é copiado
aqui. O texto recebido fica marcado como "visto" e nunca volta, então não há eco
entre os dois lados;
- **Abrir links recebidos** — ligado, um link que chegar abre no navegador
padrão; desligado (o padrão), é copiado em silêncio;
- **Enviar do PC** — o campo do popover manda na hora; nas Preferências o texto
vai por `connect-clipboard-outbox` e a extensão envia e esvazia a chave;
- **Recentes** — os últimos textos (direção, hora e se é link) em
`~/.local/share/modudock/phone-clipboard.json` (0600), com resumo nas Preferências.

Fica bloqueado sem celular conectado: a área de transferência do PC só tem para
onde ir com uma sessão aberta.

### 4. Notificações do Android e SMS (`connect-notify-*`, `connect-sms-*`)

As notificações que o app ModuDock manda (`modudock.notification.post`) viram
**notificações nativas do GNOME**, com o nome do app, título e texto, numa fonte
única chamada *Celular* na lista do Shell. Cada uma tem:

- **Responder** — Resposta Rápida: um diálogo do próprio Shell com um campo de
texto; o que for escrito volta para o celular em `modudock.notification.reply`;
- **Dispensar** — some aqui e avisa o celular (`modudock.notification.dismissed`);
  dispensada no celular (`modudock.notification.dismiss`), some daqui também;
- **Sem banner** — só na lista, sem faixa no topo (útil para avisos contínuos).

O painel de **SMS** no popover lista as conversas (`modudock.sms.threads`), pede
uma atualização (`modudock.sms.request`) e envia pelo chip do celular
(`modudock.sms.send`); "Responder" numa conversa preenche o número no campo de
envio. O resumo das conversas e das notificações aparece nas Preferências e o
estado fica em `~/.local/share/modudock/phone-notifications.json` (0600).

```
modudock.notification.post / list / dismiss / dismissed / reply
modudock.sms.request / threads / send / sent / received
```

Os dois módulos dependem do app ModuDock do outro lado, por isso ficam
bloqueados sem celular conectado — o mesmo `requiresPhone` do Módulo 1.

### 5. Mídia e Volume (`connect-media-*`)

Bidirecional na mesma sessão do pareamento: o celular comanda o player do PC
(MPRIS, o mesmo que o painel do GNOME usa) e o volume do sistema
(`pactl` com `wpctl` de reserva); o popover comanda o player do celular e mostra
o que está tocando dos dois lados. O volume pode ser bloqueado nas Preferências
(`connect-media-control-volume`).

### 6. Chamadas e Localizar Celular (`connect-calls-*`, `connect-ring-*`)

Chamada tocando ou ativa vira um aviso nativo na dock com o contato e as ações
**Silenciar**, **Recusar** e **Atender** — quem executa é o celular. Com
`connect-calls-pause-media` o player do PC pausa na chamada e retoma no fim
(`connect-calls-resume-media`), como o Sefirah faz. **Localizar Celular** faz o
aparelho tocar no volume máximo, mesmo no silencioso, e para no toque de novo
ou no fim do tempo pedido (30 s).

### 7. Armazenamento do Celular (`connect-storage-*`)

O app anuncia um servidor local autenticado (SFTP ou WebDAV) e o desktop monta
pelo **GVfs** — o caminho nativo do Nautilus, sem root e sem FUSE extra. O
popover tem **Montar / Abrir**, **Desmontar** e **Pedir endereço**, com montagem
automática opcional ao conectar.

### 8. Espelhamento e Controle de Tela (`connect-screen-*`)

Abre a tela do Android numa janela normal do GNOME pelo **scrcpy** sobre ADB
Wi‑Fi (a rota mais compatível com Wayland no Fedora). Resolução máxima e
bitrate ficam nas Preferências; sem `scrcpy`/`adb` o módulo diz o que falta e o
comando de instalação (`sudo dnf install scrcpy android-tools`), em vez de
falhar em silêncio.

## Contrato JSON do Connect (especificação do app ModuDock-Android)

Tudo anda na **sessão WebSocket já autenticada** pelo pareamento
(`modules/phoneLinkCore.js`): o celular abre a conexão, manda o PIN/QR e, a
partir daí, as mensagens são JSON de uma linha. O envelope é sempre
`{"t": "<mensagem>", ...campos}`. Quadros **binários** só existem no Módulo 1 e
carregam pedaços de arquivo de até 32 KiB, crus, sem compressão.

Convenção de direção: `celular → PC`, `PC → celular` ou `↔` (os dois). Quem
recebe `state` só mostra; quem recebe `command` executa no próprio player.

```
Módulo 1 — arquivos (binário de 32 KiB entre begin e end de cada arquivo)
  ↔ modudock.file.offer    {id, files:[{name, rel, size}], total, device}
  ↔ modudock.file.accept   {id}
  ↔ modudock.file.reject   {id, reason}
  ↔ modudock.file.begin    {id, index}
  (binário)                pedaços do arquivo `index`
  ↔ modudock.file.end      {id, index}
  ↔ modudock.file.done     {id}
  ↔ modudock.file.cancel   {id, reason}
  ↔ modudock.file.progress {id, received, total}

Módulo 2 — link do navegador (HTTP local, fora do WebSocket)
  GET  http://host:porta/<token>/                página em pt-BR
  GET  http://host:porta/<token>/download/<arquivo>
  PUT  http://host:porta/<token>/upload?name=<arquivo>

Módulo 3 — texto e área de transferência
  ↔ modudock.clipboard.sync {text, origin:'pc'|'phone'}
  ↔ modudock.clipboard.set  {text, origin}
  ↔ modudock.clipboard.open {url}

Módulo 4 — notificações e SMS
  celular → PC  modudock.notification.post      {id, app, title, text, time, package, ongoing}
  celular → PC  modudock.notification.list      {items:[...]}
  celular → PC  modudock.notification.dismiss   {id}
  PC → celular  modudock.notification.dismissed {id}
  PC → celular  modudock.notification.reply     {id, text}
  PC → celular  modudock.sms.request            {}
  celular → PC  modudock.sms.threads            {items:[{id, name, address, unread, messages:[{dir, text, time}]}]}
  PC → celular  modudock.sms.send               {to, text}
  celular → PC  modudock.sms.sent               {id, to, text, time}
  celular → PC  modudock.sms.received           {id, from, text, time}

Módulo 5 — mídia e volume
  ↔ modudock.media.command  {action:'play-pause'|'play'|'pause'|'next'|'previous'|'stop'}
  ↔ modudock.media.request  {}
  ↔ modudock.media.state    {playing, title, artist, album, app, position, canControl}
  ↔ modudock.volume.set     {percent}
  ↔ modudock.volume.mute    {muted}
  ↔ modudock.volume.request {}
  ↔ modudock.volume.state   {percent, muted, backend:'pactl'|'wpctl'}

Módulo 6 — chamadas
  celular → PC  modudock.call.ringing {id, name, number, sim}
  celular → PC  modudock.call.active  {id, name, number, sim}
  celular → PC  modudock.call.ended   {id, reason}
  PC → celular  modudock.call.mute    {id}
  PC → celular  modudock.call.reject  {id}
  PC → celular  modudock.call.answer  {id}

Módulo 6 — Localizar Celular
  PC → celular  modudock.ring.start   {seconds}
  PC → celular  modudock.ring.stop    {}
  celular → PC  modudock.ring.state   {ringing}

Módulo 7 — armazenamento
  celular → PC  modudock.storage.info    {protocol:'sftp'|'webdav', host, port, user, password, path, name}
  PC → celular  modudock.storage.request {}
  PC → celular  modudock.storage.state   {mounted, uri, protocol, name}

Módulo 8 — espelhamento de tela
  celular → PC  modudock.screen.offer {serial, host, port, name, width, height}
  PC → celular  modudock.screen.start {}
  PC → celular  modudock.screen.stop  {}
  PC → celular  modudock.screen.state {mirroring, serial, name}
```

O `serial` do Módulo 8 é o endereço que o `adb` entende (`ip:porta`); o
`storage.info` é consumido só pelo GVfs local e a senha nunca é gravada no
histórico nem mostrada na interface. Campos desconhecidos são ignorados pelos
dois lados, então o app pode evoluir sem quebrar a extensão.

Toda chave de API (IA, clima, CoinGecko, Alpha Vantage, Twitch, YouTube das
lives e do player, encurtador e TMDB) tem um botão **Verificar** logo abaixo
dela nas Preferências: ele faz uma consulta mínima no serviço e responde se a chave foi
aceita ou, quando o serviço recusa, o status HTTP e o motivo que ele devolveu.

## Ícones e pastas (Reversal)

O [Reversal](https://github.com/yeyushengfan258/Reversal-icon-theme) entra como
tema opcional de ícones e pastas, com **as 12 versões de cor**: padrão
(amarelo), preto, azul, marrom, ciano, verde, cinza, azul-claro, laranja, rosa,
roxo e vermelho.

```
bash scripts/install-local.sh --icons      # baixa e monta as 12 versões
```

Os arquivos vão para `~/.local/share/icons/Reversal*` e **nada é aplicado**
sozinho. A escolha fica em Preferências → **Estilo**: um interruptor ("Usar o
Reversal") e a lista das 12 cores. Ao ligar, o tema entra na hora
(`org.gnome.desktop.interface icon-theme`); ao desligar, volta o tema que estava
em uso antes, guardado em `pad2ps-icons-previous`.

O `install-reversal.sh` monta o tema base uma vez (58 MB de vetores) e as 11
outras cores são symlinks para ele, cada uma com a pasta `places` copiada de
verdade e recoloreada (~3 MB por versão). Sem `--source`, o repositório é
baixado uma vez para `~/.cache/modudock/reversal` e reaproveitado. Nada disso é
obrigatório: sem o tema instalado, o interruptor simplesmente não muda nada.

A cópia real é necessária porque o Reversal só traz 25 pastas prontas por cor em
`colors/color-X`; as outras 55 artes (`folder-git`, `folder-development`,
`folder-library`, a lixeira) e os aliases existem só no amarelo do tema base.
Antes, essas ficavam apontando para o amarelo e o Nautilus mostrava pastas de
duas cores na mesma janela. `scripts/recolor-reversal-places.py` lê a paleta da
cor em `colors/color-X/folder.svg` e a aplica nas três cores de pasta do tema
base, em todos os tamanhos (scalable, 16, 22, 24 e symbolic).

## Avisos de outros projetos

ArcMenu, Dash to Panel, Dash to Dock e os docks Pad2PS anteriores avisam pela
área de notificações mesmo quando não estão em uso. Como o ModuDock é o
único menu e a única barra do desktop, os avisos dessas fontes são **sempre**
descartados — não há interruptor. O filtro descarta a notificação antes do
banner e tira da lista as que já estavam lá, inclusive as que chegam com a
extensão já ligada. Os nomes ficam numa lista
editável (`ArcMenu`, `Dash to Panel`, `Dash to Dock`, `Ubuntu Dock`, `Pad2PS`,
`Zorin Menu`, `Zorin Taskbar`, `Clipboard Indicator`, `Blur my Shell`,
`Just Perfection`), comparados sem diferenciar maiúsculas e por trecho — por
isso `Pad2PS` cobre todas as versões do dock.

O filtro é aplicado em `MessageTray.Source.showNotification/addNotification` e
é desfeito ao desabilitar a extensão: nenhum método da Shell fica alterado.

## Layout do menu de apps

O menu usa o layout do Zorin (`layout = 'ALL'`: categorias, locais e botões de
energia) e tem os outros do projeto original — só apps, só atalhos, grade e o
clássico do Mint —, além de um **layout Windows 11**, com o arranjo do menu
Iniciar do Windows 11 (o mesmo do dock Dhruva):

- busca no topo;
- **Fixados**: grade de seis colunas com os mesmos favoritos da barra
  (`favorite-apps`), e o botão **Todos os aplicativos** para a grade completa,
  com **Voltar**;
- **Recomendados**: os últimos aplicativos abertos pelo menu, em duas colunas
  (`win11-recent`);
- rodapé com o usuário, bloqueio, sair e energia.

O desenho é o do Windows 11, o tema é o do Zorin: os itens são os mesmos
`AppMenuItem` e `PopupMenu` do menu oficial, então claro/escuro, cor de destaque
e fonte continuam vindo do sistema. O CSS só mexe em largura, espaçamento e
alinhamento (`menuextras/stylesheet.css`), e o layout fica em
`menuextras/win11Layout.js`, copiado para `extension/menu/layouts/` no build.

## Categorias do menu de apps

As 12 categorias do menu usam os ícones coloridos do projeto de logos do ModuDock
(`assets/categories/*.svg`, copiados para `extension/menu/category-icons/`):
Acessórios, Desenvolvimento, Educação, Escritório, Ferramentas de Sistema,
Gráficos, Internet, Jogos, Multimídia, Utilitários, Aplicativos do Windows
(Wine) e Outros. O mapeamento é pelo id que o gnome-menus entrega ao menu
(`Accessories`, `Development`, `Education`, `Office`, `System`, `Graphics`,
`Internet`, `Games`, `Multimedia`, `Utilities`, `wine-wine`, `Other`),
comparado sem diferenciar maiúsculas e por trecho — então `Wine`, `Windows` e
menus de outras distros também caem na arte certa. Categoria fora da lista
continua com o ícone do sistema.

Mais três chaves, para a barra e o menu ficarem como no Zorin:

```
org.gnome.shell.extensions.zorin-menu      layout = 'ALL'
org.gnome.shell.extensions.zorin-taskbar   panel-margin = 4
org.gnome.shell.extensions.zorin-taskbar   global-border-radius = 3
```

`layout = 'ALL'` é o menu com as 7 categorias, locais e botões de energia;
`panel-margin`/`global-border-radius` são o que dão o visual flutuante da barra
(no schema os dois nascem `0`, ou seja, barra colada na borda).

## Instalar (na VM)

```bash
git clone --depth 1 https://github.com/RbtSwift/ModuDock.git ~/ModuDock
cd ~/ModuDock
bash scripts/install-local.sh
```

Depois **saia da sessão e entre de novo** (Wayland) ou `Alt+F2`, `r`, `Enter`
(X11): o GNOME Shell só carrega extensões na inicialização.

Com o checkout no lugar, as próximas rodadas são só:

```bash
~/ModuDock/scripts/vm-update.sh
```

### Opções

| Opção | Efeito |
| --- | --- |
| *(nada)* | barra + menu, nada mais |
| `--appearance` | o acima + 16 temas, 17 temas de ícones, fontes Inter/JetBrains Mono, wallpapers, tema de sons e o app **Zorin Appearance** (para escolher tema e layout). Não aplica nada disso sozinho. |
| `--full` | o desktop inteiro do Zorin: as demais extensões da ISO (o menu já vem dentro da barra) e os padrões de gsettings da sessão (tema, fontes, atalhos, wallpaper, Nautilus, mouse) |
| `--icons` | instala também o tema **Reversal** (ícones e pastas) nas 12 cores, sem aplicar nenhuma — a escolha fica na página **Estilo** das preferências. Pode ser combinado com os modos acima. |
| `--no-settings` | copia os arquivos e não escreve em gsettings |

## O que muda no sistema

```
~/.local/share/gnome-shell/extensions/zorin-taskbar@zorinos.com   barra + menu
~/.local/share/glib-2.0/schemas/      2 schemas compilados (gschemas.compiled)
~/.config/modudock/                    backup das chaves e das listas de extensões
```

Extensões que criam uma segunda barra ou um segundo menu (ArcMenu, Dash to Panel,
Dash to Dock, Ubuntu Dock, docks Pad2PS antigos) são desativadas para não ficar
com duas barras.

## Desfazer

```bash
bash scripts/uninstall-local.sh
```

Remove a extensão (barra + menu), os schemas que o instalador copiou e devolve
as chaves e as listas de extensões do estado anterior.

### Se você instalou uma versão anterior (desktop inteiro)

Uma versão anterior deste canal instalava o desktop completo e aplicava tema,
fontes, wallpaper e atalhos do Zorin. Para voltar atrás e ficar só com a barra e
o menu:

```bash
cd ~/ModuDock && git pull
bash scripts/uninstall-local.sh   # devolve gsettings e remove temas/fontes/app
bash scripts/install-local.sh     # instala só barra + menu
```

### Canal antigo (4.2.0-zorin.x)

Aquele canal tinha extensão própria (`pad2ps-dock-beta-zorin@rbtswift`) e cópias
vendorizadas do menu e do Modo Gelatina. Para limpar restos dele:

```bash
bash scripts/purge-legacy-zorin.sh --dry-run
bash scripts/purge-legacy-zorin.sh
```

## Requisitos e GNOME 51

- GNOME Shell 46 ou mais novo (a VM de testes roda 51)
- `glib2` (`glib-compile-schemas`), `python3`, `gnome-extensions`
- para refazer `extension/` (`make build`): `gettext` (`msgunfmt`, `msgcat`,
  `msgfmt`). Instalar não precisa disso: o build está versionado.

O Zorin OS 18 é GNOME 46 e as extensões da ISO declaram `shell-version` até
46–50. A extensão única já sai com `46`–`51` no `metadata.json`; para as demais,
o instalador **libera a versão do Shell só na cópia instalada**
(`~/.local/share/...`), sem editar o que está no repositório, e diz na saída o
que liberou. Extensão liberada não é extensão testada: se a barra ou o menu não
aparecerem, veja `journalctl --user -b -g zorin` e
`gnome-extensions info zorin-taskbar@zorinos.com`.

A Shell 51 removeu `ui/pointerWatcher.js`, que a barra do Zorin importa para o
modo de ocultar automaticamente. `extension/pointerWatcher.js` é uma
reimplementação com a **mesma API síncrona** (`getPointerWatcher()`,
`addWatch()`, `_removeWatch()`) sobre `Meta.CursorTracker`
(`position-invalidated`, com timer de 100 ms de reserva) — sem ela a barra
falhava com `ImportError: Unable to load file from: resource:///…/pointerWatcher.js`.

## Estrutura

```
extension/          a extensão única (barra + menu), montada por
                    scripts/build-extension.py a partir das duas da ISO
zorin/extensions/   16 extensões oficiais (cópia fiel da ISO)
zorin/schemas/      schemas e os 2 overrides de sessão da ISO
zorin/appearance/   app Zorin Appearance 5.3 (só com --appearance)
zorin/themes/       16 temas                          (só com --appearance)
zorin/icons/        17 temas de ícones                (só com --appearance)
zorin/fonts/        Inter, JetBrains Mono             (só com --appearance)
zorin/wallpapers/   wallpapers do Zorin               (só com --appearance)
zorin/sounds/       tema de sons                      (só com --appearance)
zorin/locale/       traduções do app Aparência
assets/categories/  ícones das 12 categorias do menu (SVG colorido)
menuextras/         layout Windows 11 do menu (win11Layout.js) e o CSS dele,
                    copiados para extension/ no build
modules/            Módulos Extras (código do ModuDock), com o schema,
                    mais iconTheme.js (Reversal) e notificationFilter.js
                    e o CSS deles
scripts/            instalador, desinstalador, gsettings, extensões, checks
```

`extension/` é gerado e versionado: para refazer depois de mexer nas cópias da
ISO, `make build` (ou `python3 scripts/build-extension.py`). O build copia a
barra para a raiz, o menu para `menu/`, os módulos para `modules/` (o schema
vai para `schemas/` e o CSS entra no `stylesheet.css` final), concatena os dois `stylesheet.css`, funde
as traduções dos dois catálogos (`zorin-taskbar` + `zorinmenu`) num só domínio e
cria o `metadata.json`/`schemas/` da extensão única.

Proveniência detalhada (caminho exato na ISO, pacote, licença) em
[`zorin/README.md`](zorin/README.md); as únicas mudanças no código oficial estão
no merge descrito acima (`extension/menu/extension.js` deixa de ser uma
`Extension`, `extension/extension.js` cria o menu, `intellihide.js` importa o
`pointerWatcher.js` local) e em
[`zorin/appearance/PATCHES.md`](zorin/appearance/PATCHES.md).

## Licenças

- Scripts e documentação deste repositório: MIT (`LICENSE`).
- Extensões, temas e o app Zorin Appearance: GPL-2.0-or-later,
  © Zorin OS Technologies Ltd. — ver cabeçalhos e `zorin/doc/*.copyright`.
- Temas de ícones: CC-BY-SA-4.0, © Sam Hewitt.
- Fontes: SIL OFL 1.1.

Este projeto não é afiliado ao Zorin OS; é uma instalação de teste do software
oficial deles numa distro diferente.
