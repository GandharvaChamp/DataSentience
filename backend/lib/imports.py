"""CSV bulk import: equipment lists (create or update by tag) and historical readings. Validate everything first;
nothing is written unless every row is valid (all-or-nothing)."""

import csv
import io
import math

from lib.catalog import METRICS, PROFILES, TYPE_LABELS
from lib.db import db
from lib.util import iso, new_id, now, parse

MAX_BYTES = 5 * 1024 * 1024
MAX_EQUIPMENT_ROWS = 2000
MAX_READING_ROWS = 20000
EQUIPMENT_COLUMNS = ["facility_code", "tag", "type", "name", "model", "depends_on", "vendor"]
READING_COLUMNS = ["timestamp", "equipment_tag", "metric", "value"]


class ImportError_(ValueError):
    pass


def read_csv(data: bytes, required: list[str]) -> list[dict]:
    if len(data) > MAX_BYTES:
        raise ImportError_("File is too large (max 5 MB)")
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise ImportError_("The file must be UTF-8 encoded CSV")
    reader = csv.DictReader(io.StringIO(text))
    cols = [c.strip().lower() for c in reader.fieldnames or []]
    missing = [c for c in required if c not in cols]
    if missing:
        raise ImportError_(f"Missing column(s): {', '.join(missing)}. Expected: {', '.join(required)}")
    rows = []
    for raw in reader:
        rows.append({(k or "").strip().lower(): (v or "").strip() for k, v in raw.items() if k})
    if not rows:
        raise ImportError_("The file has no data rows")
    return rows


async def plan_equipment(rows: list[dict]) -> dict:
    if len(rows) > MAX_EQUIPMENT_ROWS:
        raise ImportError_(f"Too many rows (max {MAX_EQUIPMENT_ROWS})")
    facs = {f["code"].lower(): f async for f in db.facilities.find({}, {"_id": 0})}
    existing = {e["tag"].upper(): e async for e in db.equipment.find({}, {"_id": 0, "baseline": 0})}
    vendors = {v["name"].lower(): v async for v in db.vendors.find({}, {"_id": 0})}
    file_tags: dict[str, str] = {}
    for r in rows:
        tag = r.get("tag", "").upper()
        if tag and tag not in file_tags:
            file_tags[tag] = r.get("facility_code", "").lower()
    out, seen = [], set()
    for n, r in enumerate(rows, start=2):  # row 1 is the header
        errs = []
        tag, typ, name = r.get("tag", "").upper(), r.get("type", "").lower(), r.get("name", "")
        fac = facs.get(r.get("facility_code", "").lower())
        if not fac:
            errs.append(f"Unknown facility code '{r.get('facility_code', '')}'")
        if not tag or len(tag) > 30:
            errs.append("Tag is required (max 30 characters)")
        elif tag in seen:
            errs.append(f"Tag {tag} appears more than once in the file")
        seen.add(tag)
        if typ not in TYPE_LABELS:
            errs.append(f"Type must be one of: {', '.join(TYPE_LABELS)}")
        if not name or len(name) > 120:
            errs.append("Name is required (max 120 characters)")
        cur = existing.get(tag)
        if cur and typ in TYPE_LABELS and cur["type"] != typ:
            errs.append(f"{tag} already exists as {cur['type'].upper()}; its type can't change")
        if cur and fac and cur["facility_id"] != fac["id"]:
            errs.append(f"{tag} already exists in another facility")
        deps = [d.strip().upper() for d in r.get("depends_on", "").replace(",", ";").split(";") if d.strip()]
        for d in deps:
            same_fac = (existing.get(d) and fac and existing[d]["facility_id"] == fac["id"]) or \
                       (d in file_tags and file_tags[d] == r.get("facility_code", "").lower())
            if d == tag:
                errs.append("Equipment can't depend on itself")
            elif not same_fac:
                errs.append(f"Dependency {d} not found in the same facility")
        vendor = None
        if r.get("vendor"):
            vendor = vendors.get(r["vendor"].lower())
            if not vendor:
                errs.append(f"Unknown vendor '{r['vendor']}' (add it in Vendors first, or leave blank)")
        out.append({"row": n, "tag": tag, "type": typ, "name": name, "model": r.get("model", "")[:120], "facility_code": r.get("facility_code", ""),
                    "facility_id": fac["id"] if fac else None, "depends_on": deps, "vendor_id": vendor["id"] if vendor else None,
                    "vendor": vendor["name"] if vendor else "", "action": "update" if cur else "create", "errors": errs})
    return {"rows": out, "valid": sum(not r["errors"] for r in out), "invalid": sum(bool(r["errors"]) for r in out),
            "creates": sum(r["action"] == "create" and not r["errors"] for r in out),
            "updates": sum(r["action"] == "update" and not r["errors"] for r in out)}


async def apply_equipment(plan: dict) -> None:
    ids = {e["tag"].upper(): e["id"] async for e in db.equipment.find({}, {"tag": 1, "id": 1})}
    for r in plan["rows"]:  # first pass: create missing rows so dependencies can resolve to ids
        if r["action"] == "create":
            doc = {"id": new_id(), "facility_id": r["facility_id"], "tag": r["tag"], "type": r["type"], "name": r["name"],
                   "depends_on": [], "vendor_id": r["vendor_id"], "model": r["model"], "installed": iso()[:10],
                   "baseline": {m: [mu, sd] for m, (mu, sd) in PROFILES[r["type"]].items()}, "last": {}, "health": 100,
                   "status": "ok", "risk": 0, "risk_level": "low", "created_at": iso(), "source": "import"}
            await db.equipment.insert_one(doc)
            ids[r["tag"]] = doc["id"]
    for r in plan["rows"]:
        upd = {"depends_on": [ids[d] for d in r["depends_on"] if d in ids]}
        if r["action"] == "update":
            upd.update(name=r["name"], model=r["model"], vendor_id=r["vendor_id"])
        await db.equipment.update_one({"id": ids[r["tag"]]}, {"$set": upd})


def _num(v: str) -> float | None:
    try:
        x = float(v)
    except ValueError:
        return None
    return x if math.isfinite(x) else None


async def plan_readings(rows: list[dict]) -> dict:
    if len(rows) > MAX_READING_ROWS:
        raise ImportError_(f"Too many rows (max {MAX_READING_ROWS})")
    eqs = {e["tag"].upper(): e async for e in db.equipment.find({}, {"_id": 0, "id": 1, "tag": 1, "type": 1})}
    out, t_now = [], now()
    for n, r in enumerate(rows, start=2):
        errs = []
        eq = eqs.get(r.get("equipment_tag", "").upper())
        metric = r.get("metric", "").lower()
        if not eq:
            errs.append(f"Unknown equipment tag '{r.get('equipment_tag', '')}'")
        elif metric not in PROFILES[eq["type"]]:
            errs.append(f"{eq['tag']} has no metric '{metric}' (valid: {', '.join(PROFILES[eq['type']])})")
        value = _num(r.get("value", ""))
        if value is None:
            errs.append("Value must be a number")
        ts = None
        try:
            ts = parse(r.get("timestamp", "").replace("Z", "+00:00"))
            if ts > t_now:
                errs.append("Timestamp is in the future")
        except ValueError:
            errs.append("Timestamp must be ISO 8601, e.g. 2026-01-31T14:00:00Z")
        out.append({"row": n, "equipment_tag": eq["tag"] if eq else r.get("equipment_tag", ""), "equipment_id": eq["id"] if eq else None,
                    "metric": metric, "value": value, "ts": iso(ts) if ts else r.get("timestamp", ""), "errors": errs})
    ok = [r for r in out if not r["errors"]]
    return {"rows": out, "valid": len(ok), "invalid": len(out) - len(ok),
            "equipment": sorted({r["equipment_tag"] for r in ok}),
            "range": [min(r["ts"] for r in ok), max(r["ts"] for r in ok)] if ok else None}


async def apply_readings(plan: dict, batch_id: str) -> None:
    docs = [{"id": new_id(), "batch_id": batch_id, "equipment_id": r["equipment_id"], "equipment_tag": r["equipment_tag"],
             "metric": r["metric"], "value": r["value"], "ts": r["ts"]} for r in plan["rows"]]
    for i in range(0, len(docs), 2000):
        await db.imported_readings.insert_many(docs[i:i + 2000])


_ = METRICS
