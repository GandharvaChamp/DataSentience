"""Admin capabilities: change a user's role (audit log entry appears), edit a threshold (audit log
entry), inject a demo fault. Uses a freshly created tscheck- Clerk user for the role-change target so
no seeded/briefing account's role is ever touched.
"""
import json
import os
import urllib.parse
import urllib.request

import pytest
from dotenv import load_dotenv

load_dotenv("/app/backend/.env")
CLERK_SK = os.environ.get("CLERK_SECRET_KEY")


def _clerk(path, body=None, method="POST"):
    req = urllib.request.Request(
        "https://api.clerk.com/v1" + path,
        data=json.dumps(body).encode() if body is not None else None,
        method=method,
        headers={"Authorization": "Bearer " + CLERK_SK, "Content-Type": "application/json", "User-Agent": "emergent-test"},
    )
    return json.load(urllib.request.urlopen(req))


@pytest.fixture
def tscheck_user(client, admin_h):
    """Create (or reuse) a dedicated tscheck- Clerk user with role=operator, visible via /users."""
    if not CLERK_SK:
        pytest.skip("CLERK_SECRET_KEY not available to this test process")
    email = "tscheck-admin-flow+clerk_test@example.com"
    found = _clerk(f"/users?email_address={urllib.parse.quote(email)}", method="GET")
    if found:
        clerk_user = found[0]
    else:
        clerk_user = _clerk("/users", {"email_address": [email], "password": "Tscheck-pass-99999!",
                                       "skip_password_checks": True, "first_name": "Tscheck", "last_name": "Flow"})
    user_id = clerk_user["id"]
    # mirror what the app's own first-sign-in hook does: upsert a `users` doc for this brand-new
    # tscheck fixture account so admin's /users endpoint can see it (this never touches another row)
    from pymongo import MongoClient

    mongo = MongoClient(os.environ["MONGO_URL"])[os.environ["DB_NAME"]]
    mongo.users.update_one(
        {"user_id": user_id},
        {"$set": {"role": "operator", "env": "preview", "email": email, "name": "Tscheck Flow"},
         "$setOnInsert": {"created_at": "2026-01-01T00:00:00+00:00"}},
        upsert=True,
    )
    yield user_id, email


def test_admin_changes_role_and_audit_logged(client, admin_h, tscheck_user):
    user_id, email = tscheck_user
    users = client.get("/users", headers=admin_h).json()["users"]
    target = next((u for u in users if u["user_id"] == user_id), None)
    if target is None:
        pytest.skip(f"tscheck user {email} has not signed in yet so isn't in the app's users collection")
    new_role = "manager" if target["role"] != "manager" else "operator"
    r = client.patch(f"/users/{user_id}/role", json={"role": new_role}, headers=admin_h)
    assert r.status_code == 200, f"role change failed: {r.status_code} {r.text[:300]}"
    assert r.json()["role"] == new_role

    audit = client.get("/audit", params={"limit": 20}, headers=admin_h).json()
    assert any(a["action"] == "role_changed" and email in a.get("target", "") for a in audit), \
        f"expected a role_changed audit entry for {email}, got {[a.get('action') for a in audit[:5]]}"


def test_admin_edits_threshold_and_audit_logged(client, admin_h):
    thresholds = client.get("/thresholds", headers=admin_h).json()
    t = thresholds[0]
    # round-trip: nudge the critical value by 0.01 in the safe direction then restore it
    delta = 0.01 if t["direction"] == "high" else -0.01
    new_critical = round(t["critical"] + delta, 3)
    try:
        r = client.put(f"/thresholds/{t['id']}", json={"warning": t["warning"], "critical": new_critical}, headers=admin_h)
        assert r.status_code == 200, f"threshold edit failed: {r.status_code} {r.text[:300]}"
        assert r.json()["critical"] == new_critical
        audit = client.get("/audit", params={"limit": 20}, headers=admin_h).json()
        assert any(a["action"] == "threshold_changed" for a in audit), "expected a threshold_changed audit entry"
    finally:
        client.put(f"/thresholds/{t['id']}", json={"warning": t["warning"], "critical": t["critical"]}, headers=admin_h)


def test_operator_cannot_edit_threshold(client, admin_h, operator_h):
    thresholds = client.get("/thresholds", headers=admin_h).json()
    t = thresholds[0]
    r = client.put(f"/thresholds/{t['id']}", json={"warning": t["warning"], "critical": t["critical"]}, headers=operator_h)
    assert r.status_code == 403, f"operator editing threshold should be 403, got {r.status_code}: {r.text[:200]}"


def test_admin_injects_demo_fault_and_operator_forbidden(client, admin_h, operator_h):
    equipment = client.get("/equipment", headers=admin_h).json()
    pdus = [e for e in equipment if e["type"] == "pdu"]
    pdu = None
    r = None
    for candidate in pdus:
        r = client.post("/demo/faults", json={"equipment_id": candidate["id"], "kind": "pdu_overload"}, headers=admin_h)
        if r.status_code == 200:
            pdu = candidate
            break
        if r.status_code != 409:
            break
    assert pdu is not None, (
        f"demo fault injection failed on all {len(pdus)} PDUs (likely all already faulted from a prior run): "
        f"{r.status_code if r is not None else 'n/a'} {r.text[:300] if r is not None else ''}"
    )
    assert r.status_code == 200, f"demo fault injection failed: {r.status_code} {r.text[:300]}"
    assert r.json()["kind"] == "pdu_overload"

    forbidden = client.post("/demo/faults", json={"equipment_id": pdu["id"], "kind": "pdu_overload"}, headers=operator_h)
    assert forbidden.status_code == 403, f"operator injecting fault should be 403, got {forbidden.status_code}"
