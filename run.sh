#!/usr/bin/env bash
# Запуск локального сервера: ./run.sh [порт]
set -euo pipefail
cd "$(dirname "$0")"

PORT="${1:-8000}"
URL="http://localhost:${PORT}"

echo "RSVP Reader: ${URL}"
echo "Остановить: Ctrl+C"

# Небольшой сервер вместо `python3 -m http.server`:
# он запрещает кэширование, чтобы после обновления файлов браузер
# не продолжал работать со старой версией приложения.
exec python3 - "$PORT" <<'PY'
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        '.js': 'text/javascript',
        '.mjs': 'text/javascript',
        '.css': 'text/css',
    }

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store, max-age=0')
        super().end_headers()


port = int(sys.argv[1])
server = ThreadingHTTPServer(('', port), Handler)
try:
    server.serve_forever()
except KeyboardInterrupt:
    pass
PY
