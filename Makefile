UUID := pad2ps-dock-beta-zorin@rbtswift
VERSION := $(shell jq -r '."version-name"' extension/metadata.json)

.PHONY: all build resources locale pot install uninstall pack packages check clean

all: build

build: resources locale
	glib-compile-schemas extension/schemas
	gnome-extensions pack extension \
		--schema=schemas/org.gnome.shell.extensions.pad2ps-dock-beta-zorin.gschema.xml \
		--schema=schemas/org.gnome.shell.extensions.pad2ps-dock-beta-zorin.modules.gschema.xml \
		--extra-source=src --extra-source=ui --extra-source=data --extra-source=assets \
		--extra-source=locale \
		--out-dir=dist --force
	mv dist/$(UUID).shell-extension.zip dist/pad2ps-dock-beta-zorin-$(VERSION).zip

resources:
	glib-compile-resources --sourcedir=extension/data \
		--target=extension/data/resources.gresource \
		extension/data/resources.gresource.xml

# pt-BR catalogue: the .mo must live inside the extension so initTranslations()
# binds the pad2ps-dock-beta-zorin domain to locale/.
locale:
	mkdir -p extension/locale/pt_BR/LC_MESSAGES
	msgfmt --check -o extension/locale/pt_BR/LC_MESSAGES/pad2ps-dock-beta-zorin.mo po/pt_BR.po

pot:
	xgettext --language=JavaScript --keyword=_ --keyword=ngettext:1,2 \
		--from-code=UTF-8 -c -o /tmp/js.pot $$(find extension -name '*.js' | sort)
	xgettext --language=Glade --from-code=UTF-8 -c -o /tmp/ui.pot extension/ui/*.ui
	xgettext --its=/usr/share/gettext/its/gschema.its --from-code=UTF-8 -c \
		-o /tmp/schema.pot extension/schemas/*.gschema.xml
	msgcat --use-first /tmp/ui.pot /tmp/schema.pot /tmp/js.pot -o po/pad2ps-dock-beta-zorin.pot

install:
	bash scripts/install-local.sh

uninstall:
	bash scripts/uninstall-local.sh

packages:
	bash scripts/build-packages.sh

check:
	glib-compile-schemas --strict --dry-run extension/schemas
	python3 scripts/check-extension.py

clean:
	rm -rf dist build extension/schemas/gschemas.compiled \
		extension/data/resources.gresource extension/locale
