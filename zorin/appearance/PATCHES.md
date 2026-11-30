# Mudanças no Zorin Appearance 5.3

O app é o oficial da ISO. As mudanças abaixo existem porque ele foi escrito para
viver em `/usr/share` dentro de uma sessão chamada `zorin` — e aqui ele roda no
prefixo do usuário, em outra distro. Nenhuma muda o que o app faz no Zorin.

## 1. Caminhos configuráveis (`__init__.py`, `utils.py`, `gsettings.py`)

`APP_DATA_PATH` e o diretório de traduções eram constantes `/usr/share/...`.
Agora vêm de `ZORIN_APPEARANCE_DATA` e `ZORIN_APPEARANCE_LOCALE`, com os valores
antigos como padrão. O launcher `zorin-appearance` exporta as duas.

Os nove módulos que chamavam `gettext.translation('zorin-appearance',
'/usr/share/locale', ...)` passaram a usar `LOCALE_PATH`.

## 2. Detecção da sessão (`environment.py`)

- `os.environ['XDG_CURRENT_DESKTOP']` → `.get(..., '')`: fora de uma sessão
  gráfica o app não morre mais com `KeyError`.
- `XDG_CURRENT_DESKTOP` é normalizado: qualquer valor que contenha `GNOME`
  (no Fedora é `GNOME`, no Ubuntu `ubuntu:GNOME`) vira `zorin:GNOME`. Sem isso
  os quatro layouts pré-criados não apareciam, porque cada classe de layout
  declara `environment = 'zorin:GNOME'`.

## 3. Chaves que só existem no Zorin (`Layouts/layout.py`)

Os layouts gravam `org.gnome.desktop.interface
zorin-display-overview-on-startup`, chave que o GNOME do Fedora não tem, e
`Gio.Settings.set_value`/`get_value` estouravam. Agora existe
`setting_available(schema, chave)` e as duas passagens (aplicar e detectar o
layout atual) pulam a chave inexistente em vez de abortar.

## 4. psutil opcional (`theme.py`)

`import psutil` só serve ao Auto Theme; virou `try/except` com
`is_process_running` devolvendo `False` quando o módulo falta.

## 5. `import dbus` removido (`widgets.py`)

Era import não utilizado e uma dependência a mais fora do Zorin.

## 6. Launcher próprio

`/usr/bin/zorin-appearance` da ISO é um entry-point de `easy_install` que exige
a distribuição `zorin-appearance==5.3` registrada no Python do sistema. O
launcher deste repositório faz o mesmo por `python3 -m zorin_appearance`, com
`PYTHONPATH` apontando para o pacote instalado.

## 7. `.desktop`

O da ISO chama `Exec=zorin-appearance` pelo `PATH`. A cópia instalada recebe o
caminho absoluto (`Exec=~/.local/bin/zorin-appearance`), porque o lançador do
GNOME não inclui `~/.local/bin` no `PATH`.
