const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

test("connection count equals visible matches for the selected report", async () => {
  const elements = new Map();
  const document = {querySelector(selector) {
    if (!elements.has(selector)) elements.set(selector, {innerHTML: "", addEventListener() {}});
    return elements.get(selector);
  }};
  const source = fs.readFileSync("static/simple.js", "utf8").replace(/\ninit\(\);\s*$/, "");
  const context = vm.createContext({document, console, Map});
  vm.runInContext(source + `
    reports = [
      {id: 1, kind: 'health', text: 'health', locality: 'Ward'},
      {id: 2, kind: 'civic', text: 'civic A', locality: 'Ward'},
      {id: 3, kind: 'civic', text: 'civic B', locality: 'Ward'},
      {id: 4, kind: 'health', text: 'other health', locality: 'Ward'}
    ];
    pairs = [
      {health_id: 1, civic_id: 2, level: 'Strong', pathway_name: 'A', km: 1},
      {health_id: 1, civic_id: 3, level: 'Weak', pathway_name: 'B', km: 2},
      {health_id: 1, civic_id: 3, level: 'Moderate', pathway_name: 'hidden', km: 2},
      {health_id: 4, civic_id: 2, level: 'Strong', pathway_name: 'C', km: 1},
      {health_id: 1, civic_id: 99, level: 'Weak', pathway_name: 'missing', km: 1}
    ];
    selected = 1;
  `, context);
  await vm.runInContext("renderConnections()", context);
  const html = elements.get("#connections").innerHTML;
  assert.match(html, /2 connections/);
  assert.equal((html.match(/class="connection-card"/g) || []).length, 2);
  assert.match(html, /report #2/);
  assert.match(html, /report #3/);
  assert.doesNotMatch(html, /report #99/);
  assert.match(html, /connection\.html\?health=1&amp;civic=2&amp;selected=1/);
  assert.doesNotMatch(html, /<details/);
});
