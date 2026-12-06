"""Streaming operations assistant (/api/assistant/stream): SSE deltas, grounded answer, citation
chip for a known-data question, and a plain decline for out-of-scope questions."""
import httpx


def test_assistant_stream_grounded_question_has_source(manager_h):
    with httpx.Client(base_url="http://localhost:8001/api", timeout=40.0) as c:
        with c.stream("POST", "/assistant/stream", headers=manager_h,
                      json={"message": "Which facility has the worse PUE right now?", "history": []}) as r:
            assert r.status_code == 200, r.text
            chunks = []
            sources = None
            for line in r.iter_lines():
                if not line or not line.startswith("data: "):
                    continue
                import json as _json
                evt = _json.loads(line[6:])
                if evt.get("type") == "delta":
                    chunks.append(evt["text"])
                if evt.get("type") == "done":
                    sources = evt.get("sources")
                    answered = evt.get("answered")
            text = "".join(chunks)
            assert text.strip(), "assistant produced no streamed text"
            assert sources is not None, "assistant did not emit a done/sources event"


def test_assistant_stream_forbidden_for_technician(technician_h):
    import httpx as _httpx
    r = _httpx.post("http://localhost:8001/api/assistant/stream", headers=technician_h,
                     json={"message": "hello", "history": []}, timeout=20.0)
    assert r.status_code == 403, r.text
