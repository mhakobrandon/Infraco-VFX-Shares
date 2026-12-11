"""Daily job: scrape InfraCo from the VFEX price page, store it, rebuild the dashboard, email the update.

Usage:
    py run_daily.py                      # normal daily run (what the scheduler calls)
    py run_daily.py --seed data/seed_infraco.csv   # one-off: load history, then run
    py run_daily.py --no-scrape          # rebuild dashboard/email from the database only
    py run_daily.py --no-email           # scrape + dashboard, skip email
    py run_daily.py --force-email        # email even if today's update was already sent
    py run_daily.py --manual 2026-12-10 26.10 15000   # record a day by hand (site down, correction)

Safe to run several times a day: a trading date is stored once and emailed once.
"""
from __future__ import annotations

import argparse
import configparser
import logging
import sys
import traceback
from datetime import date
from logging.handlers import RotatingFileHandler
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from vfex import db, settings_store  # noqa: E402
from vfex.charts import render_dashboard_charts  # noqa: E402
from vfex.emailer import EmailSettings, build_message, send, send_alert  # noqa: E402
from vfex.excel_dashboard import build_workbook  # noqa: E402
from vfex.metrics import build_days, summarise  # noqa: E402
from vfex.scraper import DEFAULT_URL, scrape_quote  # noqa: E402

log = logging.getLogger("vfex")


def setup_logging() -> None:
    (ROOT / "logs").mkdir(exist_ok=True)
    fmt = logging.Formatter("%(asctime)s %(levelname)-7s %(message)s", "%Y-%m-%d %H:%M:%S")
    file_h = RotatingFileHandler(ROOT / "logs" / "vfex_automation.log", maxBytes=2_000_000,
                                 backupCount=5, encoding="utf-8")
    file_h.setFormatter(fmt)
    console = logging.StreamHandler()
    console.setFormatter(fmt)
    logging.basicConfig(level=logging.INFO, handlers=[file_h, console])


def _list(value: str) -> list[str]:
    return [v.strip() for v in value.replace(";", ",").split(",") if v.strip()]


def load_config(path: Path) -> configparser.ConfigParser:
    cfg = configparser.ConfigParser()
    if not cfg.read(path, encoding="utf-8-sig"):  # -sig: tolerate the BOM Notepad may add
        raise SystemExit(f"Config file not found: {path}")
    return cfg


def email_settings(cfg: configparser.ConfigParser) -> EmailSettings:
    e = cfg["email"]
    return EmailSettings(
        backend=e.get("backend", "file"), sender=e.get("sender", ""),
        recipients=_list(e.get("recipients", "")), cc=_list(e.get("cc", "")),
        alert_recipients=_list(e.get("alert_recipients", "")),
        subject_prefix=e.get("subject_prefix", "INFRACO Share Price Update"),
        smtp_host=e.get("smtp_host", ""), smtp_port=e.getint("smtp_port", 587),
        smtp_user=e.get("smtp_user", ""), smtp_security=e.get("smtp_security", "starttls"),
        outbox_dir=str(ROOT / e.get("outbox_dir", "output/outbox")),
    )


SETTINGS_PATH = ROOT / "data" / "dashboard_settings.json"


def dashboard_settings() -> dict | None:
    """Settings saved from the web dashboard, or None (config.ini only). A bad file is ignored, not fatal."""
    try:
        settings = settings_store.load(SETTINGS_PATH)
    except (OSError, ValueError) as exc:
        log.error("Ignoring unreadable %s: %s", SETTINGS_PATH, exc)
        return None
    if settings and (problems := settings_store.validate(settings)):
        log.error("Ignoring %s: %s", SETTINGS_PATH, "; ".join(problems))
        return None
    return settings


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--config", default=str(ROOT / "config.ini"))
    p.add_argument("--seed", help="CSV of history to load first (trade_date,price_cents,volume)")
    p.add_argument("--manual", nargs=3, metavar=("DATE", "PRICE_CENTS", "VOLUME"))
    p.add_argument("--no-scrape", action="store_true")
    p.add_argument("--no-email", action="store_true")
    p.add_argument("--force-email", action="store_true")
    args = p.parse_args(argv)

    setup_logging()
    cfg = load_config(Path(args.config))
    symbol = cfg["source"].get("symbol", "INFR.vx")
    company = cfg["source"].get("company_name", "InfraCo")
    url = cfg["source"].get("url", DEFAULT_URL)
    target = cfg["dashboard"].getfloat("target_price_cents", 33.0)
    ui_settings = dashboard_settings()
    mail_cfg = settings_store.apply_email(email_settings(cfg), ui_settings)
    con = db.connect(ROOT / cfg["database"].get("path", "data/vfex.db"))

    scraped_date: date | None = None
    try:
        if args.seed:
            counts = db.import_csv(con, symbol, args.seed)
            log.info("Seed import from %s: %s", args.seed, counts)

        if args.manual:
            d, price, vol = date.fromisoformat(args.manual[0]), float(args.manual[1]), int(args.manual[2])
            log.info("Manual entry %s: %s", d, db.upsert_price(con, symbol, d, price, vol, source="manual"))

        if not args.no_scrape and not args.manual:
            q = scrape_quote(symbol, company, url)
            scraped_date = q.trade_date
            prev_latest = db.latest_date(con, symbol)
            result = db.upsert_price(con, symbol, q.trade_date, q.price_cents, q.volume,
                                     value_usd=q.value_usd, site_pct_change=q.pct_change,
                                     site_ytd_pct=q.ytd_pct, source="scrape")
            log.info("Scraped %s %s: %.2f US cents (%s%%), volume %s -> %s",
                     q.name, q.trade_date, q.price_cents, q.pct_change, f"{q.volume:,}", result)
            if prev_latest and q.trade_date < prev_latest:
                log.warning("Site date %s is older than latest stored date %s", q.trade_date, prev_latest)

        days = build_days(db.history(con, symbol))
        if not days:
            raise RuntimeError("Database is empty - run once with --seed data/seed_infraco.csv")
        summary = summarise(days, target)

        # Cross-check: if our computed % change disagrees with the site's, a trading day is probably missing.
        site = con.execute("SELECT site_pct_change FROM prices WHERE symbol=? AND trade_date=?",
                           (symbol, summary.as_of.isoformat())).fetchone()
        if site and site[0] is not None and summary.daily_pct is not None \
                and abs(site[0] - summary.daily_pct * 100) > 0.05:
            log.warning("Computed daily change %.2f%% differs from site's %.2f%% - check for a missing "
                        "trading day before %s", summary.daily_pct * 100, site[0], summary.as_of)

        xlsx = build_workbook(days, summary, ROOT / cfg["dashboard"].get("output_path"), company)
        log.info("Dashboard written: %s", xlsx)

        emailed = False
        if args.no_email or not cfg["email"].getboolean("enabled", True):
            log.info("Email skipped (disabled)")
        elif not settings_store.auto_send_enabled(ui_settings) and not args.force_email:
            log.info("Email skipped: automated dispatch is switched off in the web dashboard")
        elif not mail_cfg.recipients:
            log.warning("Email skipped: no recipients configured")
        elif db.already_emailed(con, symbol, summary.as_of) and not args.force_email:
            log.info("Update for %s was already emailed - nothing new to send", summary.as_of)
        else:
            charts = render_dashboard_charts(days, target, ROOT / "output")
            msg = build_message(summary, days, mail_cfg, company, charts, xlsx)
            where = send(msg, mail_cfg, charts, xlsx)
            log.info("Email for %s %s", summary.as_of, where)
            if mail_cfg.backend != "file":
                db.record_email(con, symbol, summary.as_of, mail_cfg.backend, mail_cfg.recipients + mail_cfg.cc)
            emailed = True

        db.log_run(con, "ok", summary.as_of, f"emailed={emailed}")
        return 0

    except Exception as exc:  # noqa: BLE001
        log.exception("Run failed")
        db.log_run(con, "error", scraped_date, f"{type(exc).__name__}: {exc}")
        send_alert(mail_cfg, f"run failed: {type(exc).__name__}",
                   f"The VFEX share price job failed.\n\n{traceback.format_exc()}\n"
                   f"Log: {ROOT / 'logs' / 'vfex_automation.log'}")
        return 1
    finally:
        con.close()


if __name__ == "__main__":
    raise SystemExit(main())
