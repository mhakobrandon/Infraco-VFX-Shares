"""Derived series (daily change, MTD/YTD volume) and dashboard summary statistics.

Definitions follow the original Excel dashboard:
  * Volatility            = standard deviation / average price
  * Total value traded    = sum(price x volume), in US cents
  * Average daily volume  = total volume / days on which shares traded
  * Average daily value   = total value / all trading days
"""
from __future__ import annotations

import statistics
from dataclasses import dataclass
from datetime import date, timedelta


@dataclass
class Day:
    date: date
    price: float
    volume: int
    change: float | None      # US cents vs previous trading day
    pct: float | None         # fraction, e.g. -0.0061
    mtd_volume: int
    ytd_volume: int
    value_cents: float


@dataclass
class Summary:
    as_of: date
    first_date: date
    current_price: float
    daily_change: float | None
    daily_pct: float | None
    volume: int
    mtd_volume: int
    ytd_volume: int
    high_30d: float
    low_30d: float
    period_high: float
    period_high_date: date
    period_low: float
    period_low_date: date
    period_return: float
    week_pct: float | None
    mtd_pct: float | None
    average_price: float
    median_price: float
    std_dev: float
    price_range: float
    volatility: float
    trading_days: int
    total_volume: int
    avg_daily_volume: float
    highest_volume: int
    highest_volume_date: date
    lowest_volume: int
    lowest_volume_date: date
    total_value_cents: float
    avg_daily_value_cents: float
    target: float
    gap_to_target: float      # target - price (positive = below target)
    gap_pct: float            # price / target - 1


def build_days(history: list[tuple[date, float, int]]) -> list[Day]:
    days: list[Day] = []
    prev: Day | None = None
    for d, price, volume in history:
        volume = int(volume or 0)
        same_month = prev is not None and (prev.date.year, prev.date.month) == (d.year, d.month)
        same_year = prev is not None and prev.date.year == d.year
        change = None if prev is None else round(price - prev.price, 4)
        days.append(Day(
            date=d, price=price, volume=volume, change=change,
            pct=None if prev is None or not prev.price else (price / prev.price - 1),
            mtd_volume=(prev.mtd_volume if same_month else 0) + volume,
            ytd_volume=(prev.ytd_volume if same_year else 0) + volume,
            value_cents=price * volume,
        ))
        prev = days[-1]
    return days


def summarise(days: list[Day], target: float) -> Summary:
    if not days:
        raise ValueError("No price history to summarise")
    last, first = days[-1], days[0]
    prices = [d.price for d in days]
    recent = [d.price for d in days if d.date > last.date - timedelta(days=30)]
    traded = [d for d in days if d.volume > 0] or days
    hi = max(days, key=lambda d: d.price)
    lo = min(days, key=lambda d: d.price)
    vol_hi = max(traded, key=lambda d: d.volume)
    vol_lo = min(traded, key=lambda d: d.volume)
    std = statistics.stdev(prices) if len(prices) > 1 else 0.0
    mean = statistics.fmean(prices)
    total_value = sum(d.value_cents for d in days)
    total_volume = sum(d.volume for d in days)

    week_ref = days[-6].price if len(days) >= 6 else None
    prev_month = [d for d in days if (d.date.year, d.date.month) < (last.date.year, last.date.month)]
    month_ref = prev_month[-1].price if prev_month else None

    return Summary(
        as_of=last.date, first_date=first.date,
        current_price=last.price, daily_change=last.change, daily_pct=last.pct,
        volume=last.volume, mtd_volume=last.mtd_volume, ytd_volume=last.ytd_volume,
        high_30d=max(recent), low_30d=min(recent),
        period_high=hi.price, period_high_date=hi.date,
        period_low=lo.price, period_low_date=lo.date,
        period_return=last.price / first.price - 1,
        week_pct=(last.price / week_ref - 1) if week_ref else None,
        mtd_pct=(last.price / month_ref - 1) if month_ref else None,
        average_price=mean, median_price=statistics.median(prices), std_dev=std,
        price_range=hi.price - lo.price, volatility=std / mean if mean else 0.0,
        trading_days=len(days), total_volume=total_volume,
        avg_daily_volume=total_volume / len(traded),
        highest_volume=vol_hi.volume, highest_volume_date=vol_hi.date,
        lowest_volume=vol_lo.volume, lowest_volume_date=vol_lo.date,
        total_value_cents=total_value, avg_daily_value_cents=total_value / len(days),
        target=target, gap_to_target=target - last.price, gap_pct=last.price / target - 1,
    )
