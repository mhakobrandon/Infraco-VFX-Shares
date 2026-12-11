"""Chart images for the email, drawn to match the Excel dashboard (matplotlib is optional)."""
from __future__ import annotations

import logging
from pathlib import Path

from .metrics import Day

log = logging.getLogger(__name__)

NAVY, RED, GREEN, INK, MUTED, AXIS = "#002F6C", "#E00000", "#00B050", "#262626", "#595959", "#BFBFBF"
LINE = "#1F2D3D"


def _style(plt):
    # Matplotlib's bundled font: with Windows' Calibri, this Python/matplotlib build randomly drops text.
    plt.rcParams.update({"font.family": "DejaVu Sans", "font.size": 8,
                         "text.color": INK, "axes.labelcolor": INK, "xtick.color": MUTED,
                         "ytick.color": MUTED, "axes.edgecolor": AXIS})


def _ticks(n: int, every: int) -> list[int]:
    return list(range(0, n, max(1, every)))


def render_dashboard_charts(days: list[Day], target: float, out_dir: str | Path) -> dict[str, Path]:
    """Returns {'price': png, 'volume': png}, or {} if matplotlib is unavailable."""
    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
        from matplotlib.ticker import FuncFormatter
    except ImportError:
        log.info("matplotlib not installed - email will be sent without charts")
        return {}

    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    _style(plt)
    n = len(days)
    x = list(range(n))

    # ---- Share price trend: line with markers, dashed red target, 0-35 axis like the workbook.
    fig, ax = plt.subplots(figsize=(7.6, 2.95), dpi=160)  # wide and flat, to sit beside the metrics panel
    ax.plot(x, [d.price for d in days], color=LINE, linewidth=1.3, marker="o", markersize=3.2,
            markerfacecolor="#1A1A1A", markeredgecolor="#7F7F7F", markeredgewidth=0.5, zorder=3)
    ax.axhline(target, color=RED, linestyle=(0, (3, 3)), linewidth=1)
    top = max(35, (int(max(max(d.price for d in days), target) / 5) + 1) * 5)
    ax.set_ylim(0, top)
    ax.set_yticks(range(0, top + 1, 5))
    ax.yaxis.set_major_formatter(FuncFormatter(lambda v, _: f"{v:.2f}"))
    ax.set_xlim(-1, n)
    ticks = _ticks(n, 15)
    ax.set_xticks(ticks)
    ax.set_xticklabels([f"{days[i].date.day}-{days[i].date:%b}" for i in ticks], rotation=270, fontsize=6.5)
    ax.set_title("INFRACO SHARE PRICE TREND  |  US$ CENTS", fontsize=11, fontweight="bold",
                 fontstyle="italic", color=NAVY, pad=10)
    ax.set_ylabel("Price (US¢)", fontsize=7)
    ax.set_xlabel("Trading Date", fontsize=7)
    for side in ("top", "right"):
        ax.spines[side].set_visible(False)
    ax.tick_params(length=0)
    price_png = out_dir / "email_price_trend.png"
    fig.savefig(price_png, bbox_inches="tight", facecolor="white")
    plt.close(fig)

    # ---- Trading volumes: daily, MTD and YTD volume as grouped columns, as in the workbook.
    fig, ax = plt.subplots(figsize=(12, 3.4), dpi=150)
    w = 0.28
    ax.bar([i - w for i in x], [d.volume for d in days], width=w, color=RED, label="Volume Traded")
    ax.bar(x, [d.mtd_volume for d in days], width=w, color=GREEN, label="MTD Volume Traded")
    ax.bar([i + w for i in x], [d.ytd_volume for d in days], width=w, color=NAVY, label="YTD Volume Traded")
    peak = max(d.ytd_volume for d in days) or 1
    step = 50_000_000 if peak > 100_000_000 else 10 ** (len(str(int(peak))) - 1)
    ax.set_ylim(0, (int(peak / step) + 1) * step)
    ax.yaxis.set_major_formatter(FuncFormatter(lambda v, _: f"{v:,.0f}"))
    ax.grid(axis="y", color="#D9D9D9", linewidth=0.7)
    ax.set_axisbelow(True)
    ax.set_xlim(-1, n)
    ticks = _ticks(n, 21)
    ax.set_xticks(ticks)
    ax.set_xticklabels([f"{days[i].date.day}-{days[i].date:%b-%y}" for i in ticks], fontsize=7)
    ax.set_title("TRADING VOLUMES", fontsize=9, fontweight="bold", color="#C00000", pad=8)
    ax.set_ylabel("Volume", fontsize=8, fontweight="bold")
    ax.set_xlabel("Trading Date", fontsize=8, fontweight="bold")
    for side in ("top", "right", "left"):
        ax.spines[side].set_visible(False)
    ax.tick_params(length=0)
    ax.legend(loc="upper center", bbox_to_anchor=(0.5, -0.2), ncol=3, frameon=False, fontsize=7,
              handlelength=0.8, handleheight=0.8)
    volume_png = out_dir / "email_volumes.png"
    fig.savefig(volume_png, bbox_inches="tight", facecolor="white")
    plt.close(fig)

    return {"price": price_png, "volume": volume_png}
