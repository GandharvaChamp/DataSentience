"""Vendor escalation email returns the delivery id immediately in the API response."""


def _pick_incident_with_pending_recommendation(client, manager_h):
    incidents = client.get("/incidents", headers=manager_h).json()
    for inc in incidents:
        detail = client.get(f"/incidents/{inc['id']}", headers=manager_h).json()
        for rec in detail["recommendations"]:
            if rec.get("status") == "pending":
                return detail, rec
        if detail["recommendations"] and any(r.get("status") == "approved" for r in detail["recommendations"]):
            return detail, None
    return None, None


def test_vendor_email_send_returns_delivery_id_immediately(client, manager_h):
    detail, rec = _pick_incident_with_pending_recommendation(client, manager_h)
    assert detail is not None, "need at least one incident with recommendations to exercise vendor email flow"

    if rec is not None:
        r = client.post(f"/recommendations/{rec['id']}/decide", headers=manager_h, json={"decision": "approve"})
        assert r.status_code == 200, r.text

    vendors = client.get("/vendors", headers=manager_h).json()
    assert vendors, "no vendors seeded"
    vendor_id = vendors[0]["id"]

    inc_id = detail["incident"]["id"]
    draft = client.post(f"/incidents/{inc_id}/emails", headers=manager_h,
                         json={"vendor_id": vendor_id, "use_ai": False})
    assert draft.status_code == 200, draft.text
    eid = draft.json()["id"]

    sent = client.post(f"/emails/{eid}/send", headers=manager_h)
    assert sent.status_code == 200, sent.text
    body = sent.json()
    delivery_id = body.get("delivery_id") or body.get("email_id") or body.get("provider_id")
    assert delivery_id, f"send response missing a delivery id field: {body}"

    # The same id must appear in the incident's vendor/timeline data on reload.
    reloaded = client.get(f"/incidents/{inc_id}", headers=manager_h).json()
    emails = reloaded["emails"]
    match = next((e for e in emails if e["id"] == eid), None)
    assert match is not None, "sent email not found on reload"
    reloaded_delivery_id = match.get("provider_id") or match.get("email_id")
    assert reloaded_delivery_id == delivery_id, f"delivery id mismatch on reload: {reloaded_delivery_id} vs {delivery_id}"


def test_vendor_email_send_rejected_for_operator(client, operator_h, manager_h):
    incidents = client.get("/incidents", headers=manager_h).json()
    inc_id = incidents[0]["id"]
    # operator cannot even see /emails/{eid}/send permission-gated route; probe with a fake id (403 expected before 404 lookup)
    r = client.post("/emails/non-existent-id/send", headers=operator_h)
    assert r.status_code == 403, r.text
