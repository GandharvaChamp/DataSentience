"""Scheduled report emails: manager can create/list/remove a schedule; removal is a soft
delete (row retained with deleted flag, disappears from the list); validation rejects empty
recipients/kinds."""
import httpx


def test_schedule_create_list_softdelete(client, manager_h, auth_tokens):
    manager_uid = auth_tokens["manager"]["user_id"]
    created = client.post("/report-schedules", headers=manager_h, json={
        "name": "tscheck-schedule-create-list-softdelete",
        "frequency": "weekly", "weekday": 2, "hour": 9,
        "recipient_ids": [manager_uid], "kinds": ["incidents", "pue"],
    })
    assert created.status_code == 200, created.text
    sched = created.json()
    sid = sched["id"]
    assert sched["name"] == "tscheck-schedule-create-list-softdelete"

    listed = client.get("/report-schedules", headers=manager_h).json()
    ids = [s["id"] for s in listed["schedules"]]
    assert sid in ids, "created schedule not present in list"

    deleted = client.delete(f"/report-schedules/{sid}", headers=manager_h)
    assert deleted.status_code == 200, deleted.text

    listed_after = client.get("/report-schedules", headers=manager_h).json()
    ids_after = [s["id"] for s in listed_after["schedules"]]
    assert sid not in ids_after, "soft-deleted schedule still appears in list"

    # Soft delete: the row must still exist in the DB with a deleted flag, not hard-deleted.
    import asyncio
    from lib.db import db

    async def _fetch():
        return await db.report_schedules.find_one({"id": sid})

    doc = asyncio.get_event_loop().run_until_complete(_fetch())
    assert doc is not None, "schedule row was hard-deleted instead of soft-deleted"
    assert doc.get("deleted") is True, f"expected deleted flag set, got {doc}"


def test_schedule_validation_rejects_empty_recipients_and_kinds(client, manager_h, auth_tokens):
    manager_uid = auth_tokens["manager"]["user_id"]
    no_recipients = client.post("/report-schedules", headers=manager_h, json={
        "name": "tscheck-schedule-bad-1", "frequency": "weekly", "recipient_ids": [], "kinds": ["incidents"],
    })
    assert no_recipients.status_code in (400, 422), no_recipients.text

    no_kinds = client.post("/report-schedules", headers=manager_h, json={
        "name": "tscheck-schedule-bad-2", "frequency": "weekly", "recipient_ids": [manager_uid], "kinds": [],
    })
    assert no_kinds.status_code in (400, 422), no_kinds.text
