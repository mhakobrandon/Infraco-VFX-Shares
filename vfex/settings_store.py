"""Dashboard-managed settings (schedule, recipients, email options) kept in data/dashboard_settings.json.

The web dashboard writes this file; run_daily.py reads it so the daily job uses whatever was set
in the UI. config.ini stays the fallback for anything the file does not set. Passwords are never
written here - SMTP login comes from Windows Credential Manager (saved from the Email tab) or the
VFEX_SMTP_PASSWORD environment variable.
"""
from __future__ import annotations

import json
import os
import re
import tempfile
from dataclasses import replace
from pathlib import Path

from .emailer import EmailSettings

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
SECRET_KEYS = {"password", "smtp_password", "apiKey", "api_key"}
DEFAULT_SUBJECT = "{{company}} Share Price Update | {{date}} | {{price}}¢ ({{change_pct}})"
GROUPS = ["Executive", "Finance", "IR", "Operations"]


def defaults_from_config(cfg) -> dict:
    """Initial dashboard settings, seeded from config.ini so nothing changes until the user edits."""
    e = cfg["email"]
    emails = [v.strip() for v in e.get("recipients", "").replace(";", ",").split(",") if v.strip()]
    return {
        "version": 1,
        "schedule": {
            "enabled": e.getboolean("enabled", True),
            "times": ["08:30", "13:00"],
            "timezone": "Africa/Harare",
            "frequency": "weekdays",           # weekdays | daily | custom
            "days": [1, 2, 3, 4, 5],           # 0 = Sunday, used when frequency == custom
            "autoSync": True,                  # scrape every syncEveryMinutes between send times
            "syncEveryMinutes": 60,
            "resendEachRun": False,            # True: email at every send time even with no new trading day
        },
        "recipients": [
            {"id": f"r{i + 1}", "name": addr.split("@")[0].replace(".", " ").title(), "email": addr,
             "group": "Executive", "tags": [], "active": True}
            for i, addr in enumerate(emails)
        ],
        "email": {
            "backend": e.get("backend", "smtp"),
            "host": e.get("smtp_host", ""),
            "port": e.getint("smtp_port", 587),
            "security": e.get("smtp_security", "starttls"),
            "senderName": "InfraCo Share Price Automation",
            "fromEmail": e.get("sender", ""),
            "username": e.get("smtp_user", ""),
            "replyTo": "",
            "subjectTemplate": DEFAULT_SUBJECT,
            "attachExcel": True,
            "attachCsv": False,
            "includeCharts": True,
        },
    }


def strip_secrets(obj):
    if isinstance(obj, dict):
        return {k: strip_secrets(v) for k, v in obj.items() if k not in SECRET_KEYS}
    if isinstance(obj, list):
        return [strip_secrets(v) for v in obj]
    return obj


def validate(settings: dict) -> list[str]:
    """Return a list of problems (empty = valid). Keeps a malformed save from breaking the daily job."""
    problems = []
    if not isinstance(settings, dict):
        return ["settings must be an object"]
    sched = settings.get("schedule", {})
    for t in sched.get("times", []):
        if not re.fullmatch(r"([01]\d|2[0-3]):[0-5]\d", str(t)):
            problems.append(f"invalid time {t!r} (use HH:MM)")
    if sched.get("frequency") not in (None, "weekdays", "daily", "custom"):
        problems.append("frequency must be weekdays, daily or custom")
    if "timezone" in sched:
        try:
            from zoneinfo import ZoneInfo
            ZoneInfo(str(sched["timezone"]))
        except Exception:  # noqa: BLE001 - any failure means the scheduler could not use it
            problems.append(f"unknown time zone {sched['timezone']!r}")
    if "syncEveryMinutes" in sched:
        try:
            if not 5 <= int(sched["syncEveryMinutes"]) <= 1440:
                raise ValueError
        except (TypeError, ValueError):
            problems.append("syncEveryMinutes must be 5-1440")
    for r in settings.get("recipients", []):
        if not EMAIL_RE.match(str(r.get("email", ""))):
            problems.append(f"invalid recipient email {r.get('email')!r}")
    em = settings.get("email", {})
    if em.get("security") not in (None, "starttls", "ssl", "none"):
        problems.append("security must be starttls, ssl or none")
    if "port" in em:
        try:
            if not 0 < int(em["port"]) < 65536:
                raise ValueError
        except (TypeError, ValueError):
            problems.append("port must be 1-65535")
    for key in ("fromEmail", "replyTo"):
        if em.get(key) and not EMAIL_RE.match(em[key]):
            problems.append(f"{key} is not a valid email address")
    return problems


def load(path: Path) -> dict | None:
    if not path.exists():
        return None
    return json.loads(path.read_text(encoding="utf-8-sig"))


def save(path: Path, settings: dict) -> dict:
    clean = strip_secrets(settings)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(clean, fh, indent=2, ensure_ascii=False)
    os.replace(tmp, path)        # atomic: the scheduled job never reads a half-written file
    return clean


def active_recipients(settings: dict) -> list[str]:
    return [r["email"] for r in settings.get("recipients", []) if r.get("active", True) and r.get("email")]


def apply_email(mail: EmailSettings, settings: dict | None) -> EmailSettings:
    """Overlay dashboard settings onto the config.ini email settings."""
    if not settings:
        return mail
    em = settings.get("email", {})
    out = replace(
        mail,
        backend=em.get("backend") or mail.backend,
        smtp_host=em.get("host") or mail.smtp_host,
        smtp_port=int(em.get("port") or mail.smtp_port),
        smtp_security=em.get("security") or mail.smtp_security,
        smtp_user=em.get("username", mail.smtp_user),
        sender=em.get("fromEmail") or mail.sender,
        sender_name=em.get("senderName", mail.sender_name),
        reply_to=em.get("replyTo", mail.reply_to),
        subject_template=em.get("subjectTemplate") or mail.subject_template,
        attach_excel=bool(em.get("attachExcel", mail.attach_excel)),
        attach_csv=bool(em.get("attachCsv", mail.attach_csv)),
        include_charts=bool(em.get("includeCharts", mail.include_charts)),
    )
    if "recipients" in settings:
        out = replace(out, recipients=active_recipients(settings))
    return out


def auto_send_enabled(settings: dict | None) -> bool:
    return True if not settings else bool(settings.get("schedule", {}).get("enabled", True))
