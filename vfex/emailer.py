"""Build the daily dashboard email and deliver it via SMTP, Outlook, or to a local outbox folder."""
from __future__ import annotations

import html
import logging
import os
import re
import smtplib
import ssl
from dataclasses import dataclass, field
from datetime import date, datetime
from email.message import EmailMessage
from email.utils import formataddr, make_msgid
from pathlib import Path

from .metrics import Day, Summary

log = logging.getLogger(__name__)

# Workbook palette
NAVY = "#002F6C"        # title band, KEY METRICS / SUMMARY headers, footer
NAVY_2 = "#1F4E79"      # chart header band, dark metric labels
STEEL = "#2E75B6"       # metric label bands
RED = "#C00000"         # subtitle band, volume headers, 30-day low
PALE = "#DDEBF7"        # summary statistics stripes
PEACH = "#F8CBAD"       # volume analysis stripes
UP, DOWN = "#00B050", "#C00000"
FONT = "Calibri,Carlito,'Segoe UI',Arial,sans-serif"
XLSX_MIME = ("application", "vnd.openxmlformats-officedocument.spreadsheetml.sheet")


@dataclass
class EmailSettings:
    backend: str = "file"                 # smtp | outlook | file
    sender: str = ""
    recipients: list[str] = field(default_factory=list)
    cc: list[str] = field(default_factory=list)
    alert_recipients: list[str] = field(default_factory=list)
    subject_prefix: str = "INFRACO Share Price Update"
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_user: str = ""
    smtp_security: str = "starttls"       # starttls | ssl | none
    outbox_dir: str = "output/outbox"
    # Set from the web dashboard (data/dashboard_settings.json); defaults keep the old behaviour.
    sender_name: str = ""
    reply_to: str = ""
    subject_template: str = ""            # e.g. "{{company}} | {{date}} | {{price}}¢ ({{change_pct}})"
    attach_excel: bool = True
    attach_csv: bool = False
    include_charts: bool = True


# ---------------------------------------------------------------- formatting
def _pct(v): return "n/a" if v is None else f"{v * 100:+.2f}%"
def _int(v): return f"{v:,.0f}"
def _color(v): return UP if (v or 0) > 0 else DOWN if (v or 0) < 0 else NAVY
def _long_date(d: date) -> str: return f"{d.day} {d:%B %Y}"
def _e(s) -> str: return html.escape(str(s))


def subject_for(s: Summary, prefix: str, template: str = "", company: str = "InfraCo") -> str:
    if not template:
        return f"{prefix} | {s.as_of:%d %b %Y} | {s.current_price:.2f}¢ ({_pct(s.daily_pct)})"
    values = {
        "company": company.upper(), "date": f"{s.as_of:%d %b %Y}", "price": f"{s.current_price:.2f}",
        "change_pct": _pct(s.daily_pct),
        "change": "n/a" if s.daily_change is None else f"{s.daily_change:+.2f}",
        "volume": _int(s.volume),
    }
    # Unknown {{names}} are left as typed, so a typo is visible rather than silently blank.
    return re.sub(r"\{\{\s*(\w+)\s*\}\}", lambda m: values.get(m.group(1), m.group(0)), template)


def history_csv(days: list[Day]) -> bytes:
    rows = ["Trading Date,Share Price (US¢),Volume Traded,MTD Volume Traded,YTD Volume Traded,"
            "Daily Change (US¢),Daily Change (%)"]
    for d in days:
        rows.append(f"{d.date.isoformat()},{d.price:.2f},{d.volume},{d.mtd_volume},{d.ytd_volume},"
                    f"{'' if d.change is None else f'{d.change:.2f}'},"
                    f"{'' if d.pct is None else f'{d.pct * 100:.2f}'}")
    return ("\n".join(rows) + "\n").encode("utf-8-sig")


def headline(s: Summary, company: str) -> str:
    if s.daily_change is None:
        move = "first recorded close"
    elif abs(s.daily_change) < 1e-9:
        move = "unchanged on the day"
    else:
        move = f"{'up' if s.daily_change > 0 else 'down'} {abs(s.daily_change):.2f}¢ ({_pct(s.daily_pct)})"
    vol = f"on volume of {_int(s.volume)} shares" if s.volume else "with no shares traded"
    return f"{company} closed at {s.current_price:.2f}¢ on {s.as_of:%A %d %B %Y}, {move}, {vol}."


def _band(text: str, bg: str, *, size=12, italic=False, align="left", pad="6px 10px", bold=True) -> str:
    style = (f"background:{bg};color:#ffffff;font-family:{FONT};font-size:{size}px;padding:{pad};"
             f"text-align:{align};font-weight:{'bold' if bold else 'normal'};"
             f"font-style:{'italic' if italic else 'normal'}")
    return f'<tr><td style="{style}">{text}</td></tr>'


def _metric(label: str, value: str, label_bg: str, value_color: str = NAVY) -> str:
    # Compact like the workbook: a thin label strip over a single-line value.
    return (f'<tr><td style="background:{label_bg};color:#ffffff;font-family:{FONT};font-size:7px;'
            f'line-height:11px;height:11px;font-weight:bold;text-align:center;padding:0 4px;'
            f'text-transform:uppercase">{_e(label)}</td></tr>'
            f'<tr><td style="background:#ffffff;color:{value_color};font-family:{FONT};font-size:17px;'
            f'line-height:25px;height:25px;font-weight:bold;text-align:center;padding:0 4px">{_e(value)}</td></tr>')


def _stat_row(label: str, value: str, stripe: str | None, value_style: str) -> str:
    bg = f"background:{stripe};" if stripe else "background:#ffffff;"
    cell = f"{bg}font-family:{FONT};font-size:11px;padding:5px 10px;border-bottom:1px solid #e6e6e6;"
    return (f'<tr><td style="{cell}color:#404040">{_e(label)}</td>'
            f'<td style="{cell}{value_style}">{_e(value)}</td></tr>')


def build_html(s: Summary, company: str, cids: dict[str, str], report_date: date | None = None) -> str:
    report_date = report_date or date.today()
    name = company.upper()

    metrics = "".join([
        _metric("Current Price (US¢)", f"{s.current_price:.2f}", STEEL),
        _metric("Daily % Change", _pct(s.daily_pct), NAVY_2, _color(s.daily_pct)),
        _metric("Volume Traded", _int(s.volume), STEEL),
        _metric("MTD Volume Traded", _int(s.mtd_volume), STEEL),
        _metric("YTD Volume Traded", _int(s.ytd_volume), STEEL),
        _metric("30-Day High (US¢)", f"{s.high_30d:.2f}", NAVY_2, UP),
        _metric("30-Day Low (US¢)", f"{s.low_30d:.2f}", RED, DOWN),
        _metric("Period Return", _pct(s.period_return), NAVY, _color(s.period_return)),
    ])

    def img(key: str, width: int, alt: str) -> str:
        if key not in cids:
            return f'<div style="font-family:{FONT};font-size:11px;color:#808080;padding:20px">{alt} unavailable</div>'
        return (f'<img src="cid:{cids[key]}" width="{width}" alt="{_e(alt)}" '
                f'style="display:block;width:{width}px;max-width:100%;height:auto;border:0">')

    summary_rows = "".join(
        _stat_row(label, value, PALE if i % 2 == 0 else None,
                  f"color:{NAVY};font-weight:bold;text-align:right")
        for i, (label, value) in enumerate([
            ("Average Price (US¢)", f"{s.average_price:.2f}"),
            ("Median Price (US¢)", f"{s.median_price:.2f}"),
            ("Standard Deviation", f"{s.std_dev:.2f}"),
            ("Price Range (US¢)", f"{s.price_range:.2f}"),
            ("Volatility (%)", f"{s.volatility * 100:.2f}%"),
            ("Trading Days", _int(s.trading_days)),
        ]))
    volume_rows = "".join(
        _stat_row(label, value, PEACH if i % 2 == 0 else None,
                  f"color:{RED};font-weight:bold;text-align:center")
        for i, (label, value) in enumerate([
            ("Total Volume Traded(YTD)", _int(s.ytd_volume)),
            ("Average Daily Volume", _int(s.avg_daily_volume)),
            ("Highest Volume Day", _int(s.highest_volume)),
            ("Lowest Volume Day", _int(s.lowest_volume)),
            ("Total Value Traded (US¢)", _int(s.total_value_cents)),
            ("Avg Daily Value (US¢)", _int(s.avg_daily_value_cents)),
        ]))

    return f"""<!DOCTYPE html><html><head><meta charset="utf-8"></head>
<body style="margin:0;padding:0;background:#ffffff">
<table role="presentation" width="900" cellpadding="0" cellspacing="0" border="0" style="width:900px;border-collapse:collapse">
{_band(f"{_e(name)}&nbsp; | &nbsp;SHARE PRICE DASHBOARD", NAVY, size=20, pad="9px 10px")}
{_band(f"Reporting Date: {report_date:%d}&nbsp; {report_date:%B %Y} &nbsp;•&nbsp; Listed on the Victoria Falls Stock Exchange &nbsp;•&nbsp; Currency: US$ Cents",
       RED, size=10, italic=True, bold=False, pad="7px 10px")}
<tr><td style="height:8px;line-height:8px;font-size:0">&nbsp;</td></tr>
<tr><td>
  <table role="presentation" width="900" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse">
  <tr>
    <td width="305" valign="top" style="width:305px;border:1px solid {NAVY}">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse">
        {_band("KEY METRICS", NAVY, size=10, align="center", pad="3px")}
        {metrics}
      </table>
    </td>
    <td width="4" style="width:4px;font-size:0">&nbsp;</td>
    <td width="591" valign="top" style="width:591px;border:1px solid #d9d9d9">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse">
        {_band(f"SHARE PRICE TREND &nbsp;•&nbsp; {_long_date(s.first_date)} — {_long_date(s.as_of)}", NAVY_2, size=10, align="center", pad="3px")}
        <tr><td style="padding:2px 2px 0;background:#ffffff">{img("price", 587, "Share price trend chart")}</td></tr>
      </table>
    </td>
  </tr>
  </table>
</td></tr>
<tr><td style="height:14px;line-height:14px;font-size:0">&nbsp;</td></tr>
<tr><td>
  <table role="presentation" width="900" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse">
  <tr>
    <td width="440" valign="top" style="width:440px">
      <table role="presentation" width="440" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse">
        <tr><td colspan="2" style="background:{NAVY};color:#ffffff;font-family:{FONT};font-size:11px;font-weight:bold;padding:6px 10px">SUMMARY STATISTICS</td></tr>
        {summary_rows}
      </table>
    </td>
    <td width="460" valign="top" style="width:460px">
      <table role="presentation" width="460" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse">
        <tr><td colspan="2" style="background:{RED};color:#ffffff;font-family:{FONT};font-size:11px;font-weight:bold;padding:6px 10px;text-align:center">VOLUME ANALYSIS</td></tr>
        {volume_rows}
      </table>
    </td>
  </tr>
  </table>
</td></tr>
<tr><td style="height:12px;line-height:12px;font-size:0">&nbsp;</td></tr>
{_band(f"{_e(name)} Share Price Dashboard &nbsp;•&nbsp; VFEX Platform", NAVY, size=8, italic=True, bold=False, align="center", pad="7px")}
<tr><td style="height:12px;line-height:12px;font-size:0">&nbsp;</td></tr>
{_band("TRADING VOLUME ANALYSIS &nbsp;•&nbsp; Daily Shares Traded", RED, size=11, align="center", pad="7px")}
<tr><td style="padding:6px 0;background:#ffffff;border-left:1px solid #d9d9d9;border-right:1px solid #d9d9d9">{img("volume", 898, "Trading volumes chart")}</td></tr>
{_band(f"© {_e(name)} {report_date:%Y} &nbsp;•&nbsp; Generated automatically {datetime.now():%d %b %Y %H:%M} &nbsp;•&nbsp; Full Excel dashboard attached",
       NAVY, size=8, italic=True, bold=False, align="center", pad="7px")}
</table></body></html>"""


def build_text(s: Summary, company: str) -> str:
    return "\n".join([
        headline(s, company), "",
        f"Current price (US¢): {s.current_price:.2f}   Daily change: {_pct(s.daily_pct)}",
        f"Volume traded: {_int(s.volume)}   MTD: {_int(s.mtd_volume)}   YTD: {_int(s.ytd_volume)}",
        f"30-day high/low: {s.high_30d:.2f} / {s.low_30d:.2f}   Period return: {_pct(s.period_return)}",
        "", "The full Excel dashboard is attached.",
    ])


def build_message(s: Summary, days: list[Day], cfg: EmailSettings, company: str,
                  charts: dict[str, Path], attachment: Path | None) -> EmailMessage:
    msg = EmailMessage()
    msg["Subject"] = subject_for(s, cfg.subject_prefix, cfg.subject_template, company)
    sender = cfg.sender or "vfex-automation@localhost"
    msg["From"] = formataddr((cfg.sender_name, sender)) if cfg.sender_name else sender
    msg["To"] = ", ".join(cfg.recipients)
    if cfg.cc:
        msg["Cc"] = ", ".join(cfg.cc)
    if cfg.reply_to:
        msg["Reply-To"] = cfg.reply_to
    if not cfg.include_charts:
        charts = {}
    cids = {key: make_msgid(domain="vfex.local")[1:-1] for key in charts}
    msg.set_content(build_text(s, company))
    msg.add_alternative(build_html(s, company, cids), subtype="html")
    if charts:
        html_part = msg.get_payload()[1]
        for key, png in charts.items():
            html_part.add_related(png.read_bytes(), "image", "png", cid=f"<{cids[key]}>", filename=png.name)
    if attachment and cfg.attach_excel:
        msg.add_attachment(attachment.read_bytes(), *XLSX_MIME, filename=attachment.name)
    if cfg.attach_csv:
        msg.add_attachment(history_csv(days), "text", "csv",
                           filename=f"{company.upper()}_share_prices_{s.as_of:%Y%m%d}.csv")
    return msg


def _cid_map(msg: EmailMessage) -> dict[str, str]:
    """cid -> image filename, from the message's inline parts."""
    return {part["Content-ID"].strip("<>"): part.get_filename()
            for part in msg.walk() if part["Content-ID"] and part.get_filename()}


# ---------------------------------------------------------------- delivery
def smtp_connect(cfg: EmailSettings, password: str | None = None, timeout: int = 60) -> smtplib.SMTP:
    """Open an authenticated SMTP session.

    password=None falls back to VFEX_SMTP_PASSWORD, then to the password saved in Windows Credential
    Manager from the web dashboard (what scheduled runs use).
    """
    if not password:
        from .credentials import get_password
        password = os.environ.get("VFEX_SMTP_PASSWORD", "") or get_password(cfg.smtp_user) or ""
    ctx = ssl.create_default_context()
    security = cfg.smtp_security.lower()
    if security == "ssl":
        server = smtplib.SMTP_SSL(cfg.smtp_host, cfg.smtp_port, timeout=timeout, context=ctx)
    else:
        server = smtplib.SMTP(cfg.smtp_host, cfg.smtp_port, timeout=timeout)
    try:
        if security == "starttls":
            server.starttls(context=ctx)
        if cfg.smtp_user:
            if not password:
                raise RuntimeError("No SMTP password: save it in the dashboard's Email tab "
                                   "(or set the VFEX_SMTP_PASSWORD environment variable)")
            server.login(cfg.smtp_user, password)
    except Exception:
        server.close()
        raise
    return server


def send(msg: EmailMessage, cfg: EmailSettings, charts: dict[str, Path] | None = None,
         attachment: Path | None = None, password: str | None = None) -> str:
    """Deliver msg. Returns a short description of where it went."""
    charts = charts or {}
    backend = cfg.backend.lower()
    if backend == "file":
        out = Path(cfg.outbox_dir)
        out.mkdir(parents=True, exist_ok=True)
        stem = f"{datetime.now():%Y%m%d_%H%M%S}"
        eml = out / f"{stem}.eml"
        eml.write_bytes(bytes(msg))
        # Browser-viewable preview with each cid: image pointing at the PNG on disk.
        body = msg.get_body(preferencelist=("html",)).get_content()
        by_name = {p.name: p for p in charts.values()}
        for cid, fname in _cid_map(msg).items():
            if fname in by_name:
                body = body.replace(f"cid:{cid}", by_name[fname].resolve().as_uri())
        (out / f"{stem}.html").write_text(body, encoding="utf-8")
        return f"written to {eml}"

    if backend == "smtp":
        with smtp_connect(cfg, password) as server:
            server.send_message(msg)
        return f"sent via SMTP {cfg.smtp_host}"

    if backend == "outlook":
        return _send_outlook(msg, cfg, charts, attachment)

    raise ValueError(f"Unknown email backend {cfg.backend!r} (use smtp, outlook or file)")


def _send_outlook(msg: EmailMessage, cfg: EmailSettings, charts: dict[str, Path], attachment: Path | None) -> str:
    """Send through the locally installed Outlook profile (needs: pip install pywin32)."""
    import win32com.client  # type: ignore

    mail = win32com.client.Dispatch("Outlook.Application").CreateItem(0)
    mail.Subject = msg["Subject"]
    mail.To = "; ".join(cfg.recipients)
    if cfg.cc:
        mail.CC = "; ".join(cfg.cc)
    body = msg.get_body(preferencelist=("html",)).get_content()
    by_name = {p.name: p for p in charts.values()}
    for cid, fname in _cid_map(msg).items():
        if fname in by_name:
            att = mail.Attachments.Add(str(by_name[fname].resolve()))
            att.PropertyAccessor.SetProperty("http://schemas.microsoft.com/mapi/proptag/0x3712001F", cid)
    mail.HTMLBody = body
    if attachment:
        mail.Attachments.Add(str(attachment.resolve()))
    mail.Send()
    return "sent via Outlook"


def send_alert(cfg: EmailSettings, subject: str, body: str) -> None:
    """Plain-text failure alert to alert_recipients (best effort)."""
    if not cfg.alert_recipients:
        return
    msg = EmailMessage()
    msg["Subject"] = f"[VFEX automation] {subject}"
    msg["From"] = cfg.sender or "vfex-automation@localhost"
    msg["To"] = ", ".join(cfg.alert_recipients)
    msg.set_content(body)
    alert_cfg = EmailSettings(**{**cfg.__dict__, "recipients": cfg.alert_recipients, "cc": []})
    try:
        send(msg, alert_cfg)
    except Exception:  # noqa: BLE001 - alerting must never mask the original failure
        log.exception("Could not send failure alert")
