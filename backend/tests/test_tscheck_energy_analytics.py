"""Energy & carbon analytics page data + role restriction.

GET /api/energy (admin/manager only per criterion) returns both facilities with MWh-grade
metrics, a daily IT-vs-overhead series and a forecast; the day-range selector changes the
window; only complete days are charted and the forecast starts after the last complete day.
Role restriction: technician AND operator must get 403.
"""
from datetime import datetime, timedelta, timezone


def test_energy_returns_both_facilities_with_forecast(client, manager_h):
    r = client.get("/energy", params={"days": 14}, headers=manager_h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["days"] == 14
    codes = {f["facility"]["code"] for f in body["facilities"]}
    assert codes == {"DC-A", "DC-B"}, f"expected both facilities, got {codes}"
    for f in body["facilities"]:
        assert len(f["daily"]) == 14, f"expected 14 daily rows, got {len(f['daily'])}"
        for day in f["daily"]:
            assert "it_kwh" in day and "overhead_kwh" in day and "pue" in day and "co2_kg" in day and "cost_usd" in day
        assert f.get("forecast"), "no forecast series returned"
        last_complete_day = f["daily"][-1]["date"]
        first_forecast_day = f["forecast"][0]["date"]
        last_dt = datetime.strptime(last_complete_day, "%Y-%m-%d")
        fc_dt = datetime.strptime(first_forecast_day, "%Y-%m-%d")
        assert fc_dt == last_dt + timedelta(days=1), (
            f"forecast should start the day after the last complete day: last={last_complete_day} forecast_first={first_forecast_day}")
        today_str = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        assert today_str not in {d["date"] for d in f["daily"]}, "today (incomplete day) should not be charted"


def test_energy_day_range_selector_changes_window(client, manager_h):
    r7 = client.get("/energy", params={"days": 7}, headers=manager_h)
    r30 = client.get("/energy", params={"days": 30}, headers=manager_h)
    assert r7.status_code == 200 and r30.status_code == 200
    d7 = r7.json()["facilities"][0]["daily"]
    d30 = r30.json()["facilities"][0]["daily"]
    assert len(d7) == 7
    assert len(d30) == 30
    assert d7 != d30


def test_energy_forbidden_for_technician_and_operator(client, technician_h, operator_h):
    r_tech = client.get("/energy", headers=technician_h)
    assert r_tech.status_code == 403, f"technician should get 403, got {r_tech.status_code}: {r_tech.text[:200]}"
    r_op = client.get("/energy", headers=operator_h)
    assert r_op.status_code == 403, f"operator should get 403, got {r_op.status_code}: {r_op.text[:200]}"


def test_energy_allowed_for_manager_and_admin(client, manager_h, admin_h):
    assert client.get("/energy", headers=manager_h).status_code == 200
    assert client.get("/energy", headers=admin_h).status_code == 200
