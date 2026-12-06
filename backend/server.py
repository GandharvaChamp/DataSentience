import asyncio
import logging
import os
from contextlib import asynccontextmanager, suppress
from pathlib import Path

from dotenv import load_dotenv
from fastapi import APIRouter, FastAPI
from starlette.middleware.cors import CORSMiddleware

ROOT_DIR = Path(__file__).parent
load_dotenv(ROOT_DIR / '.env')

from lib.db import client, ensure_indexes  # noqa: E402

try:  # launched as `backend.server`
    from backend.clerk_auth import clerk_router
except ModuleNotFoundError:  # launched from inside backend/ as `server`
    from clerk_auth import clerk_router
from lib.auth import move_retired_roles  # noqa: E402
from lib.engine import sim_loop  # noqa: E402
from lib.seed_data import seed  # noqa: E402
from routers import extras, incidents, insights, ops, work  # noqa: E402

logging.basicConfig(level=logging.INFO, format='%(asctime)s - %(name)s - %(levelname)s - %(message)s')
logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    await ensure_indexes()
    await move_retired_roles()
    if await seed():
        logger.info("Demo data seeded")
    app.state.sim_task = asyncio.create_task(sim_loop())  # synthetic telemetry generator
    yield
    app.state.sim_task.cancel()
    with suppress(asyncio.CancelledError):
        await app.state.sim_task
    client.close()


app = FastAPI(lifespan=lifespan)
api_router = APIRouter(prefix="/api")


@api_router.get("/")
async def root():
    return {"message": "DataSentience API"}


api_router.include_router(ops.router)
api_router.include_router(incidents.router)
api_router.include_router(work.router)
api_router.include_router(extras.router)
api_router.include_router(insights.router)

app.add_middleware(
    CORSMiddleware,
    allow_credentials=True,
    allow_origins=os.environ.get('CORS_ORIGINS', '*').split(','),
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(clerk_router)  # /api/clerk/config and /api/__clerk/*
app.include_router(api_router)
