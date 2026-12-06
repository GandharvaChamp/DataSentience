"""Work order -> vendor email -> SLA flow on incident #8 (SRV-06), continuing from
test_tscheck_approval_rules (which approves the P1 and P2 recommendations). Manager creates a work
order for the vendor, drafts/edits/sends the vendor email (real Emergent-managed send to the Resend
test inbox), and the incident moves to waiting_vendor with an SLA due date. Operator is blocked from
sending. Logging a reply moves the incident back to investigating.
"""
from datetime import timedelta

import pytest

def _servercare_vendor_id(client, h):
    vendors = client.get("/vendors", headers=h).json()
    v = next((v for v in vendors if v["name"] == "ServerCare Hardware"), None)
    assert v is not None, "ServerCare Hardware vendor not found (reseed changed vendor list?)"
    return v["id"]


def _incident_8(client, h):
    incs = client.get("/incidents", headers=h).json()
    inc8 = next((i for i in incs if i["number"] == 8), None)
    assert inc8 is not None, "incident #8 not found (deleted?)"
    detail = client.get(f"/incidents/{inc8['id']}", headers=h).json()
    return inc8, detail


def _approved_p1(detail):
    return next((r for r in detail["recommendations"] if r["priority"] == "P1" and r["status"] == "approved"), None)


@pytest.fixture
def created_work_order(client, auth_tokens):
    manager_h = {"Authorization": f"Bearer {auth_tokens['manager']['token']}"}
    servercare_vendor_id = _servercare_vendor_id(client, manager_h)
    inc8, detail = _incident_8(client, manager_h)
    p1 = _approved_p1(detail)
    if not p1:
        pytest.skip("P1 recommendation on incident #8 is not approved yet — run test_tscheck_approval_rules first")
    if p1.get("work_order_id"):
        wo = client.get("/work-orders", params={"facility_id": inc8["facility_id"]}, headers=manager_h).json()
        existing = next((w for w in wo if w["id"] == p1["work_order_id"]), None)
        return inc8, existing
    equipment_id = detail["equipment"][0]["id"]
    sched = __import__("datetime").datetime.now(__import__("datetime").timezone.utc) + timedelta(days=1)
    body = {"title": "tscheck-vendor-flow: replace SRV-06 fan module", "equipment_id": equipment_id,
            "incident_id": inc8["id"], "recommendation_id": p1["id"], "kind": "reactive", "priority": "P1",
            "assignee_type": "vendor", "assignee_id": servercare_vendor_id, "scheduled_for": sched.isoformat()}
    r = client.post("/work-orders", json=body, headers=manager_h)
    assert r.status_code == 200, f"create work order failed: {r.status_code} {r.text[:300]}"
    return inc8, r.json()


def test_manager_creates_vendor_work_order(created_work_order):
    inc8, wo = created_work_order
    assert wo["assignee_type"] == "vendor"
    assert wo["facility_id"] == inc8["facility_id"]


def test_draft_edit_send_email_and_operator_blocked(client, auth_tokens, created_work_order):
    manager_h = {"Authorization": f"Bearer {auth_tokens['manager']['token']}"}
    operator_h = {"Authorization": f"Bearer {auth_tokens['operator']['token']}"}
    servercare_vendor_id = _servercare_vendor_id(client, manager_h)
    inc8, wo = created_work_order

    # reuse an existing draft for this incident/vendor if present, else draft one
    existing = client.get(f"/incidents/{inc8['id']}", headers=manager_h).json()
    draft = next((e for e in existing["emails"] if e["status"] == "draft" and e["vendor_id"] == servercare_vendor_id), None)
    if not draft:
        r = client.post(f"/incidents/{inc8['id']}/emails", json={"vendor_id": servercare_vendor_id, "work_order_id": wo["id"]},
                        headers=manager_h)
        assert r.status_code == 200, f"draft email failed: {r.status_code} {r.text[:300]}"
        draft = r.json()
    assert "SRV-06" in draft["body"] or "SRV" in draft["body"]
    assert draft["to"] == "delivered@resend.dev"

    # edit (subject/body ignored fields from request body aside)
    edited = client.put(f"/emails/{draft['id']}", json={"subject": draft["subject"], "body": draft["body"] + "\n\n(tscheck edit)"},
                        headers=manager_h)
    assert edited.status_code == 200, edited.text[:300]
    assert "(tscheck edit)" in edited.json()["body"]

    # operator cannot send -> 403, no email sent, no recipient override possible
    blocked = client.post(f"/emails/{draft['id']}/send", headers=operator_h)
    assert blocked.status_code == 403, f"operator send should be 403, got {blocked.status_code}: {blocked.text[:200]}"

    already = client.get(f"/incidents/{inc8['id']}", headers=manager_h).json()
    this_email = next(e for e in already["emails"] if e["id"] == draft["id"])
    if this_email["status"] == "sent":
        pytest.skip("email already sent by a prior run of this check")

    sent = client.post(f"/emails/{draft['id']}/send", headers=manager_h)
    assert sent.status_code == 200, f"manager send failed: {sent.status_code} {sent.text[:300]}"
    sent_body = sent.json()
    assert sent_body["status"] == "sent"
    assert sent_body.get("sla_due"), "expected sla_due to be set on send"

    inc_after = client.get(f"/incidents/{inc8['id']}", headers=manager_h).json()["incident"]
    assert inc_after["status"] == "waiting_vendor", f"expected waiting_vendor, got {inc_after['status']}"
    assert inc_after.get("sla_due")

    # log a reply -> back to investigating
    reply = client.post(f"/emails/{draft['id']}/reply", json={"note": "tscheck: vendor confirmed dispatch"}, headers=manager_h)
    assert reply.status_code == 200, reply.text[:300]
    inc_after2 = client.get(f"/incidents/{inc8['id']}", headers=manager_h).json()["incident"]
    assert inc_after2["status"] == "investigating", f"expected investigating after reply, got {inc_after2['status']}"
