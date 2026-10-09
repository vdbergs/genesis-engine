"""Password-protected LAN gateways for local-only web apps.

Headroom, cubefarm and the Genesis view only listen on 127.0.0.1 and have no login. Rather than
binding them to the network, this gateway:

- listens on the LAN and accepts only private-range clients
- requires a password: a login page that sets a long-lived session cookie (so a phone's
  home-screen web app stays signed in and Keychain can fill the form), or HTTP Basic auth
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
import hashlib
import hmac
import html
import ipaddress
import secrets
import time
from string import Template
from urllib.parse import parse_qs, quote
from dataclasses import dataclass
from pathlib import Path

import aiohttp
from aiohttp import ClientSession, ClientTimeout, WSMsgType, web

HERE = Path(__file__).resolve().parent

# The gateway's own pages; never forwarded to the app.
LOGIN_PATH = "/__gateway/login"
LOGOUT_PATH = "/__gateway/logout"
SESSION_COOKIE = "gateway_session"
DEFAULT_SESSION_DAYS = 30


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


def session_key(profile: Profile, password: str) -> bytes:
    """Signs session cookies. Derived from the password, so changing it signs everyone out."""
    return hashlib.sha256(f"gateway-session:{profile.user}:{password}".encode()).digest()


def make_session(key: bytes, expires_at: int) -> str:
    sig = hmac.new(key, str(expires_at).encode(), hashlib.sha256).hexdigest()
    return f"{expires_at}.{sig}"


def session_valid(key: bytes, value: str, now: float) -> bool:
    expires, _, sig = value.partition(".")
    if not expires.isdigit() or not sig:
        return False
    good = hmac.new(key, expires.encode(), hashlib.sha256).hexdigest()
    return hmac.compare_digest(sig.encode(), good.encode()) and int(expires) > now


def safe_next(target: str | None) -> str:
    """Only a path on this gateway: no other host, no scheme."""
    if not target or not target.startswith("/") or target.startswith("//") or "\\" in target:
        return "/"
    return target


LOGIN_HTML = """<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes">
<title>$title sign in</title>
<style>
  body { font: 17px -apple-system, system-ui, sans-serif; background: #15181d; color: #e8e8e8;
         display: grid; place-items: center; min-height: 100vh; margin: 0; padding: 16px; box-sizing: border-box; }
  form { width: 100%; max-width: 340px; display: grid; gap: 12px; }
  h1 { font-size: 22px; margin: 0 0 8px; }
  label { display: grid; gap: 4px; font-size: 14px; color: #b8bcc4; }
  input { font-size: 17px; padding: 12px; border-radius: 10px; border: 1px solid #3a3f48; background: #20242b; color: inherit; }
  button { font-size: 17px; padding: 12px; border-radius: 10px; border: 0; background: #3b82f6; color: white; }
  .err { color: #f87171; margin: 0; }
  .note { font-size: 13px; color: #8a8f98; margin: 0; }
</style></head>
<body><form method="post" action="$action">
  <h1>$title</h1>
  $error
  <input type="hidden" name="next" value="$next">
  <label>User <input name="username" autocomplete="username" autocapitalize="none" value="$user" required></label>
  <label>Password <input name="password" type="password" autocomplete="current-password" autofocus required></label>
  <button type="submit">Sign in</button>
  <p class="note">This device stays signed in for $days days.</p>
</form></body></html>"""


def login_page(profile: Profile, next_path: str, failed: bool, days: int) -> str:
    return Template(LOGIN_HTML).substitute(
        title=html.escape(profile.user.capitalize()),
        action=LOGIN_PATH,
        error='<p class="err">That password is not right.</p>' if failed else "",
        next=html.escape(next_path),
        user=html.escape(profile.user),
        days=days,
    )


def make_app(profile: Profile, password: str, session_days: int = DEFAULT_SESSION_DAYS) -> web.Application:
    expected = base64.b64encode(f"{profile.user}:{password}".encode()).decode()
    key = session_key(profile, password)
    max_age = session_days * 24 * 3600

    def signed_in(request: web.Request) -> bool:
        cookie = request.cookies.get(SESSION_COOKIE, "")
        if cookie and session_valid(key, cookie, time.time()):
            return True
        header = request.headers.get("Authorization", "")
        supplied = header[6:] if header.startswith("Basic ") else ""
        return bool(supplied) and hmac.compare_digest(supplied.encode(), expected.encode())

    def page(next_path: str, failed: bool, status: int = 200) -> web.Response:
        return web.Response(
            status=status,
            text=login_page(profile, next_path, failed, session_days),
            content_type="text/html",
            headers={"Cache-Control": "no-store"},
        )

    async def login(request: web.Request) -> web.StreamResponse:
        if request.method != "POST":
            return page(safe_next(request.query.get("next")), False)
        form = parse_qs((await request.read()).decode("utf-8", "replace"))
        next_path = safe_next((form.get("next") or ["/"])[0])
        user = (form.get("username") or [""])[0].strip()
        supplied = (form.get("password") or [""])[0]
        user_ok = hmac.compare_digest(user.encode(), profile.user.encode())
        password_ok = hmac.compare_digest(supplied.encode(), password.encode())
        if not (user_ok and password_ok):
            await asyncio.sleep(1)  # slow down password guessing
            return page(next_path, True, status=401)
        response = web.HTTPFound(next_path)
        response.set_cookie(
            SESSION_COOKIE,
            make_session(key, int(time.time()) + max_age),
            max_age=max_age,
            httponly=True,
            samesite="Lax",
            path="/",
        )
        raise response

    async def logout(request: web.Request) -> web.StreamResponse:
        response = web.HTTPFound(LOGIN_PATH)
        response.del_cookie(SESSION_COOKIE, path="/")
        raise response

    @web.middleware
    async def guard(request: web.Request, handler):
        if not is_private_client(request.remote):
            return web.Response(status=403, text="Forbidden")
        if request.path == LOGIN_PATH:
            return await login(request)
        if request.path == LOGOUT_PATH:
            return await logout(request)
        if signed_in(request):
            return await handler(request)
        if request.headers.get("Authorization", "").startswith("Basic "):
            await asyncio.sleep(1)  # a wrong Basic password: slow down guessing
        # A page load goes to the login page. Anything else (API calls, the live event stream)
        # gets a plain 401, without the Basic header that makes a browser pop up its own dialog.
        if request.method == "GET" and "text/html" in request.headers.get("Accept", ""):
            raise web.HTTPFound(f"{LOGIN_PATH}?next={quote(request.rel_url.path_qs, safe='/?=&')}")
        return web.Response(status=401, text="Sign in first")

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
    parser.add_argument(
        "--session-days", type=int, default=DEFAULT_SESSION_DAYS,
        help=f"how long a sign-in lasts (default {DEFAULT_SESSION_DAYS} days)",
    )
    args = parser.parse_args()

    profile = PROFILES[args.profile]
    port = args.port or profile.port
    password = load_password(profile.password_file)
    print(f"{args.profile} LAN gateway on http://{args.host}:{port}{profile.landing}")
    print(f"User: {profile.user}   Password: in {profile.password_file}")
    print(f"Sign-ins last {args.session_days} days (sign out at {LOGOUT_PATH})")
    web.run_app(make_app(profile, password, args.session_days), host=args.host, port=port, print=None)


if __name__ == "__main__":
    main()
