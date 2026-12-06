"""Report data (shared by the JSON report routes, PDF export and scheduled report emails) + PDF rendering."""

import io
from datetime import timedelta

from reportlab.graphics.charts.lineplots import LinePlot
from reportlab.graphics.shapes import Drawing, String
from reportlab.graphics.widgets.markers import makeMarker
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from lib.db import db
from lib.energy import energy_overview
from lib.util import iso, now, parse

KINDS = {"incidents": "Incident summary", "work_orders": "Work-order history", "pue": "PUE trend", "energy": "Energy & carbon"}
P = {"_id": 0}


def date_range(start: str | None, end: str | None) -> tuple[str, str]:
    return start or iso(now() - timedelta(days=30)), end or iso()


async def incidents(s: str, e: str) -> list[dict]:
    codes = {f["id"]: f["code"] async for f in db.facilities.find({}, {"id": 1, "code": 1})}
    rows = await db.incidents.find({"created_at": {"$gte": s, "$lte": e}}, {**P, "analysis_steps": 0}).sort("created_at", -1).to_list(2000)
    out = []
    for i in rows:
        dur = ((parse(i["resolved_at"]) - parse(i["created_at"])).total_seconds() / 3600) if i.get("resolved_at") else None
        out.append({"number": i["number"], "facility": codes.get(i["facility_id"], ""), "title": i["title"], "severity": i["severity"],
                    "status": i["status"], "created_at": i["created_at"], "resolved_at": i.get("resolved_at"),
                    "hours_to_resolve": round(dur, 1) if dur is not None else None,
                    "root_cause": i["root_causes"][0]["label"] if i["root_causes"] else "",
                    "cause_confirmed": (i.get("resolution") or {}).get("confirmed")})
    return out


async def work_orders(s: str, e: str) -> list[dict]:
    rows = await db.work_orders.find({"scheduled_for": {"$gte": s, "$lte": e}}, P).sort("scheduled_for", -1).to_list(2000)
    return [{"number": w["number"], "title": w["title"], "equipment": w["equipment_tag"], "kind": w["kind"], "priority": w["priority"],
             "status": w["status"], "assignee": w["assignee_name"], "scheduled_for": w["scheduled_for"],
             "cost_estimate": w.get("cost_estimate") or 0, "cost_actual": w.get("cost_actual")} for w in rows]


async def pue(s: str, e: str) -> dict:
    facs = await db.facilities.find({}, P).sort("code", 1).to_list(100)
    by_day: dict[str, dict] = {}
    for f in facs:
        pipeline = [{"$match": {"facility_id": f["id"], "ts": {"$gte": s, "$lte": e}}},
                    {"$group": {"_id": {"$substr": ["$ts", 0, 10]}, "pue": {"$avg": "$pue"}}}]
        async for row in db.facility_readings.aggregate(pipeline):
            by_day.setdefault(row["_id"], {"date": row["_id"]})[f["code"]] = round(row["pue"], 3)
    return {"facilities": [f["code"] for f in facs], "rows": sorted(by_day.values(), key=lambda r: r["date"])}


def _days(s: str, e: str) -> int:
    return max(1, min(40, round((parse(e) - parse(s)).total_seconds() / 86400)))


async def summary(kinds: list[str], s: str, e: str) -> dict:
    """Headline numbers for a scheduled-report email."""
    out: dict = {}
    if "incidents" in kinds:
        inc = await incidents(s, e)
        res = [i for i in inc if i["hours_to_resolve"] is not None]
        out["incidents"] = {"total": len(inc), "critical": sum(i["severity"] == "critical" for i in inc),
                            "open": sum(i["status"] != "resolved" for i in inc),
                            "mttr_h": round(sum(i["hours_to_resolve"] for i in res) / len(res), 1) if res else None}
    if "work_orders" in kinds:
        wos = await work_orders(s, e)
        out["work_orders"] = {"total": len(wos), "completed": sum(w["status"] == "completed" for w in wos),
                              "spend": round(sum(w["cost_actual"] or 0 for w in wos), 0)}
    if "pue" in kinds:
        p = await pue(s, e)
        out["pue"] = {f: round(sum(r[f] for r in p["rows"] if f in r) / max(1, sum(1 for r in p["rows"] if f in r)), 3)
                      for f in p["facilities"]}
    if "energy" in kinds:
        en = await energy_overview(_days(s, e))
        out["energy"] = {x["facility"]["code"]: {"kwh": x["totals"]["total_kwh"], "co2_t": x["totals"]["co2_tonnes"],
                                                 "cost": x["totals"]["cost_usd"]} for x in en["facilities"]}
    return out


# ---------- PDF ----------
_ss = getSampleStyleSheet()
H1 = ParagraphStyle("h1", parent=_ss["Title"], fontSize=18, alignment=0, spaceAfter=4, textColor=colors.HexColor("#0F172A"))
H2 = ParagraphStyle("h2", parent=_ss["Heading2"], fontSize=13, spaceBefore=6, spaceAfter=6, textColor=colors.HexColor("#0369A1"))
BODY = ParagraphStyle("b", parent=_ss["BodyText"], fontSize=9, leading=12, textColor=colors.HexColor("#334155"))
CELL = ParagraphStyle("c", parent=BODY, fontSize=8, leading=10)
SERIES = [colors.HexColor("#0891B2"), colors.HexColor("#7C3AED"), colors.HexColor("#D97706"), colors.HexColor("#059669")]


def _table(head: list[str], rows: list[list], widths: list[float] | None = None) -> Table:
    data = [head] + [[Paragraph(str(c if c is not None else "—"), CELL) for c in r] for r in rows]
    t = Table(data, colWidths=widths, repeatRows=1)
    t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#0F172A")), ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                           ("FONTSIZE", (0, 0), (-1, 0), 8), ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
                           ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#F1F5F9")]),
                           ("GRID", (0, 0), (-1, -1), 0.25, colors.HexColor("#CBD5E1")), ("VALIGN", (0, 0), (-1, -1), "TOP"),
                           ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 3)]))
    return t


def _chart(series: dict[str, list[float]], title: str, width: float = 250 * mm, height: float = 60 * mm) -> Drawing:
    d = Drawing(width, height + 14)
    d.add(String(0, height + 4, title, fontSize=9, fillColor=colors.HexColor("#334155")))
    lp = LinePlot()
    lp.x, lp.y, lp.width, lp.height = 36, 16, width - 120, height - 20
    names = [k for k, v in series.items() if v]
    lp.data = [[(i, y) for i, y in enumerate(series[k])] for k in names] or [[(0, 0)]]
    for i, _ in enumerate(names):
        lp.lines[i].strokeColor = SERIES[i % len(SERIES)]
        lp.lines[i].strokeWidth = 1.4
        lp.lines[i].symbol = makeMarker("Circle", size=2)
    lp.xValueAxis.labels.fontSize = lp.yValueAxis.labels.fontSize = 7
    d.add(lp)
    for i, k in enumerate(names):
        d.add(String(width - 78, height - 10 - i * 11, f"— {k}", fontSize=8, fillColor=SERIES[i % len(SERIES)]))
    return d


async def build_pdf(kinds: list[str], s: str, e: str) -> bytes:
    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=landscape(A4), leftMargin=14 * mm, rightMargin=14 * mm, topMargin=12 * mm, bottomMargin=12 * mm,
                            title="DataSentience report", author="DataSentience")
    story: list = [Paragraph("DataSentience operations report", H1),
                   Paragraph(f"{', '.join(KINDS[k] for k in kinds)} · {s[:10]} to {e[:10]} · generated {iso()[:16].replace('T', ' ')} UTC. "
                             "Readings are synthetic demo data.", BODY), Spacer(1, 6)]
    first = True
    for k in kinds:
        if not first:
            story.append(PageBreak())
        first = False
        story.append(Paragraph(KINDS[k], H2))
        if k == "incidents":
            rows = await incidents(s, e)
            res = [i for i in rows if i["hours_to_resolve"] is not None]
            story.append(Paragraph(f"{len(rows)} incidents · {sum(i['severity'] == 'critical' for i in rows)} critical · "
                                   f"mean time to resolve {round(sum(i['hours_to_resolve'] for i in res) / len(res), 1) if res else '—'} h", BODY))
            story.append(Spacer(1, 4))
            story.append(_table(["#", "Facility", "Title", "Severity", "Status", "Opened (UTC)", "Hours", "Root cause"],
                                [[f"#{i['number']}", i["facility"], i["title"], i["severity"], i["status"].replace("_", " "),
                                  i["created_at"][:16].replace("T", " "), i["hours_to_resolve"],
                                  i["root_cause"] + (" (corrected)" if i["cause_confirmed"] is False else "")] for i in rows] or [["—"] * 8],
                                [16 * mm, 18 * mm, 62 * mm, 18 * mm, 24 * mm, 30 * mm, 14 * mm, 82 * mm]))
        elif k == "work_orders":
            rows = await work_orders(s, e)
            story.append(Paragraph(f"{len(rows)} work orders · spend ${sum(w['cost_actual'] or 0 for w in rows):,.0f}", BODY))
            story.append(Spacer(1, 4))
            story.append(_table(["WO", "Title", "Equipment", "Kind", "Priority", "Assignee", "Scheduled (UTC)", "Est.", "Actual", "Status"],
                                [[f"WO-{w['number']}", w["title"], w["equipment"], w["kind"], w["priority"], w["assignee"],
                                  w["scheduled_for"][:16].replace("T", " "), f"${w['cost_estimate']:,.0f}",
                                  f"${w['cost_actual']:,.0f}" if w["cost_actual"] is not None else "—", w["status"].replace("_", " ")]
                                 for w in rows] or [["—"] * 10],
                                [18 * mm, 66 * mm, 22 * mm, 18 * mm, 15 * mm, 34 * mm, 28 * mm, 16 * mm, 16 * mm, 24 * mm]))
        elif k == "pue":
            p = await pue(s, e)
            story.append(_chart({f: [r[f] for r in p["rows"] if f in r] for f in p["facilities"]}, "Daily average PUE"))
            story.append(Spacer(1, 6))
            story.append(_table(["Date", *p["facilities"]], [[r["date"], *[r.get(f, "—") for f in p["facilities"]]] for r in p["rows"]] or [["—"]]))
        elif k == "energy":
            en = await energy_overview(_days(s, e))
            story.append(_table(["Facility", "Energy (kWh)", "IT (kWh)", "Overhead (kWh)", "Avg PUE", "CO2e (t)", "Cost (USD)",
                                 "Next 30 d forecast (kWh)", "Savings at PUE 1.3 (USD)"],
                                [[x["facility"]["code"], f"{x['totals']['total_kwh']:,.0f}", f"{x['totals']['it_kwh']:,.0f}",
                                  f"{x['totals']['overhead_kwh']:,.0f}", x["totals"]["avg_pue"], x["totals"]["co2_tonnes"],
                                  f"${x['totals']['cost_usd']:,.0f}", f"{x['trend']['next_30d_kwh']:,.0f}",
                                  f"${x['savings_at_pue_1_3']['cost_usd']:,.0f}"] for x in en["facilities"]]))
            story.append(Spacer(1, 8))
            story.append(_chart({x["facility"]["code"]: [d["total_kwh"] for d in x["daily"]] for x in en["facilities"]}, "Daily energy (kWh)"))
            story.append(Paragraph("CO2e uses each facility's grid factor (kg CO2e per kWh) set by an administrator.", BODY))
    doc.build(story)
    return buf.getvalue()
