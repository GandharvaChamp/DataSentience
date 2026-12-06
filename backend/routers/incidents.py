from datetime import timedelta
from html import escape

from fastapi import APIRouter, Depends, HTTPException

import logging

from emailer import EMAIL_FROM_NAME, send_email
from lib import ai
from lib.auth import APPROVERS, STAFF, require_role
from lib.catalog import METRICS
from lib.db import db
from lib.engine import open_incident
from lib.util import audit, iso, new_id, now, parse, timeline
from models.schemas import DecisionIn, DraftIn, EmailEditIn, ReplyIn, ResolveIn, StatusIn

router = APIRouter()
logger = logging.getLogger("incidents")
P = {"_id": 0}
staff = require_role(*STAFF)


async def _codes() -> dict:
    return {f["id"]: f["code"] async for f in db.facilities.find({}, {"id": 1, "code": 1})}


# ---------- alerts ----------
@router.get("/alerts")
async def list_alerts(facility_id: str | None = None, status: str = "active", _: dict = Depends(staff)):
    q: dict = {"status": {"$ne": "cleared"}} if status == "active" else {}
    if facility_id:
        q["facility_id"] = facility_id
    codes = await _codes()
    rows = await db.alerts.find(q, P).sort("updated_at", -1).limit(300).to_list(300)
    return [{**a, "facility_code": codes.get(a["facility_id"], "")} for a in rows]


@router.post("/alerts/{aid}/acknowledge")
async def ack_alert(aid: str, member: dict = Depends(staff)):
    a = await db.alerts.find_one({"id": aid}, P)
    if not a:
        raise HTTPException(404, "Not found")
    await db.alerts.update_one({"id": aid}, {"$set": {"status": "acknowledged", "acknowledged_by": member.get("name")}})
    await audit(member, "alert_acknowledged", a["equipment_tag"], a["message"])
    return {"ok": True}


@router.post("/alerts/{aid}/incident")
async def incident_from_alert(aid: str, member: dict = Depends(staff)):
    a = await db.alerts.find_one({"id": aid}, P)
    if not a:
        raise HTTPException(404, "Not found")
    if a.get("incident_id"):
        return await db.incidents.find_one({"id": a["incident_id"]}, P)
    eq_map = {e["id"]: e async for e in db.equipment.find({"facility_id": a["facility_id"]}, P)}
    inc = await open_incident([a], eq_map, opened_by=member.get("name") or "operator")
    await audit(member, "incident_opened", f"#{inc['number']}", a["message"])
    return await db.incidents.find_one({"id": inc["id"]}, P)


# ---------- incidents ----------
@router.get("/incidents")
async def list_incidents(facility_id: str | None = None, status: str | None = None, _: dict = Depends(staff)):
    q: dict = {}
    if facility_id:
        q["facility_id"] = facility_id
    if status == "active":
        q["status"] = {"$ne": "resolved"}
    elif status:
        q["status"] = status
    codes = await _codes()
    rows = await db.incidents.find(q, {**P, "analysis_steps": 0}).sort("created_at", -1).limit(300).to_list(300)
    return [{**i, "facility_code": codes.get(i["facility_id"], "")} for i in rows]


async def _incident(iid: str) -> dict:
    inc = await db.incidents.find_one({"id": iid}, P)
    if not inc:
        raise HTTPException(404, "Not found")
    return inc


@router.get("/incidents/{iid}")
async def get_incident(iid: str, _: dict = Depends(staff)):
    inc = await _incident(iid)
    eqs = await db.equipment.find({"id": {"$in": inc["equipment_ids"]}}, {**P, "baseline": 0}).to_list(100)
    alerts = await db.alerts.find({"id": {"$in": inc["alert_ids"]}}, P).sort("created_at", 1).to_list(500)
    recs = await db.recommendations.find({"incident_id": iid, "status": {"$ne": "superseded"}}, P).sort("priority", 1).to_list(50)
    wos = await db.work_orders.find({"incident_id": iid}, P).sort("created_at", 1).to_list(50)
    emails = await db.vendor_emails.find({"incident_id": iid}, P).sort("created_at", -1).to_list(50)
    fac = await db.facilities.find_one({"id": inc["facility_id"]}, P)
    return {"incident": inc, "facility": fac, "equipment": eqs, "alerts": alerts, "recommendations": recs,
            "work_orders": wos, "emails": emails, "sla_overdue": bool(inc.get("sla_due") and inc["status"] == "waiting_vendor"
                                                                    and parse(inc["sla_due"]) < now())}


@router.get("/incidents/{iid}/timeline")
async def get_timeline(iid: str, _: dict = Depends(staff)):
    await _incident(iid)
    return await db.timeline.find({"incident_id": iid}, P).sort("ts", 1).to_list(1000)


@router.post("/incidents/{iid}/status")
async def set_status(iid: str, body: StatusIn, member: dict = Depends(staff)):
    inc = await _incident(iid)
    if inc["status"] == "resolved":
        raise HTTPException(409, "Incident is already resolved")
    await db.incidents.update_one({"id": iid}, {"$set": {"status": body.status, "updated_at": iso()}})
    await timeline(iid, "status", f"Status set to {body.status.replace('_', ' ')}", f"By {member.get('name')}")
    return {"ok": True}


@router.post("/incidents/{iid}/resolve")
async def resolve(iid: str, body: ResolveIn, member: dict = Depends(staff)):
    inc = await _incident(iid)
    if inc["status"] == "resolved":
        raise HTTPException(409, "Incident is already resolved")
    top = inc["root_causes"][0]["label"] if inc["root_causes"] else "Unknown"
    if not body.confirmed and not (body.actual_cause or "").strip():
        raise HTTPException(400, "Describe the actual cause when correcting the root cause")
    actual = top if body.confirmed else body.actual_cause.strip()
    await db.incidents.update_one({"id": iid}, {"$set": {"status": "resolved", "resolved_at": iso(), "updated_at": iso(),
                                                         "resolution": {"confirmed": body.confirmed, "actual_cause": actual,
                                                                        "note": body.note, "by": member.get("name")}}})
    # The fix is applied: stop the demo faults on the affected equipment and clear its alerts.
    scope = set(inc["equipment_ids"]) | {c["equipment_id"] for c in inc["root_causes"][:1]}
    await db.faults.update_many({"equipment_id": {"$in": list(scope)}, "active": True}, {"$set": {"active": False, "ended": iso()}})
    await timeline(iid, "resolved", "Incident resolved",
                   f"Root cause {'confirmed' if body.confirmed else 'corrected'}: {actual}. {body.note}".strip(), {})
    await audit(member, "incident_resolved", f"#{inc['number']}", f"cause {'confirmed' if body.confirmed else 'corrected'}: {actual}")
    return {"ok": True}


# ---------- AI explanation (writes text only; the ranking and confidences stay rule-based) ----------
EXPLAIN_SYSTEM = ai.GROUNDING + (
    " Explain an incident's likely root cause to data-center operators in plain, specific language. "
    "Return ONLY a JSON object with keys: summary (3-5 sentences: what happened, where, how severe, current status), "
    "why_top_cause (2-4 sentences tying the top cause to its evidence readings vs normal and to the dependency chain), "
    "alternatives (1-3 sentences on why the other candidate causes rank lower), "
    "recommendation_notes (list of {id, why}: one short sentence per recommendation id given, explaining why it helps), "
    "watch_next (1-2 sentences: which readings to watch and what would change the diagnosis).")


def _ctx(inc: dict, fac: dict, eqs: list, alerts: list, recs: list) -> dict:
    return {"incident": {k: inc.get(k) for k in ("number", "title", "severity", "status", "created_at", "sla_due")},
            "facility": {"code": fac.get("code"), "name": fac.get("name"), "location": fac.get("location")},
            "equipment": [{"tag": e["tag"], "type": e["type"], "name": e["name"], "model": e.get("model"), "status": e.get("status"),
                           "health": e.get("health"), "latest_readings": e.get("last")} for e in eqs],
            "alerts": [{"message": a["message"], "severity": a["severity"], "status": a["status"]} for a in alerts[:12]],
            "ranked_causes": [{"label": c["label"], "confidence_pct": c["confidence"], "evidence": c["evidence"]} for c in inc["root_causes"]],
            "analysis_steps": [{"title": st["title"], "detail": st["detail"]} for st in inc.get("analysis_steps") or []],
            "recommendations": [{"id": r["id"], "action": r["action"], "priority": r["priority"], "effort": r["effort"],
                                 "status": r["status"]} for r in recs]}


@router.post("/incidents/{iid}/ai-explanation")
async def ai_explanation(iid: str, member: dict = Depends(staff)):
    inc = await _incident(iid)
    if not inc["root_causes"]:
        raise HTTPException(409, "The analysis has not ranked any causes yet")
    fac = await db.facilities.find_one({"id": inc["facility_id"]}, P) or {}
    eqs = await db.equipment.find({"id": {"$in": inc["equipment_ids"]}}, {**P, "baseline": 0}).to_list(50)
    alerts = await db.alerts.find({"id": {"$in": inc["alert_ids"]}}, P).sort("created_at", 1).to_list(50)
    recs = await db.recommendations.find({"incident_id": iid, "status": {"$ne": "superseded"}}, P).sort("priority", 1).to_list(20)
    try:
        out = await ai.complete_json(EXPLAIN_SYSTEM, "Context:\n" + ai.dumps(_ctx(inc, fac, eqs, alerts, recs)))
    except Exception as e:
        logger.warning("AI explanation failed: %s", e)
        raise HTTPException(503, "The AI explanation is unavailable right now. The rule-based analysis below is unaffected.")
    notes = {n.get("id"): str(n.get("why", ""))[:400] for n in out.get("recommendation_notes") or [] if isinstance(n, dict)}
    expl = {k: str(out.get(k) or "")[:2000] for k in ("summary", "why_top_cause", "alternatives", "watch_next")}
    expl.update(model=ai.model_name(), generated_at=iso(), by=member.get("name"), analysis_at=inc.get("analysis_at"),
                top_cause=inc["root_causes"][0]["label"])
    await db.incidents.update_one({"id": iid}, {"$set": {"ai_explanation": expl}})
    for r in recs:
        if notes.get(r["id"]):
            await db.recommendations.update_one({"id": r["id"]}, {"$set": {"ai_note": notes[r["id"]]}})
    await timeline(iid, "ai_explanation", "AI explanation written", f"{ai.model_name()} · requested by {member.get('name')}")
    return expl


# ---------- recommendations ----------
@router.post("/recommendations/{rid}/decide")
async def decide(rid: str, body: DecisionIn, member: dict = Depends(staff)):
    rec = await db.recommendations.find_one({"id": rid}, P)
    if not rec:
        raise HTTPException(404, "Not found")
    if rec["status"] != "pending":
        raise HTTPException(409, "Already decided")
    if rec["critical"] and member["role"] not in APPROVERS:
        raise HTTPException(403, "Critical recommendations need a Facility Manager or Administrator")
    if body.decision == "reject" and not (body.reason or "").strip():
        raise HTTPException(400, "A reason is required to reject")
    status = "approved" if body.decision == "approve" else "rejected"
    await db.recommendations.update_one({"id": rid}, {"$set": {"status": status, "decided_by": member.get("name"),
                                                               "decided_at": iso(), "reason": body.reason}})
    await timeline(rec["incident_id"], "decision", f"Recommendation {status}: {rec['action']}",
                   f"By {member.get('name')}" + (f" — {body.reason}" if body.reason else ""))
    await audit(member, f"recommendation_{status}", rec["equipment_tag"], rec["action"] + (f" | {body.reason}" if body.reason else ""))
    await db.incidents.update_one({"id": rec["incident_id"], "status": "open"}, {"$set": {"status": "investigating"}})
    return {**rec, "status": status}


# ---------- vendor emails ----------
def _render_body(inc: dict, fac: dict, vendor: dict, eqs: list, alerts: list, recs: list, wo: dict | None, sender: str) -> str:
    cause = inc["root_causes"][0] if inc["root_causes"] else None
    lines = [f"Hello {vendor.get('contact_name') or vendor['name']},", "",
             f"We are requesting service for incident #{inc['number']} at {fac['name']} ({fac.get('location', '')}).", "",
             "Equipment:"]
    lines += [f"  - {e['tag']} · {e['name']} ({e.get('model', '')})" for e in eqs]
    lines += ["", "Symptoms observed:"]
    lines += [f"  - {a['message']}" for a in alerts[:6]] or ["  - See attached readings"]
    if cause:
        lines += ["", f"Likely root cause ({cause['confidence']}% confidence): {cause['label']}"]
    lines += ["", "Requested action:"]
    lines += [f"  - {r['action']}" for r in recs] or ["  - On-site inspection and repair"]
    if wo:
        lines += ["", f"Work order: WO-{wo['number']} scheduled for {wo['scheduled_for'][:16].replace('T', ' ')} UTC"]
    lines += ["", f"Per our agreement, please respond within {vendor.get('sla_hours', 8)} hours.", "",
              "Thank you,", sender, f"{fac['name']} operations"]
    return "\n".join(lines)


EMAIL_SYSTEM = ai.GROUNDING + (
    " Write a clear, courteous service-request email from the data-center operations team to an equipment vendor. "
    "Plain text only (no markdown, no links, no attachments mentioned). Never ask for passwords, payment or account details. "
    "Include: greeting by contact name, incident number and facility, affected equipment (tag, name, model), observed symptoms, "
    "likely root cause with its confidence %, the approved actions requested, the work order and schedule if given, "
    "the response time expected (SLA hours), and a sign-off with the sender name and facility operations team. "
    "Return ONLY a JSON object: {\"subject\": string under 120 chars, \"body\": string}.")


async def _ai_email(inc, fac, vendor, eqs, alerts, recs, wo, sender) -> tuple[str, str]:
    ctx = {"vendor": {"name": vendor["name"], "contact_name": vendor.get("contact_name"), "sla_hours": vendor.get("sla_hours", 8)},
           "incident": {"number": inc["number"], "title": inc["title"], "severity": inc["severity"]},
           "facility": {"code": fac["code"], "name": fac["name"], "location": fac.get("location")},
           "equipment": [{"tag": e["tag"], "name": e["name"], "model": e.get("model")} for e in eqs],
           "symptoms": [a["message"] for a in alerts[:8]],
           "likely_cause": ({"label": inc["root_causes"][0]["label"], "confidence_pct": inc["root_causes"][0]["confidence"]}
                            if inc["root_causes"] else None),
           "approved_actions": [r["action"] for r in recs],
           "work_order": ({"number": f"WO-{wo['number']}", "scheduled_for_utc": wo["scheduled_for"][:16].replace("T", " ")} if wo else None),
           "sender": sender}
    out = await ai.complete_json(EMAIL_SYSTEM, "Context:\n" + ai.dumps(ctx))
    subject, text = str(out.get("subject") or "").strip()[:200], str(out.get("body") or "").strip()[:8000]
    if not subject or not text:
        raise ValueError("empty AI draft")
    return subject, text


@router.post("/incidents/{iid}/emails")
async def draft_email(iid: str, body: DraftIn, member: dict = Depends(staff)):
    inc = await _incident(iid)
    vendor = await db.vendors.find_one({"id": body.vendor_id}, P)
    if not vendor:
        raise HTTPException(404, "Vendor not found")
    recs = await db.recommendations.find({"incident_id": iid, "status": "approved"}, P).to_list(50)
    if not recs:
        raise HTTPException(409, "Approve at least one recommendation before contacting a vendor")
    fac = await db.facilities.find_one({"id": inc["facility_id"]}, P)
    eqs = await db.equipment.find({"id": {"$in": inc["equipment_ids"]}}, P).to_list(50)
    alerts = await db.alerts.find({"id": {"$in": inc["alert_ids"]}}, P).sort("created_at", 1).to_list(50)
    wo = await db.work_orders.find_one({"id": body.work_order_id, "incident_id": iid}, P) if body.work_order_id else None
    main_tag = eqs[0]["tag"] if eqs else "equipment"
    sender = member.get("name") or member.get("email", "")
    subject = f"Service request: {main_tag} — Incident #{inc['number']} ({fac['code']})"
    text = _render_body(inc, fac, vendor, eqs, alerts, recs, wo, sender)
    ai_written, ai_note = False, None
    if body.use_ai and ai.enabled():
        try:
            subject, text = await _ai_email(inc, fac, vendor, eqs, alerts, recs, wo, sender)
            ai_written = True
        except Exception as e:  # the fixed template is always there to fall back on
            logger.warning("AI email draft failed: %s", e)
            ai_note = "The AI draft was unavailable, so the standard template was used."
    doc = {"id": new_id(), "incident_id": iid, "incident_number": inc["number"], "vendor_id": vendor["id"],
           "vendor_name": vendor["name"], "to": vendor["email"], "work_order_id": wo["id"] if wo else None,
           "subject": subject, "body": text, "ai_written": ai_written, "ai_model": ai.model_name() if ai_written else None,
           "ai_note": ai_note, "status": "draft", "created_by": member.get("name"), "created_at": iso(), "sent_at": None, "sla_due": None,
           "replies": []}
    await db.vendor_emails.insert_one(dict(doc))
    await timeline(iid, "email_drafted", f"Vendor email drafted for {vendor['name']}",
                   f"By {member.get('name')}" + (f" · written by AI ({ai.model_name()})" if ai_written else " · standard template"))
    return doc


async def _email(eid: str) -> dict:
    em = await db.vendor_emails.find_one({"id": eid}, P)
    if not em:
        raise HTTPException(404, "Not found")
    return em


@router.put("/emails/{eid}")
async def edit_email(eid: str, body: EmailEditIn, member: dict = Depends(staff)):
    em = await _email(eid)
    if em["status"] != "draft":
        raise HTTPException(409, "Only drafts can be edited")
    await db.vendor_emails.update_one({"id": eid}, {"$set": {"subject": body.subject, "body": body.body, "edited_by": member.get("name")}})
    return {**em, "subject": body.subject, "body": body.body}


@router.post("/emails/{eid}/send")
async def send_vendor_email(eid: str, member: dict = Depends(require_role(*APPROVERS))):
    em = await _email(eid)
    if em["status"] != "draft":
        raise HTTPException(409, "Already sent")
    vendor = await db.vendors.find_one({"id": em["vendor_id"]}, P)
    if not vendor:
        raise HTTPException(404, "Vendor not found")
    paragraphs = "".join(f'<p style="margin:0 0 4px 0;white-space:pre-wrap">{escape(line) or "&nbsp;"}</p>' for line in em["body"].split("\n"))
    html = ('<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td style="padding:24px;'
            'font-family:Arial,sans-serif;font-size:14px;color:#111827">'
            f'{paragraphs}<hr style="border:none;border-top:1px solid #e5e7eb;margin:20px 0"/>'
            f'<p style="font-size:12px;color:#6b7280;margin:0">Sent by {escape(EMAIL_FROM_NAME)} on behalf of '
            f'{escape(member.get("name") or "")}. Reply to this email to reach the operations team. '
            'We never ask for passwords or payment details by email.</p></td></tr></table>')
    provider_id = await send_email(to=[vendor["email"]], subject=em["subject"], html=html, reply_to=member.get("email") or None,
                                   idempotency_key=f"vendor-email-{eid}")
    sent = now()
    sla_due = iso(sent + timedelta(hours=vendor.get("sla_hours", 8)))
    await db.vendor_emails.update_one({"id": eid}, {"$set": {"status": "sent", "sent_at": iso(sent), "sla_due": sla_due,
                                                             "sent_by": member.get("name"), "provider_id": provider_id,
                                                             "to": vendor["email"]}})
    await db.incidents.update_one({"id": em["incident_id"]}, {"$set": {"status": "waiting_vendor", "sla_due": sla_due, "updated_at": iso()}})
    await timeline(em["incident_id"], "email_sent", f"Email sent to {vendor['name']}",
                   f"To {vendor['email']} by {member.get('name')}. SLA due {sla_due[:16].replace('T', ' ')} UTC")
    await audit(member, "vendor_email_sent", vendor["name"], em["subject"])
    return {**em, "status": "sent", "sent_at": iso(sent), "sla_due": sla_due, "sent_by": member.get("name"),
            "provider_id": provider_id, "email_id": provider_id, "to": vendor["email"]}


@router.post("/emails/{eid}/reply")
async def log_reply(eid: str, body: ReplyIn, member: dict = Depends(staff)):
    em = await _email(eid)
    if em["status"] not in ("sent", "replied"):
        raise HTTPException(409, "Send the email before logging a reply")
    reply = {"ts": iso(), "note": body.note, "logged_by": member.get("name")}
    await db.vendor_emails.update_one({"id": eid}, {"$set": {"status": "replied"}, "$push": {"replies": reply}})
    await db.incidents.update_one({"id": em["incident_id"], "status": "waiting_vendor"}, {"$set": {"status": "investigating", "sla_due": None}})
    await timeline(em["incident_id"], "vendor_reply", f"Vendor reply logged ({em['vendor_name']})", body.note)
    await audit(member, "vendor_reply_logged", em["vendor_name"], body.note[:200])
    return {"ok": True}


_ = METRICS
