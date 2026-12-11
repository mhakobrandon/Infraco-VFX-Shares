"""One scheduler check: sync or email if the dashboard's schedule says it is due, otherwise exit.

Windows runs this every 5 minutes (scripts/register_task.ps1), so the schedule works even when the
web dashboard is closed. The web server also checks every 30 seconds while it runs.

    py scheduler_tick.py            # check once
    py scheduler_tick.py --status   # print what the scheduler will do next
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

import run_daily  # noqa: E402
from vfex import scheduler  # noqa: E402


def main() -> int:
    if "--status" in sys.argv:
        print(json.dumps(scheduler.status(), indent=2, ensure_ascii=False))
        return 0
    run_daily.setup_logging()
    try:
        result = scheduler.tick("task")
    except Exception:  # noqa: BLE001
        run_daily.log.exception("Scheduler tick failed")
        return 1
    return 0 if result is None or result.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
