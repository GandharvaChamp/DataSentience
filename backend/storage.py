import os
import threading

import requests

# `or`, not a default= argument: the platform sets this to "" when it has no value.
STORAGE_BASE = (os.environ.get("INTEGRATION_PROXY_URL") or "").strip() or "https://integrations.emergentagent.com"
STORAGE_URL = STORAGE_BASE.rstrip("/") + "/objstore/api/v1/storage"
APP_NAME = "datasentience"

_key: str | None = None
_lock = threading.Lock()


def storage_key(force: bool = False) -> str:
    """Session-scoped storage key minted once from EMERGENT_LLM_KEY (EMERGENT_STORAGE_KEY wins if set)."""
    global _key
    preset = os.environ.get("EMERGENT_STORAGE_KEY")
    if preset:
        return preset
    with _lock:
        if _key and not force:
            return _key
        emergent = os.environ.get("EMERGENT_LLM_KEY")
        if not emergent:
            raise RuntimeError("EMERGENT_LLM_KEY is not set")
        resp = requests.post(f"{STORAGE_URL}/init", json={"emergent_key": emergent}, timeout=30)
        resp.raise_for_status()
        _key = resp.json()["storage_key"]
        return _key


def _request(method: str, path: str, headers: dict | None = None, **kw) -> requests.Response:
    url = f"{STORAGE_URL}/objects/{path}"
    resp = requests.request(method, url, headers={"X-Storage-Key": storage_key(), **(headers or {})}, **kw)
    if resp.status_code == 404 and not os.environ.get("EMERGENT_STORAGE_KEY") and method == "PUT":
        # an inactive key also answers 404: re-mint once and retry
        resp = requests.request(method, url, headers={"X-Storage-Key": storage_key(force=True), **(headers or {})}, **kw)
    resp.raise_for_status()
    return resp


def put_object(path: str, data: bytes, content_type: str) -> dict:
    """Upload (overwrites silently if path exists). Returns {"path", "size", "etag"}."""
    return _request("PUT", path, headers={"Content-Type": content_type}, data=data, timeout=120).json()


def get_object(path: str) -> tuple[bytes, str]:
    """Download. Returns (content_bytes, content_type)."""
    resp = _request("GET", path, timeout=60)
    return resp.content, resp.headers.get("Content-Type", "application/octet-stream")
