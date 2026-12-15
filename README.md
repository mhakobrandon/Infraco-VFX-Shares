# VFEX InfraCo share price Update

Replaces the manual daily routine of copying InfraCo's row from the
[VFEX share price page](https://africanfinancials.com/victoria-falls-stock-exchange-share-prices/)
into the Excel dashboard and mailing it round.

```
africanfinancials.com ──scrape──▶ SQLite (data/vfex.db) ──▶ Excel dashboard (output/*.xlsx)
                                                        └──▶ HTML email + chart + xlsx attachment
```

## Setup (once)

```powershell
py -m pip install -r requirements.txt
py run_daily.py --seed data/seed_infraco.csv     # loads 30 Mar – 8 Dec 2026 history, then runs
```

Then copy `config.example.ini` to `config.ini` and edit it. `config.ini` is git-ignored, so your addresses stay local:

| Setting | What to set |
|---|---|
| `[email] recipients`, `cc` | comma-separated addresses |
| `[email] backend` | `file` (dry run, default), `smtp`, or `outlook` |
| `smtp_host`, `smtp_user`, `sender` | for SMTP. The password comes from the `VFEX_SMTP_PASSWORD` environment variable, never from the file |
| `alert_recipients` | who gets an email if a run fails |
| `[dashboard] target_price_cents` | the target line (33) |

To make it run by itself, run this once, or click **Install background task** on the Schedule tab:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\register_task.ps1
```

This registers the hidden Windows task "VFEX InfraCo Scheduler". Every 5 minutes it runs `scheduler_tick.py`, which reads the schedule saved in the web dashboard:

- At each email send time it scrapes, updates and emails.
- In between it auto-syncs prices (every hour by default), with no email.

You never need to re-run it after changing times or days. A send time missed while the PC was asleep is still sent up to 3 hours late. The task runs while you are signed in to Windows. While `web_server.py` is open, it also checks the schedule every 30 seconds.

## Daily behaviour

1. Fetch the page and find the row whose link title contains `(INFR.vx)`. The row gives price (US¢), % change, value (US$), volume and the "Updated" date. That date is the trading date.
2. Store or update that trading date in SQLite. Re-running is safe: a day is stored once and corrected if the site revises it.
3. Recompute every derived column and statistic from the database: daily change, MTD/YTD volume, 30-day high/low, volatility and so on. Then rebuild the workbook.
4. Email the update once per trading date. Weekends and holidays produce no new date, so no email goes out.
5. Every run is logged to `logs/vfex_automation.log` and the `run_log` table. Failures email `alert_recipients`.

Sanity check: the job compares its own computed daily % change with the site's. A mismatch is logged as a warning, because it usually means a trading day is missing from the database. Missing days can be added with `--manual`.

## Commands

```powershell
py run_daily.py                                   # normal run
py run_daily.py --no-email                        # scrape + dashboard only
py run_daily.py --no-scrape --force-email         # resend today's email from stored data
py run_daily.py --manual 2026-12-10 26.10 15000   # add/correct a day by hand (date, price US¢, volume)
```

## One-click start

Double-click **`Start InfraCo Dashboard.cmd`** (or the "InfraCo Share Price Dashboard" desktop shortcut). It runs these steps:

1. Checks Python and installs the packages if they are missing.
2. Creates `config.ini` from the example on first run.
3. Installs or re-enables the background scheduler task.
4. Starts the dashboard server hidden, so it keeps running after the window closes.
5. Shows the next scheduled email and opens the dashboard.

Running it again while the server is up just opens the dashboard.

**`Stop InfraCo Dashboard.cmd`** stops the server. Scheduled emails keep working through the background task. To pause those too, run `scripts\stop_app.ps1 -DisableScheduler`.

## Docker

The container runs the dashboard, the API and the scheduler together, and needs Docker Desktop or Docker Engine. Inside the container, the server's own 30-second check is the scheduler: it syncs prices and sends the email at the Schedule tab's times. It runs as long as the container is up, and `restart: unless-stopped` brings it back after a reboot.

```powershell
copy .env.example .env               # then put the SMTP / Gmail App Password in .env
mkdir config; copy config.ini config\config.ini   # optional: reuse your current settings
docker compose up -d --build         # then open http://127.0.0.1:8050
docker compose logs -f               # watch syncs and sends
docker compose down                  # stop
```

| Host folder | In the container | Holds |
|---|---|---|
| `config/` | `/app/config` | `config.ini`; created from the example on first start if missing |
| `data/` | `/app/data` | `vfex.db`, dashboard settings, scheduler state. An empty folder is seeded with the bundled history. |
| `output/` | `/app/output` | Excel dashboard, chart images, outbox |
| `logs/` | `/app/logs` | `vfex_automation.log` |

Differences from running on Windows:
- **Password:** comes from `VFEX_SMTP_PASSWORD` in `.env`. Windows Credential Manager isn't available inside Linux, so the dashboard's "Save for scheduled emails" button doesn't work there.
- **Port:** published on `127.0.0.1` only, because the dashboard has no login. Don't change it to `0.0.0.0:8050` unless something in front of it (a VPN or a reverse proxy with authentication) controls access.
- **Time zone:** Africa/Harare (set by `TZ`), so log times match the market's local time.
- **Don't run both on the same `data/` folder.** If the container uses this project's folders, stop the Windows scheduler first with `scripts\stop_app.ps1 -DisableScheduler`. Otherwise both will try to sync and send. A shared lock prevents double emails, but one scheduler is cleaner.

## Web dashboard

```powershell
py web_server.py          # then open http://127.0.0.1:8050
```

The web dashboard has the following tabs:

- **Dashboard**: KPIs, interactive price and volume charts, and the statistics panels.
- **Historical Data**: a searchable, sortable copy of the Data sheet with CSV export.
- **Schedule**: dispatch on/off, run times, time zone and run days.
- **Recipients**: add, edit, select, group, import and export recipients.
- **Email & Preview**: SMTP settings, subject template, attachments, Test connection, Send test, and a live preview.

What it needs and how it handles settings:

- It uses only the standard library and listens on this computer only.
- Settings are saved to `data/dashboard_settings.json`, and `run_daily.py` uses them in place of the `[email]` values in `config.ini`. That covers the active recipients, sender, Reply-To, subject template, attachments, and whether dispatch is switched on.
- Schedule changes apply within a minute. The Schedule tab's **Automation status** card shows what ran, what's next, and anything that blocks sending.
- **Save for scheduled emails** on the Email tab first tests the SMTP login. It then stores the password in Windows Credential Manager (entry "VFEX InfraCo SMTP"), encrypted for your Windows account and never in a file. Scheduled runs use it, or `VFEX_SMTP_PASSWORD` if that is set.
- A password typed into the page without saving is used for that test only.
- Opening `http://127.0.0.1:8050/?demo` shows the seed data, and settings stay in the browser.

## Metric definitions (same as the original workbook)

- **Volatility** = standard deviation ÷ average price.
- **Average daily volume** = total volume ÷ days with trades.
- **Total value traded** = Σ price × volume. It is shown in US$.
- **Period return** = latest close ÷ first close (30 Mar 2026) − 1.
- **30-day high/low** use the last 30 calendar days. The old sheet's "30-day" boxes actually showed the all-time high and low; those now appear as **Period high/low**.
- **MTD volume** resets on the first trading day of each month. The old sheet carried June into 1 July.
- **YTD volume** resets on the first trading day of each year.

## Files

- `vfex/scraper.py`: fetch and parse the price table (standard library only).
- `vfex/db.py`: SQLite schema: `prices`, `email_log`, `run_log`.
- `vfex/metrics.py`: derived series and summary statistics.
- `vfex/excel_dashboard.py`: the Dashboard and Data sheets, with native Excel charts.
- `vfex/charts.py`: chart image for the email.
- `vfex/emailer.py`: HTML email and the SMTP / Outlook / file backends.
- `vfex/settings_store.py`: the settings saved by the dashboard (validation and overlay onto config.ini).
- `web_server.py` and `web/`: the web dashboard. It uses ES modules with no build step: `js/components` (views and charts), `js/lib` (metrics, formatting, schedule maths), and `js/services/api.js` (API client with a demo fallback).
