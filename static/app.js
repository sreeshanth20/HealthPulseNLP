"use strict";
const $ = (s, e = document) => e.querySelector(s), view = $("#view");
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]));
const f = (x, n = 3) => x == null ? "–" : Number(x).toFixed(n);
const when = t => new Date(t * 1000).toLocaleString([], {day: "numeric", month: "short", hour: "2-digit", minute: "2-digit"});
const badge = l => `<span class="badge ${l || "None"}">${l || "Not reported"}</span>`;
const bar = (v, col) => `<div class="bar"><i style="width:${Math.max(0, Math.min(1, v)) * 100}%${col ? ";background:" + col : ""}"></i></div>`;
const table = (head, rows) => `<div class="tablewrap"><table><tr>${head.map(h => `<th>${h}</th>`).join("")}</tr>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join("")}</tr>`).join("")}</table></div>`;
const KCOL = {exposure: "#4f46e5", geo: "#0f8b8d", temporal: "#d97706", textual: "#db2777", recurrence: "#65a30d"};
const KNAME = {exposure: "Exposure–symptom", geo: "Geographic", temporal: "Temporal", textual: "Textual similarity", recurrence: "Recurrence"};
let META, DATA, page = "health", tab = "corr", sel = null, signal = null, netSignal = "all", shown = 40;

async function api(url, opt) {
  const r = await fetch(url, opt);
  if (!r.ok) { let m = "Request failed (" + r.status + ")"; try { m = (await r.json()).error || m; } catch {} throw new Error(m); }
  return r.status === 204 ? null : r.json();
}
const post = (url, body) => api(url, {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body)});

function highlight(text, spans) {
  let out = "", pos = 0;
  for (const s of [...spans].sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (s.start < pos) continue;
    out += esc(text.slice(pos, s.start)) + `<mark class="${s.cls}" title="${esc(s.title)}">${esc(text.slice(s.start, s.end))}<sup>${esc(s.tag)}</sup></mark>`;
    pos = s.end;
  }
  return out + esc(text.slice(pos));
}
function marked(a, withNer = true) {
  const spans = a.mentions.map(m => ({start: m.start, end: m.end, cls: m.status === "present" ? m.type : m.status,
    tag: (m.status === "present" ? "" : m.status + " ") + m.name, title: `${m.method} · confidence ${m.confidence}${m.cue ? " · cue: " + m.cue : ""}`}));
  if (withNer) for (const e of a.ner) if (!spans.some(s => e.start < s.end && s.start < e.end)) spans.push({start: e.start, end: e.end, cls: "ner", tag: e.label, title: "spaCy named entity"});
  return highlight(a.normalised, spans);
}
function summary(a) {
  const cls = a.kind === "health" ? "symptom" : "hazard";
  const chips = Object.values(a.concepts).map(c => `<span class="chip ${cls}" title="${c.method}, confidence ${c.confidence}">${esc(c.name)}${c.method === "semantic" ? " ✦" : ""}</span>`).join("");
  const off = a.mentions.filter(m => m.status !== "present").map(m => `<span class="chip negated" title="${m.status}">${esc(m.name)}</span>`).join("");
  const info = [a.duration && `Duration ≈ ${a.duration.days} day(s)`, a.kind === "health" && `Severity: ${a.severity}`,
    a.resources.length && `Affected: ${a.resources.join(", ")}`, a.people.length && `People: ${a.people.join(", ")}`].filter(Boolean);
  return `<div>${chips || '<span class="muted">No health-relevant ' + cls + " detected</span>"}${off}</div><small class="muted">${esc(info.join(" · "))}</small>`;
}
function analysisCard(a) {
  return `<div class="complaint ${a.kind}">${marked(a)}</div>${summary(a)}
  ${a.corrections.length ? `<p><small>Normalised: ${a.corrections.map(c => `<span class="chip syn">${esc(c.from)} → ${esc(c.to)}</span>`).join("")}</small></p>` : ""}
  ${a.redactions?.length ? `<p><small class="muted">Redacted before processing: ${esc(a.redactions.join(", "))}</small></p>` : ""}
  ${a.relations.length ? `<h4>Extracted relations</h4>${table(["Subject", "Predicate", "Object"], a.relations.map(r => [esc(r.subject || "–"), esc(r.predicate), esc(r.object)]))}` : ""}`;
}

/* ---------- complaint pages ---------- */
async function complaintPage(kind) {
  const list = await api("/api/complaints?kind=" + kind);
  const h = kind === "health", now = new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 16);
  const example = h ? "I have fever, loose motions and stomach pain for two days." : "Sewage is mixing with drinking water in my locality.";
  view.innerHTML = `<h2>${h ? "Health" : "Civic"} Complaints</h2><p class="muted">${h ? "Describe symptoms in your own words." : "Describe an environmental or civic problem in your own words."} Names, phone numbers and ID numbers are redacted when recognised; coordinates are stored rounded to about 110 m. Do not enter personal identifiers.</p>
  <div class="grid two"><div class="grid" style="align-content:start"><form class="card" id="form">
   <label for="text">Complaint</label><textarea id="text" required minlength="5" maxlength="1000" placeholder="e.g. ${example}"></textarea>
   <div class="row"><div><label for="loc">Locality</label><select id="loc">${Object.keys(META.localities).map(n => `<option>${esc(n)}</option>`).join("")}<option value="">Custom location…</option></select></div>
   <div><label for="ts">Date and time</label><input id="ts" type="datetime-local" value="${now}" max="${now}" required></div></div>
   <div class="row" id="custom" hidden><div><label for="name">Area name</label><input id="name" maxlength="60"></div><div><label for="lat">Latitude</label><input id="lat" type="number" step="any" min="-90" max="90"></div><div><label for="lon">Longitude</label><input id="lon" type="number" step="any" min="-180" max="180"></div><button type="button" class="btn alt" id="geo">Use my location</button></div>
   <div class="row" style="margin-top:14px"><button class="btn">Submit and analyse</button><button type="button" class="btn alt" id="prev">Preview NLP only</button></div><p class="error" id="err"></p></form>
   <div class="card" id="result"><h3>Live NLP extraction</h3><p class="muted">Preview or submit to see highlighted entities, negation, duration and correlations.</p></div></div>
  <div class="card"><div class="row"><h3>${list.length} complaints</h3><input id="q" placeholder="Filter by text, locality or ${h ? "symptom" : "hazard"}"></div><div class="scroll" id="list"></div></div></div>`;
  const draw = q => $("#list").innerHTML = list.filter(c => (c.text + c.locality + Object.values(c.analysis.concepts).map(x => x.name).join(" ")).toLowerCase().includes(q.toLowerCase()))
    .map(c => `<div class="item"><div class="meta"><span>#${c.id} · ${esc(c.locality)} · ${when(c.ts)} ${c.synthetic ? '<span class="chip syn">SYNTHETIC</span>' : ""}</span><button class="btn alt small" data-del="${c.id}">Delete</button></div><p style="margin:6px 0">${marked(c.analysis, false)}</p>${summary(c.analysis)}</div>`).join("") || '<p class="muted">No complaints match.</p>';
  draw(""); $("#q").oninput = e => draw(e.target.value);
  $("#loc").onchange = e => $("#custom").hidden = !!e.target.value;
  $("#geo").onclick = () => navigator.geolocation?.getCurrentPosition(p => { $("#lat").value = p.coords.latitude.toFixed(3); $("#lon").value = p.coords.longitude.toFixed(3); }, () => $("#err").textContent = "Location unavailable; enter coordinates.");
  const fail = e => $("#err").textContent = e.message;
  $("#prev").onclick = () => { $("#err").textContent = ""; post("/api/preview", {kind, text: $("#text").value}).then(a => $("#result").innerHTML = "<h3>NLP preview (not saved)</h3>" + analysisCard(a)).catch(fail); };
  $("#form").onsubmit = async e => {
    e.preventDefault(); $("#err").textContent = "";
    const name = $("#loc").value, p = META.localities[name] || [parseFloat($("#lat").value), parseFloat($("#lon").value)];
    try {
      const r = await post("/api/complaints", {kind, text: $("#text").value, locality: name || $("#name").value, lat: p[0], lon: p[1], timestamp: new Date($("#ts").value).toISOString()});
      await complaintPage(kind);
      $("#result").innerHTML = `<h3>Saved as #${r.complaint.id}</h3>${analysisCard({...r.complaint.analysis, redactions: r.complaint.redactions})}<h4>${r.correlations.length} potential correlation(s)</h4>` +
        r.correlations.slice(0, 6).map(p => `<button class="pick" data-open="${p.health_id},${p.civic_id}">${badge(p.level)} <b>${esc(p.pathway_name)}</b> · score ${f(p.score, 2)} · #${p.civic_id} ↔ #${p.health_id} · ${f(p.km, 2)} km</button>`).join("");
    } catch (x) { fail(x); }
  };
}

/* ---------- analysis ---------- */
async function analysisPage() {
  DATA = await api("/api/analysis");
  const s = DATA.stats, em = DATA.clusters.filter(c => c.emerging);
  view.innerHTML = `<h2>Similarity &amp; NLP Analysis</h2><p class="muted">Transformer embeddings, a documented exposure–symptom knowledge base, distance, timing and recurrence combined in a transparent score.</p>
  <div class="stats">${[[s.health, "health complaints"], [s.civic, "civic complaints"], [s.pairs, "reported associations"], [DATA.signals.length, "locality signals"], [em.length, "emerging patterns"]].map(([n, l]) => `<div class="card stat"><b>${n}</b><span class="muted">${l}</span></div>`).join("")}</div>
  <div class="tabs">${[["corr", "Correlations"], ["net", "Relationship graph"], ["map", "Map & clusters"], ["time", "Timeline"], ["test", "Compare any pair"], ["eval", "Evaluation"]].map(([k, l]) => `<button data-tab="${k}" class="${k === tab ? "on" : ""}">${l}</button>`).join("")}</div><div id="body"></div>`;
  ({corr: corrTab, net: netTab, map: mapTab, time: timeTab, test: testTab, eval: evalTab})[tab]();
}
const byId = id => DATA.complaints.find(c => c.id === id);

function corrTab() {
  const pairs = DATA.pairs.filter(p => !signal || p.pathway + "|" + p.locality === signal);
  if (!sel || !DATA.pairs.some(p => p.health_id + "," + p.civic_id === sel)) sel = pairs[0] ? pairs[0].health_id + "," + pairs[0].civic_id : null;
  $("#body").innerHTML = `<h3>Locality signals <small class="muted">(select to filter; strength = mean of the five best pairs)</small></h3>
  <div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:8px">${DATA.signals.map(g => { const k = g.pathway + "|" + g.locality; return `<button class="pick ${signal === k ? "on" : ""}" data-signal="${esc(k)}">${badge(g.level)} <b>${esc(g.name)}</b><br><small>${esc(g.locality)} · ${g.civic} civic ↔ ${g.health} health · ${f(g.strength, 2)}</small></button>`; }).join("") || '<p class="muted">No associations yet.</p>'}</div>
  <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr));margin-top:10px"><div class="card" style="max-width:100%"><h3>${pairs.length} associated pairs</h3><div class="scroll">${pairs.slice(0, shown).map(p => { const k = p.health_id + "," + p.civic_id; return `<button class="pick ${sel === k ? "on" : ""}" data-sel="${k}"><div class="meta"><span>${badge(p.level)} <b>${f(p.score, 2)}</b></span><span>${f(p.km, 2)} km · ${esc(p.locality)}</span></div><b>${esc(p.hazard_name)}</b> → ${p.symptoms.map(x => esc(META.symptoms[x])).join(", ")}<br><small class="muted">C#${p.civic_id}: ${esc(byId(p.civic_id).text.slice(0, 65))}<br>H#${p.health_id}: ${esc(byId(p.health_id).text.slice(0, 65))}</small></button>`; }).join("")}${pairs.length > shown ? '<button class="btn alt" data-more="1">Show more</button>' : ""}</div></div>
  <div id="detail" style="grid-column:span 2;min-width:0"></div></div>`;
  if (matchMedia("(max-width:1050px)").matches) $("#detail").style.gridColumn = "auto";
  if (sel) detail(sel, $("#detail"));
}

async function detail(key, box) {
  box.innerHTML = '<div class="card">Computing explanation…</div>';
  const [h, c] = key.split(",");
  const d = await api(`/api/explain/${h}/${c}`);
  if (!box.isConnected) return;
  box.innerHTML = explanation(d);
}
function card(c) {
  return `<div class="complaint ${c.kind}"><div class="meta"><b>${c.kind === "health" ? "Health" : "Civic"} #${c.id}</b><span>${esc(c.locality)} (${c.lat}, ${c.lon})<br>reported ${when(c.ts)}</span></div><p style="margin:7px 0">${marked(c.analysis, false)}</p>${summary(c.analysis)}</div>`;
}
function explanation(d) {
  const r = d.result, x = r.exposure, H = d.health, C = d.civic, p = x?.pathway, E = d.embedding, T = d.tfidf;
  let first = `<div class="card"><div class="part" style="margin-top:0;border:0;padding:0"><h2>FIRST — What potentially causes what?</h2></div>
   <p>${badge(r.level)} <b style="font-size:22px">${f(r.score, 3)}</b> association score ${r.eligible ? "" : "(not eligible)"} · <span class="muted">${esc(r.reason)}</span></p>`;
  if (p) first += `<h3>${esc(p.name)} <small class="muted">(hypothesis: ${esc(p.conditions)})</small></h3><div class="chain">${p.chain.map(s => `<span>${esc(s)}</span>`).join("<i>→</i>")}<i>⇢</i><span style="background:#fdecec">Reported: ${x.terms.map(t => esc(t.name)).join(", ")}</span></div>`;
  first += `<div class="grid half"><div><small><b>Potential environmental exposure</b></small>${card(C)}</div><div><small><b>Possibly related health report</b></small>${card(H)}</div></div>`;
  if (p) first += table(["Distance", "Estimated hazard start", "Estimated symptom onset", "Lag", "Plausible window"], [[f(r.km, 2) + " km", when(d.temporal.civic_onset), when(d.temporal.health_onset), f(r.lag_days, 1) + " days", p.lag_days.join("–") + " days"]]) +
   `<h4>Supporting evidence</h4><p>${esc(p.evidence)} <br><a href="${esc(p.source.url)}" target="_blank" rel="noreferrer noopener">${esc(p.source.title)}</a></p><p>Corroboration nearby: <b>${r.n_health}</b> compatible health report(s), <b>${r.n_civic}</b> civic report(s) of this hazard.</p>
   <p class="muted"><small>This is a potential relationship. It is not confirmed causation: other exposures, coincidence and reporting bias are not ruled out. Field investigation and clinical or laboratory confirmation are required.</small></p>`;
  first += "</div>";
  const steps = [];
  const both = fn => `<h4>Health</h4>${fn(H.analysis)}<h4>Civic</h4>${fn(C.analysis)}`;
  steps.push(["Text normalisation, spelling and privacy redaction", both(a => `<p><code>${esc(a.text)}</code><br>→ <code>${esc(a.normalised)}</code></p>${a.corrections.map(k => `<span class="chip syn">${esc(k.from)} → ${esc(k.to)} (${esc(k.method)})</span>`).join("") || "<small class=muted>No spelling or slang changes.</small>"}`)]);
  steps.push(["Tokenisation, lemmatisation, POS tags, stop words and dependencies (spaCy)", both(a => table(["Token", "Lemma", "POS", "Dependency", "Stop word"], a.tokens.filter(t => !t.punct).map(t => [esc(t.text), esc(t.lemma), t.pos, t.dep, t.stop ? "yes" : ""])))]);
  steps.push(["Named entities and domain entity extraction (synonym lexicon + transformer)", both(a => `<p>${marked(a)}</p>` + table(["Mention", "Concept", "Method", "Matched term / similarity", "Severity", "Confidence"], a.mentions.map(m => [esc(m.text), esc(m.name), m.method, m.method === "lexicon" ? esc(m.matched) : f(m.similarity), m.type === "symptom" ? m.severity + (m.severity_word ? " (" + esc(m.severity_word) + ")" : "") : "–", m.confidence])))]);
  steps.push(["Negation and context", both(a => table(["Concept", "Status", "Cue", "Used for scoring"], a.mentions.map(m => [esc(m.name), m.status, esc(m.cue || "–"), m.status === "present" ? "yes" : "no"])) + `<small>Duration: ${a.duration ? esc(a.duration.phrase) + " = " + a.duration.days + " d" : "not stated"} · People: ${esc(a.people.join(", ") || "–")} · Resources: ${esc(a.resources.join(", ") || "–")}</small>`) + `<h4>Dependency relations</h4>${table(["Complaint", "Subject", "Predicate", "Object"], [H, C].flatMap(z => z.analysis.relations.map(q => [z.kind, esc(q.subject || "–"), esc(q.predicate), esc(q.object)])))}`]);
  steps.push(["Symptom and hazard classification (nearest prototype)", both(a => a.classification.length ? table(["Clause", "Top classes (cosine)", "Best 'irrelevant' class", "Threshold", "Decision"], a.classification.map(k => [esc(k.clause), k.top.map(t => `${esc(t.label)} ${f(t.similarity)}`).join("<br>"), f(k.none_similarity), k.threshold, esc((k.accepted ? "✓ " + k.accepted : k.reason))])) : "<small>No clause needed classification.</small>")]);
  steps.push(["Traditional baseline: TF-IDF cosine similarity", `<p>Fitted on ${T.documents} documents, ${T.vocabulary} uni/bi-gram features. w = (1+ln tf)·idf, L2 normalised.</p><div class="grid half">${[["Health", T.health_terms], ["Civic", T.civic_terms]].map(([n, l]) => `<div><b>${n}</b>${table(["Term", "idf", "weight"], l.map(t => [esc(t.term), t.idf, t.weight]))}</div>`).join("")}</div>${T.shared.length ? table(["Shared term", "w health", "w civic", "product"], T.shared.map(t => [esc(t.term), t.a, t.b, t.product])) : "<p><b>No shared terms</b>, so word overlap cannot see this relationship.</p>"}<div class="formula">cos_tfidf = Σ shared products = ${f(T.cosine, 4)}</div>`]);
  steps.push(["Contextual transformer embeddings and semantic similarity", `<p>${esc(E.model)}</p>${[["Health", E.health], ["Civic", E.civic]].map(([n, v]) => `<p><b>${n}</b> WordPieces: <code>${esc(v.wordpieces.join(" "))}</code><br>${v.dim}-d vector [${v.head.join(", ")}, …], ‖v‖ = ${v.norm}</p>`).join("")}${table(["Dimension", "health", "civic", "product"], E.largest_terms.map(t => [t.dim, t.h, t.c, t.product]))}<div class="formula">textual similarity = h·c = Σ(i=1..${E.health.dim}) hᵢcᵢ = ${f(E.cosine, 4)}   (largest six terms shown)</div><small>Textual similarity measures similar meaning of wording. It is deliberately weighted low: a hazard and a symptom need not sound alike.</small>`]);
  if (x) {
    steps.push(["Relation inference: exposure–symptom knowledge bridge", `<p>Hazard <b>${esc(META.hazards[x.hazard])}</b> (confidence ${f(x.hazard_confidence)}) → pathway <b>${esc(p.name)}</b>.</p>${table(["Symptom", "KB weight w", "Extraction confidence q", "w·q"], x.terms.map(t => [esc(t.name), t.weight, t.confidence, f(t.product)]))}
     <div class="formula">noisy-OR = 1 − Π(1 − w·q) = 1 − ${x.terms.map(t => `(1 − ${f(t.product)})`).join("·")} = ${f(x.noisy_or)}
KB = q_hazard × noisy-OR = ${f(x.hazard_confidence)} × ${f(x.noisy_or)} = ${f(x.kb)}
embedding bridge: cos(health complaint, "${esc(p.health_text)}") = ${f(x.bridge_cosine)}
B = clip((cos − 0.15) / 0.55, 0, 1) = ${f(x.bridge)}
E = 0.8·KB + 0.2·B = ${f(x.score)}</div>`]);
    steps.push(["Geographic evidence", `<div class="formula">haversine distance d = ${f(r.km, 3)} km   (stored coordinates, 3 decimals)
G = exp(−(d / (1.5 × ${p.radius_km} km))²) = ${f(r.features.geo)}</div>`]);
    steps.push(["Temporal evidence", `<div class="formula">symptom onset = report time − stated duration (${H.analysis.duration?.days ?? 0} d)
hazard start = report time − stated duration (${C.analysis.duration?.days ?? 0} d)
lag = ${f(r.lag_days, 2)} d; window ${p.lag_days[0]}–${p.lag_days[1]} d
T = 1 inside the window, exponential decay outside = ${f(r.features.temporal)}</div>`]);
    steps.push(["Recurring pattern evidence", `<div class="formula">R = 1 − exp(−((n_health − 1)⁺ + (n_civic − 1)⁺) / 4), n_health=${r.n_health}, n_civic=${r.n_civic} → R = ${f(r.features.recurrence)}</div>`]);
    steps.push(["Final association score and contribution of each technique", `<div class="stack">${Object.entries(r.contributions).map(([k, v]) => `<i title="${KNAME[k]} ${f(v)}" style="width:${v * 100}%;background:${KCOL[k]}"></i>`).join("")}</div>${table(["Evidence", "Value", "Weight", "Contribution", ""], Object.entries(r.contributions).map(([k, v]) => [`<span style="color:${KCOL[k]}">■</span> ${KNAME[k]}`, f(r.features[k]), d.weights[k], f(v, 4), bar(r.features[k], KCOL[k])]))}<div class="formula">score = ${Object.entries(r.contributions).map(([k, v]) => `${d.weights[k]}×${f(r.features[k])}`).join(" + ")} = ${f(r.score, 4)}
gates: KB ≥ ${d.gates.kb}, G ≥ ${d.gates.geo}, T ≥ ${d.gates.temporal} → ${r.eligible ? "passed" : "FAILED"}
levels: ${d.levels.map(l => l[1] + " ≥ " + l[0]).join(", ")}</div><small>Weights are hand-set research priors, not learned and not causal probabilities.</small>`]);
  }
  return first + `<div class="card" style="margin-top:14px"><h2>SECOND — How did NLP identify it?</h2><div class="row" style="margin:10px 0"><button class="btn" data-step="1">Next step ▸</button><button class="btn alt" data-step="all">Expand / collapse all</button><span></span></div><div class="steps">${steps.map((s, i) => `<details ${i === 0 ? "open" : ""}><summary>Step ${i + 1}. ${s[0]}</summary><div>${s[1]}</div></details>`).join("")}</div></div>`;
}

const trunc = (s, n) => s.length > n ? s.slice(0, n - 1) + "…" : s;
function netTab() {
  const opts = `<option value="all">Overview: hazard → pathway → symptom</option>` + DATA.signals.map(g => { const k = g.pathway + "|" + g.locality; return `<option value="${esc(k)}" ${k === netSignal ? "selected" : ""}>Complaints: ${esc(g.name)} — ${esc(g.locality)}</option>`; }).join("");
  const pairs = DATA.pairs.filter(p => netSignal === "all" || p.pathway + "|" + p.locality === netSignal);
  let cols, edges = new Map();
  const add = (a, b, w, extra) => { const k = a + ">" + b, e = edges.get(k) || {a, b, n: 0, w: 0, extra}; e.n++; e.w = Math.max(e.w, w); edges.set(k, e); };
  if (netSignal === "all") {
    cols = [new Map(), new Map(), new Map()];
    for (const p of pairs) {
      cols[0].set("z" + p.hazard, p.hazard_name); cols[1].set("p" + p.pathway, p.pathway_name); add("z" + p.hazard, "p" + p.pathway, p.score);
      for (const s of p.symptoms) { cols[2].set("s" + s, META.symptoms[s]); add("p" + p.pathway, "s" + s, p.score); }
    }
  } else {
    cols = [new Map(), new Map()];
    for (const p of pairs) { cols[0].set("c" + p.civic_id, `#${p.civic_id} ${byId(p.civic_id).text}`); cols[1].set("h" + p.health_id, `#${p.health_id} ${byId(p.health_id).text}`); add("c" + p.civic_id, "h" + p.health_id, p.score, p.health_id + "," + p.civic_id); }
  }
  const W = 1100, n = Math.max(1, ...cols.map(c => c.size)), H = Math.max(300, n * 38 + 30), bw = cols.length === 3 ? 245 : 390, pos = {};
  cols.forEach((c, i) => [...c.keys()].forEach((k, j) => pos[k] = [i * (W - bw) / (cols.length - 1), (j + .5) * H / c.size, c.get(k), i]));
  const svg = [...edges.values()].map(e => { const A = pos[e.a], B = pos[e.b], x1 = A[0] + bw, x2 = B[0], m = (x1 + x2) / 2; return `<path d="M${x1} ${A[1]}C${m} ${A[1]} ${m} ${B[1]} ${x2} ${B[1]}" fill="none" stroke="#4f46e5" stroke-opacity="${.15 + e.w * .55}" stroke-width="${netSignal === "all" ? 1 + Math.sqrt(e.n) * 1.4 : 1 + e.w * 3}" data-node="${e.a} ${e.b}" data-tip="${esc(A[2] + " → " + B[2] + "\n" + (e.extra ? "score " + f(e.w, 2) + " · click to explain" : e.n + " link(s), best " + f(e.w, 2)))}" ${e.extra ? `data-open="${e.extra}"` : ""}/>`; }).join("") +
    Object.entries(pos).map(([k, [x, y, label, i]]) => `<g data-node="${k}" data-hover="${k}" data-tip="${esc(label)}"><rect x="${x}" y="${y - 14}" width="${bw}" height="28" rx="7" fill="${k[0] === "s" || k[0] === "h" ? "#fdecec" : k[0] === "p" ? "#eef0fb" : "#e3f4f4"}" stroke="#cfd6e4"/><text x="${x + 9}" y="${y + 4}">${esc(trunc(label, cols.length === 3 ? 38 : 60))}</text></g>`).join("");
  $("#body").innerHTML = `<div class="card"><select id="netsel">${opts}</select><p class="muted"><small>Hover to isolate connections. In complaint view, click an edge for its full explanation.</small></p><div class="tablewrap"><svg viewBox="0 0 ${W} ${H}" style="min-width:700px">${svg}</svg></div></div><div id="netdetail" style="margin-top:14px"></div>`;
  $("#netsel").onchange = e => { netSignal = e.target.value; netTab(); };
}

function mapTab() {
  const cs = DATA.complaints; if (!cs.length) return $("#body").innerHTML = "<div class=card>No data.</div>";
  const lat0 = cs.reduce((a, c) => a + c.lat, 0) / cs.length, k = Math.cos(lat0 * Math.PI / 180) * 111.32;
  const xy = c => [c.lon * k, -c.lat * 110.57];
  const P = cs.map(xy), xs = P.map(p => p[0]), ys = P.map(p => p[1]);
  const W = 1000, H = 640, x0 = Math.min(...xs) - 1, y0 = Math.min(...ys) - 1, sc = Math.min(W / (Math.max(...xs) - x0 + 1), H / (Math.max(...ys) - y0 + 1));
  const at = c => { const [x, y] = xy(c); return [(x - x0) * sc, (y - y0) * sc]; };
  let s = DATA.clusters.map(c => { const [x, y] = at(c), col = c.kind === "health" ? "#e5484d" : "#0f8b8d"; return `<circle cx="${x}" cy="${y}" r="${Math.max(24, (c.radius_km + .25) * sc)}" fill="${col}" fill-opacity=".08" stroke="${col}" stroke-dasharray="${c.emerging ? "0" : "5 4"}" stroke-width="${c.emerging ? 3 : 1}" data-tip="${esc(c.kind + " cluster: " + c.label + "\n" + c.size + " reports" + (c.emerging ? " · EMERGING" : ""))}"/>`; }).join("");
  s += DATA.pairs.slice(0, 150).map(p => { const a = at(byId(p.civic_id)), b = at(byId(p.health_id)); return `<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" stroke="#4f46e5" stroke-opacity="${p.score * .35}" />`; }).join("");
  s += cs.map(c => { const [x, y] = at(c), tip = esc(`${c.kind} #${c.id} · ${c.locality}\n${c.text}`); return c.kind === "health" ? `<circle cx="${x}" cy="${y}" r="6" fill="#e5484d" stroke="#fff" data-tip="${tip}"/>` : `<rect x="${x - 6}" y="${y - 6}" width="12" height="12" fill="#0f8b8d" stroke="#fff" data-tip="${tip}"/>`; }).join("");
  const names = {}; cs.forEach(c => (names[c.locality] ||= []).push(at(c)));
  s += Object.entries(names).map(([n, p]) => `<text x="${p.reduce((a, q) => a + q[0], 0) / p.length}" y="${Math.min(...p.map(q => q[1])) - 14}" text-anchor="middle" style="font-weight:700;font-size:20px">${esc(n)}</text>`).join("");
  s += `<line x1="20" y1="${H - 20}" x2="${20 + 2 * sc}" y2="${H - 20}" stroke="#14213d" stroke-width="3"/><text x="20" y="${H - 27}" style="font-size:18px">2 km</text>`;
  $("#body").innerHTML = `<div class="grid two"><div class="card"><h3>Geographic clusters <small class="muted">● health ■ civic — local offline projection, no data sent to map services</small></h3><svg viewBox="0 0 ${W} ${H}" style="background:#f8fafc;border-radius:10px">${s}</svg></div>
  <div class="card"><h3>Semantic clusters and emerging patterns</h3><p class="muted"><small>DBSCAN over 0.3·embedding distance + 0.3·concept Jaccard distance + 0.4·geographic distance. Emerging: ≥3 reports in the last 7 days and (recent+1)/(previous+1) ≥ 2.</small></p><div class="scroll">${DATA.clusters.map(c => `<div class="item">${c.emerging ? '<span class="badge emerging">EMERGING</span> ' : ""}<span class="chip ${c.kind === "health" ? "symptom" : "hazard"}">${c.kind}</span> <b>${esc(c.label)}</b><br><small>${esc(c.locality)} · ${c.size} reports · last 7 d: ${c.recent_7d}, previous: ${c.previous_7d}, growth ×${c.growth} · cohesion ${c.cohesion}</small><details><summary>Member complaints</summary><div>${c.ids.map(i => `<p>#${i} ${esc(byId(i).text)}</p>`).join("")}</div></details></div>`).join("") || "<p class=muted>No clusters yet.</p>"}</div></div></div>`;
}

function timeTab() {
  const day = 86400, now = Date.now() / 1000, N = 45, W = 1100;
  const bins = Array.from({length: N}, () => ({health: 0, civic: 0}));
  DATA.complaints.forEach(c => { const i = N - 1 - Math.floor((now - c.ts) / day); if (i >= 0 && i < N) bins[i][c.kind]++; });
  const max = Math.max(1, ...bins.flatMap(b => [b.health, b.civic])), bw = W / N;
  let s = bins.map((b, i) => { const d = new Date((now - (N - 1 - i) * day) * 1000).toLocaleDateString([], {day: "numeric", month: "short"}); return `<g data-tip="${d}: ${b.civic} civic, ${b.health} health"><rect x="${i * bw}" y="0" width="${bw}" height="150" fill="transparent"/><rect x="${i * bw + 2}" y="${150 - b.civic / max * 140}" width="${bw / 2 - 2}" height="${b.civic / max * 140}" fill="#0f8b8d"/><rect x="${i * bw + bw / 2}" y="${150 - b.health / max * 140}" width="${bw / 2 - 2}" height="${b.health / max * 140}" fill="#e5484d"/></g>` + (i % 7 === 2 ? `<text x="${i * bw}" y="168">${d}</text>` : ""); }).join("");
  const locs = [...new Set(DATA.complaints.map(c => c.locality))], LH = 46;
  const x = t => 150 + (1 - (now - t) / (N * day)) * (W - 165);
  let lanes = locs.map((l, j) => `<line x1="150" x2="${W}" y1="${j * LH + 24}" y2="${j * LH + 24}" stroke="#e4e8f0"/><text x="0" y="${j * LH + 28}">${esc(trunc(l, 22))}</text>`).join("");
  lanes += DATA.complaints.filter(c => now - c.ts < N * day).map(c => { const y = locs.indexOf(c.locality) * LH + (c.kind === "civic" ? 15 : 33), start = c.ts - (c.duration?.days || 0) * day, col = c.kind === "civic" ? "#0f8b8d" : "#e5484d"; return `<g data-tip="${esc(`${c.kind} #${c.id} · ${when(c.ts)}\n${c.text}`)}"><line x1="${Math.max(150, x(start))}" x2="${x(c.ts)}" y1="${y}" y2="${y}" stroke="${col}" stroke-width="4" stroke-opacity=".35"/><circle cx="${x(c.ts)}" cy="${y}" r="5" fill="${col}"/></g>`; }).join("");
  $("#body").innerHTML = `<div class="card"><h3>Daily volume, last ${N} days <small class="muted">teal civic · red health</small></h3><div class="tablewrap"><svg viewBox="0 0 ${W} 175" style="min-width:700px">${s}</svg></div></div><div class="card" style="margin-top:14px"><h3>Locality timelines <small class="muted">dot = report; trail = stated duration</small></h3><div class="tablewrap"><svg viewBox="0 0 ${W} ${locs.length * LH + 10}" style="min-width:700px">${lanes}</svg></div></div>`;
}

function testTab() {
  const opt = k => DATA.complaints.filter(c => c.kind === k).map(c => `<option value="${c.id}">#${c.id} ${esc(c.locality)}: ${esc(trunc(c.text, 70))}</option>`).join("");
  $("#body").innerHTML = `<div class="card"><h3>Explain any combination, including rejected ones</h3><div class="row"><div><label>Civic complaint</label><select id="tc">${opt("civic")}</select></div><div><label>Health complaint</label><select id="th">${opt("health")}</select></div><button class="btn" id="go">Analyse pair</button></div></div><div id="testout" style="margin-top:14px"></div>`;
  $("#go").onclick = () => $("#th").value && $("#tc").value && detail($("#th").value + "," + $("#tc").value, $("#testout"));
}

async function evalTab() {
  const box = $("#body"); box.innerHTML = '<div class="card">Running live evaluation on the labelled test set…</div>';
  const e = await api("/api/evaluation"); if (!box.isConnected || tab !== "eval") return;
  const row = (n, m, auc) => [n, m.precision, m.recall, `<b>${m.f1}</b>`, `${m.tp}/${m.fp}/${m.fn}`, bar(m.f1), ...(auc == null ? [] : [auc])], head = ["Method", "Precision", "Recall", "F1", "TP/FP/FN", ""];
  const h = e.symptoms.hybrid;
  box.innerHTML = `<div class="card"><p class="error" style="color:var(--warn)">${esc(e.note)}</p><h3>Relationship detection — ${e.pairs.n} labelled pairs (${e.pairs.positive} positive, ${e.pairs.negative} negative)</h3>
  <h4>All pairs</h4>${table([...head, "ROC AUC"], e.pairs.methods.map(m => row(m.method + (m.threshold == null ? "" : ` (threshold ${m.threshold}, from dev set)`), m.all_pairs, m.auc)))}
  <h4>Excluding distance/time negatives (text-level comparison)</h4>${table(head, e.pairs.methods.map(m => row(m.method, m.near_in_space_time)))}</div>
  <div class="grid half" style="margin-top:14px"><div class="card"><h3>Symptom extraction</h3>${table(head, [row("Lexicon only", e.symptoms.lexicon_only), row("Lexicon + transformer", h)])}<p>Negation F1 <b>${h.negation.f1}</b> · duration accuracy <b>${h.duration_accuracy.correct}/${h.duration_accuracy.total}</b></p></div>
  <div class="card"><h3>Environmental hazard classification</h3>${table(head, [row("Lexicon only", e.hazards.lexicon_only), row("Lexicon + transformer", e.hazards.hybrid)])}</div></div>
  <div class="card" style="margin-top:14px"><h3>Positive and negative test cases</h3>${table(["Health", "Civic", "km / lag d", "Gold", "System", "TF-IDF", "MiniLM", "Score before gates", ""], e.pairs.cases.map(c => [esc(c.health), esc(c.civic), `${c.km} / ${c.lag_days}`, c.label ? "related" : "unrelated", c.predicted ? "related" : "unrelated", c.tfidf, c.cosine, c.score, c.predicted === c.label ? "✓" : "✗"]))}
  <h4>Extraction errors</h4>${table(["Text", "Missed", "Extra"], [...h.errors, ...e.hazards.hybrid.errors].map(x => [esc(x.text), esc(x.missed.join(", ")), esc(x.extra.join(", "))]))}</div>`;
}

/* ---------- events ---------- */
async function go(p) {
  page = p; location.hash = p;
  document.querySelectorAll("nav button").forEach(b => b.classList.toggle("on", b.dataset.nav === p));
  try { await (p === "analysis" ? analysisPage() : complaintPage(p)); }
  catch (e) { view.innerHTML = `<p class="error">${esc(e.message)}</p>`; }
}
document.addEventListener("click", async e => {
  const t = e.target.closest("[data-nav],[data-tab],[data-signal],[data-sel],[data-open],[data-del],[data-step],[data-more]");
  if (!t) return;
  const d = t.dataset;
  if (d.nav) go(d.nav);
  else if (d.tab) { tab = d.tab; analysisPage(); }
  else if (d.signal) { signal = signal === d.signal ? null : d.signal; sel = null; shown = 40; corrTab(); }
  else if (d.sel) { sel = d.sel; document.querySelectorAll("[data-sel]").forEach(b => b.classList.toggle("on", b === t)); await detail(sel, $("#detail")); if (innerWidth < 1050) $("#detail").scrollIntoView(); }
  else if (d.more) { shown += 40; corrTab(); }
  else if (d.open) { if (page === "analysis" && tab === "net") { await detail(d.open, $("#netdetail")); $("#netdetail").scrollIntoView({behavior: "smooth"}); } else { sel = d.open; signal = null; tab = "corr"; shown = 1000; go("analysis"); } }
  else if (d.del) { if (confirm("Permanently delete complaint #" + d.del + "?")) { await api("/api/complaints/" + d.del, {method: "DELETE"}); go(page); } }
  else if (d.step) { const all = [...t.closest(".card").querySelectorAll("details")]; if (d.step === "all") { const o = all.some(x => !x.open); all.forEach(x => x.open = o); } else { const last = all.map(x => x.open).lastIndexOf(true), nx = all[(last + 1) % all.length]; all.forEach(x => x.open = x === nx); nx.scrollIntoView({behavior: "smooth", block: "nearest"}); } }
});
document.addEventListener("mousemove", e => {
  const t = e.target.closest?.("[data-tip]"), tip = $("#tip");
  if (!t) { tip.style.display = "none"; } else { tip.textContent = t.dataset.tip; tip.style.display = "block"; tip.style.left = Math.min(e.clientX + 14, innerWidth - 310) + "px"; tip.style.top = e.clientY + 14 + "px"; }
  const svg = e.target.closest?.("svg"), node = e.target.closest?.("[data-hover]")?.dataset.hover;
  if (svg) svg.querySelectorAll("[data-node]").forEach(x => x.style.opacity = !node || x.dataset.node.split(" ").includes(node) || x.dataset.hover === node ? 1 : .15);
});
api("/api/meta").then(m => { META = m; go(["health", "civic", "analysis"].includes(location.hash.slice(1)) ? location.hash.slice(1) : "health"); }).catch(e => view.textContent = e.message);
