"""Bulk import from CSV (admin only): preview/validation summary, valid rows imported,
rejected rows reported with reasons, batch listed under import batches; manager gets 403 on
GET /api/import/batches."""
import io


READINGS_CSV_MIXED = (
    "timestamp,equipment_tag,metric,value\n"
    "2026-11-05T09:00:00Z,SRV-06,cpu_temp,69.4\n"
    "2026-11-05T09:00:00Z,tscheck-BOGUS-TAG,cpu_temp,69.4\n"
)

READINGS_CSV_VALID = (
    "timestamp,equipment_tag,metric,value\n"
    "2026-11-05T10:00:00Z,SRV-06,cpu_temp,70.1\n"
)


def _upload(client, headers, csv_text, dry_run):
    files = {"file": ("tscheck_readings.csv", io.BytesIO(csv_text.encode()), "text/csv")}
    return client.post("/import/readings", headers=headers, files=files, data={"dry_run": str(dry_run).lower()})


def test_import_preview_reports_rejected_rows_with_reason(client, admin_h):
    r = _upload(client, admin_h, READINGS_CSV_MIXED, dry_run=True)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["valid"] == 1
    assert body["invalid"] == 1
    assert body["imported"] is False
    bad_row = next(row for row in body["errors"] if row["equipment_tag"] == "tscheck-BOGUS-TAG")
    assert bad_row["errors"], "rejected row should carry a reason"


def test_import_valid_rows_applied_and_listed_in_batches(client, admin_h):
    r = _upload(client, admin_h, READINGS_CSV_VALID, dry_run=False)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["imported"] is True
    batch = body["batch"]
    assert batch["rows"] == 1

    batches = client.get("/import/batches", headers=admin_h).json()
    ids = [b["id"] for b in batches]
    assert batch["id"] in ids, "new batch not listed under import batches"


def test_import_batches_forbidden_for_manager(client, manager_h):
    r = client.get("/import/batches", headers=manager_h)
    assert r.status_code == 403, f"expected 403, got {r.status_code}: {r.text[:200]}"


def test_import_readings_forbidden_for_manager(client, manager_h):
    r = _upload(client, manager_h, READINGS_CSV_VALID, dry_run=True)
    assert r.status_code == 403, f"expected 403, got {r.status_code}: {r.text[:200]}"
