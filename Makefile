VERSION := $(shell python3 -c 'import json;print(json.load(open("package.json"))["version"])')

.PHONY: all check test-net build install uninstall pack status clean

all: check

check:
	@echo "→ schemas do Zorin"
	glib-compile-schemas --strict --dry-run zorin/schemas
	@echo "→ schemas da extensão única"
	glib-compile-schemas --strict --dry-run extension/schemas
	@echo "→ scripts"
	bash -n scripts/install-local.sh
	bash -n scripts/install-reversal.sh
	bash -n scripts/uninstall-local.sh
	bash -n scripts/vm-update.sh
	bash -n scripts/purge-legacy-zorin.sh
	python3 -m py_compile scripts/zorin-settings.py scripts/zorin-extensions.py \
		scripts/check-zorin.py scripts/build-extension.py
	@echo "→ módulo Rede & Velocidade"
	gjs -m tests/net/run-tests.js
	@echo "→ base completa"
	python3 scripts/check-zorin.py
	@find . -name '__pycache__' -type d -prune -exec rm -rf {} +

test-net:
	gjs -m tests/net/run-tests.js

build:
	python3 scripts/build-extension.py

install:
	bash scripts/install-local.sh

uninstall:
	bash scripts/uninstall-local.sh

pack:
	mkdir -p dist
	tar czf dist/modudock-$(VERSION).tar.gz \
		--exclude-vcs --exclude=./dist --exclude=./build \
		--transform 's,^\.,modudock-$(VERSION),' \
		.
	@echo "dist/modudock-$(VERSION).tar.gz"

status:
	python3 scripts/zorin-extensions.py status

clean:
	rm -rf dist build
	find . -name '__pycache__' -type d -prune -exec rm -rf {} +
