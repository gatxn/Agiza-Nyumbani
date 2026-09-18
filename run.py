#!/usr/bin/env python3
"""
Multi-Vendor Marketplace - Local Web Server Runner
Serves the complete frontend application with optimal caching and correct MIME types.
Also exposes a minimal, public configuration endpoint (/api/config) used by the
frontend to obtain non-secret runtime settings (e.g. the Google OAuth client ID).
Secrets such as GOOGLE_CLIENT_SECRET must NEVER be served to the browser.
"""

import http.server
import socketserver
import os
import sys
import json
import webbrowser

HOST = os.getenv('HOST', '0.0.0.0')
PORT = int(os.getenv('PORT', '5500'))
DIRECTORY = os.path.dirname(os.path.abspath(__file__))
ENV_PATH = os.path.join(DIRECTORY, '.env')


def load_env():
    """Load a minimal .env file. Never exposes values; only used server-side."""
    config = {}
    try:
        with open(ENV_PATH, 'r', encoding='utf-8') as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith('#') or '=' not in line:
                    continue
                key, _, value = line.partition('=')
                config[key.strip()] = value.strip().strip('"').strip("'")
    except OSError:
        pass
    return config


CONFIG = load_env()

# Only the PUBLIC client identifier may reach the browser. The client ID is a
# public OAuth identifier by design; the client SECRET must stay server-only.
PUBLIC_CONFIG = {
    'googleClientId': CONFIG.get('GOOGLE_CLIENT_ID', '').strip(),
}

class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=DIRECTORY, **kwargs)

    def end_headers(self):
        # Prevent stale cache during development
        self.send_header('Cache-Control', 'no-cache, no-store, must-revalidate')
        self.send_header('Pragma', 'no-cache')
        self.send_header('Expires', '0')
        self.send_header('Access-Control-Allow-Origin', '*')
        super().end_headers()

    def guess_type(self, path):
        if path.endswith('.js'):
            return 'application/javascript'
        if path.endswith('.css'):
            return 'text/css'
        if path.endswith('.html'):
            return 'text/html'
        if path.endswith('.json'):
            return 'application/json'
        return super().guess_type(path)

    def do_GET(self):
        if self.path.split('?')[0] == '/api/config':
            body = json.dumps(PUBLIC_CONFIG).encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Access-Control-Allow-Origin', '*')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        # SPA fallback: client-side routes (e.g. /products, /products/abc123,
        # /categories/goods, /account, /vendor, /admin) have no file on disk.
        # Serve index.html so refresh + direct URL access always boot the app.
        clean_path = self.path.split('?')[0]
        if not clean_path.startswith('/static/') and not clean_path.startswith('/api/'):
            last_seg = clean_path.rsplit('/', 1)[-1]
            if '.' not in last_seg:  # extension-less -> client-side route
                fs_path = os.path.join(DIRECTORY, clean_path.lstrip('/').replace('/', os.sep))
                if not os.path.isfile(fs_path):
                    self.path = '/index.html'

        return super().do_GET()

def run():
    socketserver.TCPServer.allow_reuse_address = True
    with socketserver.TCPServer((HOST, PORT), Handler) as httpd:
        url = f"http://127.0.0.1:{PORT}/index.html"
        public_url = f"http://{HOST}:{PORT}/index.html" if HOST not in ('127.0.0.1', 'localhost') else url
        print("=" * 65)
        print(f" Agiza Nyumbani Multi-Vendor Marketplace Frontend")
        print(f" Listening on: {HOST}:{PORT}")
        print(f" Local URL: {url}")
        print(f" Public URL: {public_url}")
        if PUBLIC_CONFIG.get('googleClientId'):
            print(f" Google Sign-In: configured (client id present)")
        else:
            print(f" Google Sign-In: not configured (set GOOGLE_CLIENT_ID in .env)")
        print("=" * 65)
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\nShutting down server.")

if __name__ == '__main__':
    run()
