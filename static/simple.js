"use strict";
const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"}[c]));
const num = x => Number(x).toFixed(2);
const examples = {
  health: ["I have fever, loose motions and stomach pain for two days.", "I have been coughing and my eyes are irritated.", "My skin feels itchy after walking through flood water.", "I have fever and severe joint pain for three days.", "I am wheezing and finding it difficult to breathe."],
  civic: ["Sewage is mixing with drinking water in my locality.", "Smoke from burning waste is filling the air.", "Flood water has not drained from our street.", "Stagnant water is attracting mosquitoes near the drain.", "Construction work is throwing dust into our houses."]
};
let meta, reports = [], pairs = [], selected = null, showAll = false, generation = 0;
async function api(url, options) {
  const r = await fetch(url, options);
  if (!r.ok) { let m = `Request failed (${r.status})`; try { m = (await r.json()).error || m; } catch (_) {} throw new Error(m); }
  return r.status === 204 ? null : r.json();
}
function renderExamples() {
  const kind = $("#kind").value;
  $("#examples-label").textContent = `${kind === "health" ? "Health" : "Civic"} examples — select one to try`;
  $("#examples").innerHTML = examples[kind].map((text,i) => `<button type="button" class="example" data-example="${i}">${esc(text)}</button>`).join("");
}
function renderReports() {
  $("#reports").innerHTML = (showAll ? reports : reports.slice(0,5)).map(r => `<article class="report-card ${r.id === selected ? "selected" : ""}"><div class="meta"><span class="tag ${esc(r.kind)}">${r.kind === "health" ? "Health" : "Civic"}</span> <span>Report #${Number(r.id)} · ${esc(r.locality)}${r.synthetic ? " · Demo" : ""}</span></div><p>${esc(r.text)}</p><div class="actions"><button class="link" type="button" data-select="${Number(r.id)}">View connections</button><button class="link delete-link" type="button" data-delete="${Number(r.id)}">Delete</button></div></article>`).join("") || '<p class="empty">No reports yet. Add one to get started.</p>';
  $("#more").hidden = reports.length <= 5;
  $("#more").textContent = showAll ? "Show fewer reports" : `Show all ${reports.length} reports`;
}
function mentions(analysis) {
  return analysis.mentions.length ? `<ul>${analysis.mentions.map(m => `<li><b>“${esc(m.text)}” → ${esc(m.name)}</b><br><span class="muted">${m.method === "lexicon" ? "Matched the symptom or hazard vocabulary" : "Matched a similar example using the language model"} · ${esc(m.status)}${m.cue ? ` (context cue: “${esc(m.cue)}”)` : ""}</span></li>`).join("")}</ul>` : '<p>No relevant mentions detected.</p>';
}
function preprocessing(a) {
  const changes = a.corrections.length ? a.corrections.map(c => `“${esc(c.from)}” → “${esc(c.to)}”`).join(", ") : "No spelling or shorthand changes.";
  return `<p><b>Cleaned text:</b> ${esc(a.normalised)}</p><p class="muted">${changes}</p>`;
}
function tokens(a) {
  return a.tokens.map(t => `<span class="token">${esc(t.text)}</span>`).join(" ") || '<span class="muted">No tokens.</span>';
}
function explanation(d) {
  const r = d.result, x = r.exposure, p = x.pathway;
return `<div class="explanation"><div class="reason"><b>Why these may be connected</b><p>The civic report mentions <b>${esc(meta.hazards[x.hazard])}</b> and the health report mentions <b>${x.terms.map(t => esc(t.name)).join(", ")}</b>. The knowledge base links them through <b>${esc(p.name)}</b>.</p></div><h4>How the NLP identified this</h4><div class="nlp-step"><span class="step-number">1</span><div><b>Preprocessing</b><p>The text is cleaned and common spelling or shorthand is normalised.</p><div class="text-sample"><strong>Health</strong>${preprocessing(d.health.analysis)}<strong>Civic</strong>${preprocessing(d.civic.analysis)}</div></div></div><div class="nlp-step"><span class="step-number">2</span><div><b>Tokenization</b><p>Each cleaned report is split into smaller pieces called tokens.</p><div class="text-sample"><strong>Health</strong><div class="tokens">${tokens(d.health.analysis)}</div><strong>Civic</strong><div class="tokens">${tokens(d.civic.analysis)}</div></div></div></div><div class="nlp-step"><span class="step-number">3</span><div><b>Identify symptoms and hazards</b><p>The system matches words and synonyms against its vocabulary and uses a language model for related phrases. It also checks for negation or other context; only mentions marked present contribute to matching.</p><strong>Health report</strong>${mentions(d.health.analysis)}<strong>Civic report</strong>${mentions(d.civic.analysis)}</div></div><div class="nlp-step"><span class="step-number">4</span><div><b>Connect the reports</b><p><strong>Concept matching:</strong> The extracted hazard <b>${esc(meta.hazards[x.hazard])}</b> and symptoms <b>${x.terms.map(t => esc(t.name)).join(", ")}</b> appear together in the knowledge-base pathway <b>${esc(p.name)}</b>. The knowledge-base match score is ${num(x.kb)}.</p><p><strong>Meaning comparison:</strong> The MiniLM language model converts the health report and pathway description into numerical representations (embeddings). Their cosine similarity is ${num(x.bridge_cosine)}; this compares meaning rather than requiring identical words. The pathway description is: “${esc(p.health_text)}”.</p><p><strong>Combining the evidence:</strong> The knowledge-base match and adjusted pathway similarity produce an exposure score of ${num(x.score)}. The model also compares the two reports directly using their embeddings (cosine similarity ${num(d.embedding.cosine)}).</p><p><strong>Location and timing:</strong> The overall score also considers distance, timing and nearby reports. These reports are ${num(r.km)} km apart; their estimated onset gap is ${num(r.lag_days)} days. The pathway’s reference window is ${p.lag_days.map(num).join("–")} days.</p><p><b>${esc(r.level)} association · score ${num(r.score)}</b></p><p class="muted">The score is not a probability or proof of causation. <a href="${esc(p.source.url)}" target="_blank" rel="noopener noreferrer">Read the pathway source</a></p></div></div></div>`;
}
async function renderConnections() {
  const token = ++generation, report = reports.find(r => r.id === selected), box = $("#connections");
  if (!report) { box.innerHTML = '<p class="empty">Submit or select a report to see its connections.</p>'; return; }
  const byId = new Map(reports.map(r => [r.id, r]));
  const matching = pairs.filter(p => p.level !== "Moderate" && (report.kind === "health" ? p.health_id : p.civic_id) === report.id)
    .map(p => ({pair: p, other: byId.get(report.kind === "health" ? p.civic_id : p.health_id)}))
    .filter(match => match.other);
  const count = matching.length;
  box.innerHTML = `<div class="current"><span class="meta">Selected ${report.kind === "health" ? "health" : "civic"} report #${Number(report.id)} · ${esc(report.locality)}</span><p>${esc(report.text)}</p></div><div class="results-heading"><div><strong>${count} ${count === 1 ? "connection" : "connections"}</strong><span>Strong and weak matches</span></div><span class="count-badge">${count}</span></div>` + (count ? `<p class="count-note">Each card is a separate saved report, including demo reports. Moderate matches are hidden.</p>` + matching.map(({pair:p,other}, i) => {
    return `<article class="connection-card"><div class="connection-heading"><span class="tag level-${esc(p.level.toLowerCase())}">${esc(p.level)} connection</span><span class="match-number">${i + 1} / ${count}</span></div><h3>${esc(p.pathway_name)}</h3><div class="matched-report"><span class="matched-label">Matching ${other.kind === "health" ? "health" : "civic"} report #${Number(other.id)}</span><p>${esc(other.text)}</p></div><p class="meta">${esc(other.locality)} · ${num(p.km)} km away${other.synthetic ? " · Demo" : ""}</p><a class="detail-link" href="/static/connection.html?health=${Number(p.health_id)}&amp;civic=${Number(p.civic_id)}&amp;selected=${Number(report.id)}">How were these connected? <span aria-hidden="true">→</span></a></article>`;
  }).join("") : '<p class="empty">No strong or weak connections found for this report. Moderate matches are hidden. Matches also depend on detected concepts, location and timing.</p>');
  return {count, token};
}
async function loadDetail(details, token = generation) {
  if (details.dataset.loaded) return;
  details.dataset.loaded = "loading";
  try { const d = await api(`/api/explain/${details.dataset.health}/${details.dataset.civic}`); if (token === generation && details.isConnected) { details.querySelector(".detail-body").innerHTML = explanation(d); details.dataset.loaded = "yes"; } }
  catch (error) { if (details.isConnected) { details.querySelector(".detail-body").textContent = `Could not load explanation: ${error.message}`; delete details.dataset.loaded; } }
}
async function refresh() {
  const [list, analysis] = await Promise.all([api("/api/complaints"), api("/api/analysis")]);
  reports = list; pairs = analysis.pairs;
  if (selected !== null && !reports.some(r => r.id === selected)) selected = null;
  renderReports(); return renderConnections();
}
$("#kind").addEventListener("change", renderExamples);
$("#examples").addEventListener("click", e => { const b = e.target.closest("[data-example]"); if (!b) return; $("#text").value = examples[$("#kind").value][Number(b.dataset.example)]; $("#text").focus(); });
$("#more").addEventListener("click", () => { showAll = !showAll; renderReports(); });
$("#reports").addEventListener("click", async e => {
  const choose = e.target.closest("[data-select]"), del = e.target.closest("[data-delete]");
  if (choose) { selected = Number(choose.dataset.select); renderReports(); await renderConnections(); }
  if (del && confirm("Delete this report permanently?")) try { await api(`/api/complaints/${del.dataset.delete}`, {method:"DELETE"}); await refresh(); } catch (err) { $("#message").textContent = err.message; }
});
$("#form").addEventListener("submit", async e => {
  e.preventDefault(); const button = $("#submit"), message = $("#message"), name = $("#loc").value;
  button.disabled = true; message.textContent = "Saving and analysing your report…";
  let saved = false;
  try { const [lat,lon] = meta.localities[name]; const r = await api("/api/complaints", {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({kind:$("#kind").value, text:$("#text").value, locality:name, lat, lon, timestamp:new Date().toISOString()})}); saved = true; selected = r.complaint.id; $("#text").value = ""; await refresh(); message.textContent = "Report saved. See its connections on the right."; } catch (err) { message.textContent = saved ? `Report saved, but results could not be refreshed: ${err.message}` : err.message; } finally { button.disabled = false; }
});
async function init() { try { renderExamples(); meta = await api("/api/meta"); $("#loc").innerHTML = Object.keys(meta.localities).map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join(""); const requested = new URLSearchParams(location.search).get("selected"); if (/^\d+$/.test(requested || "")) selected = Number(requested); await refresh(); } catch (err) { $("#message").textContent = err.message; } }
init();
