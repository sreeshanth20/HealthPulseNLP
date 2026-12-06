"use strict";
const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"}[c]));
const n = (value, digits = 3) => Number(value).toFixed(digits);
const params = new URLSearchParams(location.search);
const health = params.get("health"), civic = params.get("civic"), selected = params.get("selected");
if (/^\d+$/.test(selected || "")) $("#back").href = `/?selected=${encodeURIComponent(selected)}`;

function pairCard(report) {
  return `<article class="pair-card"><span class="tag ${esc(report.kind)}">${report.kind === "health" ? "Health" : "Civic"} report #${Number(report.id)}</span><p>${esc(report.text)}</p><div class="meta">${esc(report.locality)}${report.synthetic ? " · Synthetic demo" : ""}</div></article>`;
}
function preprocessing(report) {
  const a = report.analysis;
  const changes = a.corrections.length ? a.corrections.map(c => `“${esc(c.from)}” → “${esc(c.to)}” (${esc(c.method)})`).join("; ") : "No spelling or shorthand changes.";
  return `<div class="text-box"><strong>${report.kind === "health" ? "Health" : "Civic"}</strong><p><b>Stored text:</b> ${esc(a.text)}</p><p><b>Normalised:</b> ${esc(a.normalised)}</p><p class="small-note">${changes}</p></div>`;
}
function tokenSection(report) {
  const a = report.analysis;
  const tokens = a.tokens.map(t => `<span class="token">${esc(t.text)}</span>`).join("");
  const lemmas = a.content_lemmas.map(esc).join(", ") || "None";
  return `<h3>${report.kind === "health" ? "Health" : "Civic"} report</h3><div class="token-wrap">${tokens}</div><p><b>Content lemmas:</b> ${lemmas}</p>`;
}
function mentionSection(report) {
  const rows = report.analysis.mentions.map(m => `<tr><td>“${esc(m.text)}”</td><td>${esc(m.name)}</td><td>${m.method === "lexicon" ? "Vocabulary / synonym" : "Semantic prototype"}</td><td>${esc(m.status)}${m.cue ? ` (cue: ${esc(m.cue)})` : ""}</td><td>${n(m.confidence)}</td></tr>`).join("");
  const classes = report.analysis.classification || [];
  const classRows = classes.map(c => `<tr><td>${esc(c.clause)}</td><td>${c.top.map(t => `${esc(t.label)} (${n(t.similarity)})`).join("<br>")}</td><td>${n(c.threshold)}</td><td>${esc(c.accepted ? `Accepted: ${c.accepted}` : c.reason)}</td></tr>`).join("");
  const entities = report.analysis.ner.map(e => `${esc(e.text)} (${esc(e.label)})`).join(", ") || "None detected";
  const relations = report.analysis.relations.map(q => `${esc(q.subject || "—")} → ${esc(q.predicate)} → ${esc(q.object)}`).join("<br>") || "None detected";
  return `<h3>${report.kind === "health" ? "Health" : "Civic"} report</h3>${rows ? `<div class="table-scroll"><table><thead><tr><th>Text found</th><th>Concept</th><th>Method</th><th>Context</th><th>Confidence</th></tr></thead><tbody>${rows}</tbody></table></div>` : "<p>No relevant mentions detected.</p>"}${classRows ? `<details><summary>View semantic classification decisions</summary><p>The system compares each clause with example phrases and a non-relevant class. A class is accepted only when it passes its threshold, beats the non-relevant class, and is not already covered by a vocabulary match.</p><div class="table-scroll"><table><thead><tr><th>Clause</th><th>Top classes and cosine</th><th>Threshold</th><th>Decision</th></tr></thead><tbody>${classRows}</tbody></table></div></details>` : ""}<details><summary>View other language analysis</summary><p>spaCy also identifies named entities and dependency-based subject–predicate–object relations. These relations are shown for context and are not directly scored.</p><p><b>Named entities:</b> ${entities}</p><p><b>Relations:</b><br>${relations}</p></details>`;
}
function render(d, meta) {
  const r = d.result, x = r.exposure;
  if (!x) return '<div class="detail-section"><h2>No matching pathway</h2><p>The reports no longer have a detectable exposure–symptom pathway.</p></div>';
  const p = x.pathway, h = d.health, c = d.civic;
  const factors = [["Exposure–symptom link", "exposure"], ["Geographic proximity", "geo"], ["Timing", "temporal"], ["Text similarity", "textual"], ["Nearby recurring reports", "recurrence"]];
  const factorRows = factors.map(([label,k]) => `<tr><td>${label}</td><td>${n(r.features[k],4)}</td><td>${n(d.weights[k],2)}</td><td>${n(r.contributions[k],4)}</td></tr>`).join("");
  const symptomRows = x.terms.map(t => `<tr><td>${esc(t.name)}</td><td>${n(t.weight)}</td><td>${n(t.confidence)}</td><td>${n(t.product)}</td></tr>`).join("");
  const products = x.terms.map(t => `(1 − ${n(t.product,4)})`).join(" × ");
  const equation = factors.map(([,k]) => `${n(d.weights[k],2)} × ${n(r.features[k],4)}`).join(" + ");
  const shared = d.tfidf.shared.map(t => esc(t.term)).join(", ") || "none";
  const lag = r.lag_days, lo = p.lag_days[0], hi = p.lag_days[1];
  const timingRule = lag >= lo && lag <= hi ? "The estimated lag is within the reference window, so the timing value is 1." : lag < lo ? `The estimated lag is before the reference window; an exponential decay is applied with a ${n(lag < 0 ? 3 : Math.max(3,lo))}-day scale.` : "The estimated lag is after the reference window; an exponential decay is applied with a 14-day scale.";
  return `<div class="detail-hero"><div class="eyebrow">Connection explained</div><h1>${esc(p.name)}</h1><p>Follow how the reports were processed and why the system identified this possible relationship.</p><span class="tag level-${esc((r.level || "weak").toLowerCase())}">${esc(r.level || "Below threshold")} association · score ${n(r.score)}</span></div><div class="report-pair">${pairCard(c)}${pairCard(h)}</div><div class="notice-box">This is a research hypothesis, not proof that the civic issue caused the health concern. Scores are not probabilities or medical diagnoses.</div>
  <section class="detail-section"><div class="step-kicker">Step 01</div><h2>Preprocessing</h2><p>Before storage, the system attempts to remove direct identifiers. It then normalises spelling, shorthand and repeated characters before analysing the text. Redaction is best effort.</p>${preprocessing(h)}${preprocessing(c)}</section>
  <section class="detail-section"><div class="step-kicker">Step 02</div><h2>Tokenization and word forms</h2><p>spaCy splits each normalised report into tokens. It also produces lemmas (base word forms) and identifies common stop words. The content lemmas below exclude stop words and non-alphabetic tokens; the full token list remains available to the extraction rules.</p>${tokenSection(h)}${tokenSection(c)}</section>
  <section class="detail-section"><div class="step-kicker">Step 03</div><h2>Identify symptoms and hazards</h2><p>The vocabulary matcher uses terms, synonyms and lemmas. For phrases not already covered, a transformer compares clauses with example phrases. Context rules mark negated, hypothetical and historical mentions; only concepts marked present contribute to the connection.</p>${mentionSection(h)}${mentionSection(c)}</section>
  <section class="detail-section"><div class="step-kicker">Step 04 · Detailed walkthrough</div><h2>How the two reports are connected</h2><h3>1. Match extracted concepts to a pathway</h3><p>The civic report contains <b>${esc(meta.hazards[x.hazard] || x.hazard)}</b> (extraction confidence ${n(x.hazard_confidence)}). The health report contains the symptoms below. The knowledge base links them through <b>${esc(p.name)}</b>:</p><div class="text-box"><p>${p.chain.map(esc).join(" → ")}</p></div><p>${esc(p.evidence)} <a href="${esc(p.source.url)}" target="_blank" rel="noopener noreferrer">Read supporting source ↗</a></p><div class="table-scroll"><table><thead><tr><th>Symptom</th><th>Pathway weight</th><th>Extraction confidence</th><th>Weight × confidence</th></tr></thead><tbody>${symptomRows}</tbody></table></div><p>Weights are hand-set strengths in the knowledge base. The model combines the symptom evidence using a noisy-OR, then applies the hazard confidence:</p><div class="calc">Symptom evidence = 1 − ${products} = ${n(x.noisy_or,4)}<br>Knowledge-base match = ${n(x.hazard_confidence,4)} × ${n(x.noisy_or,4)} = ${n(x.kb,4)}</div>
  <h3>2. Compare meaning with transformer embeddings</h3><p>The all-MiniLM-L6-v2 model produces ${Number(d.embedding.health.dim)}-dimension vectors for the texts. Mean pooling and normalisation create one vector per text; cosine similarity compares their direction. The health report is compared with this pathway description:</p><div class="text-box">${esc(p.health_text)}</div><div class="calc">Health ↔ pathway cosine = ${n(x.bridge_cosine,4)}<br>Adjusted bridge = clip((${n(x.bridge_cosine,4)} − 0.15) / 0.55, 0, 1) = ${n(x.bridge,4)}<br>Exposure score = 0.80 × ${n(x.kb,4)} + 0.20 × ${n(x.bridge,4)} = ${n(x.score,4)}</div><p>For the direct report-to-report comparison, the embedding cosine is <b>${n(d.embedding.cosine,4)}</b>; negative values are treated as zero in the final score. Different wording can still be linked through the knowledge-base pathway.</p><p>As a separate word-overlap baseline, TF-IDF cosine is <b>${n(d.tfidf.cosine,4)}</b>; shared terms: ${shared}. TF-IDF is shown for comparison and is not an additional component of the final score.</p>
  <h3>3. Include location, timing and recurrence</h3><p><b>Distance:</b> ${n(r.km,3)} km (haversine), using rounded stored coordinates; pathway radius ${n(p.radius_km)} km.</p><div class="calc">Geographic value = exp(−(distance / (1.5 × radius))²) = ${n(r.features.geo,4)}</div><p><b>Timing:</b> estimated onset gap ${n(lag,2)} days; pathway reference window ${n(lo,2)} to ${n(hi,2)} days. ${esc(timingRule)} If a duration is not detected, the report time is used as the estimated onset.</p><div class="calc">Timing value = ${n(r.features.temporal,4)}</div><p><b>Recurrence:</b> ${r.n_health} nearby compatible health reports and ${r.n_civic} related civic reports meet the model’s recurrence conditions.</p><div class="calc">Recurrence = 1 − exp(−(max(0, ${r.n_health} − 1) + max(0, ${r.n_civic} − 1)) / 4) = ${n(r.features.recurrence,4)}</div>
  <h3>4. Calculate the association score</h3><p>The model multiplies each evidence value by its hand-set weight and adds the contributions. The values below are rounded for display, so recalculating from them can differ slightly.</p><div class="table-scroll"><table><thead><tr><th>Evidence</th><th>Value</th><th>Weight</th><th>Contribution</th></tr></thead><tbody>${factorRows}</tbody></table></div><div class="calc">${equation} = ${n(r.score,4)}</div><p>To be reported, the knowledge-base match must be at least ${n(d.gates.kb,2)}, geography at least ${n(d.gates.geo,2)}, and timing at least ${n(d.gates.temporal,2)}. This pair ${r.eligible ? "passes" : "does not pass"} those gates. Classification thresholds: ${d.levels.map(l => `${esc(l[1])} ≥ ${n(l[0],2)}`).join("; ")}.</p><p class="small-note">These figures are model inputs and research scores, not measured probabilities. They do not establish a causal relationship.</p></section>`;
}

async function init() {
  if (!/^\d+$/.test(health || "") || !/^\d+$/.test(civic || "")) { $("#detail").innerHTML = '<p class="detail-error">The report identifiers are missing or invalid. Return to reports and select a connection.</p>'; return; }
  try {
    const [response, metaResponse] = await Promise.all([fetch(`/api/explain/${health}/${civic}`), fetch("/api/meta")]);
    if (!response.ok) throw new Error(response.status === 404 ? "One of these reports no longer exists." : `Unable to load this connection (${response.status}).`);
    if (!metaResponse.ok) throw new Error("Unable to load the connection reference data.");
    $("#detail").innerHTML = render(await response.json(), await metaResponse.json());
  } catch (error) { $("#detail").innerHTML = `<p class="detail-error">${esc(error.message)}</p>`; }
}
init();
