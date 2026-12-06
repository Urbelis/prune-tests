"""Vercel's Python entry point for the hosted MCP fault checker."""
from http.server import BaseHTTPRequestHandler
import json

from scripts.check_cuts import unique_fields
from scripts.mcp_fault import REQUEST_LIMIT, verify_inline


class handler(BaseHTTPRequestHandler):
    def respond(self, status, value):
        data = json.dumps(value).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        if self.headers.get_content_type() != 'application/json':
            return self.respond(415, {'error': 'Send a JSON request.'})
        try:
            size = int(self.headers.get('Content-Length', ''))
            if not 0 < size <= REQUEST_LIMIT:
                return self.respond(413, {'error': 'Supply a nonempty request of at most 4 MiB.'})
            args = json.loads(self.rfile.read(size), object_pairs_hook=unique_fields)
            result = verify_inline(args)
        except (ValueError, RecursionError, KeyError, TypeError):
            return self.respond(400, {'error': 'Supply valid Jest reports and assertion details within the input limits.'})
        return self.respond(200, result)
