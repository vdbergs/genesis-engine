"""Usage guard: keeps cubefarm inside the Claude limits from the routing plan.

Until Genesis Engine's own usage limits engine is running the factory, this
watches the subscription usage Headroom already polls (GET /stats ->
subscription_window) and steers cubefarm through its local API:

  weekly >= limit - 5%   soft stop: no new issues (autoAssign off, CEO heartbeat off)
  weekly >= limit        hard stop: also stops every busy agent
  5-hour >= 80%          same hard stop, lifted on its own when the window resets

The weekly limit is 50% (plan default). `--weekly 99` raises it for the current
week only: when Headroom reports a new weekly reset time, it drops back to 50%.

Run with Headroom's Python (stdlib only):
    python tools/usage-guard.py --weekly 99
"""

from __future__ import annotations

import argparse
import json
import time
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

HEADROOM = "http://127.0.0.1:8787"
OFFICE = "http://127.0.0.1:4317"
DEFAULT_WEEKLY = 50.0
FIVE_HOUR_PAUSE = 80.0
SOFT_MARGIN = 5.0
BUSY = {"working", "preparing", "fixing", "testing"}


def log(msg: str) -> None:
    print(f"{datetime.now():%H:%M:%S}  {msg}", flush=True)


def get(url: str) -> dict:
    with urllib.request.urlopen(url, timeout=15) as r:
        return json.load(r)


def send(method: str, path: str, body: dict | None = None) -> None:
    req = urllib.request.Request(
        OFFICE + path,
        data=json.dumps(body or {}).encode(),
        method=method,
        headers={"Content-Type": "application/json"},
    )
    urllib.request.urlopen(req, timeout=15).read()


def parse_time(value: str | None) -> datetime | None:
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")) if value else None
    except ValueError:
        return None


def readings() -> dict | None:
    def find(o):
        if isinstance(o, dict):
            if "subscription_window" in o:
                return o["subscription_window"]
            for v in o.values():
                if (hit := find(v)) is not None:
                    return hit
        return None

    window = find(get(HEADROOM + "/stats")) or {}
    latest = window.get("latest") or {}
    week, five = latest.get("seven_day") or {}, latest.get("five_hour") or {}
    if week.get("utilization_pct") is None or five.get("utilization_pct") is None:
        return None
    return {
        "week": float(week["utilization_pct"]),
        "week_reset": week.get("resets_at"),
        "five": float(five["utilization_pct"]),
        "five_reset": five.get("resets_at"),
    }


class Guard:
    def __init__(self, raised_weekly: float | None):
        self.raised = raised_weekly
        self.raised_for: str | None = None  # weekly reset time the raise applies to
        self.level = "open"  # open | soft | hard
        self.saved: dict | None = None

    def weekly_limit(self, week_reset: str | None) -> float:
        if self.raised is None:
            return DEFAULT_WEEKLY
        new = parse_time(week_reset)
        if self.raised_for is None:
            self.raised_for = new
        # A real weekly reset moves the reset time on by days. Small jitter or a
        # missing value in one poll must never end the raise early.
        passed = self.raised_for is not None and datetime.now(timezone.utc) >= self.raised_for
        moved = new is not None and self.raised_for is not None and new - self.raised_for > timedelta(days=1)
        if passed or moved:
            log(f"Weekly usage reset: limit back to {DEFAULT_WEEKLY:.0f}%")
            self.raised = None
            return DEFAULT_WEEKLY
        return self.raised

    def close(self, hard: bool, why: str) -> None:
        state = get(OFFICE + "/api/state")
        if self.saved is None:
            self.saved = {
                "heartbeat": state["settings"].get("ceoHeartbeatMin", 60),
                "repos": {r["id"]: r.get("autoAssign", True) for r in state["repos"]},
            }
        if self.level == "open":
            send("PATCH", "/api/settings", {"ceoHeartbeatMin": 0})
            for rid in self.saved["repos"]:
                send("PATCH", f"/api/repos/{urllib.parse.quote(rid, safe='')}", {"autoAssign": False})
            log(f"SOFT STOP ({why}): no new issues; running work finishes")
            self.level = "soft"
        if hard and self.level != "hard":
            for a in state["agents"]:
                if a["status"] in BUSY:
                    send("POST", f"/api/agents/{a['id']}/stop")
                    log(f"  stopped {a['name']} (#{a.get('issueNumber')})")
            log(f"HARD STOP ({why})")
            self.level = "hard"

    def reopen(self, why: str) -> None:
        if self.level == "open" or self.saved is None:
            return
        send("PATCH", "/api/settings", {"ceoHeartbeatMin": self.saved["heartbeat"]})
        for rid, auto in self.saved["repos"].items():
            send("PATCH", f"/api/repos/{urllib.parse.quote(rid, safe='')}", {"autoAssign": auto})
        log(f"REOPENED ({why}). Stopped agents need a reset before they take work again.")
        self.level, self.saved = "open", None

    def tick(self) -> None:
        r = readings()
        if r is None:
            log("no usage reading from Headroom yet")
            return
        limit = self.weekly_limit(r["week_reset"])
        status = f"weekly {r['week']:.0f}%/{limit:.0f}%  5-hour {r['five']:.0f}%/{FIVE_HOUR_PAUSE:.0f}%"
        if r["week"] >= limit:
            self.close(True, f"{status}, weekly limit reached")
        elif r["five"] >= FIVE_HOUR_PAUSE:
            self.close(True, f"{status}, 5-hour pause until {r['five_reset']}")
        elif r["week"] >= limit - SOFT_MARGIN:
            self.close(False, f"{status}, within {SOFT_MARGIN:.0f}% of the weekly limit")
        else:
            self.reopen(status)
        log(f"{status}  [{self.level}]")


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--weekly", type=float, help="raise the weekly limit (%%) until the next weekly reset")
    p.add_argument("--interval", type=int, default=60, help="seconds between checks")
    args = p.parse_args()
    guard = Guard(args.weekly)
    log(f"Usage guard on. Weekly limit {args.weekly or DEFAULT_WEEKLY:.0f}%, 5-hour pause at {FIVE_HOUR_PAUSE:.0f}%")
    while True:
        try:
            guard.tick()
        except Exception as e:  # keep guarding through transient errors
            log(f"check failed: {e}")
        time.sleep(args.interval)


if __name__ == "__main__":
    main()
