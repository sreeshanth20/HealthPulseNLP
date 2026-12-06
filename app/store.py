"""SQLite persistence. Only redacted text and ~110 m rounded coordinates are stored."""
import json, os, sqlite3, time
from contextlib import contextmanager
import numpy as np
from .nlp import ROOT, engine

DB = os.environ.get("PHC_DB", str(ROOT / "data/complaints.db"))


@contextmanager
def conn():
    c = sqlite3.connect(DB, timeout=15)
    c.row_factory = sqlite3.Row
    try:
        c.execute("PRAGMA secure_delete=ON")
        c.execute("""CREATE TABLE IF NOT EXISTS complaints(id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, text TEXT NOT NULL,
                     locality TEXT NOT NULL, lat REAL NOT NULL, lon REAL NOT NULL, ts REAL NOT NULL, synthetic INTEGER NOT NULL,
                     redactions TEXT NOT NULL, analysis TEXT NOT NULL, vec BLOB NOT NULL, created REAL NOT NULL)""")
        yield c
        c.commit()
    finally:
        c.close()


def _row(r):
    d = dict(r)
    d["analysis"] = json.loads(d["analysis"])
    d["redactions"] = json.loads(d["redactions"])
    d["vec"] = np.frombuffer(d["vec"], dtype=np.float32)
    return d


def add(kind, text, locality, lat, lon, ts, synthetic=False):
    eng = engine()
    clean, red = eng.redact(text)
    locality = eng.redact(locality, names=False)[0]
    a = eng.analyse(clean, kind)
    vec = eng.embed([a["normalised"]])[0]
    with conn() as c:
        cur = c.execute("INSERT INTO complaints(kind,text,locality,lat,lon,ts,synthetic,redactions,analysis,vec,created) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                        (kind, clean, locality, round(lat, 3), round(lon, 3), ts, int(synthetic), json.dumps(red), json.dumps(a), vec.tobytes(), time.time()))
        return cur.lastrowid


def all_complaints():
    with conn() as c:
        return [_row(r) for r in c.execute("SELECT * FROM complaints ORDER BY ts DESC, id DESC")]


def delete(cid):
    with conn() as c:
        return c.execute("DELETE FROM complaints WHERE id=?", (cid,)).rowcount > 0


def count():
    with conn() as c:
        return c.execute("SELECT COUNT(*) FROM complaints").fetchone()[0]
