"""Energy & carbon analytics from the simulated facility meters (facility_readings).
Daily kWh = average kW over the day x 24, so mixed sampling (hourly history + 15 s live ticks) weighs evenly."""

from datetime import timedelta

from lib.db import db
from lib.util import iso, now, parse

DEFAULT_CARBON = 0.4   # kg CO2e per kWh (grid average, editable per facility)
DEFAULT_PRICE = 0.12   # USD per kWh


def _fit(ys: list[float]) -> tuple[float, float]:
    """Least-squares line y = a + b*x over x = 0..n-1."""
    n = len(ys)
    if n < 2:
        return (ys[0] if ys else 0.0), 0.0
    mx, my = (n - 1) / 2, sum(ys) / n
    sxx = sum((x - mx) ** 2 for x in range(n))
    b = sum((x - mx) * (y - my) for x, y in enumerate(ys)) / sxx if sxx else 0.0
    return my - b * mx, b


async def facility_energy(f: dict, days: int, forecast_days: int = 14) -> dict:
    today = iso()[:10]  # complete days only: today's partial day would read as a false drop
    start = iso(now() - timedelta(days=days))[:10]
    pipeline = [{"$match": {"facility_id": f["id"], "ts": {"$gte": start, "$lt": today}}},
                {"$group": {"_id": {"$substr": ["$ts", 0, 10]}, "total": {"$avg": "$total_kw"}, "it": {"$avg": "$it_kw"},
                            "pue": {"$avg": "$pue"}}},
                {"$sort": {"_id": 1}}]
    carbon = f.get("carbon_kg_per_kwh") or DEFAULT_CARBON
    price = f.get("energy_price_usd") or DEFAULT_PRICE
    daily = []
    async for r in db.facility_readings.aggregate(pipeline):
        total_kwh, it_kwh = r["total"] * 24, r["it"] * 24
        daily.append({"date": r["_id"], "total_kwh": round(total_kwh, 1), "it_kwh": round(it_kwh, 1),
                      "overhead_kwh": round(total_kwh - it_kwh, 1), "pue": round(r["pue"], 3),
                      "co2_kg": round(total_kwh * carbon, 1), "cost_usd": round(total_kwh * price, 2)})
    a, b = _fit([d["total_kwh"] for d in daily])
    pa, pb = _fit([d["pue"] for d in daily])
    n = len(daily)
    base = parse(daily[-1]["date"] + "T00:00:00+00:00") if daily else now()
    forecast = []
    for k in range(1, forecast_days + 1):
        kwh = max(0.0, a + b * (n - 1 + k))
        forecast.append({"date": iso(base + timedelta(days=k))[:10], "total_kwh": round(kwh, 1),
                         "pue": round(pa + pb * (n - 1 + k), 3), "co2_kg": round(kwh * carbon, 1), "cost_usd": round(kwh * price, 2)})
    tot = sum(d["total_kwh"] for d in daily)
    it = sum(d["it_kwh"] for d in daily)
    return {"facility": {"id": f["id"], "code": f["code"], "name": f["name"]}, "carbon_kg_per_kwh": carbon, "energy_price_usd": price,
            "daily": daily, "forecast": forecast,
            "totals": {"total_kwh": round(tot, 1), "it_kwh": round(it, 1), "overhead_kwh": round(tot - it, 1),
                       "co2_tonnes": round(tot * carbon / 1000, 2), "cost_usd": round(tot * price, 2),
                       "avg_pue": round(sum(d["pue"] for d in daily) / len(daily), 3) if daily else 0,
                       "days": len(daily)},
            "trend": {"kwh_per_day_change": round(b, 1), "pue_per_day_change": round(pb, 4),
                      "next_30d_kwh": round(sum(max(0.0, a + b * (n - 1 + k)) for k in range(1, 31)), 0),
                      "next_30d_co2_tonnes": round(sum(max(0.0, a + b * (n - 1 + k)) for k in range(1, 31)) * carbon / 1000, 2)},
            # Savings if overhead fell to a PUE of 1.3 (a common efficient-facility target)
            "savings_at_pue_1_3": {"kwh": round(max(0.0, tot - it * 1.3), 0),
                                   "co2_tonnes": round(max(0.0, tot - it * 1.3) * carbon / 1000, 2),
                                   "cost_usd": round(max(0.0, tot - it * 1.3) * price, 0)}}


async def energy_overview(days: int = 30, facility_id: str | None = None) -> dict:
    q = {"id": facility_id} if facility_id else {}
    facs = await db.facilities.find(q, {"_id": 0}).sort("code", 1).to_list(100)
    return {"days": days, "facilities": [await facility_energy(f, days) for f in facs], "generated_at": iso(), "synthetic": True}
