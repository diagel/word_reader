#!/usr/bin/env bash
# Копирует веб-приложение в assets Android-проекта.
set -euo pipefail
cd "$(dirname "$0")/.."

DEST="android/app/src/main/assets/www"
mkdir -p "$DEST"
rm -rf "$DEST"
mkdir -p "$DEST"

cp index.html styles.css app.js sniff.js doc.js rtf.js html.js fb2.js "$DEST"/
cp -a vendor "$DEST/vendor"

echo "Web assets copied to $DEST"
