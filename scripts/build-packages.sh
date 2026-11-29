#!/usr/bin/env bash
# Pad2PS Dock — builds the extension zip, .rpm and .deb packages
set -euo pipefail

UUID="pad2ps-dock-beta-zorin@rbtswift"
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

VERSION="$(jq -r '."version-name"' extension/metadata.json)"
# RPM não aceita "-" em Version: separa em Version + Release (4.2.0 + 0.1.beta.1).
RPM_VERSION="${VERSION%%-*}"
RPM_RELEASE="1"
case "$VERSION" in
    *-*) RPM_RELEASE="0.1.${VERSION#*-}" ;;
esac
MAINTAINER="Pad2PS (Ravi Rosa) <pad2ps@eusolravi.com.br>"
OUT="$ROOT/dist"
BUILD="$ROOT/build"
STAGE="$BUILD/stage"
RPMTOP="$BUILD/rpmbuild"

rm -rf "$OUT" "$BUILD"
mkdir -p "$OUT" "$STAGE" "$RPMTOP"/{BUILD,RPMS,SOURCES,SPECS,SRPMS}

echo "→ Pad2PS Dock $VERSION"

# ---------------------------------------------------------------- extension zip
rm -f extension/schemas/gschemas.compiled
rm -rf extension/locale
glib-compile-schemas extension/schemas
glib-compile-resources --sourcedir=extension/data \
    --target=extension/data/resources.gresource \
    extension/data/resources.gresource.xml
mkdir -p extension/locale/pt_BR/LC_MESSAGES
msgfmt --check -o extension/locale/pt_BR/LC_MESSAGES/pad2ps-dock-beta-zorin.mo po/pt_BR.po
gnome-extensions pack extension \
    --schema=schemas/org.gnome.shell.extensions.pad2ps-dock-beta-zorin.gschema.xml \
    --schema=schemas/org.gnome.shell.extensions.pad2ps-dock-beta-zorin.modules.gschema.xml \
    --extra-source=src \
    --extra-source=ui \
    --extra-source=data \
    --extra-source=assets \
    --extra-source=locale \
    --out-dir="$OUT" \
    --force

mv "$OUT/$UUID.shell-extension.zip" "$OUT/pad2ps-dock-beta-zorin-$VERSION.zip"
(cd extension && zip -q -g "$OUT/pad2ps-dock-beta-zorin-$VERSION.zip" schemas/gschemas.compiled)
rm -f extension/schemas/gschemas.compiled

# --------------------------------------------------------------- shared payload
install_tree() {
    local dest="$1"
    install -d "$dest/usr/share/gnome-shell/extensions/$UUID"
    cp -R extension/. "$dest/usr/share/gnome-shell/extensions/$UUID/"
    rm -f "$dest/usr/share/gnome-shell/extensions/$UUID/schemas/gschemas.compiled"
    glib-compile-schemas "$dest/usr/share/gnome-shell/extensions/$UUID/schemas"
    install -Dm644 assets/pad2ps-dock-beta-zorin.svg "$dest/usr/share/icons/hicolor/scalable/apps/pad2ps-dock-beta-zorin.svg"
    install -Dm644 assets/pad2ps-dock-beta-zorin-symbolic.svg "$dest/usr/share/icons/hicolor/scalable/apps/pad2ps-dock-beta-zorin-symbolic.svg"
    install -Dm644 LICENSE "$dest/usr/share/licenses/pad2ps-dock-beta-zorin/LICENSE"
}

install_tree "$STAGE"

# -------------------------------------------------------------------------- RPM
TARBALL="pad2ps-dock-beta-zorin-$RPM_VERSION.tar.gz"
SRCDIR="$BUILD/source/pad2ps-dock-beta-zorin-$RPM_VERSION"
mkdir -p "$SRCDIR"
cp -R extension assets po scripts packaging LICENSE README.md Makefile "$SRCDIR/"
tar -czf "$RPMTOP/SOURCES/$TARBALL" -C "$BUILD/source" "pad2ps-dock-beta-zorin-$RPM_VERSION"

rpmbuild --define "_topdir $RPMTOP" \
    --define "pad2ps_version $RPM_VERSION" \
    --define "pad2ps_release $RPM_RELEASE" \
    -bb packaging/rpm/pad2ps-dock-beta-zorin.spec >/dev/null

cp "$RPMTOP"/RPMS/noarch/*.rpm "$OUT/"

# -------------------------------------------------------------------------- DEB
DEBROOT="$BUILD/deb"
mkdir -p "$DEBROOT/DEBIAN"
cp -R "$STAGE/usr" "$DEBROOT/"

INSTALLED_SIZE="$(du -sk "$DEBROOT/usr" | cut -f1)"

cat > "$DEBROOT/DEBIAN/control" <<EOF
Package: pad2ps-dock-beta-zorin
Version: $VERSION
Section: gnome
Priority: optional
Architecture: all
Depends: gnome-shell (>= 45), glib2.0-bin
Installed-Size: $INSTALLED_SIZE
Maintainer: $MAINTAINER
Homepage: https://pad2ps.com.br/dock
Description: Pad2PS Dock for GNOME Shell
 Unified fork of Dash to Panel (taskbar) and ArcMenu (application menu), the
 two extensions that make up the Zorin OS desktop. One panel, one lifecycle:
 monitor-aware taskbar, grouped icons, system tray, clock and show-desktop
 button, plus the full ArcMenu engine (Redmond/Zorin 7 two-column, Eleven,
 Windows and every other native layout) with real GMenu categories and search.
EOF

cat > "$DEBROOT/DEBIAN/postinst" <<'EOF'
#!/bin/sh
set -e
if command -v glib-compile-schemas >/dev/null 2>&1; then
    glib-compile-schemas /usr/share/gnome-shell/extensions/pad2ps-dock-beta-zorin@rbtswift/schemas || true
fi
exit 0
EOF

cat > "$DEBROOT/DEBIAN/postrm" <<'EOF'
#!/bin/sh
set -e
if command -v glib-compile-schemas >/dev/null 2>&1; then
    glib-compile-schemas /usr/share/gnome-shell/extensions/pad2ps-dock-beta-zorin@rbtswift/schemas || true
fi
exit 0
EOF

chmod 755 "$DEBROOT/DEBIAN/postinst" "$DEBROOT/DEBIAN/postrm"
(cd "$DEBROOT" && find usr -type f -print0 | xargs -0 md5sum > DEBIAN/md5sums)

(cd "$DEBROOT" && tar -czf "$BUILD/control.tar.gz" -C DEBIAN .)
(cd "$DEBROOT" && tar -czf "$BUILD/data.tar.gz" usr)
echo "2.0" > "$BUILD/debian-binary"

(cd "$BUILD" && ar rcs "$OUT/pad2ps-dock-beta-zorin_${VERSION}_all.deb" debian-binary control.tar.gz data.tar.gz)

echo
echo "Artefatos gerados em dist/:"
ls -1sh "$OUT"
