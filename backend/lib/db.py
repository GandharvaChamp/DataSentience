"""Shared Mongo handle — import `client`/`db` from here (server.py, routers, seed.py)."""

import logging
import os
from pathlib import Path

from dotenv import load_dotenv
from motor.motor_asyncio import AsyncIOMotorClient
from pymongo import ASCENDING, DESCENDING, TEXT, IndexModel

load_dotenv(Path(__file__).parent.parent / ".env")

mongo_url = os.environ["MONGO_URL"]
client = AsyncIOMotorClient(mongo_url)
db = client[os.environ["DB_NAME"]]

logger = logging.getLogger(__name__)

# One entry per collection: every field a route filters, sorts, or dedupes on. Applied by ensure_indexes() at startup.
INDEXES: dict[str, list[IndexModel]] = {
    "users": [IndexModel([("user_id", ASCENDING)], name="user_id", unique=True),
              IndexModel([("role", ASCENDING), ("env", ASCENDING)], name="role_env")],
    "facilities": [IndexModel([("id", ASCENDING)], name="id", unique=True)],
    "equipment": [IndexModel([("id", ASCENDING)], name="id", unique=True),
                  IndexModel([("facility_id", ASCENDING), ("tag", ASCENDING)], name="fac_tag"),
                  IndexModel([("health", ASCENDING)], name="health"), IndexModel([("depends_on", ASCENDING)], name="deps")],
    "readings": [IndexModel([("equipment_id", ASCENDING), ("ts", ASCENDING)], name="eq_ts"),
                 IndexModel([("tsd", ASCENDING)], name="ttl", expireAfterSeconds=24 * 3600)],
    "facility_readings": [IndexModel([("facility_id", ASCENDING), ("ts", ASCENDING)], name="fac_ts"),
                          IndexModel([("tsd", ASCENDING)], name="ttl", expireAfterSeconds=40 * 24 * 3600)],
    "alerts": [IndexModel([("id", ASCENDING)], name="id", unique=True),
               IndexModel([("status", ASCENDING), ("facility_id", ASCENDING), ("updated_at", DESCENDING)], name="status_fac")],
    "incidents": [IndexModel([("id", ASCENDING)], name="id", unique=True), IndexModel([("number", ASCENDING)], name="number"),
                  IndexModel([("facility_id", ASCENDING), ("status", ASCENDING)], name="fac_status"),
                  IndexModel([("created_at", DESCENDING)], name="created")],
    "recommendations": [IndexModel([("incident_id", ASCENDING), ("status", ASCENDING)], name="inc_status"),
                        IndexModel([("id", ASCENDING)], name="id", unique=True)],
    "work_orders": [IndexModel([("id", ASCENDING)], name="id", unique=True),
                    IndexModel([("scheduled_for", ASCENDING)], name="sched"),
                    IndexModel([("assignee_id", ASCENDING), ("status", ASCENDING)], name="assignee"),
                    IndexModel([("equipment_id", ASCENDING)], name="eq"), IndexModel([("incident_id", ASCENDING)], name="inc")],
    "vendors": [IndexModel([("id", ASCENDING)], name="id", unique=True)],
    "vendor_emails": [IndexModel([("id", ASCENDING)], name="id", unique=True), IndexModel([("incident_id", ASCENDING)], name="inc"),
                      IndexModel([("vendor_id", ASCENDING)], name="vendor")],
    "timeline": [IndexModel([("incident_id", ASCENDING), ("ts", ASCENDING)], name="inc_ts")],
    "audit_log": [IndexModel([("ts", DESCENDING)], name="ts")],
    "thresholds": [IndexModel([("id", ASCENDING)], name="id", unique=True)],
    "faults": [IndexModel([("active", ASCENDING)], name="active")],
    "kb_documents": [IndexModel([("id", ASCENDING)], name="id", unique=True), IndexModel([("created_at", DESCENDING)], name="created")],
    "kb_chunks": [IndexModel([("text", TEXT), ("title", TEXT)], name="text", weights={"title": 3, "text": 1}),
                  IndexModel([("doc_id", ASCENDING)], name="doc")],
    "alert_emails": [IndexModel([("key", ASCENDING)], name="key", unique=True), IndexModel([("ts", DESCENDING)], name="ts")],
    "report_schedules": [IndexModel([("id", ASCENDING)], name="id", unique=True),
                         IndexModel([("active", ASCENDING), ("deleted", ASCENDING)], name="active")],
    "report_runs": [IndexModel([("key", ASCENDING)], name="key", unique=True), IndexModel([("ts", DESCENDING)], name="ts")],
    "cron_runs": [IndexModel([("run_id", ASCENDING)], name="run_id", unique=True),
                  IndexModel([("tsd", ASCENDING)], name="ttl", expireAfterSeconds=30 * 24 * 3600)],
    "imported_readings": [IndexModel([("equipment_id", ASCENDING), ("ts", DESCENDING)], name="eq_ts"),
                          IndexModel([("batch_id", ASCENDING)], name="batch")],
    "import_batches": [IndexModel([("ts", DESCENDING)], name="ts")],
    "assistant_log": [IndexModel([("ts", DESCENDING)], name="ts")],
}


async def ensure_indexes() -> None:
    for collection, models in INDEXES.items():
        for model in models:  # one at a time so a bad spec skips only itself
            try:
                await db[collection].create_indexes([model])
            except Exception as exc:  # never block boot on an index; the log line names what to fix
                logger.error("ensure_indexes(%s.%s): %s", collection, model.document["name"], exc)
