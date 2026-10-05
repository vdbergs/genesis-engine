"""Password-protected LAN gateways for local-only web apps.

Headroom, cubefarm and the Genesis view only listen on 127.0.0.1 and have no login. Rather than
binding them to the network, this gateway:

- listens on the LAN and accepts only private-range clients
- requires a password (HTTP Basic auth)
- forwards an allowlist of paths to the app on 127.0.0.1, so the app's own
  loopback-only rules still hold

Profiles:
  headroom  port 8788 -> 127.0.0.1:8787  read-only dashboard; /v1/* model routes blocked
  cubefarm  port 4318 -> 127.0.0.1:4317  full office UI incl. WebSockets; agent hook/MCP routes blocked
  genesis   port 8791 -> 127.0.0.1:8790  Genesis 3D view incl. live events and owner commands

Run it with Headroom's Python (aiohttp ships with headroom-ai):
    start-gateway.ps1                    # headroom
    start-gateway.ps1 --profile cubefarm
    start-gateway.ps1 --profile genesis
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import hmac
import ipaddress
import secrets
from dataclasses import dataclass
from pathlib import Path

import aiohttp
from aiohttp import ClientSession, ClientTimeout, WSMsgType, web

HERE = Path(__file__).resolve().parent


@dataclass(frozen=True)
class Profile:
    user: str
    port: int
    upstream: str
    password_file: Path
    read_only: bool
    websockets: bool
    landing: str
    allowed_exact: frozenset[str] = frozenset()
    allowed_prefixes: tuple[str, ...] = ()
    blocked_prefixes: tuple[str, ...] = ()
    allow_all: bool = False
    # The app only accepts loopback origins. Once the password has been checked,
    # present the app's own origin, as if the browser were on this PC.
    rewrite_origin: bool = False

    def allows(self, path: str) -> bool:
        if path.startswith(self.blocked_prefixes):
            return False
        return self.allow_all or path in self.allowed_exact or path.startswith(self.allowed_prefixes)


PROFILES = {
    "headroom": Profile(
        user="headroom",
        port=8788,
        upstream="http://127.0.0.1:8787",
        password_file=HERE / ".lan-password",
        read_only=True,
        websockets=False,
        landing="/dashboard",
        allowed_exact=frozenset({
            "/dashboard", "/dashboard/", "/dashboard/settings",
            "/stats", "/stats-history", "/stats-lifetime",
            "/health", "/livez", "/readyz",
            "/settings", "/settings/schema",
            "/transformations/feed", "/favicon.ico",
        }),
        allowed_prefixes=("/dashboard/static/",),
    ),
    "cubefarm": Profile(
        user="cubefarm",
        port=4318,
        upstream="http://127.0.0.1:4317",
        password_file=HERE / ".lan-password-cubefarm",
        read_only=False,
        websockets=True,
        landing="/",
        allow_all=True,
        # Agents call these on loopback with per-session tokens; never expose them.
        blocked_prefixes=("/api/hooks/", "/api/mcp/"),
    ),
    "genesis": Profile(
        user="genesis",
        port=8791,
        upstream="http://127.0.0.1:8790",
        password_file=HERE / ".lan-password-genesis",
        read_only=False,
        websockets=True,
        landing="/",
        allow_all=True,
        rewrite_origin=True,
    ),
}

HOP_BY_HOP = {
    "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
    "te", "trailers", "transfer-encoding", "upgrade",
    # aiohttp decompresses upstream bodies, so these no longer describe the bytes we send
    "content-encoding", "content-length",
}
DROP_REQUEST = HOP_BY_HOP | {"host", "authorization", "origin", "referer", "cookie"}


def load_password(path: Path) -> str:
    if path.exists():
        return path.read_text(encoding="utf-8").strip()
    password = secrets.token_urlsafe(18)
    path.write_text(password + "\n", encoding="utf-8")
    return password


def is_private_client(addr: str | None) -> bool:
    if not addr:
        return False
    try:
        ip = ipaddress.ip_address(addr)
    except ValueError:
        return False
    return ip.is_private or ip.is_loopback


def make_app(profile: Profile, password: str) -> web.Application:
    expected = base64.b64encode(f"{profile.user}:{password}".encode()).decode()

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
                headers={"WWW-Authenticate": f'Basic realm="{profile.user}"'},
            )
        return await handler(request)

    async def relay_websocket(request: web.Request) -> web.StreamResponse:
        session: ClientSession = request.app["session"]
        upstream_url = profile.upstream.replace("http", "ws", 1) + request.rel_url.path_qs
        try:
            upstream = await session.ws_connect(
                upstream_url,
                timeout=aiohttp.ClientWSTimeout(ws_close=10),
                origin=profile.upstream if profile.rewrite_origin else None,
            )
        except (OSError, aiohttp.ClientError):
            return web.Response(status=502, text="App is not running on this PC")
        client = web.WebSocketResponse()
        await client.prepare(request)

        async def pump(src, dst):
            async for msg in src:
                if msg.type == WSMsgType.TEXT:
                    await dst.send_str(msg.data)
                elif msg.type == WSMsgType.BINARY:
                    await dst.send_bytes(msg.data)
                else:
                    break

        tasks = [asyncio.create_task(pump(client, upstream)), asyncio.create_task(pump(upstream, client))]
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for t in tasks:
            t.cancel()
        await upstream.close()
        await client.close()
        return client

    async def forward(request: web.Request) -> web.StreamResponse:
        path = request.path
        if profile.read_only and request.method not in ("GET", "HEAD"):
            return web.Response(status=405, text="Read-only")
        if path == "/" and profile.landing != "/":
            raise web.HTTPFound(profile.landing)
        if not profile.allows(path):
            return web.Response(status=404, text="Not available over the LAN")
        if request.headers.get("Upgrade", "").lower() == "websocket":
            if not profile.websockets:
                return web.Response(status=404, text="Not available over the LAN")
            return await relay_websocket(request)

        session: ClientSession = request.app["session"]
        headers = {k: v for k, v in request.headers.items() if k.lower() not in DROP_REQUEST}
        if profile.rewrite_origin and "Origin" in request.headers:
            headers["Origin"] = profile.upstream
        body = await request.read() if request.can_read_body else None
        try:
            async with session.request(
                request.method, profile.upstream + request.rel_url.path_qs,
                headers=headers, data=body, allow_redirects=False,
            ) as resp:
                payload = await resp.read()
                out_headers = {k: v for k, v in resp.headers.items() if k.lower() not in HOP_BY_HOP}
                return web.Response(status=resp.status, body=payload, headers=out_headers)
        except (OSError, asyncio.TimeoutError, aiohttp.ClientError):
            return web.Response(status=502, text="App is not running on this PC")

    async def on_startup(app: web.Application) -> None:
        app["session"] = ClientSession(timeout=ClientTimeout(total=120))

    async def on_cleanup(app: web.Application) -> None:
        await app["session"].close()

    app = web.Application(middlewares=[guard], client_max_size=64 * 1024**2)
    app.router.add_route("*", "/{tail:.*}", forward)
    app.on_startup.append(on_startup)
    app.on_cleanup.append(on_cleanup)
    return app


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--profile", choices=sorted(PROFILES), default="headroom")
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, help="override the profile's LAN port")
    args = parser.parse_args()

    profile = PROFILES[args.profile]
    port = args.port or profile.port
    password = load_password(profile.password_file)
    print(f"{args.profile} LAN gateway on http://{args.host}:{port}{profile.landing}")
    print(f"User: {profile.user}   Password: in {profile.password_file}")
    web.run_app(make_app(profile, password), host=args.host, port=port, print=None)


if __name__ == "__main__":
    main()
