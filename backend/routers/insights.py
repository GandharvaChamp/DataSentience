import asyncio
import hmac
import json
import logging
import os
from datetime import timedelta

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, Response, UploadFile
from fastapi.responses import StreamingResponse

from lib import ai, energy, imports, kb, reports, schedules
from lib.auth import APPROVERS, IN_ENV, STAFF, current_member, require_role
from lib.db import db
from lib.engine import facility_scores, load_thresholds
from lib.util import audit, iso, new_id, now
from models.schemas import AssistantIn, ScheduleIn
from routers.work import rule_answer

router = APIRouter()
logger = logging.getLogger("insights")
P = {"_id": 0}
staff = require_role(*STAFF)
approver = require_role(*APPROVERS)
_tasks: set = set()


def _bg(coro) -> None:
    t = asyncio.create_task(coro)
    _tasks.add(t)
    t.add_done_callback(_tasks.discard)


# ---------- AI operations assistant (streamed, grounded on a live snapshot) ----------
ASSISTANT_SYSTEM = ai.GROUNDING + (
    " You are the operations assistant. Answer the operator's question concisely (usually 2-8 short lines; bullets are fine, "
    "no markdown headings or tables). Use the 'lookup' result and the 'snapshot' in the context. Quote equipment tags, incident "
    "numbers (#N) and values exactly. When manual passages are provided and relevant, cite them as [1], [2] with document title "
    "and location. If the context does not contain the answer, say plainly that you don't have that data and suggest a question "
    "you can answer (PUE, facility health, risk, alerts, incidents, equipment status, maintenance, manuals). Never guess.")


async def _snapshot() -> dict:
    ths = await load_thresholds()
    facs = await db.facilities.find({}, P).sort("code", 1).to_list(20)
    out_f = []
    for f in facs:
        p = await db.facility_readings.find_one({"facility_id": f["id"]}, P, sort=[("ts", -1)]) or {}
        sc = await facility_scores(f["id"], ths)
        out_f.append({"code": f["code"], "name": f["name"], "pue": p.get("pue"), "it_kw": p.get("it_kw"), "total_kw": p.get("total_kw"),
                      "health": sc["overall"], "cooling": sc["cooling"]["score"], "power": sc["power"]["score"],
                      "environment": sc["environment"]["score"]})
    codes = {f["id"]: f["code"] for f in facs}
    risk = await db.equipment.find({}, {"_id": 0, "tag": 1, "type": 1, "facility_id": 1, "health": 1, "status": 1, "risk_level": 1}) \
        .sort("health", 1).limit(8).to_list(8)
    alerts = await db.alerts.find({"status": {"$ne": "cleared"}}, {"_id": 0, "message": 1, "severity": 1, "facility_id": 1}) \
        .sort("updated_at", -1).limit(12).to_list(12)
    incs = await db.incidents.find({"status": {"$ne": "resolved"}}, {"_id": 0, "number": 1, "title": 1, "severity": 1, "status": 1,
                                                                    "facility_id": 1, "root_causes": {"$slice": 1}, "sla_due": 1}).to_list(20)
    maint = await db.work_orders.find({"status": "scheduled", "scheduled_for": {"$gte": iso(), "$lte": iso(now() + timedelta(days=14))}},
                                      {"_id": 0, "number": 1, "title": 1, "equipment_tag": 1, "scheduled_for": 1, "assignee_name": 1}) \
        .sort("scheduled_for", 1).limit(8).to_list(8)
    return {"now_utc": iso(), "facilities": out_f,
            "highest_risk_equipment": [{**e, "facility": codes.get(e.pop("facility_id"), "")} for e in risk],
            "open_alerts": [{**a, "facility": codes.get(a.pop("facility_id"), "")} for a in alerts],
            "active_incidents": [{"number": i["number"], "title": i["title"], "severity": i["severity"], "status": i["status"],
                                  "facility": codes.get(i["facility_id"], ""), "sla_due": i.get("sla_due"),
                                  "top_cause": ({"label": i["root_causes"][0]["label"], "confidence_pct": i["root_causes"][0]["confidence"]}
                                                if i.get("root_causes") else None)} for i in incs],
            "upcoming_maintenance": maint}


def _sse(obj: dict) -> str:
    return f"data: {json.dumps(obj)}\n\n"


@router.post("/assistant/stream")
async def assistant_stream(body: AssistantIn, member: dict = Depends(staff)):
    q = body.message.strip()
    lookup = await rule_answer(q)
    cites = lookup.get("citations") or await kb.search(q, limit=3)

    async def gen():
        text, used_ai = "", False
        if ai.enabled():
            try:
                ctx = {"lookup": {"answer": lookup["answer"], "answered": lookup["answered"]}, "snapshot": await _snapshot(),
                       "manual_passages": [{"n": i + 1, "title": c["title"], "location": c["location"], "text": c["snippet"]}
                                           for i, c in enumerate(cites)]}
                history = [{"role": h.role, "content": h.text} for h in body.history[-8:]]
                async for chunk in ai.stream(ASSISTANT_SYSTEM, f"Context:\n{ai.dumps(ctx)}\n\nQuestion: {q}", history):
                    text += chunk
                    used_ai = True
                    yield _sse({"type": "delta", "text": chunk})
            except Exception as e:
                logger.warning("AI assistant failed, using rule-based answer: %s", e)
                if used_ai:
                    yield _sse({"type": "delta", "text": "\n\n(The AI answer was cut off. Showing the rule-based answer instead.)\n\n"})
                used_ai = False
        if not used_ai:
            text = lookup["answer"]
            yield _sse({"type": "delta", "text": text})
        sources = list(dict.fromkeys(lookup.get("sources") or ([] if not cites else ["/knowledge"])))
        answered = lookup["answered"] or used_ai
        await db.assistant_log.insert_one({"id": new_id(), "ts": iso(), "user_id": member["user_id"], "question": q,
                                           "answer": text[:4000], "ai": used_ai, "model": ai.model_name() if used_ai else None})
        yield _sse({"type": "done", "sources": sources, "answered": answered, "ai": used_ai,
                    "model": ai.model_name() if used_ai else None, "citations": cites if used_ai else (lookup.get("citations") or [])})

    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@router.get("/ai/status")
async def ai_status(_: dict = Depends(current_member)):
    return {"enabled": ai.enabled(), "model": ai.model_name()}


# ---------- energy & carbon ----------
@router.get("/energy")
async def energy_view(days: int = 30, facility_id: str | None = None, _: dict = Depends(approver)):
    return await energy.energy_overview(max(1, min(days, 40)), facility_id)


@router.get("/reports/energy")
async def report_energy(start: str | None = None, end: str | None = None, _: dict = Depends(approver)):
    s, e = reports.date_range(start, end)
    return await energy.energy_overview(reports._days(s, e))


# ---------- PDF export ----------
@router.get("/reports/pdf")
async def report_pdf(kinds: str = "incidents,work_orders,pue,energy", start: str | None = None, end: str | None = None,
                     member: dict = Depends(approver)):
    ks = [k for k in dict.fromkeys(x.strip() for x in kinds.split(",")) if k in reports.KINDS]
    if not ks:
        raise HTTPException(400, f"Choose at least one of: {', '.join(reports.KINDS)}")
    s, e = reports.date_range(start, end)
    pdf = await reports.build_pdf(ks, s, e)
    await audit(member, "report_exported", "PDF", ", ".join(ks))
    name = f"datasentience_{'_'.join(ks) if len(ks) < 4 else 'report'}_{s[:10]}_{e[:10]}.pdf"
    return Response(content=pdf, media_type="application/pdf", headers={"Content-Disposition": f'attachment; filename="{name}"'})


# ---------- report schedules ----------
async def _valid_recipients(ids: list[str]) -> list[str]:
    ok = {u["user_id"] async for u in db.users.find({"user_id": {"$in": ids}, "role": {"$in": list(APPROVERS)}, **IN_ENV})}
    out = [i for i in dict.fromkeys(ids) if i in ok]
    if not out:
        raise HTTPException(400, "Pick at least one Facility Manager or Administrator as a recipient")
    return out


def _view(s: dict) -> dict:
    return {**s, "description": schedules.describe(s), "next_run_at": iso(schedules.next_occurrence(s, now())) if s["active"] else None}


@router.get("/report-schedules")
async def list_schedules(_: dict = Depends(approver)):
    rows = await db.report_schedules.find({"deleted": {"$ne": True}}, P).sort("created_at", 1).to_list(200)
    people = await db.users.find({"role": {"$in": list(APPROVERS)}, **IN_ENV}, P).to_list(500)
    return {"schedules": [_view(s) for s in rows],
            "eligible": [{"user_id": u["user_id"], "name": u.get("name") or u.get("email", ""), "email": u.get("email", ""),
                          "role": u["role"]} for u in people]}


@router.post("/report-schedules")
async def create_schedule(body: ScheduleIn, member: dict = Depends(approver)):
    doc = {"id": new_id(), **body.model_dump(), "recipient_ids": await _valid_recipients(body.recipient_ids),
           "created_by": member.get("name"), "created_at": iso(), "last_run_at": None, "last_status": None}
    await db.report_schedules.insert_one(dict(doc))
    await audit(member, "report_schedule_created", body.name, schedules.describe(doc))
    return _view(doc)


async def _schedule(sid: str) -> dict:
    s = await db.report_schedules.find_one({"id": sid, "deleted": {"$ne": True}}, P)
    if not s:
        raise HTTPException(404, "Not found")
    return s


@router.put("/report-schedules/{sid}")
async def update_schedule(sid: str, body: ScheduleIn, member: dict = Depends(approver)):
    await _schedule(sid)
    upd = {**body.model_dump(), "recipient_ids": await _valid_recipients(body.recipient_ids)}
    await db.report_schedules.update_one({"id": sid}, {"$set": upd})
    s = await _schedule(sid)
    await audit(member, "report_schedule_updated", body.name, schedules.describe(s) + ("" if body.active else " (paused)"))
    return _view(s)


@router.delete("/report-schedules/{sid}")
async def delete_schedule(sid: str, member: dict = Depends(approver)):
    s = await _schedule(sid)
    await db.report_schedules.update_one({"id": sid}, {"$set": {"deleted": True, "active": False, "deleted_at": iso()}})
    await audit(member, "report_schedule_deleted", s["name"])
    return {"ok": True}


@router.post("/report-schedules/{sid}/send-now")
async def send_now(sid: str, member: dict = Depends(approver)):
    s = await _schedule(sid)
    run = await schedules.send(s, f"manual-{new_id()}", "manual")
    await audit(member, "report_sent_now", s["name"], run.get("status", ""))
    return run


@router.get("/report-runs")
async def list_runs(_: dict = Depends(approver)):
    return await db.report_runs.find({}, P).sort("ts", -1).limit(50).to_list(50)


@router.post("/cron/reports")
async def cron_reports(request: Request):
    # Cron endpoints must ack 2xx immediately; enqueue/background the actual work.
    secret = os.environ.get("WEBHOOK_CRON_SECRET", "")
    auth = request.headers.get("authorization", "")
    token = auth[7:] if auth.lower().startswith("bearer ") else ""
    if not secret or not token or not hmac.compare_digest(token, secret):
        raise HTTPException(401, "Unauthorized")
    try:
        envelope = await request.json()
    except ValueError:
        envelope = None
    if envelope is not None and not isinstance(envelope, dict):
        raise HTTPException(400, "Invalid body")
    run_id = request.headers.get("x-webhook-id") or (envelope or {}).get("run_id") or new_id()
    try:
        await db.cron_runs.insert_one({"run_id": run_id, "ts": iso(), "tsd": now(), "schedule": (envelope or {}).get("schedule_id")})
    except Exception:  # duplicate delivery: already accepted
        return {"accepted": True, "duplicate": True}
    _bg(schedules.run_due())
    return {"accepted": True}


# ---------- CSV bulk import ----------
async def _import(kind: str, file: UploadFile, dry_run: bool, member: dict) -> dict:
    if not (file.filename or "").lower().endswith(".csv"):
        raise HTTPException(400, "Upload a .csv file")
    data = await file.read()
    try:
        rows = imports.read_csv(data, imports.EQUIPMENT_COLUMNS[:4] if kind == "equipment" else imports.READING_COLUMNS)
        plan = await (imports.plan_equipment(rows) if kind == "equipment" else imports.plan_readings(rows))
    except imports.ImportError_ as e:
        raise HTTPException(400, str(e))
    preview = {**{k: v for k, v in plan.items() if k != "rows"}, "rows": plan["rows"][:200],
               "errors": [r for r in plan["rows"] if r["errors"]][:100], "total": len(plan["rows"]), "imported": False}
    if dry_run:
        return preview
    if plan["invalid"]:
        raise HTTPException(400, f"{plan['invalid']} row(s) have problems. Fix them and upload again; nothing was imported.")
    batch = {"id": new_id(), "kind": kind, "filename": file.filename, "rows": len(plan["rows"]), "ts": iso(),
             "by": member.get("name") or member.get("email"),
             "summary": (f"{plan['creates']} created, {plan['updates']} updated" if kind == "equipment"
                         else f"{plan['valid']} readings for {len(plan['equipment'])} equipment")}
    if kind == "equipment":
        await imports.apply_equipment(plan)
    else:
        await imports.apply_readings(plan, batch["id"])
    await db.import_batches.insert_one(dict(batch))
    await audit(member, f"{kind}_imported", file.filename or "CSV", batch["summary"])
    return {**preview, "imported": True, "batch": batch}


@router.post("/import/equipment")
async def import_equipment(file: UploadFile = File(...), dry_run: bool = Form(True), member: dict = Depends(require_role("admin"))):
    return await _import("equipment", file, dry_run, member)


@router.post("/import/readings")
async def import_readings(file: UploadFile = File(...), dry_run: bool = Form(True), member: dict = Depends(require_role("admin"))):
    return await _import("readings", file, dry_run, member)


@router.get("/import/batches")
async def import_batches(_: dict = Depends(require_role("admin"))):
    return await db.import_batches.find({}, P).sort("ts", -1).limit(50).to_list(50)


@router.get("/equipment/{eid}/imported-readings")
async def imported_readings(eid: str, _: dict = Depends(current_member)):
    rows = await db.imported_readings.find({"equipment_id": eid}, {"_id": 0, "metric": 1, "value": 1, "ts": 1}) \
        .sort("ts", -1).limit(2000).to_list(2000)
    return sorted(rows, key=lambda r: r["ts"])
