"""Transparent correlation scoring, clustering and emerging-pattern detection.
Scores express strength of a hypothesis for investigation. They are not probabilities of causation."""
import math
from collections import Counter, defaultdict
import numpy as np
from sklearn.cluster import DBSCAN
from sklearn.feature_extraction.text import TfidfVectorizer
from .nlp import KB, engine

WEIGHTS = {"exposure": 0.45, "geo": 0.20, "temporal": 0.18, "textual": 0.07, "recurrence": 0.10}
GATES = {"kb": 0.30, "geo": 0.05, "temporal": 0.10}
LEVELS = [(0.72, "Strong"), (0.58, "Moderate"), (0.45, "Weak")]
DAY = 86400.0


def haversine(a, b):
    la1, lo1, la2, lo2 = map(math.radians, (a["lat"], a["lon"], b["lat"], b["lon"]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * 6371.0088 * math.asin(math.sqrt(h))


def geo_score(km, radius):
    return math.exp(-((km / (1.5 * radius)) ** 2))


def onset(c):
    d = c["analysis"]["duration"]
    return c["ts"] - (d["days"] if d else 0) * DAY


def temporal_score(h, c, pathway):
    """Lag = symptom onset - earliest known hazard time, compared with the pathway's plausible window."""
    lag = (onset(h) - onset(c)) / DAY
    lo, hi = pathway["lag_days"]
    tol_before = 3.0  # hazards usually exist before somebody reports them
    if lo <= lag <= hi:
        s = 1.0
    elif lag < lo:
        s = math.exp(-(lo - lag) / (tol_before if lag < 0 else max(tol_before, lo)))
    else:
        s = math.exp(-(lag - hi) / 14.0)
    return s, lag


def exposure(h, c, hvec):
    """Knowledge-base exposure->symptom association, bridged by contextual embeddings. Best pathway wins."""
    best = None
    sym, haz = h["analysis"]["concepts"], c["analysis"]["concepts"]
    for p in KB["pathways"]:
        hz = max(((haz[z]["confidence"], z) for z in p["hazards"] if z in haz), default=None)
        if not hz:
            continue
        terms = [{"symptom": s, "name": v["name"], "weight": p["symptoms"][s], "confidence": v["confidence"],
                  "product": p["symptoms"][s] * v["confidence"]} for s, v in sym.items() if s in p["symptoms"]]
        if not terms:
            continue
        miss = 1.0
        for t in terms:
            miss *= 1 - t["product"]
        kb = hz[0] * (1 - miss)  # noisy-OR over matched symptoms
        cos = float(hvec @ engine().pathway_vec[p["id"]])
        bridge = min(1.0, max(0.0, (cos - 0.15) / 0.55))
        e = 0.8 * kb + 0.2 * bridge
        if best is None or e > best["score"]:
            best = {"score": e, "kb": kb, "bridge": bridge, "bridge_cosine": cos, "noisy_or": 1 - miss,
                    "hazard": hz[1], "hazard_confidence": hz[0], "terms": terms, "pathway": p}
    return best


def level(score):
    return next((n for t, n in LEVELS if score >= t), None)


def score_pair(h, c, hvec, cvec, recurrence=(0, 0)):
    ex = exposure(h, c, hvec)
    km = haversine(h, c)
    cos = float(hvec @ cvec)
    out = {"km": km, "textual_cosine": cos, "exposure": ex, "eligible": False, "score": 0.0, "level": None}
    if not ex:
        out["reason"] = "No documented exposure-symptom pathway links the extracted hazards and (non-negated) symptoms."
        return out
    g = geo_score(km, ex["pathway"]["radius_km"])
    t, lag = temporal_score(h, c, ex["pathway"])
    n_h, n_c = recurrence
    r = 1 - math.exp(-(max(0, n_h - 1) + max(0, n_c - 1)) / 4)
    x = {"exposure": ex["score"], "geo": g, "temporal": t, "textual": max(0.0, cos), "recurrence": r}
    contrib = {k: WEIGHTS[k] * x[k] for k in WEIGHTS}
    total = sum(contrib.values())
    fails = [m for ok, m in ((ex["kb"] >= GATES["kb"], f"knowledge-base association {ex['kb']:.2f} below {GATES['kb']}"),
                             (g >= GATES["geo"], f"too far apart ({km:.2f} km)"),
                             (t >= GATES["temporal"], f"timing implausible (lag {lag:.1f} days)")) if not ok]
    out.update(features=x, contributions=contrib, score=total, lag_days=lag, n_health=n_h, n_civic=n_c, eligible=not fails,
               level=None if fails else level(total))
    out["reason"] = "Rejected by evidence gate: " + "; ".join(fails) if fails else ("Reported" if out["level"] else "Score below reporting threshold")
    return out


def recurrence_counts(h_list, c_list, civic, pathway):
    """Distinct nearby health reports compatible with the pathway, and civic reports of the same hazard."""
    def near(x):
        return haversine(x, civic) <= 1.5 * pathway["radius_km"]
    lo, hi = pathway["lag_days"]
    nh = sum(1 for h in h_list if near(h) and any(pathway["symptoms"].get(s, 0) >= 0.4 for s in h["analysis"]["concepts"])
             and -5 <= (onset(h) - onset(civic)) / DAY <= hi + 7)
    nc = sum(1 for c in c_list if near(c) and abs(c["ts"] - civic["ts"]) <= 21 * DAY and set(c["analysis"]["concepts"]) & set(pathway["hazards"]))
    return nh, nc


class Tfidf:
    def __init__(self, texts):
        self.v = TfidfVectorizer(stop_words="english", ngram_range=(1, 2), sublinear_tf=True)
        corpus = texts + [p["health_text"] for p in KB["pathways"]]
        self.v.fit(corpus)
        self.n = len(corpus)

    def cosine(self, a, b):
        m = self.v.transform([a, b])
        return float((m[0] @ m[1].T).toarray()[0, 0])

    def explain(self, a, b):
        m = self.v.transform([a, b]).toarray()
        names, idf = self.v.get_feature_names_out(), self.v.idf_
        top = lambda row: [{"term": names[i], "weight": round(float(row[i]), 4), "idf": round(float(idf[i]), 3)} for i in np.argsort(-row)[:8] if row[i] > 0]
        shared = [{"term": names[i], "a": round(float(m[0][i]), 4), "b": round(float(m[1][i]), 4), "product": round(float(m[0][i] * m[1][i]), 4)}
                  for i in np.nonzero(m[0] * m[1])[0]]
        return {"documents": self.n, "vocabulary": len(names), "health_terms": top(m[0]), "civic_terms": top(m[1]), "shared": shared,
                "cosine": round(float(m[0] @ m[1]), 4)}


def correlate(complaints):
    hs = [c for c in complaints if c["kind"] == "health"]
    cs = [c for c in complaints if c["kind"] == "civic"]
    tf = Tfidf([c["analysis"]["normalised"] for c in complaints])
    cache, pairs = {}, []
    for h in hs:
        for c in cs:
            ex = exposure(h, c, h["vec"])
            if not ex or ex["kb"] < GATES["kb"] or geo_score(haversine(h, c), ex["pathway"]["radius_km"]) < GATES["geo"]:
                continue
            key = (c["id"], ex["pathway"]["id"])
            if key not in cache:
                cache[key] = recurrence_counts(hs, cs, c, ex["pathway"])
            r = score_pair(h, c, h["vec"], c["vec"], cache[key])
            if r["level"]:
                p = ex["pathway"]
                pairs.append({"health_id": h["id"], "civic_id": c["id"], "score": round(r["score"], 4), "level": r["level"],
                              "km": round(r["km"], 3), "lag_days": round(r["lag_days"], 2), "textual_cosine": round(r["textual_cosine"], 4),
                              "tfidf_cosine": round(tf.cosine(h["analysis"]["normalised"], c["analysis"]["normalised"]), 4),
                              "exposure": round(ex["score"], 4), "pathway": p["id"], "pathway_name": p["name"], "hazard": ex["hazard"],
                              "hazard_name": KB["hazards"][ex["hazard"]]["name"], "symptoms": [t["symptom"] for t in ex["terms"]],
                              "locality": c["locality"], "contributions": {k: round(v, 4) for k, v in r["contributions"].items()}})
    pairs.sort(key=lambda p: -p["score"])
    return pairs, tf


def signals(pairs):
    groups = defaultdict(list)
    for p in pairs:
        groups[(p["pathway"], p["locality"])].append(p)
    out = []
    for (pid, loc), ps in groups.items():
        path = next(p for p in KB["pathways"] if p["id"] == pid)
        top = sorted((p["score"] for p in ps), reverse=True)[:5]
        sym = Counter()
        for h, s in {(p["health_id"], s) for p in ps for s in p["symptoms"]}:
            sym[s] += 1
        out.append({"pathway": pid, "name": path["name"], "locality": loc, "chain": path["chain"], "conditions": path["conditions"],
                    "evidence": path["evidence"], "source": path["source"], "pairs": len(ps),
                    "health": len({p["health_id"] for p in ps}), "civic": len({p["civic_id"] for p in ps}),
                    "strength": round(sum(top) / len(top), 4), "level": level(sum(top) / len(top)),
                    "symptoms": [{"id": s, "name": KB["symptoms"][s]["name"], "count": n} for s, n in sym.most_common(6)]})
    return sorted(out, key=lambda s: (-s["strength"] * (1 + math.log(s["health"]))))


def clusters(complaints, now):
    """Spatio-semantic DBSCAN per complaint type, plus 7-day growth for emerging patterns."""
    out = []
    for kind in ("health", "civic"):
        items = [c for c in complaints if c["kind"] == kind and c["analysis"]["concepts"]]
        if len(items) < 3:
            continue
        vec = np.stack([c["vec"] for c in items])
        sem = np.clip(1 - vec @ vec.T, 0, 1)
        names = [set(c["analysis"]["concepts"]) for c in items]
        n = len(items)
        D = np.zeros((n, n))
        for i in range(n):
            for j in range(i + 1, n):
                jac = 1 - len(names[i] & names[j]) / len(names[i] | names[j])
                km = haversine(items[i], items[j])
                D[i, j] = D[j, i] = 1.0 if km > 2.0 else 0.3 * sem[i, j] + 0.3 * jac + 0.4 * km / 2.0
        labels = DBSCAN(eps=0.38, min_samples=3, metric="precomputed").fit_predict(D)
        for lab in sorted(set(labels) - {-1}):
            idx = [i for i in range(n) if labels[i] == lab]
            mem = [items[i] for i in idx]
            count = Counter(v["name"] for c in mem for v in c["analysis"]["concepts"].values())
            recent = sum(1 for c in mem if 0 <= now - c["ts"] <= 7 * DAY)
            prior = sum(1 for c in mem if 7 * DAY < now - c["ts"] <= 14 * DAY)
            growth = (recent + 1) / (prior + 1)
            sub = vec[idx] @ vec[idx].T
            out.append({"kind": kind, "size": len(mem), "ids": [c["id"] for c in mem],
                        "label": " + ".join(k for k, _ in count.most_common(2)),
                        "locality": Counter(c["locality"] for c in mem).most_common(1)[0][0],
                        "lat": float(np.mean([c["lat"] for c in mem])), "lon": float(np.mean([c["lon"] for c in mem])),
                        "radius_km": 0.0, "cohesion": round(float((sub.sum() - len(idx)) / (len(idx) * (len(idx) - 1))), 3),
                        "recent_7d": recent, "previous_7d": prior, "growth": round(growth, 2), "emerging": recent >= 3 and growth >= 2})
            cl = out[-1]
            cl["radius_km"] = round(max(haversine(cl, c) for c in mem), 3)
    return sorted(out, key=lambda c: (not c["emerging"], -c["size"]))


def explain(h, c, complaints, tf):
    hs = [x for x in complaints if x["kind"] == "health"]
    cs = [x for x in complaints if x["kind"] == "civic"]
    ex = exposure(h, c, h["vec"])
    rec = recurrence_counts(hs, cs, c, ex["pathway"]) if ex else (0, 0)
    r = score_pair(h, c, h["vec"], c["vec"], rec)
    eng = engine()
    emb = []
    for x in (h, c):
        enc = eng.tok.encode(x["analysis"]["normalised"])
        emb.append({"wordpieces": enc.tokens, "dim": int(x["vec"].shape[0]), "head": [round(float(v), 4) for v in x["vec"][:8]],
                    "norm": round(float(np.linalg.norm(x["vec"])), 4)})
    prod = h["vec"] * c["vec"]
    top = np.argsort(-np.abs(prod))[:6]
    return {"result": r, "weights": WEIGHTS, "gates": GATES, "levels": LEVELS,
            "tfidf": tf.explain(h["analysis"]["normalised"], c["analysis"]["normalised"]),
            "embedding": {"model": "all-MiniLM-L6-v2 (int8 ONNX), mean pooling + L2 normalisation", "health": emb[0], "civic": emb[1],
                          "cosine": round(float(prod.sum()), 4),
                          "largest_terms": [{"dim": int(i), "h": round(float(h["vec"][i]), 4), "c": round(float(c["vec"][i]), 4), "product": round(float(prod[i]), 5)} for i in top]},
            "temporal": {"health_report": h["ts"], "health_onset": onset(h), "civic_report": c["ts"], "civic_onset": onset(c)}}
