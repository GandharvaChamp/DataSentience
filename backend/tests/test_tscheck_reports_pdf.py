"""Report PDF export: downloads a non-empty application/pdf for a date range, rejects bad
kinds with 400, and is role-gated (operator -> 403)."""


def test_reports_pdf_downloads_valid_pdf(client, manager_h):
    r = client.get("/reports/pdf", params={"kinds": "incidents,work_orders,pue,energy",
                                            "start": "2026-11-01", "end": "2026-12-01"}, headers=manager_h)
    assert r.status_code == 200, r.text[:300]
    assert r.headers.get("content-type", "").startswith("application/pdf"), r.headers.get("content-type")
    assert len(r.content) > 500, "pdf body looks empty"
    assert r.content[:4] == b"%PDF", "response is not a real PDF"


def test_reports_pdf_bad_kind_returns_400_with_message(client, manager_h):
    r = client.get("/reports/pdf", params={"kinds": "nope"}, headers=manager_h)
    assert r.status_code == 400, r.text
    assert r.json().get("detail"), "no error message on bad kinds"


def test_reports_pdf_forbidden_for_operator(client, operator_h):
    r = client.get("/reports/pdf", params={"kinds": "incidents"}, headers=operator_h)
    assert r.status_code == 403, f"expected 403, got {r.status_code}: {r.text[:200]}"
