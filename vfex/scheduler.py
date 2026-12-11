"""Built-in scheduler: runs the daily job at the send times set in the web dashboard, and syncs prices
in between, with no Task Scheduler edits when the times change.

Anything can call tick() as often as it likes (the web server every 30 s, a Windows scheduled task
every 5 min). Each call reads data/dashboard_settings.json, so a change in the dashboard applies at
the next tick. A file lock plus the state file make sure a send time is acted on once, however many
callers tick:

* send time reached (in the chosen time zone, on a run day, dispatch ON)
      -> scrape + update + email (a trading date is emailed once, unless "resend" is on)
* otherwise, auto-sync due (every N minutes)
      -> scrape + update, no email
A send time missed while the computer was asleep or off is still honoured up to CATCH_UP later.
"""
from __future__ import annotations

import json
import logging
import os
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
STATE_PATH = DATA / "scheduler_state.json"
LOCK_PATH = DATA / "scheduler.lock"
SETTINGS_PATH = DATA / "dashboard_settings.json"
TASK_NAME = "VFEX InfraCo Scheduler"

CATCH_UP = timedelta(hours=3)
FIRST_LOOKBACK = timedelta(minutes=2)
STALE_LOCK = timedelta(minutes=15)
JOB_TIMEOUT = 600
MAX_EVENTS = 25

DEFAULT_SCHEDULE = {
    "enabled": True, "times": ["08:30", "13:00"], "timezone": "Africa/Harare",
    "frequency": "weekdays", "days": [1, 2, 3, 4, 5],
    "autoSync": True, "syncEveryMinutes": 60, "resendEachRun": False,
}

log = logging.getLogger("vfex")


# ---------------------------------------------------------------------------------------- helpers
def _now() -> datetime:
    return datetime.now(timezone.utc).replace(microsecond=0)


def _iso(dt: datetime | None) -> str | None:
    return dt.isoformat() if dt else None


def _parse(value) -> datetime | None:
    try:
        return datetime.fromisoformat(value) if value else None
    except (TypeError, ValueError):
        return None


def schedule_of(settings: dict | None) -> dict:
    return {**DEFAULT_SCHEDULE, **((settings or {}).get("schedule") or {})}


def active_days(sched: dict) -> set[int]:
    """Run days, 0 = Sunday (the dashboard's convention)."""
    if sched.get("frequency") == "daily":
        return set(range(7))
    if sched.get("frequency") == "custom":
        return {int(d) for d in sched.get("days") or []}
    return {1, 2, 3, 4, 5}


def send_slots(sched: dict, start: datetime, end: datetime) -> list[datetime]:
    """Send times (UTC) in (start, end]."""
    tz = ZoneInfo(sched.get("timezone") or "Africa/Harare")
    days = active_days(sched)
    times = sorted({t for t in sched.get("times") or [] if len(str(t)) == 5})
    out = []
    first, last = start.astimezone(tz).date() - timedelta(days=1), end.astimezone(tz).date() + timedelta(days=1)
    d = first
    while d <= last:
        if (d.weekday() + 1) % 7 in days:
            for t in times:
                hh, mm = map(int, t.split(":"))
                at = datetime(d.year, d.month, d.day, hh, mm, tzinfo=tz).astimezone(timezone.utc)
                if start < at <= end:
                    out.append(at)
        d += timedelta(days=1)
    return sorted(out)


def next_send(sched: dict, now: datetime | None = None) -> datetime | None:
    if not sched.get("enabled", True):
        return None
    now = now or _now()
    slots = send_slots(sched, now, now + timedelta(days=15))
    return slots[0] if slots else None


def load_state() -> dict:
    try:
        return json.loads(STATE_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def _save_state(state: dict) -> None:
    DATA.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=DATA, suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(state, fh, indent=2)
    os.replace(tmp, STATE_PATH)


def _load_settings() -> dict | None:
    from . import settings_store
    try:
        settings = settings_store.load(SETTINGS_PATH)
    except (OSError, ValueError) as exc:
        log.error("Scheduler: unreadable %s: %s", SETTINGS_PATH, exc)
        return None
    if settings and settings_store.validate(settings):
        return None
    return settings


class _Lock:
    """Cross-process lock (web server thread + Windows task + Sync now never overlap)."""

    def __init__(self):
        self.held = False

    def acquire(self) -> bool:
        DATA.mkdir(parents=True, exist_ok=True)
        try:
            age = time.time() - LOCK_PATH.stat().st_mtime
            if age > STALE_LOCK.total_seconds():
                LOCK_PATH.unlink(missing_ok=True)       # a crashed run left it behind
        except FileNotFoundError:
            pass
        try:
            fd = os.open(LOCK_PATH, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        except FileExistsError:
            return False
        os.write(fd, str(os.getpid()).encode())
        os.close(fd)
        self.held = True
        return True

    def release(self) -> None:
        if self.held:
            LOCK_PATH.unlink(missing_ok=True)
            self.held = False


# ---------------------------------------------------------------------------------------- running the job
def _python() -> str:
    exe = Path(sys.executable)
    if exe.name.lower() == "pythonw.exe" and (exe.parent / "python.exe").exists():
        return str(exe.parent / "python.exe")     # console exe for captured output; no window (flag below)
    return str(exe)


def _summarise(lines: list[str], returncode: int) -> tuple[bool, str, bool]:
    """(ok, one-line message, emailed) from run_daily's log output."""
    def after_level(ln: str) -> str:
        for lvl in ("INFO", "WARNING", "ERROR"):
            if f" {lvl} " in ln:
                return ln.split(f" {lvl} ", 1)[1].strip()
        return ln.strip()

    parts, emailed = [], False
    for ln in lines:
        msg = after_level(ln)
        if msg.startswith("Scraped"):
            parts.append(msg.split(" -> ")[0].replace("Scraped ", "").replace(" US cents", "¢")
                         + (" (new)" if msg.endswith("inserted") or msg.endswith("updated") else ""))
        elif msg.startswith("Email for"):
            emailed = True
            parts.append(msg)
        elif "already emailed" in msg or (msg.startswith("Email skipped") and "(disabled)" not in msg):
            parts.append(msg)
    if returncode != 0:
        err = next((after_level(ln) for ln in reversed(lines) if " ERROR " in ln or "Error" in ln), "Run failed")
        return False, err, emailed
    return True, " · ".join(parts) or "Finished", emailed


def run_job(extra_args: list[str], kind: str, trigger: str, slot: datetime | None = None,
            state: dict | None = None) -> dict:
    """Run run_daily.py (caller holds the lock) and record the outcome in the state."""
    started = time.monotonic()
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    try:
        proc = subprocess.run([_python(), str(ROOT / "run_daily.py"), *extra_args], cwd=ROOT,
                              capture_output=True, text=True, encoding="utf-8", errors="replace",
                              timeout=JOB_TIMEOUT, creationflags=flags)
        lines = [ln for ln in (proc.stderr + proc.stdout).splitlines() if ln.strip()]
        ok, message, emailed = _summarise(lines, proc.returncode)
    except subprocess.TimeoutExpired:
        lines, ok, message, emailed = [], False, f"Timed out after {JOB_TIMEOUT // 60} minutes", False
    event = {"at": _iso(_now()), "kind": kind, "trigger": trigger, "ok": ok, "emailed": emailed,
             "message": message, "seconds": round(time.monotonic() - started, 1), "slot": _iso(slot)}
    if state is not None:
        state["events"] = ([event] + state.get("events", []))[:MAX_EVENTS]
        state["lastSync"] = event["at"]
    log.info("Scheduler %s (%s): %s", kind, trigger, message)
    return {**event, "log": lines[-12:]}


def run_now(extra_args: list[str], kind: str, trigger: str) -> dict | None:
    """Run the job outside the timetable (the dashboard's Sync now). None = another run is busy."""
    lock = _Lock()
    if not lock.acquire():
        return None
    try:
        state = load_state()
        result = run_job(extra_args, kind, trigger, state=state)
        _save_state(state)
        return result
    finally:
        lock.release()


def tick(source: str) -> dict | None:
    """Do whatever is due. source names the caller ("server" or "task") for the status display."""
    lock = _Lock()
    if not lock.acquire():
        return None
    try:
        now = _now()
        state = load_state()
        sched = schedule_of(_load_settings())
        state.setdefault("heartbeat", {})[source] = _iso(now)

        last_check = _parse(state.get("lastCheck")) or now - FIRST_LOOKBACK
        last_slot = _parse(state.get("lastSlot"))
        start = max(x for x in (last_check, now - CATCH_UP, last_slot) if x is not None)
        slots = send_slots(sched, start, now) if sched.get("enabled", True) else []

        result = None
        if slots:
            args = ["--force-email"] if sched.get("resendEachRun") else []
            local = slots[-1].astimezone(ZoneInfo(sched.get("timezone") or "Africa/Harare"))
            result = run_job(args, "send", f"{source}: send time {local:%H:%M}", slot=slots[-1], state=state)
            state["lastSlot"] = _iso(slots[-1])
        elif sched.get("autoSync", True):
            every = timedelta(minutes=max(5, int(sched.get("syncEveryMinutes") or 60)))
            last_sync = _parse(state.get("lastSync"))
            if last_sync is None or now - last_sync >= every:
                result = run_job(["--no-email"], "sync", f"{source}: auto-sync", state=state)

        state["lastCheck"] = _iso(now)
        _save_state(state)
        return result
    finally:
        lock.release()


# ---------------------------------------------------------------------------------------- status for the UI
def windows_task_status() -> dict:
    if sys.platform != "win32":
        return {"installed": False, "supported": False}
    try:
        proc = subprocess.run(["schtasks", "/Query", "/TN", TASK_NAME, "/FO", "CSV", "/NH"],
                              capture_output=True, text=True, timeout=10,
                              creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except (OSError, subprocess.TimeoutExpired):
        return {"installed": False, "supported": True}
    if proc.returncode != 0:
        return {"installed": False, "supported": True}
    fields = [f.strip('"') for f in proc.stdout.strip().splitlines()[-1].split('","')]
    return {"installed": True, "supported": True, "status": fields[-1] if fields else ""}


def status() -> dict:
    from . import credentials
    settings = _load_settings()
    sched = schedule_of(settings)
    state = load_state()
    now = _now()
    last_sync = _parse(state.get("lastSync"))
    next_sync = None
    if sched.get("autoSync", True):
        every = timedelta(minutes=max(5, int(sched.get("syncEveryMinutes") or 60)))
        next_sync = max(now, last_sync + every) if last_sync else now
    beats = {k: _parse(v) for k, v in state.get("heartbeat", {}).items()}
    return {
        "now": _iso(now),
        "nextSend": _iso(next_send(sched, now)),
        "nextSync": _iso(next_sync),
        "lastSync": _iso(last_sync),
        "lastCheck": state.get("lastCheck"),
        "heartbeat": {k: _iso(v) for k, v in beats.items()},
        "running": LOCK_PATH.exists(),
        "events": state.get("events", [])[:12],
        "task": windows_task_status(),
        "passwordSavedFor": credentials.saved_username(),
        "passwordInEnv": bool(os.environ.get("VFEX_SMTP_PASSWORD")),
    }
