"""SQLite storage: daily prices, email history and a run log."""
from __future__ import annotations

import csv
import sqlite3
from datetime import date, datetime
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS prices (
    symbol          TEXT    NOT NULL,
    trade_date      TEXT    NOT NULL,          -- ISO yyyy-mm-dd
    price_cents     REAL    NOT NULL,
    volume          INTEGER NOT NULL DEFAULT 0,
    value_usd       REAL,                      -- as published by the site (NULL for seeded history)
    site_pct_change REAL,                      -- as published by the site, for cross-checking
    site_ytd_pct    REAL,
    source          TEXT    NOT NULL,          -- 'scrape' | 'seed' | 'manual'
    updated_at      TEXT    NOT NULL,
    PRIMARY KEY (symbol, trade_date)
);
CREATE TABLE IF NOT EXISTS email_log (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol     TEXT NOT NULL,
    trade_date TEXT NOT NULL,
    sent_at    TEXT NOT NULL,
    backend    TEXT NOT NULL,
    recipients TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS run_log (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    run_at     TEXT NOT NULL,
    status     TEXT NOT NULL,
    trade_date TEXT,
    message    TEXT
);
"""


def _now() -> str:
    return datetime.now().isoformat(timespec="seconds")


def connect(path: str | Path) -> sqlite3.Connection:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(path)
    con.row_factory = sqlite3.Row
    con.executescript(SCHEMA)
    return con


def upsert_price(con, symbol: str, trade_date: date, price_cents: float, volume: int, *,
                 value_usd=None, site_pct_change=None, site_ytd_pct=None,
                 source: str = "scrape", overwrite: bool = True) -> str:
    """Insert or update one day. Returns 'inserted', 'updated' or 'unchanged'."""
    key = (symbol, trade_date.isoformat())
    row = con.execute(
        "SELECT price_cents, volume FROM prices WHERE symbol=? AND trade_date=?", key
    ).fetchone()
    if row is None:
        con.execute(
            "INSERT INTO prices (symbol, trade_date, price_cents, volume, value_usd, site_pct_change,"
            " site_ytd_pct, source, updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
            (*key, price_cents, volume, value_usd, site_pct_change, site_ytd_pct, source, _now()),
        )
        con.commit()
        return "inserted"
    if not overwrite or (abs(row["price_cents"] - price_cents) < 1e-9 and row["volume"] == volume):
        return "unchanged"
    con.execute(
        "UPDATE prices SET price_cents=?, volume=?, value_usd=?, site_pct_change=?, site_ytd_pct=?,"
        " source=?, updated_at=? WHERE symbol=? AND trade_date=?",
        (price_cents, volume, value_usd, site_pct_change, site_ytd_pct, source, _now(), *key),
    )
    con.commit()
    return "updated"


def import_csv(con, symbol: str, csv_path: str | Path) -> dict[str, int]:
    """Load history (columns: trade_date, price_cents, volume). Never overwrites existing days."""
    counts = {"inserted": 0, "unchanged": 0}
    with open(csv_path, newline="", encoding="utf-8-sig") as fh:
        for rec in csv.DictReader(fh):
            result = upsert_price(
                con, symbol, date.fromisoformat(rec["trade_date"].strip()),
                float(rec["price_cents"]), int(float(rec.get("volume") or 0)),
                source="seed", overwrite=False,
            )
            counts[result] = counts.get(result, 0) + 1
    return counts


def history(con, symbol: str) -> list[tuple[date, float, int]]:
    rows = con.execute(
        "SELECT trade_date, price_cents, volume FROM prices WHERE symbol=? ORDER BY trade_date", (symbol,)
    ).fetchall()
    return [(date.fromisoformat(r["trade_date"]), r["price_cents"], r["volume"]) for r in rows]


def latest_date(con, symbol: str) -> date | None:
    row = con.execute("SELECT MAX(trade_date) AS d FROM prices WHERE symbol=?", (symbol,)).fetchone()
    return date.fromisoformat(row["d"]) if row and row["d"] else None


def already_emailed(con, symbol: str, trade_date: date) -> bool:
    return con.execute(
        "SELECT 1 FROM email_log WHERE symbol=? AND trade_date=?", (symbol, trade_date.isoformat())
    ).fetchone() is not None


def record_email(con, symbol: str, trade_date: date, backend: str, recipients: list[str]) -> None:
    con.execute(
        "INSERT INTO email_log (symbol, trade_date, sent_at, backend, recipients) VALUES (?,?,?,?,?)",
        (symbol, trade_date.isoformat(), _now(), backend, ", ".join(recipients)),
    )
    con.commit()


def log_run(con, status: str, trade_date: date | None = None, message: str = "") -> None:
    con.execute(
        "INSERT INTO run_log (run_at, status, trade_date, message) VALUES (?,?,?,?)",
        (_now(), status, trade_date.isoformat() if trade_date else None, message[:2000]),
    )
    con.commit()
