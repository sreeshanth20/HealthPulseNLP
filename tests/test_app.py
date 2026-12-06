import time
from datetime import datetime, timezone

import pytest
from app import store
from app.correlate import correlate, geo_score, haversine
from app.nlp import engine
from app.server import app, cache

DAY = 86400


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(store, "DB", str(tmp_path / "t.db"))
    cache.clear()
    yield app.test_client()
    cache.clear()


def concepts(text, kind):
    return set(engine().analyse(text, kind)["concepts"])


def test_extraction_duration_and_spelling():
    a = engine().analyse("I have fever, loose motions and stomach pain for two days.", "health")
    assert {"fever", "diarrhoea", "abdominal_pain"} <= set(a["concepts"])
    assert a["duration"]["days"] == 2
    b = engine().analyse("vomitting since yesterday", "health")
    assert "vomiting" in b["concepts"] and b["corrections"]


def test_negation():
    assert concepts("No fever, but I have a cough", "health") == {"cough"}
    assert concepts("I don't have diarrhoea or vomiting", "health") == set()
    assert "diarrhoea" in concepts("Fever is gone but loose motion continues", "health")
    assert "wheezing" in concepts("I cannot breathe and there is wheezing", "health")
    assert "garbage_accumulation" in concepts("Garbage has not been collected for a week", "civic")


def test_irrelevant_text_and_embeddings():
    assert concepts("The streetlight on our road is not working", "civic") == set()
    v = engine().embed(["water is dirty", "the water is filthy", "my bicycle is red"])
    assert v.shape == (3, 384) and v[0] @ v[1] > v[0] @ v[2]


def test_redaction():
    text, found = engine().redact("My name is Asha, call 98765 43210 or a@b.com, house no 12")
    assert "98765" not in text and "a@b.com" not in text and "Asha" not in text and len(found) >= 3


def test_geo():
    assert haversine({"lat": 0, "lon": 0}, {"lat": 1, "lon": 0}) == pytest.approx(111.2, abs=0.2)
    assert geo_score(0, 1) == 1 and geo_score(10, 1) < 0.01


def add(kind, text, days=0, lat=18.5):
    return store.add(kind, text, "Test Area", lat, 73.8, time.time() - days * DAY)


def test_correlation_gates(client):
    c = add("civic", "Sewage is mixing with drinking water in my locality.", 3)
    good = add("health", "I have had loose motions and vomiting since yesterday")
    unrelated = add("health", "I twisted my ankle")
    far = add("health", "I have loose motions and vomiting", 0, 19.5)
    before = add("health", "I have loose motions and vomiting", 60)
    pairs, _ = correlate(store.all_complaints())
    ids = {p["health_id"] for p in pairs if p["civic_id"] == c}
    assert good in ids and not ids & {unrelated, far, before}
    p = next(p for p in pairs if p["health_id"] == good)
    assert p["tfidf_cosine"] == 0 and p["score"] == pytest.approx(sum(p["contributions"].values()), abs=1e-3)


def test_api_dynamic_update_and_security(client):
    body = lambda kind, text: {"kind": kind, "text": text, "locality": "Hill Colony", "lat": 18.56012, "lon": 73.89049, "timestamp": datetime.now(timezone.utc).isoformat()}
    r = client.post("/api/complaints", json=body("civic", "Thick smoke from burning waste fills our area"))
    assert r.status_code == 201 and r.json["complaint"]["lat"] == 18.56 and r.json["complaint"]["locality"] == "Hill Colony"
    assert client.get("/api/analysis").json["stats"]["pairs"] == 0
    r = client.post("/api/complaints", json=body("health", "Constant coughing and I struggle to breathe"))
    assert r.json["correlations"]
    h, c = r.json["correlations"][0]["health_id"], r.json["correlations"][0]["civic_id"]
    assert client.get(f"/api/explain/{h}/{c}").json["result"]["level"]
    assert client.delete(f"/api/complaints/{h}").status_code == 204
    assert client.get("/api/analysis").json["stats"]["pairs"] == 0
    assert client.post("/api/complaints", json={"kind": "x"}).status_code == 400
    assert client.post("/api/complaints", data="a=1").status_code == 415
    assert client.get("/api/meta", headers={"Host": "evil.example"}).status_code == 403
