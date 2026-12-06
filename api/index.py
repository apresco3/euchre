"""Vercel Python function. Static assets are served from web/."""

import json
import os
from http.server import BaseHTTPRequestHandler
from urllib.parse import parse_qs, urlparse

from hosted import Checkpoints, MAX_BODY, dispatch


class handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def respond(self, status, body):
        raw = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        self.respond(405, {"error": "Use POST with application/json"})

    def do_POST(self):
        origin = self.headers.get("Origin")
        if origin and origin != "https://" + self.headers.get("Host", ""):
            return self.respond(403, {"error": "Cross-origin request rejected"})
        if self.headers.get("Content-Type", "").split(";")[0] != "application/json":
            return self.respond(415, {"error": "Expected application/json"})
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= MAX_BODY:
                raise ValueError("Invalid request size")
            data = json.loads(self.rfile.read(size))
            parsed = urlparse(self.path)
            route = parse_qs(parsed.query).get("route", [parsed.path.rsplit("/", 1)[-1]])[0]
            status, result = dispatch(route, data, Checkpoints(os.environ.get("EUCHRE_SESSION_KEY")))
            self.respond(status, result)
        except (ValueError, TypeError) as exc:
            self.respond(400, {"error": str(exc)})
        except Exception:
            # Never log the encrypted checkpoint or secret key.
            import traceback
            traceback.print_exc()
            self.respond(503, {"error": "The table is temporarily unavailable. Please try again shortly."})
