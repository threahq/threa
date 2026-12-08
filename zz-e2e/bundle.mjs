#!/usr/bin/env node
// Builds the static Seer bundle (index.html + shots/) from a finished run directory.
//   node zz-e2e/bundle.mjs <runDir> <outDir>
import fs from "node:fs"
import path from "node:path"

const [runDir, outDir] = process.argv.slice(2).map((p) => path.resolve(p))
if (!runDir || !outDir) {
  console.error("usage: bundle.mjs <runDir> <outDir>")
  process.exit(2)
}
const read = (rel, fallback = null) => {
  const p = path.join(runDir, rel)
  return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : fallback
}
const json = (rel, fallback = null) => {
  const t = read(rel)
  return t === null ? fallback : JSON.parse(t)
}
const tsv = (rel) =>
  (read(rel, "") ?? "")
    .split("\n")
    .filter(Boolean)
    .map((l) => l.split("\t"))
const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c])
const pre = (v, max = 900) => {
  const t = typeof v === "string" ? v : JSON.stringify(v, null, 1)
  return `<pre>${esc(t && t.length > max ? `${t.slice(0, max)}…` : t)}</pre>`
}

const meta = { ...json("meta.json", {}), ...Object.fromEntries(Object.entries(json("data/state.json", {})).filter(([k]) => k === "alphaId" || k === "betaId")) }
const checks = ["seed", "verify", "fresh"].flatMap((ph) => (json(`data/checks-${ph}.json`, []) ?? []).map((c) => ({ ...c, phase: ph })))
const shotsDir = path.join(runDir, "shots")
const shots = fs.existsSync(shotsDir) ? fs.readdirSync(shotsDir).filter((f) => f.endsWith(".png")).sort() : []
fs.mkdirSync(path.join(outDir, "shots"), { recursive: true })
for (const f of shots) fs.copyFileSync(path.join(shotsDir, f), path.join(outDir, "shots", f))

// ---- console / network, normalized so BASE and HEAD entries compare ----
const norm = (t) =>
  String(t)
    .replace(/\b(ws|stream|usr|draft|msg|event|persona|bot)_[0-9A-Za-z]+/g, "$1_X")
    .replace(/localhost:\d+/g, "localhost:PORT")
    .replace(/after=\d+/g, "after=N")
    .replace(/\?v=[0-9a-f]+/g, "?v=H")
    .slice(0, 400)
function collect(phases) {
  const m = new Map()
  for (const ph of phases) {
    const bag = json(`data/console-${ph}.json`, null)
    if (!bag) continue
    for (const c of bag.console) {
      const k = `${c.type}: ${norm(c.text)}`
      const e = m.get(k) ?? { count: 0, steps: new Set(), kind: c.type, text: norm(c.text) }
      e.count++
      e.steps.add(`${ph}/${c.step}`)
      m.set(k, e)
    }
    for (const c of bag.pageerrors) {
      const k = `pageerror: ${norm(c.message)}`
      const e = m.get(k) ?? { count: 0, steps: new Set(), kind: "pageerror", text: norm(c.message) + (c.stack ? `\n${c.stack}` : "") }
      e.count++
      e.steps.add(`${ph}/${c.step}`)
      m.set(k, e)
    }
    for (const h of bag.http) {
      const k = `http ${h.status}: ${h.method} ${norm(h.url)}`
      const e = m.get(k) ?? { count: 0, steps: new Set(), kind: "http", text: `${h.status} ${h.method} ${norm(h.url)}` }
      e.count++
      e.steps.add(`${ph}/${h.step}`)
      m.set(k, e)
    }
  }
  return m
}
const baseCon = collect(["seed"])
const headCon = collect(["verify", "fresh"])
const newOnHead = [...headCon.keys()].filter((k) => !baseCon.has(k))

// ---- IDB matrix ----
const snaps = [
  ["BASE seeded", "idb-A.json"],
  ["HEAD upgrade only (bootstrap blocked)", "idb-B-upgrade-only.json"],
  ["HEAD after first load", "idb-B-after-load.json"],
  ["HEAD final", "idb-B-final.json"],
  ["HEAD fresh profile", "idb-F.json"],
].map(([label, f]) => {
  const j = json(`data/${f}`, null)
  const name = j && Object.keys(j).find((n) => n.startsWith("threa_v2_"))
  return { label, db: name ? { name, ...j[name] } : null }
})
const wsLabel = (id) => (id === meta.alphaId ? "Alpha" : id === meta.betaId ? "Beta" : id.replace(/^ws_(.{4}).*/, "ws_$1…"))
const storeNames = [...new Set(snaps.flatMap((s) => Object.keys(s.db?.stores ?? {})))].sort()
const cell = (s, n) => {
  const st = s.db?.stores?.[n]
  if (!st) return `<td class="gone">absent</td>`
  const parts = Object.entries(st.byWorkspace).map(([w, c]) => `${wsLabel(w)} ${c}`)
  return `<td>${st.total}${parts.length ? `<small> ${esc(parts.join(", "))}</small>` : ""}</td>`
}
const idbTable = `<table><thead><tr><th>store</th>${snaps.map((s) => `<th>${esc(s.label)}<br><small>IDB v${s.db?.version ?? "–"}</small></th>`).join("")}</tr></thead><tbody>${storeNames
  .map((n) => `<tr><td><code>${esc(n)}</code></td>${snaps.map((s) => cell(s, n)).join("")}</tr>`)
  .join("")}</tbody></table>`

// ---- migrations ----
const migNew = (sfx) => {
  const a = new Set(tsv(`sql/mig-A${sfx}.tsv`).map((r) => r[0]))
  return tsv(`sql/mig-B${sfx}.tsv`).filter((r) => !a.has(r[0]))
}
const migMain = migNew("")
const migCp = migNew("-cp")
const logErrors = (read("sql/log-errors-B.txt", "") ?? "").trim()
const logErrorsUse = (read("sql/log-errors-B-use.txt", "") ?? "").trim()

// ---- nulls ----
const nullTable = (rel) => {
  const rows = tsv(rel)
  if (!rows.length) return "<p>no data</p>"
  const bad = rows.filter((r) => Number(r[1]) > 0)
  return `<p>${rows.length} tables carry <code>workspace_id</code>; ${bad.length} have NULL rows.</p>${
    bad.length ? `<table><thead><tr><th>table</th><th>NULL</th><th>total</th></tr></thead><tbody>${bad.map((r) => `<tr><td><code>${esc(r[0])}</code></td><td>${esc(r[1])}</td><td>${esc(r[2])}</td></tr>`).join("")}</tbody></table>` : ""
  }`
}
const backfill = (rel) => {
  const rows = tsv(rel)
  if (!rows.length) return "<p>no <code>backfill%</code> queue rows.</p>"
  return `<table><thead><tr><th>queue</th><th>workspace</th><th>process_after</th><th>completed_at</th><th>dlq_at</th><th>claimed</th><th>last_error</th></tr></thead><tbody>${rows
    .map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`)
    .join("")}</tbody></table>`
}

const pass = checks.filter((c) => c.pass).length
const fail = checks.length - pass
const conRows = (m, other) =>
  [...m.values()]
    .sort((a, b) => b.count - a.count)
    .map((e) => {
      return `<tr><td>${e.count}</td><td>${esc(e.kind)}</td><td><code>${esc(e.text.split("\n")[0])}</code></td><td><small>${esc([...e.steps].slice(0, 4).join(", "))}</small></td><td>${other ? (other.has(e.kind === "http" ? `http ${e.text.split(" ")[0]}: ${e.text.split(" ").slice(1).join(" ")}` : `${e.kind}: ${e.text}`) ? "yes" : "<b>no</b>") : ""}</td></tr>`
    })
    .join("")

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Workspace Foundation E2E</title>
<style>
:root{--bg:#fbfaf7;--fg:#1e1c18;--mut:#6d6860;--line:#ddd8cf;--ok:#1f7a3d;--bad:#b3261e;--card:#fff;--code:#f1eee7}
@media (prefers-color-scheme:dark){:root{--bg:#171613;--fg:#ece8df;--mut:#9b958a;--line:#37342e;--ok:#5cc47e;--bad:#ff8a80;--card:#201f1b;--code:#2a2823}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.45 system-ui,sans-serif;padding:16px;max-width:1200px;margin-inline:auto}
h1{font-size:20px;margin:0 0 4px}h2{font-size:16px;margin:28px 0 8px;border-bottom:1px solid var(--line);padding-bottom:4px}
table{border-collapse:collapse;width:100%;background:var(--card);font-size:13px}th,td{border:1px solid var(--line);padding:5px 8px;text-align:left;vertical-align:top}
th{background:var(--code)}code,pre{background:var(--code);border-radius:4px;font:12px ui-monospace,monospace}code{padding:1px 4px;word-break:break-all}
pre{padding:6px;margin:0;white-space:pre-wrap;word-break:break-word;max-height:240px;overflow:auto}
.pass{color:var(--ok);font-weight:600}.fail{color:var(--bad);font-weight:600}.gone{color:var(--mut)}small{color:var(--mut)}
.wrap{overflow-x:auto}.gal{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:10px}.gal figure{margin:0}.gal img{width:100%;border:1px solid var(--line);border-radius:6px}
.gal figcaption{font-size:12px;color:var(--mut);word-break:break-all}
</style></head><body>
<h1>Workspace Foundation E2E upgrade check</h1>
<p><small>TAG <code>${esc(meta.tag)}</code> · BASE <code>${esc(meta.base)}</code> → HEAD <code>${esc(meta.head)}</code> · ports ${esc(meta.ports)} · ${esc(meta.finishedAt)}</small></p>
<p><span class="${fail ? "fail" : "pass"}">${pass} passed, ${fail} failed</span></p>

<h2>Checks</h2>
<div class="wrap"><table><thead><tr><th>id</th><th>check</th><th>result</th><th>observed</th></tr></thead><tbody>
${checks
  .map(
    (c) =>
      `<tr><td>${esc(c.id)}<br><small>${esc(c.phase)}</small></td><td>${esc(c.name)}</td><td class="${c.pass ? "pass" : "fail"}">${c.pass ? "PASS" : "FAIL"}</td><td>${c.error ? `<b>${esc(c.error)}</b>` : ""}${pre(c.observed ?? "")}${c.screenshot ? `<a href="shots/${esc(c.screenshot)}">failure screenshot</a>` : ""}</td></tr>`
  )
  .join("")}
</tbody></table></div>

<h2>IndexedDB before / after</h2>
<p><small>Rows per store, split by <code>workspaceId</code>. BASE is the id-keyed v49 schema, HEAD is the re-keyed v53 schema.</small></p>
<div class="wrap">${idbTable}</div>

<h2>Console errors and warnings, page errors, HTTP 4xx/5xx</h2>
<p><small>Normalized (ids, ports, versions masked) and deduplicated. HEAD entries with “also on BASE: no” are new: <b>${newOnHead.length}</b>.</small></p>
<h3>HEAD (verify + fresh)</h3>
<div class="wrap"><table><thead><tr><th>#</th><th>kind</th><th>text</th><th>where</th><th>also on BASE</th></tr></thead><tbody>${conRows(headCon, baseCon) || "<tr><td colspan=5>none</td></tr>"}</tbody></table></div>
<h3>BASE (seed)</h3>
<div class="wrap"><table><thead><tr><th>#</th><th>kind</th><th>text</th><th>where</th><th></th></tr></thead><tbody>${conRows(baseCon) || "<tr><td colspan=5>none</td></tr>"}</tbody></table></div>

<h2>Migrations applied at HEAD boot</h2>
<p>Main DB: <b>${migMain.length}</b> new. Control-plane DB: <b>${migCp.length}</b> new.</p>
<div class="wrap"><table><thead><tr><th>DB</th><th>name</th><th>executed_at</th></tr></thead><tbody>${[...migMain.map((r) => ["main", ...r]), ...migCp.map((r) => ["cp", ...r])]
  .map((r) => `<tr><td>${r[0]}</td><td><code>${esc(r[1])}</code></td><td>${esc(r[2])}</td></tr>`)
  .join("")}</tbody></table></div>
<h3>Migration / ERROR lines in the HEAD stack log</h3>
${logErrors ? pre(logErrors, 4000) : "<p>none</p>"}
<h3>ERROR lines in the HEAD stack log while the browser ran</h3>
${logErrorsUse ? pre(logErrorsUse, 6000) : "<p>none</p>"}

<h2>NULL <code>workspace_id</code> rows</h2>
<h3>Right after HEAD boot (before any browser use)</h3>
${nullTable("sql/nulls-boot.tsv")}
<h3>Backfill queue after boot</h3>
${backfill("sql/backfill-boot.tsv")}
<h3>After the verification run</h3>
${nullTable("sql/nulls-end.tsv")}
<h3>Control-plane DB after boot</h3>
${nullTable("sql/nulls-boot-cp.tsv")}

<h2>Screenshots</h2>
<div class="gal">${shots.map((f) => `<figure><a href="shots/${esc(f)}"><img loading="lazy" src="shots/${esc(f)}" alt="${esc(f)}"></a><figcaption>${esc(f)}</figcaption></figure>`).join("")}</div>
</body></html>`
fs.writeFileSync(path.join(outDir, "index.html"), html)
fs.writeFileSync(
  path.join(runDir, "summary.json"),
  JSON.stringify({ pass, fail, newConsoleOnHead: newOnHead, migrationsMain: migMain.length, migrationsCp: migCp.length }, null, 2)
)
console.log(`bundle: ${pass} pass, ${fail} fail, ${newOnHead.length} new console entries on HEAD, ${shots.length} screenshots -> ${outDir}`)
