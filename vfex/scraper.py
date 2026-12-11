"""Scrape a single company's row from the africanfinancials.com VFEX price table."""
from __future__ import annotations

import logging
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from datetime import date, datetime
from html.parser import HTMLParser

log = logging.getLogger(__name__)

DEFAULT_URL = "https://africanfinancials.com/victoria-falls-stock-exchange-share-prices/"

# Cloudflare rejects requests without browser-like Accept headers (HTTP 403).
HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
}

REQUIRED_COLUMNS = ["company", "price", "% change", "value", "volume", "ytd %", "sector", "updated"]


class ScrapeError(RuntimeError):
    """Raised when the page cannot be fetched or no longer looks as expected."""


@dataclass(frozen=True)
class Quote:
    symbol: str
    name: str
    trade_date: date
    price_cents: float
    pct_change: float | None   # as published, e.g. -0.61 means -0.61%
    value_usd: float | None
    volume: int
    ytd_pct: float | None
    sector: str
    scraped_at: datetime


class _PriceTableParser(HTMLParser):
    """Collects rows of <table id=table_id> as lists of (text, link_title)."""

    def __init__(self, table_id: str):
        super().__init__(convert_charrefs=True)
        self.table_id = table_id
        self.depth = 0
        self.header: list[str] = []
        self.rows: list[list[tuple[str, str | None]]] = []
        self._row: list[tuple[str, str | None]] | None = None
        self._row_is_header = False
        self._cell: list[str] | None = None
        self._title: str | None = None

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "table":
            if self.depth:
                self.depth += 1
            elif a.get("id") == self.table_id:
                self.depth = 1
            return
        if not self.depth:
            return
        if tag == "tr":
            self._row, self._row_is_header = [], False
        elif tag in ("td", "th") and self._row is not None:
            self._cell, self._title = [], None
            self._row_is_header = self._row_is_header or tag == "th"
        elif tag == "a" and self._cell is not None and self._title is None:
            self._title = a.get("title")

    def handle_endtag(self, tag):
        if not self.depth:
            return
        if tag == "table":
            self.depth -= 1
        elif tag in ("td", "th") and self._cell is not None and self._row is not None:
            self._row.append((" ".join("".join(self._cell).split()), self._title))
            self._cell = None
        elif tag == "tr" and self._row is not None:
            if self._row:
                if self._row_is_header and not self.header:
                    self.header = [text for text, _ in self._row]
                elif not self._row_is_header:
                    self.rows.append(self._row)
            self._row = None

    def handle_data(self, data):
        if self._cell is not None:
            self._cell.append(data)


def _num(text: str) -> float | None:
    cleaned = text.replace(",", "").replace("+", "").replace("%", "").strip()
    if cleaned in ("", "-", "—", "n/a", "N/A"):
        return None
    return float(cleaned)


def _parse_date(text: str) -> date:
    for fmt in ("%b %d, %Y", "%d %b %Y", "%Y-%m-%d", "%d/%m/%Y"):
        try:
            return datetime.strptime(text.strip(), fmt).date()
        except ValueError:
            continue
    raise ScrapeError(f"Unrecognised date format in 'Updated' column: {text!r}")


def fetch_html(url: str = DEFAULT_URL, timeout: int = 30, attempts: int = 3, backoff: int = 15) -> str:
    last: Exception | None = None
    for attempt in range(1, attempts + 1):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                charset = resp.headers.get_content_charset() or "utf-8"
                return resp.read().decode(charset, errors="replace")
        except (urllib.error.URLError, TimeoutError, ConnectionError) as exc:
            last = exc
            log.warning("Fetch attempt %d/%d failed: %s", attempt, attempts, exc)
            if attempt < attempts:
                time.sleep(backoff * attempt)
    raise ScrapeError(f"Could not fetch {url} after {attempts} attempts: {last}")


def parse_quote(html_text: str, symbol: str, name: str, table_id: str = "af21_prices") -> Quote:
    parser = _PriceTableParser(table_id)
    parser.feed(html_text)
    parser.close()

    if not parser.header:
        raise ScrapeError(f"Price table #{table_id} not found - the page layout may have changed.")
    idx = {h.strip().lower(): i for i, h in enumerate(parser.header)}
    missing = [c for c in REQUIRED_COLUMNS if c not in idx]
    if missing:
        raise ScrapeError(f"Price table is missing expected columns {missing}; found {parser.header}")

    sym_tag = f"({symbol})".lower()
    for row in parser.rows:
        if len(row) < len(parser.header):
            continue
        company_text, company_title = row[idx["company"]]
        if sym_tag in (company_title or "").lower() or company_text.lower() == name.lower():
            price = _num(row[idx["price"]][0])
            if price is None:
                raise ScrapeError(f"{name}: price cell is empty")
            volume = _num(row[idx["volume"]][0])
            return Quote(
                symbol=symbol,
                name=company_text,
                trade_date=_parse_date(row[idx["updated"]][0]),
                price_cents=price,
                pct_change=_num(row[idx["% change"]][0]),
                value_usd=_num(row[idx["value"]][0]),
                volume=int(volume or 0),
                ytd_pct=_num(row[idx["ytd %"]][0]),
                sector=row[idx["sector"]][0],
                scraped_at=datetime.now(),
            )
    raise ScrapeError(f"No row for {name} ({symbol}) in the price table ({len(parser.rows)} rows scanned).")


def scrape_quote(symbol: str, name: str, url: str = DEFAULT_URL) -> Quote:
    return parse_quote(fetch_html(url), symbol, name)
