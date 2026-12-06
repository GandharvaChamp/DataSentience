"""AI-written incident explanation: /api/ai/status and the per-incident ai-explanation endpoint."""


def test_ai_status_enabled_with_model(client, manager_h):
    r = client.get("/ai/status", headers=manager_h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body.get("enabled") is True
    assert body.get("model") == "gpt-6-luna"


def test_incident_ai_explanation_has_ai_marker_and_leaves_root_cause_unchanged(client, manager_h):
    incidents = client.get("/incidents", headers=manager_h).json()
    assert incidents
    inc_id = incidents[0]["id"]
    before = client.get(f"/incidents/{inc_id}", headers=manager_h).json()
    before_causes = before["incident"]["root_causes"]
    assert before_causes, "fixture incident should already carry rule-based root causes"
    before_confidence = before_causes[0]["confidence"]

    r = client.post(f"/incidents/{inc_id}/ai-explanation", headers=manager_h)
    assert r.status_code == 200, r.text
    exp = r.json()
    assert exp.get("model") == "gpt-6-luna", f"AI-written marker (model) missing: {exp}"
    assert exp.get("summary") and exp.get("why_top_cause"), f"explanation missing content: {exp}"

    after = client.get(f"/incidents/{inc_id}", headers=manager_h).json()
    after_causes = after["incident"]["root_causes"]
    assert after_causes[0]["confidence"] == before_confidence, "rule-based root-cause confidence changed after AI explanation"
