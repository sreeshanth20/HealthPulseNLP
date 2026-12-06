# CivicPulse: NLP-Based Public Health and Civic Complaint Correlation System

A local research prototype with three modules: **Health Complaints**, **Civic Complaints** and **Similarity & NLP Analysis**.

> Associations are hypotheses for investigation. They are not confirmed causation, probabilities or diagnoses. All bundled complaints and locations are synthetic.

## Install and run

Needs Python 3.10–3.13 (developed and tested on 3.13, Linux). Run from this folder.

```bash
python -m venv .venv
source .venv/bin/activate              # Windows: .venv\Scripts\activate
pip install -r requirements.txt        # needs internet once; both NLP models are bundled
python run.py                          # open http://127.0.0.1:8000
```

Options: `--port 8001`, `--reset` (delete all data, reload the demo), `--empty` (no demo data).

```bash
python -m pytest -q                    # tests
python -m app.evaluate                 # evaluation; writes data/evaluation_results.json
python -m app.evaluate --calibrate     # dev-set threshold sweep
```

## Architecture

Flask API, SQLite (`data/complaints.db`, created on first run), and a dependency-free HTML/SVG/JS interface.

| File | Role |
|---|---|
| `app/nlp.py` | normalisation, spelling, spaCy linguistics and NER, extraction, negation, duration, relations, redaction, embeddings |
| `app/correlate.py` | association score, TF-IDF baseline, clustering, emerging patterns, explanations |
| `app/evaluate.py` | metrics and method comparison |
| `app/store.py`, `app/server.py`, `app/seed.py` | persistence, API, synthetic demo data |
| `data/knowledge_base.json` | concepts, synonyms, classifier prototypes, exposure pathways with sources |
| `data/dev.json`, `data/test.json` | labelled synthetic data |

## Method

1. **Normalise:** slang and a few Hindi transliterations; Damerau-Levenshtein spelling correction toward the domain vocabulary.
2. **Linguistics:** spaCy `en_core_web_sm` (tokens, lemmas, POS, stop words, dependencies, NER).
3. **Extraction:** gap-tolerant lemma/synonym lexicon, plus nearest-prototype classification of clauses with all-MiniLM-L6-v2 for paraphrases. Thresholds (symptom 0.60, hazard 0.40) come from the dev set.
4. **Context:** rule-based negation scope, hypothetical and historical mentions, severity, duration; dependency triples (shown for explanation, not scored).
5. **Exposure–symptom bridge:** `KB = q_hazard × (1 − Π(1 − w·q_symptom))`; `E = 0.8·KB + 0.2·B`, where B is the rescaled embedding similarity between the health text and the pathway description.
6. **Score:** `0.45·E + 0.20·G + 0.18·T + 0.07·textual cosine + 0.10·recurrence`.
   `G = exp(−(d/(1.5·radius))²)`; T is 1 inside the pathway's lag window and decays outside it. Gates: KB ≥ 0.30, G ≥ 0.05, T ≥ 0.10. Levels: Weak ≥ 0.45, Moderate ≥ 0.58, Strong ≥ 0.72.
7. **Patterns:** DBSCAN over embedding, concept and geographic distance. Emerging means ≥ 3 reports in 7 days and (recent+1)/(previous+1) ≥ 2.

## Evaluation

Test set: 26 health sentences, 22 civic sentences, 28 pairs (12 positive).

| Extraction | Precision | Recall | F1 |
|---|---|---|---|
| Symptoms, lexicon only | 1.000 | 0.917 | 0.957 |
| Symptoms, lexicon + transformer | 0.971 | 0.944 | 0.958 |
| Hazards, lexicon only | 1.000 | 0.778 | 0.875 |
| Hazards, lexicon + transformer | 1.000 | 1.000 | 1.000 |

Negation F1 1.000; duration 9/9.

| Relationship detection (all pairs) | Precision | Recall | F1 | ROC AUC |
|---|---|---|---|---|
| TF-IDF cosine | 0.000 | 0.000 | 0.000 | 0.469 |
| MiniLM cosine | 0.417 | 0.833 | 0.556 | 0.531 |
| Knowledge-bridged exposure | 0.750 | 1.000 | 0.857 | 0.867 |
| Full system | 1.000 | 1.000 | 1.000 | 1.000 |

**Read these with caution.**
- One author wrote the knowledge base, dev set and test set. The data is small and synthetic, so the figures (especially the 1.000s) are optimistic and say nothing reliable about real-world accuracy.
- The dev set is very small. Baseline thresholds learned from it are weak; compare ROC AUC as well.
- The test set is not strictly untouched: it was run during development, and negation, spelling and synonym fixes (prompted by demo-data errors) and a baseline threshold tie-break rule were made afterwards. The first run gave symptom hybrid F1 0.943, negation F1 0.857 and MiniLM cosine F1 0.595.

## Known limitations

- English only, apart from a few transliterated words.
- Extraction makes mistakes. For example, "water entered homes" in a flood report can be read as drinking-water contamination.
- Negation and context rules are heuristic. Experiencer is listed but does not change scoring.
- Pathway weights, lag windows, radii and score weights are hand-set priors, not fitted epidemiological estimates. Evidence text is a short summary with a source link; verify it before any real use. No expert has reviewed the knowledge base.
- No correction for population density, season, reporting bias or multiple comparisons. Linked pairs are not independent cases.
- Correlation compares every health–civic pair, which suits thousands of complaints, not millions.

## Privacy

- Binds to 127.0.0.1 only; rejects foreign Host headers and non-JSON writes; sends nothing to external services.
- Emails, phone numbers, 12-digit IDs, house numbers and some names are redacted before storage. Redaction is best-effort and can miss identifiers.
- Coordinates are rounded to 3 decimals (about 110 m). Complaints can be permanently deleted.
- There is no login and the database is not encrypted. Do not expose it to a network or load real health data without proper safeguards and approval.

## Bundled models

| Model | Origin | SHA-256 |
|---|---|---|
| all-MiniLM-L6-v2, int8 ONNX (Apache-2.0, `models/minilm/LICENSE`) | Xenova export of sentence-transformers weights, obtained through the npm registry (`@clay-design-system/embeddings`; identical bytes in `@ryanstark24/sfgraph-models`) | `afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1` |
| its tokenizer | same export (npm `@maycombhq/embed-model`) | `da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0` |
| spaCy en_core_web_sm 3.8.0 (MIT) | official explosion/spacy-models GitHub release | `1932429db727d4bff3deed6b34cfc05df17794f4a52eeb26cf8928f7c1a0fb85` |
