"""Read-only LAN gateway for the Headroom dashboard.

Headroom serves its dashboard and stats only to callers on this PC, and its
/v1/* routes would let anyone who reaches them spend model tokens. Rather than
binding Headroom itself to the network, this gateway:

- listens on the LAN (default 0.0.0.0:8788) and accepts only private-range clients
- requires a password (HTTP Basic auth, user "headroom")
- forwards only GET/HEAD requests for the dashboard and its stats endpoints
- talks to Headroom on 127.0.0.1:8787, so Headroom's own loopback rules still hold

Run it with Headroom's Python (aiohttp ships with headroom-ai):
    start-gateway.ps1
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import hmac
import ipaddress
import secrets
from pathlib import Path

from aiohttp import ClientSession, ClientTimeout, web

HERE = Path(__file__).resolve().parent
PASSWORD_FILE = HERE / ".lan-password"
USER = "headroom"

ALLOWED_EXACT = {
    "/dashboard",
    "/dashboard/",
    "/dashboard/settings",
    "/stats",
    "/stats-history",
    "/stats-lifetime",
    "/health",
    "/livez",
    "/readyz",
    "/settings",
    "/settings/schema",
    "/transformations/feed",
    "/favicon.ico",
}
ALLOWED_PREFIXES = ("/dashboard/static/",)

HOP_BY_HOP = {
    "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
    "te", "trailers", "transfer-encoding", "upgrade",
    # aiohttp decompresses upstream bodies, so these no longer describe the bytes we send
    "content-encoding", "content-length",
}


def load_password() -> str:
    if PASSWORD_FILE.exists():
        return PASSWORD_FILE.read_text(encoding="utf-8").strip()
    password = secrets.token_urlsafe(18)
    PASSWORD_FILE.write_text(password + "\n", encoding="utf-8")
    return password


def is_private_client(addr: str | None) -> bool:
    if not addr:
        return False
    try:
        ip = ipaddress.ip_address(addr)
    except ValueError:
        return False
    return ip.is_private or ip.is_loopback


def make_app(upstream: str, password: str) -> web.Application:
    expected = base64.b64encode(f"{USER}:{password}".encode()).decode()

    @web.middleware
    async def guard(request: web.Request, handler):
        if not is_private_client(request.remote):
            return web.Response(status=403, text="Forbidden")
        header = request.headers.get("Authorization", "")
        supplied = header[6:] if header.startswith("Basic ") else ""
        if not hmac.compare_digest(supplied.encode(), expected.encode()):
            await asyncio.sleep(1)  # slow down password guessing
            return web.Response(
                status=401,
                text="Password required",
                headers={"WWW-Authenticate": 'Basic realm="Headroom dashboard"'},
            )
        return await handler(request)

    async def forward(request: web.Request) -> web.StreamResponse:
        path = request.path
        if request.method not in ("GET", "HEAD"):
            return web.Response(status=405, text="Read-only")
        if path == "/":
            raise web.HTTPFound("/dashboard")
        if path not in ALLOWED_EXACT and not path.startswith(ALLOWED_PREFIXES):
            return web.Response(status=404, text="Not available over the LAN")

        session: ClientSession = request.app["session"]
        headers = {
            k: v for k, v in request.headers.items()
            if k.lower() not in HOP_BY_HOP | {"host", "authorization", "origin", "referer", "cookie"}
        }
        try:
            async with session.request(
                request.method, upstream + request.rel_url.path_qs, headers=headers
            ) as resp:
                body = await resp.read()
                out_headers = {
                    k: v for k, v in resp.headers.items() if k.lower() not in HOP_BY_HOP
                }
                return web.Response(status=resp.status, body=body, headers=out_headers)
        except (OSError, asyncio.TimeoutError):
            return web.Response(status=502, text="Headroom is not running on this PC")

    async def on_startup(app: web.Application) -> None:
        app["session"] = ClientSession(timeout=ClientTimeout(total=30))

    async def on_cleanup(app: web.Application) -> None:
        await app["session"].close()

    app = web.Application(middlewares=[guard])
    app.router.add_route("*", "/{tail:.*}", forward)
    app.on_startup.append(on_startup)
    app.on_cleanup.append(on_cleanup)
    return app


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=8788)
    parser.add_argument("--upstream", default="http://127.0.0.1:8787")
    args = parser.parse_args()

    password = load_password()
    print(f"Headroom LAN gateway on http://{args.host}:{args.port}/dashboard")
    print(f"User: {USER}   Password: in {PASSWORD_FILE}")
    web.run_app(make_app(args.upstream, password), host=args.host, port=args.port, print=None)


if __name__ == "__main__":
    main()
