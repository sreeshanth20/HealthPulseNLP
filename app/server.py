"""Local-only Flask API and static frontend."""
import math, threading, time
from datetime import datetime
from flask import Flask, abort, jsonify, request, send_from_directory
from . import correlate as co, store
from .evaluate import evaluate
from .nlp import KB, ROOT, engine
from .seed import LOCALITIES

app = Flask(__name__, static_folder=str(ROOT / "static"), static_url_path="/static")
app.config["MAX_CONTENT_LENGTH"] = 16 * 1024
app.json.sort_keys = False
lock = threading.RLock()
cache = {}


def public(c):
    return {k: v for k, v in c.items() if k not in ("vec", "created")}


def state():
    with lock:
        if "state" not in cache:
            items = store.all_complaints()
            pairs, tf = co.correlate(items) if items else ([], None)
            cache["state"] = (items, pairs, tf)
        return cache["state"]


@app.before_request
def guard():
    # Reject foreign Host headers (DNS rebinding) and non-JSON writes (cross-site form posts).
    if request.host.rsplit(":", 1)[0] not in ("127.0.0.1", "localhost"):
        abort(403)
    if request.method == "POST" and not request.is_json:
        abort(415)


@app.after_request
def headers(r):
    r.headers["Content-Security-Policy"] = "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'"
    r.headers["X-Content-Type-Options"] = "nosniff"
    r.headers["Referrer-Policy"] = "no-referrer"
    r.headers["Cache-Control"] = "no-store"
    return r


@app.get("/")
def index():
    return send_from_directory(app.static_folder, "index.html")


@app.get("/api/meta")
def meta():
    return jsonify(localities=LOCALITIES, symptoms={k: v["name"] for k, v in KB["symptoms"].items()},
                   hazards={k: v["name"] for k, v in KB["hazards"].items()}, pathways=KB["pathways"], note=KB["note"],
                   weights=co.WEIGHTS, gates=co.GATES, levels=co.LEVELS)


@app.get("/api/complaints")
def complaints():
    kind = request.args.get("kind")
    return jsonify([public(c) for c in state()[0] if not kind or c["kind"] == kind])


def parse(data, full=True):
    def bad(msg):
        resp = jsonify(error=msg)
        resp.status_code = 400
        abort(resp)
    if not isinstance(data, dict):
        bad("JSON object expected")
    kind, text = data.get("kind"), data.get("text")
    if kind not in ("health", "civic"):
        bad("kind must be health or civic")
    if not isinstance(text, str) or not 5 <= len(text.strip()) <= 1000:
        bad("Description must be 5-1000 characters")
    if not full:
        return kind, text.strip()
    try:
        lat, lon = float(data["lat"]), float(data["lon"])
        ts = datetime.fromisoformat(str(data["timestamp"]).replace("Z", "+00:00")).timestamp()
    except (KeyError, ValueError, TypeError, OverflowError):
        bad("Valid latitude, longitude and ISO timestamp are required")
    if not (math.isfinite(lat) and math.isfinite(lon) and -90 <= lat <= 90 and -180 <= lon <= 180):
        bad("Coordinates out of range")
    if ts > time.time() + 3600:
        bad("Timestamp cannot be in the future")
    locality = str(data.get("locality") or "Unnamed location").strip()[:60]
    return kind, text.strip(), locality, lat, lon, ts


@app.post("/api/preview")
def preview():
    kind, text = parse(request.get_json(silent=True), full=False)
    clean, red = engine().redact(text)
    return jsonify(engine().analyse(clean, kind) | {"redactions": red})


@app.post("/api/complaints")
def create():
    args = parse(request.get_json(silent=True))
    with lock:
        cid = store.add(*args)
        cache.pop("state", None)
        items, pairs, _ = state()
    key = f"{args[0]}_id"
    return jsonify(complaint=public(next(c for c in items if c["id"] == cid)), correlations=[p for p in pairs if p[key] == cid]), 201


@app.delete("/api/complaints/<int:cid>")
def remove(cid):
    with lock:
        if not store.delete(cid):
            abort(404)
        cache.pop("state", None)
    return "", 204


@app.get("/api/analysis")
def analysis():
    items, pairs, _ = state()
    now = time.time()
    return jsonify(pairs=pairs, signals=co.signals(pairs), clusters=co.clusters(items, now), complaints=[public_brief(c) for c in items],
                   stats={"health": sum(c["kind"] == "health" for c in items), "civic": sum(c["kind"] == "civic" for c in items),
                          "pairs": len(pairs), "synthetic": sum(c["synthetic"] for c in items)})


def public_brief(c):
    return {k: c[k] for k in ("id", "kind", "text", "locality", "lat", "lon", "ts", "synthetic")} | {"concepts": c["analysis"]["concepts"], "duration": c["analysis"]["duration"]}


@app.get("/api/explain/<int:hid>/<int:cid>")
def explain(hid, cid):
    items, _, tf = state()
    by = {c["id"]: c for c in items}
    h, c = by.get(hid), by.get(cid)
    if not h or not c or h["kind"] != "health" or c["kind"] != "civic":
        abort(404)
    return jsonify(co.explain(h, c, items, tf) | {"health": public(h), "civic": public(c)})


@app.get("/api/evaluation")
def evaluation():
    with lock:
        if "eval" not in cache:
            cache["eval"] = evaluate()
        return jsonify(cache["eval"])
