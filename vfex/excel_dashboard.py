"""Rebuild the INFRACO Excel dashboard (Dashboard + Data sheets) from the database."""
from __future__ import annotations

import logging
import math
from datetime import datetime
from pathlib import Path

from openpyxl import Workbook
from openpyxl.chart import BarChart, LineChart, Reference
from openpyxl.chart.shapes import GraphicalProperties
from openpyxl.drawing.line import LineProperties
from openpyxl.formatting.rule import CellIsRule, DataBarRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

from .metrics import Day, Summary

log = logging.getLogger(__name__)

NAVY, RED, STEEL, PALE = "002F6C", "C00000", "2E75B6", "DDEBF7"
GREEN_TXT, RED_TXT = "006100", "9C0006"
WHITE = "FFFFFF"

PCT_FMT = "+0.00%;-0.00%;0.00%"
CHG_FMT = "+0.00;-0.00;0.00"
INT_FMT = "#,##0"
DATE_FMT = "d-mmm-yy"

_thin = Side(style="thin", color="D9D9D9")
BOTTOM = Border(bottom=_thin)


def _light_grid() -> GraphicalProperties:
    return GraphicalProperties(ln=LineProperties(solidFill="E0E0E0"))


def _nice_ceiling(v: float) -> float:
    """Round up to 1, 2, 2.5 or 5 x a power of ten (for a readable axis maximum)."""
    if v <= 0:
        return 1
    mag = 10 ** math.floor(math.log10(v))
    return next(m * mag for m in (1, 2, 2.5, 5, 10) if m * mag >= v)


def _fill(color: str) -> PatternFill:
    return PatternFill("solid", start_color=color, end_color=color)


def _band(ws, rng: str, text: str, fill: str, size: int = 11, italic=False, align="left"):
    ws.merge_cells(rng)
    cell = ws[rng.split(":")[0]]
    cell.value = text
    cell.font = Font(bold=not italic, italic=italic, color=WHITE, size=size)
    cell.fill = _fill(fill)
    cell.alignment = Alignment(horizontal=align, vertical="center", indent=1 if align == "left" else 0)
    first_col, last_col = (ws[c].column for c in rng.split(":"))
    for col in range(first_col, last_col + 1):
        ws.cell(row=cell.row, column=col).fill = _fill(fill)


def _write_data_sheet(ws, days: list[Day], target: float) -> None:
    headers = ["Trading Date", "Share Price (US¢)", "Volume Traded", "MTD Volume Traded",
               "YTD Volume Traded", "Daily Change (US¢)", "Daily Change (%)", "Target Line (US¢)",
               "Value Traded (US$)"]
    widths = [14, 17, 16, 19, 19, 18, 16, 17, 18]
    for col, (h, w) in enumerate(zip(headers, widths), start=1):
        c = ws.cell(row=1, column=col, value=h)
        c.font = Font(bold=True, color=WHITE)
        c.fill = _fill(NAVY)
        c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        c.border = Border(bottom=Side(style="medium", color=RED))
        ws.column_dimensions[get_column_letter(col)].width = w
    ws.row_dimensions[1].height = 30

    for r, d in enumerate(days, start=2):
        values = [d.date, d.price, d.volume or None, d.mtd_volume, d.ytd_volume,
                  d.change, d.pct, target, round(d.value_cents / 100, 2)]
        fmts = [DATE_FMT, "0.00", INT_FMT, INT_FMT, INT_FMT, CHG_FMT, PCT_FMT, "0.00", "#,##0.00"]
        for col, (v, f) in enumerate(zip(values, fmts), start=1):
            c = ws.cell(row=r, column=col, value=v)
            c.number_format = f
            c.border = BOTTOM
            c.alignment = Alignment(horizontal="center")
        ws.cell(row=r, column=1).fill = _fill(PALE)
        ws.cell(row=r, column=2).font = Font(bold=True, color=NAVY)

    last = len(days) + 1
    ws.freeze_panes = "B2"
    ws.auto_filter.ref = f"A1:I{last}"
    ws.conditional_formatting.add(
        f"C2:C{last}", DataBarRule(start_type="min", end_type="max", color="2F5597", showValue=True))
    ws.conditional_formatting.add(
        f"G2:G{last}", CellIsRule(operator="greaterThan", formula=["0"], fill=_fill("C6EFCE"),
                                  font=Font(bold=True, color=GREEN_TXT)))
    ws.conditional_formatting.add(
        f"G2:G{last}", CellIsRule(operator="lessThan", formula=["0"], fill=_fill("FFC7CE"),
                                  font=Font(bold=True, color=RED_TXT)))


def _kpi(ws, row: int, label: str, value, fmt: str, color: str = NAVY, label_fill: str = STEEL) -> int:
    _band(ws, f"A{row}:C{row}", label, label_fill, size=8, align="center")
    ws.row_dimensions[row].height = 13
    ws.merge_cells(f"A{row + 1}:C{row + 1}")
    c = ws[f"A{row + 1}"]
    c.value = value
    c.number_format = fmt
    c.font = Font(bold=True, size=16, color=color)
    c.alignment = Alignment(horizontal="center", vertical="center")
    ws.row_dimensions[row + 1].height = 24
    return row + 2


def _stat_rows(ws, top: int, first_col: str, label_end: str, value_col: str, value_end: str,
               title: str, items: list[tuple[str, object, str]], fill: str) -> None:
    _band(ws, f"{first_col}{top}:{value_end}{top}", title, fill)
    for i, (label, value, fmt) in enumerate(items, start=1):
        r = top + i
        shade = _fill(PALE) if i % 2 else _fill(WHITE)
        ws.merge_cells(f"{first_col}{r}:{label_end}{r}")
        ws.merge_cells(f"{value_col}{r}:{value_end}{r}")
        lc, vc = ws[f"{first_col}{r}"], ws[f"{value_col}{r}"]
        lc.value, vc.value = label, value
        lc.font = Font(size=9, color="404040")
        lc.alignment = Alignment(indent=1)
        vc.font = Font(bold=True, size=10, color=NAVY)
        vc.number_format = fmt
        vc.alignment = Alignment(horizontal="right", indent=1)
        for col in range(ws[f"{first_col}{r}"].column, ws[f"{value_end}{r}"].column + 1):
            ws.cell(row=r, column=col).fill = shade
            ws.cell(row=r, column=col).border = BOTTOM


def _write_dashboard(ws, days: list[Day], s: Summary, company: str, n_rows: int) -> None:
    ws.sheet_view.showGridLines = False
    ws.column_dimensions["A"].width = 16
    ws.column_dimensions["B"].width = 12
    ws.column_dimensions["C"].width = 12
    ws.column_dimensions["D"].width = 2
    for col in range(5, 19):  # E..R
        ws.column_dimensions[get_column_letter(col)].width = 10

    _band(ws, "A1:R1", f"{company.upper()}  |  SHARE PRICE DASHBOARD", NAVY, size=16)
    ws.row_dimensions[1].height = 30
    _band(ws, "A2:R2",
          f"Last trading date: {s.as_of:%d %B %Y}  •  Listed on the Victoria Falls Stock Exchange  •  "
          f"Currency: US$ cents  •  Refreshed {datetime.now():%d %b %Y %H:%M}",
          RED, size=9, italic=True)

    # Key metrics
    _band(ws, "A4:C4", "KEY METRICS", NAVY, align="center")
    up = lambda v: GREEN_TXT if (v or 0) > 0 else (RED_TXT if (v or 0) < 0 else NAVY)  # noqa: E731
    r = 5
    r = _kpi(ws, r, "CURRENT PRICE (US¢)", s.current_price, "0.00")
    r = _kpi(ws, r, "DAILY % CHANGE", s.daily_pct, PCT_FMT, up(s.daily_pct))
    r = _kpi(ws, r, "VOLUME TRADED", s.volume, INT_FMT)
    r = _kpi(ws, r, "MTD VOLUME TRADED", s.mtd_volume, INT_FMT)
    r = _kpi(ws, r, "YTD VOLUME TRADED", s.ytd_volume, INT_FMT)
    r = _kpi(ws, r, "30-DAY HIGH (US¢)", s.high_30d, "0.00", GREEN_TXT)
    r = _kpi(ws, r, "30-DAY LOW (US¢)", s.low_30d, "0.00", RED_TXT, label_fill=RED)
    r = _kpi(ws, r, "PERIOD RETURN", s.period_return, PCT_FMT, up(s.period_return))
    r = _kpi(ws, r, f"GAP TO TARGET ({s.target:.2f}¢)", -s.gap_to_target, '+0.00"¢";-0.00"¢";0.00"¢"', up(-s.gap_to_target))

    # Price trend chart
    _band(ws, "E4:R4", f"SHARE PRICE TREND  •  {s.first_date:%d %B %Y} — {s.as_of:%d %B %Y}", NAVY, align="center")
    data = ws.parent["Data"]
    cats = Reference(data, min_col=1, min_row=2, max_row=n_rows)
    line = LineChart()  # titled by the band above it
    line.height, line.width = 11.5, 26.5
    line.add_data(Reference(data, min_col=2, min_row=1, max_row=n_rows), titles_from_data=True)
    line.add_data(Reference(data, min_col=8, min_row=1, max_row=n_rows), titles_from_data=True)
    line.set_categories(cats)
    price_s, target_s = line.series
    price_s.smooth = False
    price_s.graphicalProperties.line.solidFill = NAVY
    price_s.graphicalProperties.line.width = 22000  # EMU ~ 1.75pt
    target_s.smooth = False
    target_s.graphicalProperties.line.solidFill = RED
    target_s.graphicalProperties.line.dashStyle = "dash"
    target_s.graphicalProperties.line.width = 15000
    low = min(s.period_low, s.target)
    line.y_axis.scaling.min = max(0, math.floor(low * 0.8))
    line.y_axis.scaling.max = math.ceil(max(s.period_high, s.target) * 1.08)
    line.y_axis.number_format = "0.00"
    line.y_axis.majorGridlines.spPr = _light_grid()
    line.x_axis.number_format = "d-mmm"
    line.x_axis.tickLblSkip = max(1, n_rows // 14)
    line.x_axis.tickMarkSkip = max(1, n_rows // 14)
    line.x_axis.delete = False
    line.y_axis.delete = False
    line.legend.position = "t"
    ws.add_chart(line, "E5")

    # Summary statistics + volume analysis
    top = 25
    _stat_rows(ws, top, "A", "B", "C", "C", "SUMMARY STATISTICS", [
        ("Average Price (US¢)", s.average_price, "0.00"),
        ("Median Price (US¢)", s.median_price, "0.00"),
        ("Standard Deviation", s.std_dev, "0.00"),
        ("Price Range (US¢)", s.price_range, "0.00"),
        ("Period High (US¢)", s.period_high, "0.00"),
        ("Period Low (US¢)", s.period_low, "0.00"),
        ("Volatility (%)", s.volatility, "0.00%"),
        ("Trading Days", s.trading_days, INT_FMT),
    ], NAVY)
    _stat_rows(ws, top, "E", "I", "J", "M", "VOLUME ANALYSIS", [
        ("Total Volume Traded", s.total_volume, INT_FMT),
        ("Average Daily Volume", s.avg_daily_volume, INT_FMT),
        (f"Highest Volume Day ({s.highest_volume_date:%d %b})", s.highest_volume, INT_FMT),
        (f"Lowest Volume Day ({s.lowest_volume_date:%d %b})", s.lowest_volume, INT_FMT),
        ("Total Value Traded (US$)", s.total_value_cents / 100, "#,##0"),
        ("Avg Daily Value (US$)", s.avg_daily_value_cents / 100, "#,##0"),
        ("Week Change (5 trading days)", s.week_pct, PCT_FMT),
        ("Month-to-Date Price Change", s.mtd_pct, PCT_FMT),
    ], RED)

    # Last 10 trading days
    _band(ws, f"O{top}:R{top}", "LAST 10 TRADING DAYS", NAVY, align="center")
    for i, h in enumerate(["Date", "Price", "Chg %", "Volume"]):
        c = ws.cell(row=top + 1, column=15 + i, value=h)
        c.font = Font(bold=True, size=9, color=NAVY)
        c.alignment = Alignment(horizontal="center")
        c.border = Border(bottom=Side(style="thin", color=NAVY))
    for j, d in enumerate(reversed(days[-10:])):
        row = top + 2 + j
        for i, (v, f) in enumerate([(d.date, "d-mmm"), (d.price, "0.00"), (d.pct, PCT_FMT), (d.volume, INT_FMT)]):
            c = ws.cell(row=row, column=15 + i, value=v)
            c.number_format = f
            c.font = Font(size=9, color=(up(d.pct) if i == 2 else "404040"))
            c.alignment = Alignment(horizontal="center")
            c.border = BOTTOM

    # Volume chart
    vtop = top + 14
    # Cap the axis above typical activity so one-off block trades don't flatten every other day;
    # the capped days are named in the header (full values are on the Data sheet).
    traded = sorted(d.volume for d in days if d.volume > 0) or [1]
    cap = _nice_ceiling(traded[int(0.9 * (len(traded) - 1))] * 1.5)
    big = sorted((d for d in days if d.volume > cap), key=lambda d: d.volume, reverse=True)
    header = "TRADING VOLUME ANALYSIS  •  Daily Shares Traded"
    bar = BarChart()  # titled by the band above it
    bar.type = "col"
    if big:
        listed = ", ".join(f"{d.date:%d %b} {d.volume / 1e6:.1f}M" for d in big[:4])
        more = f" +{len(big) - 4} more" if len(big) > 4 else ""
        header += f"  •  axis capped at {cap:,.0f} shares (larger days: {listed}{more})"
        bar.y_axis.scaling.max = cap
    _band(ws, f"A{vtop}:R{vtop}", header, RED, align="center")
    bar.y_axis.scaling.min = 0
    bar.y_axis.majorGridlines.spPr = _light_grid()
    bar.height, bar.width = 9, 34
    bar.add_data(Reference(data, min_col=3, min_row=1, max_row=n_rows), titles_from_data=True)
    bar.set_categories(cats)
    bar.gapWidth = 40
    bar.series[0].graphicalProperties.solidFill = NAVY
    bar.series[0].graphicalProperties.line.solidFill = NAVY
    bar.y_axis.number_format = "#,##0"
    bar.x_axis.number_format = "d-mmm"
    bar.x_axis.tickLblSkip = max(1, n_rows // 14)
    bar.x_axis.delete = False
    bar.y_axis.delete = False
    bar.legend = None
    ws.add_chart(bar, f"A{vtop + 1}")

    foot = vtop + 20
    _band(ws, f"A{foot}:R{foot}",
          "Source: africanfinancials.com (VFEX share prices)  •  Generated automatically by the VFEX automation",
          NAVY, size=8, italic=True, align="center")

    ws.print_area = f"A1:R{foot}"
    ws.page_setup.orientation = "landscape"
    ws.page_setup.fitToWidth = 1
    ws.page_setup.fitToHeight = 0
    ws.sheet_properties.pageSetUpPr.fitToPage = True


def build_workbook(days: list[Day], summary: Summary, out_path: str | Path, company: str = "InfraCo") -> Path:
    out_path = Path(out_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    wb = Workbook()
    dash = wb.active
    dash.title = "Dashboard"
    data = wb.create_sheet("Data")
    _write_data_sheet(data, days, summary.target)
    _write_dashboard(dash, days, summary, company, n_rows=len(days) + 1)
    try:
        wb.save(out_path)
    except PermissionError:
        # Most likely the file is open in Excel - save a timestamped copy rather than fail the run.
        alt = out_path.with_name(f"{out_path.stem}_{datetime.now():%Y%m%d_%H%M%S}{out_path.suffix}")
        log.warning("%s is locked (open in Excel?) - saved to %s instead", out_path, alt)
        wb.save(alt)
        out_path = alt
    return out_path
