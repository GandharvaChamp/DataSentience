import re
from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException

from lib.auth import APPROVERS, STAFF, current_member, require_role
from lib.catalog import METRICS, TYPE_LABELS
from lib.db import db
from lib import kb, notify, reports
from lib.engine import RECS, facility_scores, load_thresholds
from lib.util import audit, iso, new_id, next_seq, now, parse, timeline
from models.schemas import AssistantIn, VendorIn, WorkOrderIn, WorkOrderPatch

router = APIRouter()
P = {"_id": 0}
staff = require_role(*STAFF)


# ---------- work orders ----------
@router.get("/work-orders")
async def list_work_orders(facility_id: str | None = None, status: str | None = None, start: str | None = None,
                           end: str | None = None, member: dict = Depends(current_member)):
    q: dict = {}
    if member["role"] == "technician":
        q.update(assignee_type="technician", assignee_id=member["user_id"])
    if facility_id:
        q["facility_id"] = facility_id
    if status == "open":
        q["status"] = {"$in": ["pending_approval", "scheduled", "in_progress"]}
    elif status:
        q["status"] = status
    if start or end:
        q["scheduled_for"] = {k: v for k, v in (("$gte", start), ("$lte", end)) if v}
    return await db.work_orders.find(q, P).sort("scheduled_for", 1).to_list(1000)


@router.post("/work-orders")
async def create_work_order(body: WorkOrderIn, member: dict = Depends(staff)):
    eq = await db.equipment.find_one({"id": body.equipment_id}, P)
    if not eq:
        raise HTTPException(404, "Equipment not found")
    if body.assignee_type == "vendor":
        a = await db.vendors.find_one({"id": body.assignee_id}, P)
        name = a["name"] if a else None
    else:
        a = await db.users.find_one({"user_id": body.assignee_id, "role": "technician"}, P)
        name = (a.get("name") or a.get("email")) if a else None
    if not name:
        raise HTTPException(404, "Assignee not found")
    rec = None
    if body.recommendation_id:
        rec = await db.recommendations.find_one({"id": body.recommendation_id}, P)
        if not rec or rec["status"] != "approved":
            raise HTTPException(409, "Only approved recommendations can become work orders")
        if rec.get("work_order_id"):
            raise HTTPException(409, "This recommendation already has a work order")
    critical = body.priority == "P1"
    needs_approval = critical and member["role"] not in APPROVERS
    try:
        parse(body.scheduled_for)
    except ValueError:
        raise HTTPException(400, "Invalid schedule date")
    doc = {"id": new_id(), "number": await next_seq("work_order"), **body.model_dump(), "facility_id": eq["facility_id"],
           "equipment_tag": eq["tag"], "assignee_name": name, "critical": critical,
           "approval": "pending" if needs_approval else ("approved" if critical else "not_required"),
           "approved_by": member.get("name") if critical and not needs_approval else None,
           "status": "pending_approval" if needs_approval else "scheduled", "cost_actual": None,
           "created_by": member.get("name"), "created_at": iso(), "completed_at": None, "notes": []}
    await db.work_orders.insert_one(dict(doc))
    if rec:
        await db.recommendations.update_one({"id": rec["id"]}, {"$set": {"work_order_id": doc["id"]}})
    if body.incident_id:
        await timeline(body.incident_id, "work_order", f"Work order WO-{doc['number']} created",
                       f"{body.title} → {name}" + (" (awaiting manager approval)" if needs_approval else ""))
    await audit(member, "work_order_created", f"WO-{doc['number']}", f"{body.title} → {name}")
    if needs_approval:
        notify.fire(notify.approval_waiting(f"wo-{doc['id']}", f"Critical work order WO-{doc['number']} · {eq['tag']}",
                                            [f"{member.get('name')} created a P1 work order that needs approval:", f"• {body.title}",
                                             f"Assigned to {name}, scheduled {body.scheduled_for[:16].replace('T', ' ')}"], "/work-orders"))
    return doc


async def _wo(wid: str) -> dict:
    w = await db.work_orders.find_one({"id": wid}, P)
    if not w:
        raise HTTPException(404, "Not found")
    return w


@router.post("/work-orders/{wid}/approve")
async def approve_work_order(wid: str, member: dict = Depends(require_role(*APPROVERS))):
    w = await _wo(wid)
    if w["approval"] != "pending":
        raise HTTPException(409, "Nothing to approve")
    await db.work_orders.update_one({"id": wid}, {"$set": {"approval": "approved", "approved_by": member.get("name"), "status": "scheduled"}})
    if w.get("incident_id"):
        await timeline(w["incident_id"], "decision", f"Critical work order WO-{w['number']} approved", f"By {member.get('name')}")
    await audit(member, "work_order_approved", f"WO-{w['number']}", w["title"])
    return {"ok": True}


@router.patch("/work-orders/{wid}")
async def update_work_order(wid: str, body: WorkOrderPatch, member: dict = Depends(current_member)):
    w = await _wo(wid)
    if member["role"] == "technician" and not (w["assignee_type"] == "technician" and w["assignee_id"] == member["user_id"]):
        raise HTTPException(404, "Not found")
    if w["status"] == "pending_approval" and body.status:
        raise HTTPException(409, "This critical work order needs manager approval first")
    upd: dict = {}
    if body.status:
        upd["status"] = body.status
        if body.status == "completed":
            upd["completed_at"] = iso()
    if body.cost_actual is not None:
        upd["cost_actual"] = body.cost_actual
    if body.scheduled_for and member["role"] != "technician":
        upd["scheduled_for"] = body.scheduled_for
    ops: dict = {"$set": upd} if upd else {}
    if body.note:
        ops["$push"] = {"notes": {"ts": iso(), "by": member.get("name"), "text": body.note}}
    if not ops:
        return w
    await db.work_orders.update_one({"id": wid}, ops)
    if body.status == "completed" and w["status"] != "completed":
        if w.get("recurrence_months"):  # preventive tasks repeat
            nxt = parse(w["scheduled_for"]) + timedelta(days=30 * w["recurrence_months"])
            await db.work_orders.insert_one({**w, "id": new_id(), "number": await next_seq("work_order"), "status": "scheduled",
                                             "scheduled_for": iso(nxt), "cost_actual": None, "completed_at": None,
                                             "notes": [], "created_at": iso()})
        if w.get("incident_id"):
            await timeline(w["incident_id"], "work_order", f"Work order WO-{w['number']} completed",
                           f"By {member.get('name')}" + (f", cost ${body.cost_actual:,.0f}" if body.cost_actual else ""))
    if body.status:
        await audit(member, "work_order_status", f"WO-{w['number']}", f"{w['status']} -> {body.status}")
    return await _wo(wid)


# ---------- vendors ----------
@router.get("/vendors")
async def list_vendors(_: dict = Depends(staff)):
    vendors = await db.vendors.find({}, P).sort("name", 1).to_list(500)
    for v in vendors:
        v["equipment_count"] = await db.equipment.count_documents({"vendor_id": v["id"]})
        v["open_work_orders"] = await db.work_orders.count_documents({"assignee_id": v["id"], "status": {"$in": ["scheduled", "in_progress"]}})
        v["emails_sent"] = await db.vendor_emails.count_documents({"vendor_id": v["id"], "status": {"$ne": "draft"}})
    return vendors


@router.post("/vendors")
async def create_vendor(body: VendorIn, admin: dict = Depends(require_role("admin"))):
    doc = {"id": new_id(), **body.model_dump(), "created_at": iso()}
    await db.vendors.insert_one(dict(doc))
    await audit(admin, "vendor_created", body.name, body.email)
    return doc


@router.put("/vendors/{vid}")
async def update_vendor(vid: str, body: VendorIn, admin: dict = Depends(require_role("admin"))):
    r = await db.vendors.update_one({"id": vid}, {"$set": body.model_dump()})
    if not r.matched_count:
        raise HTTPException(404, "Not found")
    await audit(admin, "vendor_updated", body.name, body.email)
    return await db.vendors.find_one({"id": vid}, P)


# ---------- notifications ----------
@router.get("/notifications")
async def notifications(member: dict = Depends(current_member)):
    seen = member.get("notifications_seen_at") or "1970"
    items = []
    if member["role"] in STAFF:
        for a in await db.alerts.find({"severity": "critical", "status": "open"}, P).sort("created_at", -1).limit(10).to_list(10):
            items.append({"id": a["id"], "kind": "critical_alert", "title": f"Critical: {a['equipment_tag']}", "detail": a["message"],
                          "ts": a["created_at"], "link": f"/incidents/{a['incident_id']}" if a.get("incident_id") else "/incidents"})
        for i in await db.incidents.find({"status": "waiting_vendor", "sla_due": {"$lt": iso()}}, P).to_list(20):
            items.append({"id": "sla-" + i["id"], "kind": "sla_overdue", "title": f"Vendor SLA overdue · Incident #{i['number']}",
                          "detail": i["title"], "ts": i["sla_due"], "link": f"/incidents/{i['id']}"})
        rq: dict = {"status": "pending"} if member["role"] in APPROVERS else {"status": "pending", "critical": False}
        for r in await db.recommendations.find(rq, P).sort("created_at", -1).limit(10).to_list(10):
            items.append({"id": r["id"], "kind": "pending_approval", "title": f"Approval needed · {r['equipment_tag']}",
                          "detail": r["action"], "ts": r["created_at"], "link": f"/incidents/{r['incident_id']}"})
        if member["role"] in APPROVERS:
            for w in await db.work_orders.find({"approval": "pending"}, P).to_list(10):
                items.append({"id": w["id"], "kind": "pending_approval", "title": f"Approve WO-{w['number']}",
                              "detail": w["title"], "ts": w["created_at"], "link": "/work-orders"})
    wq: dict = {"status": "scheduled", "scheduled_for": {"$gte": iso(), "$lte": iso(now() + timedelta(days=7))}}
    if member["role"] == "technician":
        wq.update(assignee_type="technician", assignee_id=member["user_id"])
    for w in await db.work_orders.find(wq, P).sort("scheduled_for", 1).limit(10).to_list(10):
        items.append({"id": "m-" + w["id"], "kind": "maintenance", "title": f"Upcoming: {w['title']}",
                      "detail": f"{w['equipment_tag']} · {w['assignee_name']}", "ts": w["scheduled_for"], "link": "/maintenance"})
    for it in items:
        it["unread"] = it["ts"] > seen if it["kind"] != "maintenance" else False
    items.sort(key=lambda x: x["ts"], reverse=True)
    return {"items": items, "unread": sum(1 for i in items if i["unread"])}


@router.post("/notifications/seen")
async def notifications_seen(member: dict = Depends(current_member)):
    await db.users.update_one({"user_id": member["user_id"]}, {"$set": {"notifications_seen_at": iso()}})
    return {"ok": True}


# ---------- reports ----------
@router.get("/reports/incidents")
async def report_incidents(start: str | None = None, end: str | None = None, _: dict = Depends(require_role(*APPROVERS))):
    return await reports.incidents(*reports.date_range(start, end))


@router.get("/reports/work-orders")
async def report_work_orders(start: str | None = None, end: str | None = None, _: dict = Depends(require_role(*APPROVERS))):
    return await reports.work_orders(*reports.date_range(start, end))


@router.get("/reports/pue")
async def report_pue(start: str | None = None, end: str | None = None, _: dict = Depends(require_role(*APPROVERS))):
    return await reports.pue(*reports.date_range(start, end))


# ---------- operations assistant (rule-based) ----------
HELP = ("I can answer: “current PUE for DC-A”, “health of DC-B”, “highest-risk equipment”, “open alerts”, "
        "“explain incident #12”, “status of CRAC-02”, “suggest maintenance for CRAC-04”.")


@router.post("/assistant")
async def assistant(body: AssistantIn, _: dict = Depends(staff)):
    """Rule-based answer (also the fallback and the lookup step for the AI assistant)."""
    return await rule_answer(body.message)


async def rule_answer(message: str) -> dict:
    q = message.strip()
    ql = q.lower()
    facs = await db.facilities.find({}, P).to_list(100)
    fac = next((f for f in facs if f["code"].lower() in ql or f["code"].lower().replace("-", "") in ql.replace("-", "").replace(" ", "")), None)
    tag_m = re.search(r"\b(crac|ups|pdu|srv|rack)[\s-]?([a-z]?\d{1,3})\b", ql)
    eq = None
    if tag_m:
        pref, num = tag_m.group(1).upper(), tag_m.group(2).upper()
        cands = [f"{pref}-{num}", f"{pref}-{num.zfill(2)}" if num.isdigit() else f"{pref}-{num[0]}{num[1:].zfill(2)}"]
        eq = await db.equipment.find_one({"tag": {"$in": cands}}, P)
    inc_m = re.search(r"incident\s*#?\s*(\d+)|#(\d+)", ql)
    sources: list[str] = []

    if re.search(r"\b(manual|sop|procedure|steps|how (do|to|should))\b", ql):
        hits = await kb.search(q, limit=3)
        if hits:
            cites = "\n".join(f"[{i + 1}] {h['title']}, {h['location']}: “{h['snippet']}”" for i, h in enumerate(hits))
            return {"answer": "From your manuals and SOPs (matching passages, not a generated answer):\n" + cites,
                    "sources": ["/knowledge"], "answered": True, "citations": hits}
    if inc_m:
        n = int(inc_m.group(1) or inc_m.group(2))
        inc = await db.incidents.find_one({"number": n}, P)
        if not inc:
            return {"answer": f"I couldn't find incident #{n}.", "sources": [], "answered": False}
        lines = [f"Incident #{n}: {inc['title']} — {inc['severity']}, status {inc['status'].replace('_', ' ')}."]
        for c in inc["root_causes"][:3]:
            ev = "; ".join(f"{x['tag']} {x['label'].lower()} {x['current']}{x['unit']} vs {x['normal']} normal" for x in c["evidence"][:2])
            lines.append(f"• {c['label']} — {c['confidence']}% confidence" + (f" (evidence: {ev})" if ev else ""))
        recs = await db.recommendations.find({"incident_id": inc["id"], "status": {"$ne": "superseded"}}, P).to_list(10)
        if recs:
            lines.append("Recommended: " + "; ".join(f"[{r['priority']}] {r['action']} ({r['status']})" for r in recs))
        return {"answer": "\n".join(lines), "sources": [f"/incidents/{inc['id']}"], "answered": True}

    if "pue" in ql:
        targets = [fac] if fac else facs
        parts = []
        for f in targets:
            r = await db.facility_readings.find_one({"facility_id": f["id"]}, P, sort=[("ts", -1)])
            if r:
                parts.append(f"{f['code']}: PUE {r['pue']:.2f} (total {r['total_kw']:.0f} kW ÷ IT {r['it_kw']:.0f} kW)")
        return {"answer": "Current PUE — " + "; ".join(parts) + ". Readings are synthetic demo data.", "sources": ["/"], "answered": bool(parts)}

    if eq and ("maint" in ql or "suggest" in ql):
        hist = await db.work_orders.find({"equipment_id": eq["id"]}, P).sort("scheduled_for", -1).limit(3).to_list(3)
        key = {"crac": "cooling_loss", "ups": "ups_battery", "pdu": "pdu_overload", "server": "server_thermal", "rack": "hot_spot"}[eq["type"]]
        tips = [a.format(tag=eq["tag"]) for a, p, _e, _h in RECS[key]]
        last = next((w for w in hist if w["status"] == "completed"), None)
        nxt = next((w for w in hist if w["status"] == "scheduled"), None)
        ans = (f"{eq['tag']} health is {eq.get('health', 100)} ({eq.get('status', 'ok').upper()}). Suggested maintenance:\n• " + "\n• ".join(tips)
               + (f"\nLast completed: {last['title']} on {last['scheduled_for'][:10]}." if last else ""))
        if not last:
            ans += "\nNo completed maintenance on record."
        if nxt:
            ans += f"\nNext scheduled: {nxt['title']} on {nxt['scheduled_for'][:10]}."
        return {"answer": ans, "sources": [f"/equipment/{eq['id']}"], "answered": True}

    if eq:
        vals = ", ".join(f"{METRICS[m]['label']} {v} {METRICS[m]['unit']}" for m, v in (eq.get("last") or {}).items())
        return {"answer": f"{eq['tag']} ({TYPE_LABELS[eq['type']]}): health {eq.get('health', 100)}, risk {eq.get('risk_level', 'low')}, "
                          f"status {eq.get('status', 'ok').upper()}. Latest readings: {vals or 'none yet'}.",
                "sources": [f"/equipment/{eq['id']}"], "answered": True}

    if "risk" in ql:
        qf = {"facility_id": fac["id"]} if fac else {}
        top = await db.equipment.find(qf, P).sort("health", 1).limit(5).to_list(5)
        return {"answer": "Highest-risk equipment:\n" + "\n".join(f"• {e['tag']} — health {e.get('health')}, risk {e.get('risk_level')}" for e in top),
                "sources": [f"/equipment/{top[0]['id']}"] if top else [], "answered": bool(top)}

    if "alert" in ql:
        qf: dict = {"status": {"$ne": "cleared"}}
        if fac:
            qf["facility_id"] = fac["id"]
        rows = await db.alerts.find(qf, P).sort("updated_at", -1).to_list(200)
        crit = [a for a in rows if a["severity"] == "critical"]
        ans = f"{len(rows)} open alerts ({len(crit)} critical)" + (f" in {fac['code']}" if fac else "") + "."
        if rows:
            ans += "\n" + "\n".join(f"• [{a['severity']}] {a['message']}" for a in rows[:5])
        return {"answer": ans, "sources": ["/incidents"], "answered": True}

    if "health" in ql or "score" in ql or "status" in ql:
        targets = [fac] if fac else facs
        ths = await load_thresholds()
        parts = []
        for f in targets:
            s = await facility_scores(f["id"], ths)
            parts.append(f"{f['code']}: health {s['overall']} (cooling {s['cooling']['score']}, power {s['power']['score']}, environment {s['environment']['score']})")
        return {"answer": "\n".join(parts), "sources": ["/"], "answered": True}

    if ql in ("help", "hi", "hello") or "what can you" in ql:
        return {"answer": HELP, "sources": [], "answered": True}
    hits = await kb.search(q, limit=3)
    if hits:
        cites = "\n".join(f"[{i + 1}] {h['title']}, {h['location']}: “{h['snippet']}”" for i, h in enumerate(hits))
        return {"answer": "From your manuals and SOPs (matching passages, not a generated answer):\n" + cites,
                "sources": ["/knowledge"], "answered": True, "citations": hits}
    sources.append("help")
    return {"answer": "I don't have a reliable answer for that, and no uploaded manual matches it, so I won't guess. " + HELP,
            "sources": [], "answered": False}
