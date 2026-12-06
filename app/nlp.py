"""NLP engine: normalisation, spaCy linguistics, domain extraction (lemma lexicon + transformer
prototype classifier), negation/context, severity, duration, relations, redaction, embeddings."""
import json, re, unicodedata
from functools import lru_cache
from pathlib import Path
import numpy as np, onnxruntime as ort, spacy
from spacy.lang.en.stop_words import STOP_WORDS
from tokenizers import Tokenizer

ROOT = Path(__file__).resolve().parent.parent
KB = json.loads((ROOT / "data/knowledge_base.json").read_text(encoding="utf-8"))
# Semantic acceptance thresholds, selected on data/dev.json (python -m app.evaluate --calibrate)
THRESHOLDS = {"symptom": 0.60, "hazard": 0.40}

SLANG = {"pls": "please", "plz": "please", "bcoz": "because", "coz": "because", "frm": "from", "wtr": "water",
         "yest": "yesterday", "hrs": "hours", "dys": "days", "wk": "week", "wks": "weeks", "u": "you",
         "bukhar": "fever", "ulti": "vomiting", "dast": "diarrhoea", "khansi": "cough", "machar": "mosquito",
         "kachra": "garbage", "gutter": "gutter", "nala": "drain", "loosemotion": "loose motion", "temp": "temperature"}
NUMWORDS = dict(zip("one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen twenty thirty".split(),
                    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 20, 30])) | {"a": 1, "an": 1, "couple of": 2, "few": 3, "several": 4}
UNIT = {"hour": 1 / 24, "day": 1, "night": 1, "week": 7, "month": 30, "year": 365}
NUM = r"(\d+(?:\.\d+)?|" + "|".join(sorted(NUMWORDS, key=len, reverse=True)) + r")"
NEG_CUES = {"no", "not", "n't", "without", "never", "nor", "neither", "none", "deny", "denies", "denied"}
PSEUDO = re.compile(r"\b(not only|no one|nobody|no relief|no improvement|no proper|(?:not|n't) (?:able to )?(?:stop\w*|go\w*|reduc\w*|subsid\w*|improv\w*))\b")
BREAKERS = {"but", "however", "although", "though", "yet", "except", "only", "just"}
POST_NEG = re.compile(r"^\s*(?:is |has |have |had |was |are )?(?:now )?(?:completely )?(?:gone|stopped|subsided|resolved|disappeared|not there|cleared up)\b")
HYPO = re.compile(r"\b(might|may get|could|worried|afraid|fear of|prevent|in case|if)\b")
HIST = re.compile(r"\b(last year|years ago|last month|months ago|previously|in the past)\b")
SEVERITY = {3: "severe severely high unbearable terrible acute intense extreme extremely badly bad continuous constant worst bleeding blood heavy thick".split(),
            2: "moderate frequent frequently persistent repeated very lot".split(),
            1: "mild mildly slight slightly little minor occasional low".split()}
RESOURCES = {"drinking water": r"drinking water|tap water|water supply|pipeline|borewell|hand ?pump|kitchen (?:pipe|tap)|water tank",
             "air": r"\bair\b|breath|smoke|fumes|dust", "drainage": r"drain|sewer|gutter|manhole",
             "roads / lanes": r"road|street|lane|footpath", "homes": r"house|home|flat|building|quarters|room",
             "school / children": r"school|playground|children|kids", "public space": r"market|park|plot|pond|canal|lake|corner",
             "food": r"food|stall|vendor|shop"}
PEOPLE = r"\b(children|child|kids?|son|daughter|baby|infant|mother|father|wife|husband|family|elderly|grandmother|grandfather|neighbou?rs?|residents|many people|several people|everyone)\b"


def dl_distance(a, b, limit):
    """Damerau-Levenshtein (optimal string alignment) distance."""
    if abs(len(a) - len(b)) > limit:
        return limit + 1
    prev2, prev = None, list(range(len(b) + 1))
    for i in range(1, len(a) + 1):
        cur = [i] + [0] * len(b)
        for j in range(1, len(b) + 1):
            cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] != b[j - 1]))
            if i > 1 and j > 1 and a[i - 1] == b[j - 2] and a[i - 2] == b[j - 1]:
                cur[j] = min(cur[j], prev2[j - 2] + 1)
        prev2, prev = prev, cur
    return prev[-1]


class Engine:
    def __init__(self):
        mdir = ROOT / "models/minilm"
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 2
        self.sess = ort.InferenceSession(str(mdir / "model.onnx"), opts, providers=["CPUExecutionProvider"])
        self.tok = Tokenizer.from_file(str(mdir / "tokenizer.json"))
        self.tok.no_padding()
        self.tok.enable_truncation(256)
        self.spacy = spacy.load("en_core_web_sm")
        self.vocab = set(self.tok.get_vocab())
        self.lex = []  # (kind, concept, term, lemma tokens)
        domain = set()
        for kind, key in (("symptom", "symptoms"), ("hazard", "hazards")):
            for cid, c in KB[key].items():
                for term in c["terms"]:
                    doc = self.spacy(term)
                    self.lex.append((kind, cid, term, [{t.lower_, t.lemma_.lower()} for t in doc]))
                    domain.update(w for w in term.split() if len(w) > 3)
        self.domain = domain | set("stagnant sewage mosquitoes diarrhoea vomiting breathing garbage drinking contaminated yesterday".split())
        self.proto = {}
        for kind, key, none in (("symptom", "symptoms", "health_none"), ("hazard", "hazards", "civic_none")):
            ids, texts = [], []
            for cid, c in KB[key].items():
                for e in c["exemplars"]:
                    ids.append(cid); texts.append(e)
            for e in KB[none]:
                ids.append(None); texts.append(e)
            self.proto[kind] = (ids, texts, self.embed(texts))
        self.pathway_vec = {p["id"]: self.embed([p["health_text"]])[0] for p in KB["pathways"]}

    # ---------- transformer ----------
    @lru_cache(maxsize=8192)
    def _embed_one(self, text):
        e = self.tok.encode(text)
        ids = np.array([e.ids], dtype=np.int64)
        mask = np.ones_like(ids)
        out = self.sess.run(None, {"input_ids": ids, "attention_mask": mask, "token_type_ids": np.zeros_like(ids)})[0][0]
        v = out.mean(axis=0)  # mean pooling over contextual token vectors
        return (v / np.linalg.norm(v)).astype(np.float32)

    def embed(self, texts):
        return np.stack([self._embed_one(t) for t in texts])

    # ---------- normalisation ----------
    def normalise(self, text):
        t = unicodedata.normalize("NFKC", text).replace("’", "'")
        t = re.sub(r"(.)\1{2,}", r"\1\1", t)
        t = re.sub(r"\s+", " ", t).strip()
        changes = []

        def fix(m):
            w = m.group(0); lw = w.lower()
            if lw in SLANG and SLANG[lw] != lw:
                changes.append({"from": w, "to": SLANG[lw], "method": "slang / transliteration map"})
                return SLANG[lw]
            if len(lw) < 5 or lw in self.vocab or lw in self.domain or (w[0].isupper() and m.start() > 0):
                return w
            if any(lw.endswith(s) and (lw[:-len(s)] in self.vocab or lw[:-len(s)] + "e" in self.vocab) for s in ("s", "es", "ed", "ing")):
                return w
            limit = 1 if len(lw) <= 6 else 2
            best = min(((dl_distance(lw, d, limit), d) for d in sorted(self.domain)), default=(9, ""))
            if best[0] <= limit and best[1][0] == lw[0]:
                changes.append({"from": w, "to": best[1], "method": f"Damerau-Levenshtein distance {best[0]}"})
                return best[1]
            return w

        t = re.sub(r"[A-Za-z]+", fix, t)
        return t, changes

    def redact(self, text, names=True):
        """Remove direct identifiers before anything is stored."""
        found = []

        def sub(pattern, label, s, flags=re.I):
            def rep(m):
                found.append(label)
                return f"[{label}]"
            return re.sub(pattern, rep, s, flags=flags)

        t = sub(r"[\w.+-]+@[\w-]+\.[\w.]+", "EMAIL", text)
        t = sub(r"\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b", "ID-NUMBER", t)
        t = sub(r"(?<!\w)(?:\+?\d[\s-]?){9,12}\d\b", "PHONE", t)
        t = sub(r"\b(?:flat|house|door|plot)\s*(?:no\.?|number|#)\s*[\w/-]*\d[\w/-]*", "ADDRESS", t)
        t = sub(r"(?:(?<=[Mm]y name is )|(?<=Mr\. )|(?<=Mrs\. )|(?<=Dr\. )|(?<=Mr )|(?<=Mrs ))[A-Z][a-z]+(?: [A-Z][a-z]+)?", "NAME", t, 0)
        for ent in reversed(self.spacy(t).ents if names else ()):
            words = ent.text.lower().split()
            words = ent.text.split()
            if ent.label_ == "PERSON" and len(words) >= 2 and ent.text.istitle() and not any(w.lower() in self.domain for w in words):
                t = t[:ent.start_char] + "[NAME]" + t[ent.end_char:]
                found.append("NAME")
        return t, found

    # ---------- extraction ----------
    def _lexicon(self, doc, kind):
        hits = []
        for k, cid, term, parts in self.lex:
            if k != kind:
                continue
            for i, tok in enumerate(doc):
                if not ({tok.lower_, tok.lemma_.lower()} & parts[0]):
                    continue
                pos, ok = i, True
                for p in parts[1:]:  # ordered match, up to 2 intervening tokens, never across punctuation
                    nxt = None
                    for j in range(pos + 1, min(pos + 4, len(doc))):
                        if doc[j].is_punct:
                            break
                        if {doc[j].lower_, doc[j].lemma_.lower()} & p:
                            nxt = j; break
                    if nxt is None:
                        ok = False; break
                    pos = nxt
                if ok:
                    hits.append({"concept": cid, "term": term, "i": i, "j": pos + 1, "method": "lexicon", "confidence": 0.95, "similarity": None})
        hits.sort(key=lambda h: (-(h["j"] - h["i"]) , -len(h["term"])))
        kept = []
        for h in hits:  # longest match wins; one mention per concept and span
            if any(h["i"] < k["j"] and k["i"] < h["j"] and (h["concept"] == k["concept"] or (kind == "symptom" and h["j"] - h["i"] < k["j"] - k["i"])) for k in kept):
                continue
            kept.append(h)
        return sorted(kept, key=lambda h: h["i"])

    def _clauses(self, doc):
        out, start = [], 0
        for i, t in enumerate(doc):
            if t.text in ".;!?," or t.lower_ in ("but", "and", "also", "however", "with"):
                if i > start:
                    out.append((start, i))
                start = i + 1
        if start < len(doc):
            out.append((start, len(doc)))
        sents = [(s.start, s.end) for s in doc.sents]
        return list(dict.fromkeys(out + sents))

    def _semantic(self, doc, kind, covered, threshold):
        """Nearest-prototype classification of clauses using contextual embeddings."""
        ids, texts, mat = self.proto[kind]
        found, trace = {}, []
        for a, b in self._clauses(doc):
            span = doc[a:b]
            raw = re.sub(r"\b(?:for|since|from)\b[\w\s]*?\b(?:days?|weeks?|months?|hours?|yesterday|morning|night)\b", "", span.text, flags=re.I).strip(" .!?,")
            if sum(1 for t in span if t.is_alpha and not t.is_stop) < 2 and not (kind == "symptom" and any(t.pos_ in ("VERB", "NOUN", "ADJ") for t in span)):
                continue
            if len(raw.split()) < 2:
                continue
            sims = mat @ self._embed_one(raw)
            order = np.argsort(-sims)
            best = next((k for k in order if ids[k] is not None), None)
            none = max(float(sims[k]) for k in range(len(ids)) if ids[k] is None)
            top, seen = [], set()
            for k in order:
                if ids[k] not in seen:
                    seen.add(ids[k]); top.append({"label": ids[k] or "(no relevant class)", "prototype": texts[k], "similarity": round(float(sims[k]), 4)})
                if len(top) == 3:
                    break
            cid, s = ids[best], float(sims[best])
            overlap = any(a < j and i < b for i, j in covered)
            accept = s >= threshold and s > none and not overlap
            trace.append({"clause": span.text, "top": top, "none_similarity": round(none, 4), "threshold": threshold, "accepted": cid if accept else None,
                          "reason": "accepted" if accept else "already covered by lexicon" if overlap else "below threshold" if s < threshold else "closer to a non-relevant class"})
            if accept and (cid not in found or s > found[cid]["similarity"]):
                conf = 0.5 + 0.45 * min(1, (s - threshold) / (0.9 - threshold))
                found[cid] = {"concept": cid, "term": span.text, "i": a, "j": b, "method": "semantic", "confidence": round(conf, 3), "similarity": round(s, 4)}
        return list(found.values()), trace

    def _context(self, doc, h, others=()):
        """Negation / hypothetical / historical status from the left and right context of a mention."""
        sent = doc[h["i"]].sent
        start = h["i"]
        while start > sent.start:
            t = doc[start - 1]
            if t.text in ".;!?:" or t.lower_ in BREAKERS:
                break
            # a comma or 'and' followed by a new subject opens a new clause
            if (t.text == "," or t.lower_ == "and") and any(x.dep_ in ("nsubj", "nsubjpass", "expl") for x in doc[start:h["i"] + 1]):
                break
            start -= 1
        # a cue that belongs to another mention ("cannot sleep", "no appetite") is already consumed by it
        used = {k for o in others if o["method"] == "lexicon" and NEG_CUES & set(o["term"].replace("cannot", "can not").split())
                and o["j"] <= h["i"] for k in range(o["i"], o["j"])}
        left = "".join(t.text_with_ws for t in doc[start:h["i"]] if t.i not in used).lower()
        if h["method"] == "semantic":  # the clause itself may open with the cue
            first = [t for t in doc[h["i"]:h["j"]]][:1]
            if first and first[0].lower_ in ("no", "without", "never"):
                left = (left + " " + first[0].lower_).strip()
        clean = PSEUDO.sub(" ", left)
        cue = None
        for t in list(self.spacy.tokenizer(clean))[-7:]:
            if t.lower_ in NEG_CUES:
                cue = t.lower_
        right = doc[h["j"]:sent.end].text.lower()
        if cue is None and POST_NEG.match(right):
            cue = POST_NEG.match(right).group(0).strip()
        status = "negated" if cue else "hypothetical" if HYPO.search(left) else "historical" if HIST.search(sent.text.lower()) else "present"
        return status, cue

    def _severity(self, doc, h):
        a, b = max(doc[h["i"]].sent.start, h["i"] - 3), min(doc[h["i"]].sent.end, h["j"] + 3)
        for side in (range(h["i"] - 1, a - 1, -1), range(h["i"], h["j"]), range(h["j"], b)):
            for k in side:
                if doc[k].text in ",.;" or doc[k].lower_ in ("and", "but"):
                    break
                for level, words in SEVERITY.items():
                    if doc[k].lower_ in words:
                        return level, doc[k].lower_
        return 2, None

    def duration(self, text):
        t = text.lower()
        m = re.search(NUM + r"\s*(?:-|to )?\s*(hour|day|night|week|month|year)s?\b", t)
        if m:
            n = NUMWORDS.get(m.group(1)) or float(m.group(1))
            return {"days": round(n * UNIT[m.group(2)], 2), "phrase": m.group(0)}
        for pat, d in ((r"since (?:last night|yesterday night)", 0.5), (r"since (?:this )?morning|since today", 0.3), (r"(?:since |from )?day before yesterday", 2),
                       (r"since yesterday|from yesterday", 1), (r"(?:since|past|for) (?:the )?(?:last )?week|since last week", 7),
                       (r"fortnight", 14), (r"(?:since|past) (?:last )?month", 30), (r"(?:past|last) few days", 3)):
            m = re.search(pat, t)
            if m:
                return {"days": d, "phrase": m.group(0)}
        return None

    def relations(self, doc):
        """Dependency-based (subject, predicate, object) triples."""
        out = []
        for v in doc:
            if v.pos_ not in ("VERB", "AUX"):
                continue
            subj = [c for c in v.children if c.dep_ in ("nsubj", "nsubjpass", "csubj")]
            if not subj and v.dep_ in ("conj", "xcomp"):
                subj = [c for c in v.head.children if c.dep_ in ("nsubj", "nsubjpass")]
            objs = [(v.lemma_, c) for c in v.children if c.dep_ in ("dobj", "attr", "acomp")]
            for p in (c for c in v.children if c.dep_ in ("prep", "agent")):
                objs += [(f"{v.lemma_} {p.lower_}", c) for c in p.children if c.dep_ == "pobj"]
            phrase = lambda x: " ".join(t.text for t in x.subtree if t.dep_ not in ("prep", "relcl", "cc", "conj", "punct") or t == x)
            for pred, o in objs:
                neg = any(c.dep_ == "neg" for c in v.children)
                out.append({"subject": phrase(subj[0]) if subj else None, "predicate": ("not " if neg else "") + pred, "object": phrase(o)})
        return out[:8]

    def analyse(self, text, kind, semantic=True, thresholds=None):
        """Full pipeline for one complaint. kind: 'health' | 'civic'."""
        etype = "symptom" if kind == "health" else "hazard"
        th = (thresholds or THRESHOLDS)[etype]
        norm, changes = self.normalise(text)
        doc = self.spacy(norm)
        lex = self._lexicon(doc, etype)
        sem, trace = self._semantic(doc, etype, [(h["i"], h["j"]) for h in lex], th) if semantic else ([], [])
        key = "symptoms" if etype == "symptom" else "hazards"
        mentions = []
        found = lex + [s for s in sem if s["concept"] not in {x["concept"] for x in lex}]
        for h in found:
            status, cue = self._context(doc, h, found)
            sev, word = self._severity(doc, h)
            span = doc[h["i"]:h["j"]]
            mentions.append({"concept": h["concept"], "name": KB[key][h["concept"]]["name"], "type": etype, "text": span.text,
                             "start": span.start_char, "end": span.end_char, "matched": h["term"], "method": h["method"],
                             "similarity": h["similarity"], "confidence": h["confidence"], "status": status, "cue": cue,
                             "severity": sev, "severity_word": word})
        concepts = {}
        for m in mentions:
            if m["status"] == "present":
                c = concepts.get(m["concept"])
                if not c or m["confidence"] > c["confidence"]:
                    concepts[m["concept"]] = {"name": m["name"], "confidence": m["confidence"], "severity": m["severity"], "method": m["method"]}
        dur = self.duration(norm)
        low = norm.lower()
        sev = max((c["severity"] for c in concepts.values()), default=0)
        return {"kind": kind, "text": text, "normalised": norm, "corrections": changes,
                "tokens": [{"text": t.text, "lemma": t.lemma_, "pos": t.pos_, "dep": t.dep_, "stop": t.lower_ in STOP_WORDS, "punct": t.is_punct} for t in doc],
                "content_lemmas": [t.lemma_.lower() for t in doc if t.is_alpha and t.lower_ not in STOP_WORDS],
                "ner": [{"text": e.text, "label": e.label_, "start": e.start_char, "end": e.end_char} for e in doc.ents],
                "mentions": sorted(mentions, key=lambda m: m["start"]), "concepts": concepts, "classification": trace,
                "duration": dur, "severity": {0: "n/a", 1: "mild", 2: "moderate / unspecified", 3: "severe"}[sev],
                "resources": [r for r, p in RESOURCES.items() if re.search(p, low)] if kind == "civic" else [],
                "people": sorted(set(re.findall(PEOPLE, low))), "relations": self.relations(doc)}


_engine = None


def engine():
    global _engine
    if _engine is None:
        _engine = Engine()
    return _engine
