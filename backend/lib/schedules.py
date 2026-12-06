"""Scheduled report emails: due-time maths, one send per (schedule, occurrence), HTML summary with a link to the PDF."""

import logging
import os
from datetime import datetime, timedelta
from html import escape

from emailer import EMAIL_FROM_NAME, send_email
from lib import reports
from lib.db import db
from lib.util import iso, new_id, now, parse

logger = logging.getLogger("schedules")
GRACE = timedelta(hours=6)  # a late or missed cron tick still sends within this window
DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]


def last_occurrence(s: dict, t: datetime) -> datetime:
    occ = t.replace(hour=s["hour"], minute=0, second=0, microsecond=0)
    if s["frequency"] == "daily":
        return occ - timedelta(days=1) if occ > t else occ
    occ -= timedelta(days=(t.weekday() - s["weekday"]) % 7)
    return occ - timedelta(days=7) if occ > t else occ


def next_occurrence(s: dict, t: datetime) -> datetime:
    return last_occurrence(s, t) + timedelta(days=1 if s["frequency"] == "daily" else 7)


def describe(s: dict) -> str:
    when = f"{s['hour']:02d}:00 UTC"
    return f"Daily at {when}" if s["frequency"] == "daily" else f"Weekly on {DAYS[s['weekday']]} at {when}"


async def recipients(ids: list[str]) -> list[dict]:
    return await db.users.find({"user_id": {"$in": ids}, "role": {"$in": ["admin", "manager"]}, "email": {"$nin": [None, ""]}},
                               {"_id": 0, "user_id": 1, "email": 1, "name": 1}).to_list(100)


def _fmt(v) -> str:
    if isinstance(v, float):
        return f"{v:,.2f}" if v < 100 else f"{v:,.0f}"
    if isinstance(v, int):
        return f"{v:,}"
    return "—" if v is None else str(v)


def _html(s: dict, summ: dict, start: str, end: str) -> str:
    base = (os.environ.get("APP_URL") or "").rstrip("/")
    blocks = []
    labels = {"incidents": {"total": "Incidents", "critical": "Critical", "open": "Still open", "mttr_h": "Mean hours to resolve"},
              "work_orders": {"total": "Work orders", "completed": "Completed", "spend": "Spend (USD)"}}
    for k in s["kinds"]:
        data = summ.get(k) or {}
        if k in labels:
            rows = "".join(f'<tr><td style="padding:4px 12px 4px 0;color:#475569">{escape(lbl)}</td>'
                           f'<td style="padding:4px 0;font-weight:600">{escape(_fmt(data.get(key)))}</td></tr>' for key, lbl in labels[k].items())
        elif k == "pue":
            rows = "".join(f'<tr><td style="padding:4px 12px 4px 0;color:#475569">{escape(f)} average PUE</td>'
                           f'<td style="padding:4px 0;font-weight:600">{escape(_fmt(v))}</td></tr>' for f, v in data.items())
        else:
            rows = "".join(f'<tr><td style="padding:4px 12px 4px 0;color:#475569">{escape(f)}</td><td style="padding:4px 0;font-weight:600">'
                           f'{escape(_fmt(v["kwh"]))} kWh · {escape(_fmt(v["co2_t"]))} t CO2e · ${escape(_fmt(v["cost"]))}</td></tr>'
                           for f, v in data.items())
        blocks.append(f'<h3 style="margin:18px 0 6px 0;font-size:15px;color:#0369A1">{escape(reports.KINDS[k])}</h3>'
                      f'<table role="presentation" cellpadding="0" cellspacing="0">{rows}</table>')
    button = (f'<p style="margin:22px 0"><a href="{escape(base)}/reports" style="background:#0EA5E9;color:#ffffff;padding:10px 18px;'
              'border-radius:6px;text-decoration:none;font-weight:600">Open reports and download the PDF</a></p>'
              if base.startswith("https://") else "")
    return ('<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="padding:24px;'
            'font-family:Arial,sans-serif;font-size:14px;color:#111827">'
            f'<h2 style="margin:0 0 6px 0;font-size:18px">{escape(s["name"])}</h2>'
            f'<p style="margin:0;color:#64748B">{escape(start[:10])} to {escape(end[:10])} · {escape(describe(s))}</p>'
            f'{"".join(blocks)}{button}<hr style="border:none;border-top:1px solid #e5e7eb;margin:20px 0"/>'
            f'<p style="font-size:12px;color:#6b7280;margin:0">Sent by {escape(EMAIL_FROM_NAME)} because a manager or administrator added you '
            'to this report schedule. Readings in this demo are synthetic. We never ask for passwords or payment details by email.</p>'
            '</td></tr></table>')


async def send(s: dict, occurrence: str, trigger: str) -> dict:
    """Send one report email; the run key makes a repeated cron delivery a no-op."""
    key = f"{s['id']}:{occurrence}"
    days = 1 if s["frequency"] == "daily" else 7
    end = parse(occurrence) if trigger == "schedule" else now()
    start_s, end_s = iso(end - timedelta(days=days)), iso(end)
    people = await recipients(s["recipient_ids"])
    run = {"id": new_id(), "key": key, "schedule_id": s["id"], "schedule_name": s["name"], "trigger": trigger, "ts": iso(),
           "range_start": start_s, "range_end": end_s, "recipients": [p["email"] for p in people],
           "status": "pending" if people else "skipped", "error": None if people else "No recipients with an email address"}
    try:
        await db.report_runs.insert_one(dict(run))
    except Exception:  # duplicate key: this occurrence was already handled
        return {"status": "duplicate"}
    if people:
        try:
            summ = await reports.summary(s["kinds"], start_s, end_s)
            pid = await send_email(to=run["recipients"], subject=f"[DataSentience] {s['name']} · {end_s[:10]}",
                                   html=_html(s, summ, start_s, end_s), idempotency_key=f"report-{key}")
            run.update(status="sent", provider_id=pid)
        except Exception as e:  # recorded on the run; the next occurrence tries again
            detail = getattr(e, "detail", str(e))
            logger.warning("report email failed: %s", detail)
            run.update(status="failed", error=str(detail)[:200])
        await db.report_runs.update_one({"id": run["id"]}, {"$set": {k: run.get(k) for k in ("status", "error", "provider_id")}})
    await db.report_schedules.update_one({"id": s["id"]}, {"$set": {"last_run_at": run["ts"], "last_status": run["status"]}})
    run.pop("_id", None)
    return run


async def run_due() -> int:
    t, sent = now(), 0
    for s in await db.report_schedules.find({"active": True, "deleted": {"$ne": True}}, {"_id": 0}).to_list(500):
        occ = last_occurrence(s, t)
        if t - occ > GRACE or occ < parse(s["created_at"]).replace(minute=0, second=0, microsecond=0):
            continue
        r = await send(s, iso(occ), "schedule")
        sent += r.get("status") == "sent"
    return sent
