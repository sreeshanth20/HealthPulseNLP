"""Evaluation on labelled SYNTHETIC data. Usage: python -m app.evaluate [--calibrate]"""
import json, sys
import numpy as np
from sklearn.metrics import roc_auc_score
from .correlate import Tfidf, score_pair, exposure, GATES, DAY
from .nlp import ROOT, THRESHOLDS, engine


def load(name):
    return json.loads((ROOT / f"data/{name}.json").read_text(encoding="utf-8"))


def prf(tp, fp, fn):
    p = tp / (tp + fp) if tp + fp else 0.0
    r = tp / (tp + fn) if tp + fn else 0.0
    return {"precision": round(p, 3), "recall": round(r, 3), "f1": round(2 * p * r / (p + r), 3) if p + r else 0.0, "tp": tp, "fp": fp, "fn": fn}


def extraction(rows, kind, semantic, thresholds=None):
    eng = engine()
    tp = fp = fn = ntp = nfp = nfn = dok = dn = exact = 0
    errors = []
    for row in rows:
        a = eng.analyse(row["text"], kind, semantic, thresholds)
        gold = set(row["symptoms" if kind == "health" else "hazards"])
        pred = set(a["concepts"])
        tp += len(gold & pred); fp += len(pred - gold); fn += len(gold - pred)
        exact += gold == pred
        if gold != pred:
            errors.append({"text": row["text"], "missed": sorted(gold - pred), "extra": sorted(pred - gold)})
        if kind == "health":
            gn = set(row["negated"])
            pn = {m["concept"] for m in a["mentions"] if m["status"] == "negated"} - pred
            ntp += len(gn & pn); nfp += len(pn - gn); nfn += len(gn - pn)
            if row["duration_days"] is not None:
                dn += 1
                dok += bool(a["duration"]) and abs(a["duration"]["days"] - row["duration_days"]) < 0.01
    out = prf(tp, fp, fn) | {"exact_match": round(exact / len(rows), 3), "n": len(rows), "errors": errors}
    if kind == "health":
        out["negation"] = prf(ntp, nfp, nfn)
        out["duration_accuracy"] = {"correct": int(dok), "total": dn, "accuracy": round(dok / dn, 3) if dn else None}
    return out


def pair_features(rows):
    eng = engine()
    tf = Tfidf([r["health"] for r in rows] + [r["civic"] for r in rows])
    out = []
    for r in rows:
        ha, ca = eng.analyse(r["health"], "health"), eng.analyse(r["civic"], "civic")
        hv, cv = eng.embed([ha["normalised"], ca["normalised"]])
        now = 100 * DAY
        h = {"lat": 18.5 + r["km"] / 111.2, "lon": 73.85, "ts": now, "analysis": ha}
        c = {"lat": 18.5, "lon": 73.85, "analysis": ca}
        onset_h = now - (ha["duration"]["days"] if ha["duration"] else 0) * DAY
        c["ts"] = onset_h - r["lag_days"] * DAY + (ca["duration"]["days"] if ca["duration"] else 0) * DAY
        res = score_pair(h, c, hv, cv)
        ex = exposure(h, c, hv)
        out.append({"label": r["label"], "tfidf": tf.cosine(ha["normalised"], ca["normalised"]), "cosine": float(hv @ cv),
                    "exposure": ex["score"] if ex and ex["kb"] >= GATES["kb"] else 0.0, "full": bool(res["level"]), "score": res["score"], "score_eligible": res["score"] if res["eligible"] else 0.0,
                    "spatiotemporal_negative": r["label"] == 0 and (r["km"] > 5 or r["lag_days"] < -10 or r["lag_days"] > 90), "row": r})
    return out


def classify(feats, key, th):
    pred = [f[key] if key == "full" else f[key] >= th for f in feats]
    y = [f["label"] for f in feats]
    m = prf(sum(p and t for p, t in zip(pred, y)), sum(p and not t for p, t in zip(pred, y)), sum((not p) and t for p, t in zip(pred, y)))
    m["accuracy"] = round(sum(bool(p) == bool(t) for p, t in zip(pred, y)) / len(y), 3)
    return m


def best_threshold(feats, key):
    grid = np.arange(0.02, 0.9, 0.01)
    scores = [classify(feats, key, t)["f1"] for t in grid]
    tied = [t for t, s in zip(grid, scores) if s == max(scores)]
    return round(float(tied[len(tied) // 2]), 2)  # middle of the best-scoring range


def evaluate():
    dev, test = load("dev"), load("test")
    dfe, tfe = pair_features(dev["pairs"]), pair_features(test["pairs"])
    methods = []
    for name, key in (("TF-IDF cosine", "tfidf"), ("Transformer cosine (MiniLM)", "cosine"), ("Knowledge-bridged exposure only", "exposure"), ("Full system (exposure + geo + time)", "full")):
        th = None if key == "full" else best_threshold(dfe, key)
        text_only = [f for f in tfe if not f["spatiotemporal_negative"]]
        score_key = "score_eligible" if key == "full" else key
        methods.append({"method": name, "threshold": th, "auc": round(float(roc_auc_score([f["label"] for f in tfe], [f[score_key] for f in tfe])), 3), "all_pairs": classify(tfe, key, th), "near_in_space_time": classify(text_only, key, th)})
    pos = [f for f in tfe if f["label"]]
    neg = [f for f in tfe if not f["label"]]
    return {"note": "Small, author-written synthetic test set. Results indicate behaviour on these examples only, not real-world accuracy.",
            "thresholds": THRESHOLDS,
            "symptoms": {"lexicon_only": extraction(test["health"], "health", False), "hybrid": extraction(test["health"], "health", True)},
            "hazards": {"lexicon_only": extraction(test["civic"], "civic", False), "hybrid": extraction(test["civic"], "civic", True)},
            "pairs": {"n": len(tfe), "positive": len(pos), "negative": len(neg), "methods": methods,
                      "cases": [{"health": f["row"]["health"], "civic": f["row"]["civic"], "km": f["row"]["km"], "lag_days": f["row"]["lag_days"],
                                 "label": f["label"], "predicted": int(f["full"]), "tfidf": round(f["tfidf"], 3), "cosine": round(f["cosine"], 3),
                                 "score": round(f["score"], 3)} for f in tfe]}}


def calibrate():
    dev = load("dev")
    for etype, kind, key in (("symptom", "health", "health"), ("hazard", "civic", "civic")):
        for t in (0.40, 0.45, 0.50, 0.55, 0.60, 0.65, 0.70, 0.75):
            m = extraction(dev[key], kind, True, THRESHOLDS | {etype: t})
            print(etype, t, m["precision"], m["recall"], m["f1"])
        m = extraction(dev[key], kind, False)
        print(etype, "lexicon-only", m["f1"])
        for e in extraction(dev[key], kind, True)["errors"]:
            print("  ", e)
    f = pair_features(dev["pairs"])
    for x in f:
        print(x["label"], x["full"], round(x["score"], 3), round(x["exposure"], 3), x["row"]["health"], "|", x["row"]["civic"])


if __name__ == "__main__":
    if "--calibrate" in sys.argv:
        calibrate()
    else:
        res = evaluate()
        (ROOT / "data/evaluation_results.json").write_text(json.dumps(res, indent=1))
        for k in ("symptoms", "hazards"):
            for v, m in res[k].items():
                print(f"{k:9} {v:13} P={m['precision']} R={m['recall']} F1={m['f1']} exact={m['exact_match']}")
        h = res["symptoms"]["hybrid"]
        print("negation", {k: h["negation"][k] for k in ("precision", "recall", "f1")}, "duration", h["duration_accuracy"])
        for m in res["pairs"]["methods"]:
            a, b = m["all_pairs"], m["near_in_space_time"]
            print(f"{m['method']:38} thr={m['threshold']} auc={m['auc']} all: P={a['precision']} R={a['recall']} F1={a['f1']} | near: F1={b['f1']}")
