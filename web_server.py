"""Local web dashboard for the InfraCo VFEX automation.

    py web_server.py              # then open http://127.0.0.1:8050
    py web_server.py --port 9000

Serves web/ and a small JSON API over the same SQLite database, config.ini and email code the
daily job uses. Standard library only. It listens on 127.0.0.1 so only this computer can reach it:
the email forms can carry an SMTP password, which is used for that one request - or, if you click
"Save for scheduled emails", verified and kept in Windows Credential Manager (never in a file).

While running it is also the scheduler: every 30 s it syncs / emails as the Schedule tab says
(see vfex/scheduler.py). The Windows task from scripts/register_task.ps1 does the same when it is closed.
"""
from __future__ import annotations

import argparse
import json
import mimetypes
import os
import subprocess
import sys
import threading
import time
from datetime import datetime
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

import run_daily  # noqa: E402
from vfex import credentials, db, scheduler, settings_store  # noqa: E402
from vfex.charts import render_dashboard_charts  # noqa: E402
from vfex.emailer import build_html, build_message, send, smtp_connect  # noqa: E402
from vfex.metrics import build_days, summarise  # noqa: E402

WEB = ROOT / "web"
OUTPUT = ROOT / "output"
SETTINGS_PATH = run_daily.SETTINGS_PATH
_mail_lock = threading.Lock()


def _config():
    cfg = run_daily.load_config(ROOT / "config.ini")
    return cfg, cfg["source"].get("symbol", "INFR.vx"), cfg["source"].get("company_name", "InfraCo")


def _current_settings(cfg) -> dict:
    saved = settings_store.load(SETTINGS_PATH)
    return saved if saved else settings_store.defaults_from_config(cfg)


def _days_and_summary(cfg, symbol):
    con = db.connect(ROOT / cfg["database"].get("path", "data/vfex.db"))
    try:
        days = build_days(db.history(con, symbol))
    finally:
        con.close()
    if not days:
        raise RuntimeError("The database is empty - run: py run_daily.py --seed data/seed_infraco.csv")
    return days, summarise(days, cfg["dashboard"].getfloat("target_price_cents", 33.0))


def _explain_smtp_error(exc: Exception, host: str) -> str:
    """Turn low-level SMTP/socket errors into advice someone can act on."""
    import smtplib
    import socket
    raw = f"{type(exc).__name__}: {exc}"
    if isinstance(exc, smtplib.SMTPAuthenticationError) or (
            isinstance(exc, smtplib.SMTPServerDisconnected) and "unexpectedly closed" in str(exc)):
        server_says = ""
        if isinstance(exc, smtplib.SMTPAuthenticationError):
            text = exc.smtp_error.decode(errors="replace") if isinstance(exc.smtp_error, bytes) else str(exc.smtp_error)
            server_says = f" Server said: {exc.smtp_code} {text.split('[')[0].strip()}"
        low = server_says.lower()
        if "gmail" in host:
            hint = (" For Gmail this must be a 16-character App Password (Google Account > Security > "
                    "2-Step Verification > App passwords), not your normal password.")
        elif "office365" in host or "outlook" in host:
            if "smtpclientauthentication is disabled" in low or "smtp auth" in low:
                return (f"{host} accepted the password but SMTP sending is switched off for this mailbox/organisation."
                        f"{server_says} Ask IT to enable 'Authenticated SMTP' for this mailbox (Microsoft 365 admin "
                        "> Users > Mail > Manage email apps).")
            if "security defaults" in low or "basic authentication is disabled" in low or "5.7.139" in low:
                return (f"{host} blocks password (basic) login for this account.{server_says} Ask IT to allow "
                        "SMTP AUTH (authenticated SMTP) for this mailbox.")
            hint = (" For Microsoft 365: use the full email as username and your mailbox password - or, if your "
                    "account uses multi-factor sign-in, an app password. If it still fails, IT may have SMTP AUTH "
                    "switched off for the mailbox.")
        else:
            hint = ""
        return f"Login rejected by {host}: wrong username or password, or login not allowed.{server_says}{hint}"
    if isinstance(exc, socket.gaierror):
        return f"Cannot find the server '{host}'. Check the host name and your internet connection."
    if isinstance(exc, (TimeoutError, socket.timeout)):
        return f"{host} did not answer in time. Check the port, and whether a firewall blocks outgoing SMTP."
    if isinstance(exc, ConnectionRefusedError):
        return f"{host} refused the connection on that port. Check the port and Security setting."
    if isinstance(exc, smtplib.SMTPNotSupportedError) or "STARTTLS" in str(exc):
        return f"{host} does not support that Security setting. Try SSL on port 465 or TLS on 587."
    if isinstance(exc, ssl_errors()):
        return f"Secure connection to {host} failed ({exc}). Check the Security setting matches the port."
    if isinstance(exc, RuntimeError) and "VFEX_SMTP_PASSWORD" in str(exc):
        return "No password: type it in the Password box, or set VFEX_SMTP_PASSWORD before starting the server."
    return raw


def ssl_errors():
    import ssl
    return (ssl.SSLError,)


def _mail_settings(cfg, settings: dict, overrides: dict | None = None):
    merged = dict(settings)
    if overrides:
        merged = {**settings, "email": {**settings.get("email", {}), **overrides}}
    return settings_store.apply_email(run_daily.email_settings(cfg), merged)


class Handler(BaseHTTPRequestHandler):
    server_version = "InfraCoDashboard/1.0"

    # ------------------------------------------------------------------ plumbing
    def log_message(self, fmt, *args):  # quieter console: API calls only
        if self.path.startswith("/api/") and sys.stderr:     # no console when started hidden (pythonw)
            sys.stderr.write(f"{datetime.now():%H:%M:%S} {self.command} {self.path} {args[1] if len(args) > 1 else ''}\n")

    def _json(self, payload, status=HTTPStatus.OK):
        body = json.dumps(payload, default=str).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _error(self, message, status=HTTPStatus.BAD_REQUEST):
        self._json({"ok": False, "error": message}, status)

    def _body(self) -> dict:
        length = int(self.headers.get("Content-Length") or 0)
        if length > 1_000_000:
            raise ValueError("request too large")
        raw = self.rfile.read(length) if length else b"{}"
        return json.loads(raw or b"{}")

    def _file(self, path: Path, base: Path):
        try:
            path = path.resolve()
            if not path.is_relative_to(base.resolve()) or not path.is_file():
                raise FileNotFoundError
        except (OSError, FileNotFoundError):
            return self.send_error(HTTPStatus.NOT_FOUND)
        data = path.read_bytes()
        ctype = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        if path.suffix == ".js":
            ctype = "text/javascript"
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", ctype + ("; charset=utf-8" if ctype.startswith("text/") else ""))
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        if path.suffix == ".xlsx":
            self.send_header("Content-Disposition", f'attachment; filename="{path.name}"')
        self.end_headers()
        self.wfile.write(data)

    def _guard_origin(self) -> bool:
        """Reject cross-site POSTs (another web page in the browser trying to drive this API)."""
        origin = self.headers.get("Origin")
        host = self.headers.get("Host", "")
        if origin and urlparse(origin).netloc != host:
            self._error("cross-origin request refused", HTTPStatus.FORBIDDEN)
            return False
        return True

    # ------------------------------------------------------------------ routes
    def do_GET(self):  # noqa: N802
        route = urlparse(self.path).path
        try:
            if route == "/api/health":
                return self._json({"ok": True, "time": datetime.now().isoformat(timespec="seconds")})
            if route == "/api/prices":
                return self._prices()
            if route == "/api/settings":
                cfg, *_ = _config()
                return self._json({"ok": True, "settings": _current_settings(cfg),
                                   "saved": SETTINGS_PATH.exists(),
                                   "passwordInEnv": bool(os.environ.get("VFEX_SMTP_PASSWORD")),
                                   "passwordSavedFor": credentials.saved_username()})
            if route == "/api/scheduler":
                return self._json({"ok": True, **scheduler.status()})
            if route == "/api/email/preview":
                return self._preview()
            if route == "/api/export/xlsx":
                cfg, *_ = _config()
                return self._file(ROOT / cfg["dashboard"].get("output_path"), OUTPUT)
            if route.startswith("/output/") and route.endswith(".png"):
                return self._file(OUTPUT / route.removeprefix("/output/"), OUTPUT)
            if route.startswith("/api/"):
                return self._error("not found", HTTPStatus.NOT_FOUND)
            rel = "index.html" if route in ("", "/") else route.lstrip("/")
            return self._file(WEB / rel, WEB)
        except Exception as exc:  # noqa: BLE001
            run_daily.log.exception("GET %s failed", route)
            return self._error(f"{type(exc).__name__}: {exc}", HTTPStatus.INTERNAL_SERVER_ERROR)

    def do_PUT(self):  # noqa: N802
        if not self._guard_origin():
            return
        if urlparse(self.path).path != "/api/settings":
            return self._error("not found", HTTPStatus.NOT_FOUND)
        try:
            settings = self._body().get("settings")
            problems = settings_store.validate(settings)
            if problems:
                return self._error("; ".join(problems))
            saved = settings_store.save(SETTINGS_PATH, settings)
            return self._json({"ok": True, "settings": saved})
        except (ValueError, json.JSONDecodeError) as exc:
            return self._error(str(exc))

    def do_POST(self):  # noqa: N802
        if not self._guard_origin():
            return
        route = urlparse(self.path).path
        try:
            body = self._body()
            if route == "/api/sync":
                return self._sync()
            if route == "/api/email/test-connection":
                return self._test_connection(body)
            if route == "/api/email/send-test":
                return self._send_test(body)
            if route == "/api/email/save-password":
                return self._save_password(body)
            if route == "/api/email/forget-password":
                return self._json({"ok": True, "removed": credentials.delete_password()})
            if route == "/api/scheduler/install-task":
                return self._install_task()
            return self._error("not found", HTTPStatus.NOT_FOUND)
        except Exception as exc:  # noqa: BLE001
            run_daily.log.exception("POST %s failed", route)
            return self._error(f"{type(exc).__name__}: {exc}", HTTPStatus.INTERNAL_SERVER_ERROR)

    # ------------------------------------------------------------------ handlers
    def _prices(self):
        cfg, symbol, company = _config()
        con = db.connect(ROOT / cfg["database"].get("path", "data/vfex.db"))
        try:
            rows = con.execute("SELECT trade_date, price_cents, volume, source FROM prices WHERE symbol=? "
                               "ORDER BY trade_date", (symbol,)).fetchall()
            last_run = con.execute("SELECT run_at, status, trade_date, message FROM run_log "
                                   "ORDER BY id DESC LIMIT 1").fetchone()
            emails = con.execute("SELECT trade_date, sent_at, backend, recipients FROM email_log "
                                 "WHERE symbol=? ORDER BY id DESC LIMIT 10", (symbol,)).fetchall()
        finally:
            con.close()
        return self._json({
            "ok": True, "company": company, "symbol": symbol,
            "target": cfg["dashboard"].getfloat("target_price_cents", 33.0),
            "rows": [[r["trade_date"], r["price_cents"], r["volume"]] for r in rows],
            "sources": {r["trade_date"]: r["source"] for r in rows},
            "lastRun": dict(last_run) if last_run else None,
            "emailLog": [dict(e) for e in emails],
        })

    def _sync(self):
        # Shares the scheduler's lock, so a manual sync never overlaps a scheduled send.
        result = scheduler.run_now(["--no-email"], "sync", "manual: Sync now")
        if result is None:
            return self._error("A scheduled run is in progress - try again in a minute", HTTPStatus.CONFLICT)
        return self._json({"ok": result["ok"], "seconds": result["seconds"], "summary": result["message"],
                           "error": None if result["ok"] else result["message"], "log": result["log"]})

    def _save_password(self, body):
        """Check the password really logs in, then keep it in Windows Credential Manager for scheduled runs."""
        password = body.get("password") or ""
        if not password:
            return self._error("Type the password first")
        if not credentials.available():
            return self._error("Saving needs Windows - set VFEX_SMTP_PASSWORD instead")
        cfg, *_ = _config()
        mail = _mail_settings(cfg, _current_settings(cfg), body.get("email"))
        if not (mail.smtp_host and mail.smtp_user):
            return self._error("Enter the SMTP host and username first")
        try:
            server = smtp_connect(mail, password, timeout=15)
            server.quit()
        except Exception as exc:  # noqa: BLE001
            return self._json({"ok": False, "error": "Not saved. " + _explain_smtp_error(exc, mail.smtp_host)})
        credentials.save_password(mail.smtp_user, password)
        run_daily.log.info("SMTP password for %s saved to Windows Credential Manager", mail.smtp_user)
        return self._json({"ok": True, "message": f"Password verified with {mail.smtp_host} and saved for "
                                                  f"{mail.smtp_user}. Scheduled emails can now send.",
                           "passwordSavedFor": mail.smtp_user})

    def _install_task(self):
        if sys.platform != "win32":
            return self._error("The background task is for Windows; use the cron line instead")
        proc = subprocess.run(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
                               str(ROOT / "scripts" / "register_task.ps1")], cwd=ROOT, capture_output=True,
                              text=True, timeout=60, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        out = (proc.stdout + proc.stderr).strip()
        if proc.returncode != 0:
            return self._json({"ok": False, "error": out.splitlines()[0] if out else "Registration failed"})
        return self._json({"ok": True, "message": out, "task": scheduler.windows_task_status()})

    def _test_connection(self, body):
        cfg, *_ = _config()
        mail = _mail_settings(cfg, _current_settings(cfg), body.get("email"))
        if not mail.smtp_host:
            return self._error("Enter an SMTP host first")
        started = time.monotonic()
        try:
            server = smtp_connect(mail, body.get("password") or None, timeout=15)
            server.noop()
            server.quit()
        except Exception as exc:  # noqa: BLE001 - report every failure to the UI
            return self._json({"ok": False, "error": _explain_smtp_error(exc, mail.smtp_host)})
        auth = "authenticated as " + mail.smtp_user if mail.smtp_user else "no login configured"
        return self._json({"ok": True, "message": f"Connected to {mail.smtp_host}:{mail.smtp_port} "
                                                  f"({mail.smtp_security.upper()}), {auth} "
                                                  f"in {time.monotonic() - started:.1f}s"})

    def _send_test(self, body):
        recipients = [r for r in body.get("recipients", []) if settings_store.EMAIL_RE.match(str(r))]
        if not recipients:
            return self._error("Choose at least one valid recipient")
        if len(recipients) > 50:
            return self._error("A test send is limited to 50 recipients")
        cfg, symbol, company = _config()
        settings = _current_settings(cfg)
        mail = _mail_settings(cfg, settings, body.get("email"))
        mail.recipients, mail.cc = recipients, []
        if body.get("test", True):
            mail.subject_template = "[TEST] " + (mail.subject_template or settings_store.DEFAULT_SUBJECT)
        with _mail_lock:
            days, summary = _days_and_summary(cfg, symbol)
            charts = render_dashboard_charts(days, summary.target, OUTPUT) if mail.include_charts else {}
            xlsx = ROOT / cfg["dashboard"].get("output_path")
            msg = build_message(summary, days, mail, company, charts, xlsx if xlsx.exists() else None)
            try:
                where = send(msg, mail, charts, xlsx, password=body.get("password") or None)
            except Exception as exc:  # noqa: BLE001
                return self._json({"ok": False, "error": _explain_smtp_error(exc, mail.smtp_host)})
        run_daily.log.info("Dashboard test email for %s to %s %s", summary.as_of, ", ".join(recipients), where)
        return self._json({"ok": True, "message": f"Email {where} to {len(recipients)} recipient(s)",
                           "subject": msg["Subject"]})

    def _preview(self):
        """The exact HTML body the daily email will have, with charts served from /output."""
        cfg, symbol, company = _config()
        with _mail_lock:
            days, summary = _days_and_summary(cfg, symbol)
            charts = render_dashboard_charts(days, summary.target, OUTPUT)
        stamp = int(time.time())
        html = build_html(summary, company, {k: f"__{k}__" for k in charts})
        for key, png in charts.items():
            html = html.replace(f"cid:__{key}__", f"/output/{png.name}?v={stamp}")
        data = html.encode("utf-8")
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)


def _scheduler_loop() -> None:
    """While the server runs it is also a scheduler: check every 30 s (the Windows task covers the rest;
    in Docker this loop is the only scheduler, and the container runs continuously)."""
    time.sleep(5)
    while True:
        try:
            scheduler.tick("server")
        except Exception:  # noqa: BLE001 - never let the loop die
            run_daily.log.exception("Scheduler tick failed")
        time.sleep(30)


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--port", type=int, default=int(os.environ.get("VFEX_PORT", 8050)))
    # Default: this computer only. The Docker image uses 0.0.0.0 *inside* the container and
    # docker-compose publishes it on the host's 127.0.0.1 only - the API has no login.
    p.add_argument("--host", default=os.environ.get("VFEX_HOST", "127.0.0.1"))
    p.add_argument("--no-scheduler", action="store_true", help="do not run scheduled syncs/emails from here")
    args = p.parse_args()
    run_daily.setup_logging()
    httpd = ThreadingHTTPServer((args.host, args.port), Handler)
    if not args.no_scheduler:
        threading.Thread(target=_scheduler_loop, name="scheduler", daemon=True).start()
    print(f"InfraCo dashboard: http://{'127.0.0.1' if args.host in ('0.0.0.0', '') else args.host}:{args.port}"
          f"   (listening on {args.host}; Ctrl+C to stop)", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()


if __name__ == "__main__":
    main()
