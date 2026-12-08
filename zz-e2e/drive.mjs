#!/usr/bin/env node
// Browser driver for the workspace-foundation upgrade check. Node (not Bun): Bun + playwright chokes on relative request URLs.
//   node zz-e2e/drive.mjs <seed|verify|fresh> --run <runDir> [--base http://localhost:20450]
// A persistent profile (runDir/profile-main) keeps IndexedDB between `seed` (BASE build) and `verify` (HEAD build).
import { createRequire } from "node:module"
import fs from "node:fs"
import path from "node:path"

const require = createRequire(import.meta.url)
const { chromium } = require("@playwright/test")

const [phase, ...rest] = process.argv.slice(2)
const args = Object.fromEntries(rest.flatMap((v, i, a) => (v.startsWith("--") ? [[v.slice(2), a[i + 1]]] : [])))
const BASE_URL = args.base ?? "http://localhost:20450"
const RUN = path.resolve(args.run ?? "zz-e2e/runs/dev")
const SHOTS = path.join(RUN, "shots")
const DATA = path.join(RUN, "data")
fs.mkdirSync(SHOTS, { recursive: true })
fs.mkdirSync(DATA, { recursive: true })

const ALICE = { email: "alice@example.com", name: "Alice" }
const BOB = { email: "bob@example.com", name: "Bob" }
const SIDEBAR = "Sidebar navigation"

// ---------- plumbing ----------
let currentStep = "boot"
const bag = { console: [], pageerrors: [], http: [], requestFailed: [] }
const checks = []
const notes = []

function writeJson(name, value) {
  fs.writeFileSync(path.join(DATA, name), JSON.stringify(value, null, 2))
}
function loadState() {
  const p = path.join(DATA, "state.json")
  return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : {}
}
function saveState(state) {
  writeJson("state.json", state)
}
function log(...a) {
  console.log(`[${phase}]`, ...a)
}
function attachCollectors(ctx) {
  const hook = (page) => {
    page.on("console", (m) => {
      if (m.type() === "error" || m.type() === "warning") {
        bag.console.push({ step: currentStep, type: m.type(), text: m.text(), source: m.location()?.url ?? "", page: page.url() })
      }
    })
    page.on("pageerror", (e) => bag.pageerrors.push({ step: currentStep, message: e.message, stack: (e.stack ?? "").split("\n").slice(0, 5).join("\n"), page: page.url() }))
    page.on("response", (r) => {
      if (r.status() >= 400) bag.http.push({ step: currentStep, status: r.status(), method: r.request().method(), url: r.url().replace(BASE_URL, "") })
    })
    page.on("requestfailed", (r) => bag.requestFailed.push({ step: currentStep, url: r.url().replace(BASE_URL, ""), error: r.failure()?.errorText }))
  }
  ctx.pages().forEach(hook)
  ctx.on("page", hook)
}
function flush() {
  writeJson(`console-${phase}.json`, bag)
  writeJson(`checks-${phase}.json`, checks)
  writeJson(`notes-${phase}.json`, notes)
}
async function shot(page, name) {
  const file = `${phase}-${name}.png`
  await page.screenshot({ path: path.join(SHOTS, file) }).catch((e) => log("screenshot failed", name, e.message))
  return file
}
async function poll(fn, { timeout = 15000, interval = 150, message = "condition" } = {}) {
  const end = Date.now() + timeout
  let last
  while (Date.now() < end) {
    try {
      last = await fn()
      if (last) return last
    } catch (e) {
      last = e
    }
    await new Promise((r) => setTimeout(r, interval))
  }
  throw new Error(`timed out waiting for ${message}${last instanceof Error ? `: ${last.message}` : ""}`)
}
// A check records pass/fail and the observed evidence; a thrown error is a failure with its message, never swallowed.
async function check(page, id, name, fn) {
  currentStep = `check ${id}`
  try {
    const observed = await fn()
    checks.push({ id, name, pass: true, observed })
    log("PASS", id, name, JSON.stringify(observed))
  } catch (e) {
    const file = page ? await shot(page, `FAIL-${id.replace(/[^a-z0-9]+/gi, "_")}`) : null
    checks.push({ id, name, pass: false, observed: e.observed ?? null, error: e.message, screenshot: file })
    log("FAIL", id, name, e.message)
  }
  flush()
}
function failWith(message, observed) {
  const e = new Error(message)
  e.observed = observed
  return e
}

// ---------- IndexedDB inspection ----------
async function inspectIdb(page) {
  return page.evaluate(async () => {
    const out = {}
    const dbs = await indexedDB.databases()
    for (const { name } of dbs) {
      const db = await new Promise((resolve, reject) => {
        const r = indexedDB.open(name)
        r.onsuccess = () => resolve(r.result)
        r.onerror = () => reject(r.error)
        r.onblocked = () => reject(new Error("blocked"))
      })
      const stores = {}
      const names = [...db.objectStoreNames]
      if (names.length) {
        const tx = db.transaction(names, "readonly")
        for (const n of names) {
          const store = tx.objectStore(n)
          const rows = await new Promise((resolve, reject) => {
            const r = store.getAll()
            r.onsuccess = () => resolve(r.result)
            r.onerror = () => reject(r.error)
          })
          const byWorkspace = {}
          for (const row of rows) {
            const w = row && typeof row === "object" ? row.workspaceId : undefined
            const k = w === undefined ? "(missing)" : w === null ? "(null)" : w === "" ? "(empty)" : w
            byWorkspace[k] = (byWorkspace[k] ?? 0) + 1
          }
          stores[n] = { keyPath: store.keyPath, indexes: [...store.indexNames], total: rows.length, byWorkspace }
        }
      }
      out[name] = { version: db.version, stores }
      db.close()
    }
    return out
  })
}
async function idbContains(page, text) {
  return page.evaluate(async (needle) => {
    const dbs = await indexedDB.databases()
    for (const { name } of dbs) {
      if (!name?.startsWith("threa_v2_")) continue
      const db = await new Promise((resolve, reject) => {
        const r = indexedDB.open(name)
        r.onsuccess = () => resolve(r.result)
        r.onerror = () => reject(r.error)
      })
      const names = [...db.objectStoreNames]
      const tx = db.transaction(names, "readonly")
      for (const n of names) {
        const rows = await new Promise((resolve) => {
          const r = tx.objectStore(n).getAll()
          r.onsuccess = () => resolve(r.result)
        })
        if (JSON.stringify(rows).includes(needle)) {
          db.close()
          return n
        }
      }
      db.close()
    }
    return null
  }, text)
}
function accountDb(snapshot) {
  const name = Object.keys(snapshot).find((n) => n.startsWith("threa_v2_"))
  return name ? { name, ...snapshot[name] } : null
}


// Stores re-keyed by workspace in Dexie v50-v54; the legacy stores must be gone.
const REKEYED = ["streams", "slots", "boardMutedStreams", "events", "conversations", "conversationMessages", "boardHiddenConversations", "streamContextItems", "workspaceUsers", "personas", "composerLoaded", "composerTarget"]
const LEGACY_REQUIRED_GONE = ["streams", "events", "workspaceUsers", "personas", "conversations", "composerLoaded", "composerTarget"]
const keyed = (n) => `${n}ByWorkspace`
function shapeOf(snap) {
  const acct = accountDb(snap)
  if (!acct) throw failWith("no account database found", { databases: Object.keys(snap) })
  const stores = acct.stores
  const present = REKEYED.filter((n) => stores[keyed(n)]).map(keyed)
  const missing = REKEYED.filter((n) => !stores[keyed(n)]).map(keyed)
  const legacyStillThere = REKEYED.filter((n) => stores[n])
  const badWorkspaceRows = {}
  for (const n of REKEYED) {
    const bw = stores[keyed(n)]?.byWorkspace ?? {}
    for (const k of ["(missing)", "(null)", "(empty)"]) if (bw[k]) (badWorkspaceRows[keyed(n)] ??= {})[k] = bw[k]
  }
  const rows = Object.fromEntries(REKEYED.filter((n) => stores[keyed(n)]).map((n) => [keyed(n), stores[keyed(n)].byWorkspace]))
  return { db: acct.name, version: acct.version, present, missing, legacyStillThere, badWorkspaceRows, rows }
}

// ---------- app actions ----------
const sidebar = (page) => page.getByRole("navigation", { name: SIDEBAR })
const mainComposer = (page) => page.locator("[data-editor-zone='main'] [contenteditable='true']").last()
const panelComposer = (page) => page.locator("[data-editor-zone='panel'] [contenteditable='true']")

async function devLogin(page, user) {
  const res = await page.request.post("/api/dev/login", { data: user })
  if (!res.ok()) throw new Error(`dev login ${user.email}: ${res.status()} ${await res.text()}`)
}
async function createWorkspace(page, name) {
  const res = await page.request.post("/api/workspaces", { data: { name } })
  if (!res.ok()) throw new Error(`create workspace ${name}: ${res.status()} ${await res.text()}`)
  const id = (await res.json()).workspace?.id
  if (!id) throw new Error("workspace id missing")
  await poll(async () => (await page.request.get(`/api/workspaces/${id}`)).ok(), { timeout: 30000, message: `workspace ${id} provisioned` })
  // Pin the type-based sidebar (Channels / Scratchpads / DMs) like the repo's browser specs do; the default Smart preset hides quiet channels.
  const patch = await page.request.patch(`/api/workspaces/${id}/sidebar-config`, {
    data: {
      basePreset: "all",
      sections: [
        { id: "scratchpads", spec: { kind: "type", streamType: "scratchpad" } },
        { id: "channels", spec: { kind: "type", streamType: "channel" } },
        { id: "dms", spec: { kind: "type", streamType: "dm" } },
      ],
    },
  })
  if (!patch.ok()) throw new Error(`sidebar preset: ${patch.status()} ${await patch.text()}`)
  return id
}
async function waitReady(page) {
  await sidebar(page).waitFor({ state: "visible", timeout: 45000 })
}
async function openWorkspace(page, id) {
  await page.goto(`/w/${id}`)
  await waitReady(page)
}
async function createChannel(page, name) {
  await page.getByRole("button", { name: "+ New Channel" }).click()
  await page.getByRole("dialog").getByPlaceholder("channel-name").fill(name)
  const create = page.getByRole("dialog").getByRole("button", { name: "Create Channel" })
  await poll(() => create.isEnabled(), { message: "Create Channel enabled" })
  await create.click()
  await page.getByRole("heading", { name: `#${name}`, level: 1 }).waitFor({ timeout: 15000 })
  return page.url().split("?")[0]
}
async function composerText(page) {
  return ((await mainComposer(page).innerText()) ?? "").replace(/​/g, "").trim()
}
async function setComposer(page, text) {
  const c = mainComposer(page)
  await c.waitFor({ state: "visible", timeout: 15000 })
  await c.click()
  await page.keyboard.press("Control+A")
  await page.keyboard.press("Backspace")
  if (text) await page.keyboard.type(text, { delay: 12 })
}
const messageItem = (page, text) => page.getByRole("main").locator(".message-item").filter({ hasText: text }).first()
async function sendMessage(page, text) {
  await setComposer(page, text)
  await page.keyboard.press("Enter")
  await messageItem(page, text).waitFor({ state: "visible", timeout: 20000 })
}
async function waitDraftPersisted(page, text) {
  await poll(() => idbContains(page, text), { timeout: 15000, message: `draft "${text}" persisted to IndexedDB` })
}
async function replyInThread(page, parentText, replyText) {
  const item = messageItem(page, parentText)
  await item.hover()
  const link = item.getByRole("link", { name: "Reply in thread" })
  await poll(async () => {
    await item.hover().catch(() => {})
    return link.isVisible()
  }, { message: "Reply in thread affordance" })
  await link.click()
  const panel = page.getByTestId("panel")
  const editor = panelComposer(page)
  await editor.waitFor({ state: "visible", timeout: 20000 })
  await editor.click()
  await page.keyboard.type(replyText, { delay: 12 })
  const send = panel.getByRole("button", { name: /^(Send|Reply)$/ })
  await poll(() => send.isEnabled(), { message: "panel send enabled" })
  await send.click()
  await panel.getByText(replyText).first().waitFor({ state: "visible", timeout: 20000 })
  // Wait for the draft thread to become a real one (panel param no longer `draft:`).
  await poll(() => !(new URL(page.url()).searchParams.get("panel") ?? "").startsWith("draft:"), { timeout: 30000, message: "thread promoted from draft" })
}
async function switchWorkspace(page, name) {
  await page.locator('a[href="/workspaces"]').first().click()
  await page.getByRole("link", { name, exact: true }).click()
  await waitReady(page)
}
async function sidebarLinks(page) {
  return (await sidebar(page).getByRole("link").allInnerTexts()).map((t) => t.trim().replace(/\s+/g, " ")).filter(Boolean)
}
async function createScratchpad(page) {
  const add = page.getByRole("button", { name: /New scratchpad/i })
  await add.waitFor({ state: "visible", timeout: 15000 })
  await add.click()
  await page.getByRole("menuitem", { name: "New Scratchpad", exact: true }).click()
  await page.getByText(/Type a message|No messages yet|Start a conversation/).first().waitFor({ timeout: 15000 })
}
async function readMentionOptions(page) {
  await setComposer(page, "")
  await page.keyboard.type("@")
  const opts = page.getByRole("option")
  await opts.first().waitFor({ state: "visible", timeout: 10000 })
  await new Promise((r) => setTimeout(r, 400))
  const texts = (await opts.allInnerTexts()).map((t) => t.trim().replace(/\s+/g, " "))
  await page.keyboard.press("Escape")
  await setComposer(page, "")
  return texts
}
// Mentionables come from the workspace cache, which fills as bootstrap lands; reopen the picker until alice and Ariadne show or time runs out.
async function mentionOptions(page) {
  const end = Date.now() + 25000
  let options = []
  while (Date.now() < end) {
    options = await readMentionOptions(page)
    if (options.some((o) => /alice/i.test(o)) && options.some((o) => /ariadne/i.test(o))) break
    await new Promise((r) => setTimeout(r, 1000))
  }
  return options
}
async function membersList(page, workspaceId) {
  await page.goto(`/w/${workspaceId}?ws-settings=users`)
  const dialog = page.getByRole("dialog")
  await dialog.waitFor({ state: "visible", timeout: 30000 })
  await new Promise((r) => setTimeout(r, 1200))
  const text = (await dialog.innerText()).replace(/\s+/g, " ").trim()
  return text
}

// Let in-flight requests finish before a hard navigation, so an aborted fetch is not read as an app error.
async function gotoSettled(page, url) {
  await page.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => notes.push(`networkidle timed out before goto ${url}`))
  await page.goto(url)
}
// Clicks the same-origin link in the alpha-links message (an in-app router navigation from Alpha to Beta's drafts page) and
// reports whether the Alpha sidebar <nav> node survived into Beta. sameDocument=false would mean a full reload, which proves nothing.
async function crossWorkspaceLinkProbe(page, state) {
  await gotoSettled(page, state.alphaLinksUrl)
  await waitReady(page)
  const link = page.getByRole("main").locator(`.message-item a[href="${state.crossLinkTarget}"]`).first()
  await link.waitFor({ state: "visible", timeout: 20000 })
  await page.evaluate(() => { window.__zzSameDocument = true })
  await sidebar(page).evaluate((el) => { window.__zzAlphaNav = el })
  await link.click()
  await page.waitForURL(`**/w/${state.betaId}/drafts`, { timeout: 15000 })
  // The URL commits before the router's transition renders Beta; read node identity only once Beta's sidebar is painted.
  await sidebar(page).getByRole("link", { name: "#beta-general" }).waitFor({ state: "visible", timeout: 30000 })
  return page.evaluate(() => ({
    url: location.pathname,
    sameDocument: window.__zzSameDocument === true,
    alphaNavConnected: window.__zzAlphaNav ? window.__zzAlphaNav.isConnected : null,
  }))
}

async function launch(profileName) {
  const profileDir = path.join(RUN, profileName)
  const ctx = await chromium.launchPersistentContext(profileDir, {
    headless: true,
    baseURL: BASE_URL,
    viewport: { width: 1440, height: 900 },
  })
  attachCollectors(ctx)
  const page = ctx.pages()[0] ?? (await ctx.newPage())
  return { ctx, page }
}

// ---------- phases ----------
async function seed() {
  const state = {}
  const { ctx, page } = await launch("profile-main")
  try {
    currentStep = "login"
    await devLogin(page, ALICE)
    log("alice logged in")

    // ---- Alpha ----
    currentStep = "alpha create"
    state.alphaId = await createWorkspace(page, "Alpha")
    await openWorkspace(page, state.alphaId)
    state.alphaChannelUrl = await createChannel(page, "alpha-general")
    const alphaMsgs = ["alpha message one", "alpha message two", "alpha message three"]
    for (const m of alphaMsgs) await sendMessage(page, m)
    await replyInThread(page, alphaMsgs[0], "alpha thread reply")
    state.alphaMessages = alphaMsgs
    state.alphaThreadReply = "alpha thread reply"
    log("alpha channel + thread seeded")

    // scratchpad with an unsent draft
    currentStep = "alpha scratchpad"
    await page.goto(state.alphaChannelUrl)
    await waitReady(page)
    await createScratchpad(page)
    state.alphaScratchUrl = page.url().split("?")[0]
    await setComposer(page, "draft-alpha-scratch")
    await waitDraftPersisted(page, "draft-alpha-scratch")
    log("scratchpad draft saved", state.alphaScratchUrl)

    // unsent channel draft
    currentStep = "alpha channel draft"
    await page.goto(state.alphaChannelUrl)
    await waitReady(page)
    await setComposer(page, "draft-alpha")
    await waitDraftPersisted(page, "draft-alpha")

    // ---- bob (cheap invite flow) ----
    currentStep = "bob invite"
    try {
      const inv = await page.request.post(`/api/workspaces/${state.alphaId}/invitations`, { data: { emails: [BOB.email], role: "member" } })
      if (!inv.ok()) throw new Error(`invite ${inv.status()} ${await inv.text()}`)
      await poll(async () => {
        const list = await page.request.get(`/api/workspaces/${state.alphaId}/invitations`)
        return list.ok() && (await list.json()).invitations.some((i) => i.status === "pending")
      }, { timeout: 15000, message: "pending invitation" })
      await new Promise((r) => setTimeout(r, 2500))
      const browser = await chromium.launch({ headless: true })
      const bobCtx = await browser.newContext({ baseURL: BASE_URL })
      const bob = await bobCtx.newPage()
      await devLogin(bob, BOB)
      await bob.goto("/workspaces")
      await bob.getByRole("button", { name: "Accept" }).click({ timeout: 20000 })
      await bob.waitForURL(`**/w/${state.alphaId}/setup`, { timeout: 20000 })
      const displayName = bob.getByLabel("Display name")
      await displayName.waitFor({ state: "visible", timeout: 20000 })
      if (!(await displayName.inputValue()).trim()) await displayName.fill(BOB.name)
      const complete = bob.getByRole("button", { name: "Complete Setup" })
      await poll(() => complete.isEnabled(), { timeout: 20000, message: "Complete Setup enabled" })
      await complete.click()
      await waitReady(bob)
      state.bobAdded = true
      await bobCtx.close()
      await browser.close()
      log("bob added to Alpha")
    } catch (e) {
      state.bobAdded = false
      notes.push(`bob invite flow failed (non-fatal): ${e.message}`)
      log("bob invite failed", e.message)
    }

    // ---- Beta ----
    currentStep = "beta create"
    state.betaId = await createWorkspace(page, "Beta")
    await openWorkspace(page, state.betaId)
    state.betaChannelUrl = await createChannel(page, "beta-general")
    const betaMsgs = ["beta message one", "beta message two"]
    for (const m of betaMsgs) await sendMessage(page, m)
    state.betaMessages = betaMsgs
    await setComposer(page, "draft-beta")
    await waitDraftPersisted(page, "draft-beta")
    log("beta seeded")
    saveState(state)

    // ---- cross-workspace link (own channel, so no seeded draft is touched) ----
    currentStep = "alpha-links"
    await openWorkspace(page, state.alphaId)
    state.alphaLinksUrl = await createChannel(page, "alpha-links")
    state.crossLinkTarget = `${BASE_URL}/w/${state.betaId}/drafts`
    await sendMessage(page, `to beta ${state.crossLinkTarget} now`)
    saveState(state)
    const control = await crossWorkspaceLinkProbe(page, state)
    checks.push({ id: "C-remount", name: "Control on BASE: cross-workspace link navigation (BASE keeps the Alpha sidebar node mounted)", pass: control.sameDocument, observed: control })
    log("cross-workspace link control", JSON.stringify(control))

    // ---- screenshots, IDB ----
    currentStep = "screenshots"
    await page.goto(state.alphaChannelUrl)
    await waitReady(page)
    await mainComposer(page).waitFor({ state: "visible" })
    await poll(async () => (await composerText(page)) === "draft-alpha", { message: "alpha draft restored in composer" })
    await shot(page, "alpha-channel")
    await page.goto(state.betaChannelUrl)
    await waitReady(page)
    await poll(async () => (await composerText(page)) === "draft-beta", { message: "beta draft restored in composer" })
    await shot(page, "beta-channel")
    state.sidebarBeta = await sidebarLinks(page)

    currentStep = "inspect"
    const idb = await inspectIdb(page)
    writeJson("idb-A.json", idb)
    const acct = accountDb(idb)
    log("IDB account db", acct?.name, "version", acct?.version, "stores", Object.keys(acct?.stores ?? {}).join(","))
    saveState(state)
    checks.push({ id: "A", name: "BASE seed complete", pass: true, observed: { alphaId: state.alphaId, betaId: state.betaId, bobAdded: state.bobAdded, idbVersion: acct?.version } })
  } catch (e) {
    await shot(page, "SEED-FAIL")
    checks.push({ id: "A", name: "BASE seed complete", pass: false, error: e.message })
    saveState(state)
    log("seed failed:", e.stack)
    process.exitCode = 1
  } finally {
    flush()
    await ctx.close()
  }
}

async function verify() {
  const state = loadState()
  const { ctx, page } = await launch("profile-main")
  try {
    // Upgrade-only snapshot: block bootstrap so the Dexie upgrade has run but nothing has re-populated the stores.
    currentStep = "upgrade-only"
    await page.route("**/api/workspaces/*/bootstrap**", (route) => route.abort())
    await page.goto(`/w/${state.alphaId}`)
    await poll(async () => {
      const snap = await inspectIdb(page)
      return accountDb(snap)?.version >= 540
    }, { timeout: 20000, message: "Dexie upgrade to v54 (IDB version 540)" }).catch((e) => notes.push(`upgrade-only: ${e.message}`))
    await new Promise((r) => setTimeout(r, 1500))
    const upgradeOnly = await inspectIdb(page)
    writeJson("idb-B-upgrade-only.json", upgradeOnly)
    await shot(page, "upgrade-only-bootstrap-blocked")
    await page.unroute("**/api/workspaces/*/bootstrap**")

    await check(page, "idb-1", "Dexie upgrade only (bootstrap blocked): v54, *ByWorkspace stores, no legacy stores, every row carries a workspace", async () => {
      const shape = shapeOf(upgradeOnly)
      const baseSnap = fs.existsSync(path.join(DATA, "idb-A.json")) ? accountDb(JSON.parse(fs.readFileSync(path.join(DATA, "idb-A.json"), "utf8"))) : null
      const baseTotals = baseSnap ? Object.fromEntries(REKEYED.map((n) => [n, baseSnap.stores[n]?.total ?? null])) : null
      const headTotals = Object.fromEntries(REKEYED.map((n) => [n, accountDb(upgradeOnly).stores[keyed(n)]?.total ?? null]))
      const observed = { ...shape, baseTotals, headTotalsAfterUpgrade: headTotals }
      const problems = []
      if (shape.version < 540) problems.push(`IDB version ${shape.version} (< 540 = Dexie v54)`)
      if (shape.missing.length) problems.push(`missing stores: ${shape.missing.join(", ")}`)
      if (shape.legacyStillThere.some((n) => LEGACY_REQUIRED_GONE.includes(n))) problems.push(`legacy stores still present: ${shape.legacyStillThere.join(", ")}`)
      if (Object.keys(shape.badWorkspaceRows).length) problems.push(`rows without workspaceId: ${JSON.stringify(shape.badWorkspaceRows)}`)
      if (problems.length) throw failWith(problems.join("; "), observed)
      return observed
    })

    // Normal load, before interacting.
    currentStep = "first load"
    await page.reload()
    await waitReady(page)
    await sidebar(page).getByRole("link", { name: "#alpha-general" }).waitFor({ state: "visible", timeout: 30000 }).catch((e) => notes.push(`first load: ${e.message}`))
    writeJson("idb-B-after-load.json", await inspectIdb(page))
    await check(page, "idb-2", "After first load: bootstrap re-filled users, personas and streams for the open workspace", async () => {
      const shape = shapeOf(JSON.parse(fs.readFileSync(path.join(DATA, "idb-B-after-load.json"), "utf8")))
      const need = ["workspaceUsers", "personas", "streams"].map(keyed)
      const lacking = need.filter((n) => !shape.rows[n]?.[state.alphaId])
      if (lacking.length) throw failWith(`no rows for the open workspace in: ${lacking.join(", ")}`, shape.rows)
      return shape.rows
    })

    // 1. Alpha
    await check(page, "1", "Alpha: sidebar lists alpha-general, 3 messages, thread reply, composer holds draft-alpha", async () => {
      const links = await sidebarLinks(page)
      if (!links.some((l) => l.includes("alpha-general"))) throw failWith("alpha-general missing from sidebar", { links })
      await sidebar(page).getByRole("link", { name: "#alpha-general" }).click()
      await page.getByRole("heading", { name: "#alpha-general", level: 1 }).waitFor({ timeout: 15000 })
      for (const m of state.alphaMessages) await messageItem(page, m).waitFor({ state: "visible", timeout: 20000 })
      const item = messageItem(page, state.alphaMessages[0])
      const itemText = (await item.innerText()).replace(/\s+/g, " ")
      await item.hover()
      await item.getByRole("link", { name: "Reply in thread" }).click()
      const panel = page.getByTestId("panel")
      await panel.getByText(state.alphaThreadReply).first().waitFor({ state: "visible", timeout: 20000 })
      const panelText = (await panel.innerText()).replace(/\s+/g, " ").slice(0, 300)
      await poll(async () => (await composerText(page)) === "draft-alpha", { message: "composer == draft-alpha" }).catch(async () => {
        throw failWith("composer does not hold draft-alpha", { composer: await composerText(page) })
      })
      await shot(page, "1-alpha")
      return { sidebar: links, firstMessage: itemText.slice(0, 160), panel: panelText, composer: await composerText(page) }
    })

    // 1b. Alpha drafts page (channel draft + scratchpad draft)
    await check(page, "1b", "Alpha: drafts page lists draft-alpha and the scratchpad draft", async () => {
      await gotoSettled(page, `/w/${state.alphaId}/drafts`)
      await waitReady(page)
      await poll(async () => (await page.locator("body").innerText()).includes("draft-alpha-scratch"), { message: "scratch draft on drafts page" }).catch(() => {})
      const body = (await page.locator("body").innerText()).replace(/\s+/g, " ")
      await shot(page, "1b-alpha-drafts")
      const observed = { hasChannelDraft: body.includes("draft-alpha "), hasScratchDraft: body.includes("draft-alpha-scratch"), excerpt: body.slice(0, 400) }
      if (!observed.hasScratchDraft || !/draft-alpha(?!-)/.test(body)) throw failWith("drafts page is missing a seeded draft", observed)
      return observed
    })

    // 2. Switch to Beta in the same tab
    await check(page, "2", "Beta (same tab): sidebar lists beta-general not alpha-general, 2 messages, composer holds draft-beta", async () => {
      await gotoSettled(page, `/w/${state.alphaId}`)
      await waitReady(page)
      await switchWorkspace(page, "Beta")
      await sidebar(page).getByRole("link", { name: "#beta-general" }).waitFor({ state: "visible", timeout: 30000 })
      const links = await sidebarLinks(page)
      if (links.some((l) => l.includes("alpha-general"))) throw failWith("Alpha's channel is listed in Beta's sidebar", { links })
      await sidebar(page).getByRole("link", { name: "#beta-general" }).click()
      await page.getByRole("heading", { name: "#beta-general", level: 1 }).waitFor({ timeout: 15000 })
      for (const m of state.betaMessages) await messageItem(page, m).waitFor({ state: "visible", timeout: 20000 })
      await poll(async () => (await composerText(page)) !== "", { timeout: 8000, message: "composer text" }).catch(() => {})
      const composer = await composerText(page)
      await shot(page, "2-beta")
      if (composer !== "draft-beta") throw failWith("composer is not draft-beta", { composer, links })
      return { sidebar: links, composer }
    })

    // 3. New message in each workspace survives a reload. The channel composer holds the seeded draft, so it is replaced by the
    //    message and the draft is typed again afterwards to restore the precondition for check 4.
    for (const [ws, key, channel, name] of [["Beta", "betaId", "betaChannelUrl", "beta"], ["Alpha", "alphaId", "alphaChannelUrl", "alpha"]]) {
      await check(page, `3-${name}`, `${ws}: new message appears and survives a reload`, async () => {
        if (!page.url().includes(`/w/${state[key]}/`)) {
          await switchWorkspace(page, ws)
          await sidebar(page).getByRole("link", { name: `#${name}-general` }).click()
        }
        const text = `${name} message after upgrade`
        await sendMessage(page, text)
        await page.reload()
        await waitReady(page)
        await messageItem(page, text).waitFor({ state: "visible", timeout: 30000 })
        await shot(page, `3-${name}-after-reload`)
        const draft = `draft-${name}`
        await setComposer(page, draft)
        await waitDraftPersisted(page, draft)
        return { sent: text, visibleAfterReload: true, draftRestoredForCheck4: draft }
      })
    }

    // 4. Draft isolation across a workspace switch
    await check(page, "4", "Drafts do not leak across a workspace switch (Beta draft-beta-2, Alpha keeps draft-alpha, back to Beta draft-beta-2)", async () => {
      await switchWorkspace(page, "Beta")
      await sidebar(page).getByRole("link", { name: "#beta-general" }).click()
      await setComposer(page, "draft-beta-2")
      await waitDraftPersisted(page, "draft-beta-2")
      await switchWorkspace(page, "Alpha")
      await sidebar(page).getByRole("link", { name: "#alpha-general" }).click()
      await page.getByRole("heading", { name: "#alpha-general", level: 1 }).waitFor({ timeout: 15000 })
      await poll(async () => (await composerText(page)) !== "", { timeout: 8000, message: "alpha composer text" }).catch(() => {})
      const alphaComposer = await composerText(page)
      await shot(page, "4-alpha-composer")
      await switchWorkspace(page, "Beta")
      await sidebar(page).getByRole("link", { name: "#beta-general" }).click()
      await page.getByRole("heading", { name: "#beta-general", level: 1 }).waitFor({ timeout: 15000 })
      await poll(async () => (await composerText(page)) !== "", { timeout: 8000, message: "beta composer text" }).catch(() => {})
      const betaComposer = await composerText(page)
      await shot(page, "4-beta-composer")
      const observed = { alphaComposer, betaComposer }
      if (alphaComposer !== "draft-alpha" || betaComposer !== "draft-beta-2") throw failWith("composer content leaked or lost", observed)
      return observed
    })

    // 5. Mention picker + members
    const mentions = {}
    for (const [ws, key, name] of [["Alpha", "alphaId", "alpha"], ["Beta", "betaId", "beta"]]) {
      await check(page, `5-${name}`, `${ws}: mention picker lists alice and Ariadne; members page lists the workspace's members`, async () => {
        await gotoSettled(page, state[name === "alpha" ? "alphaChannelUrl" : "betaChannelUrl"])
        await waitReady(page)
        const options = await mentionOptions(page)
        mentions[name] = options
        const members = await membersList(page, state[key])
        await shot(page, `5-${name}-members`)
        const observed = { mentionOptions: options, members: members.slice(0, 600) }
        const hasAlice = options.some((o) => /alice/i.test(o))
        const hasAriadne = options.some((o) => /ariadne/i.test(o))
        if (!hasAlice || !hasAriadne) throw failWith(`mention picker missing ${!hasAlice ? "alice " : ""}${!hasAriadne ? "Ariadne" : ""}`, observed)
        if (!/alice/i.test(members)) throw failWith("members page does not list alice", observed)
        if (state.bobAdded) {
          const bobInMentions = options.some((o) => /bob/i.test(o))
          const bobInMembers = /bob/i.test(members)
          observed.bobInMentions = bobInMentions
          observed.bobInMembers = bobInMembers
          if (name === "alpha" && (!bobInMentions || !bobInMembers)) throw failWith("bob (an Alpha member) missing from Alpha picker/members", observed)
          if (name === "beta" && (bobInMentions || bobInMembers)) throw failWith("bob leaked into Beta", observed)
        }
        return observed
      })
    }

    // 6. Reload each workspace, inspect IDB, no new console errors
    currentStep = "reload"
    const before = bag.console.length + bag.pageerrors.length
    for (const [name, key, urlKey] of [["alpha", "alphaId", "alphaChannelUrl"], ["beta", "betaId", "betaChannelUrl"]]) {
      await check(page, `6-${name}`, `${name}: reload renders channel and messages`, async () => {
        await gotoSettled(page, state[urlKey])
        await waitReady(page)
        await page.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => notes.push(`networkidle timed out before reload ${name}`))
        await page.reload()
        await waitReady(page)
        await messageItem(page, state[`${name}Messages`][0]).waitFor({ state: "visible", timeout: 30000 })
        await shot(page, `6-${name}-reload`)
        return { url: page.url() }
      })
    }
    await check(page, "7", "Cross-workspace in-app link (Alpha message → Beta drafts, no reload) remounts the workspace layout", async () => {
      const observed = await crossWorkspaceLinkProbe(page, state)
      await shot(page, "7-beta-after-link")
      if (!observed.sameDocument) throw failWith("navigation reloaded the document; the probe proves nothing", observed)
      if (observed.alphaNavConnected !== false) throw failWith("Alpha's sidebar node is still mounted in Beta", observed)
      return observed
    })

    currentStep = "inspect final"
    const finalSnap = await inspectIdb(page)
    writeJson("idb-B-final.json", finalSnap)
    await check(page, "idb-3", "After visiting both workspaces: users, personas, streams and events exist for each, no row without a workspace", async () => {
      const shape = shapeOf(finalSnap)
      const lacking = []
      for (const n of ["workspaceUsers", "personas", "streams", "events"].map(keyed)) {
        for (const id of [state.alphaId, state.betaId]) if (!shape.rows[n]?.[id]) lacking.push(`${n}[${id}]`)
      }
      if (lacking.length || Object.keys(shape.badWorkspaceRows).length) throw failWith(`missing: ${lacking.join(", ")} bad: ${JSON.stringify(shape.badWorkspaceRows)}`, shape.rows)
      return shape.rows
    })
    const after = bag.console.length + bag.pageerrors.length
    notes.push(`console entries before reload step: ${before}, after: ${after}`)
    state.mentions = mentions
    saveState(state)
  } catch (e) {
    await shot(page, "VERIFY-FAIL")
    checks.push({ id: "verify", name: "verify phase aborted", pass: false, error: e.stack })
    process.exitCode = 1
  } finally {
    flush()
    await ctx.close()
  }
}

async function fresh() {
  const state = loadState()
  fs.rmSync(path.join(RUN, "profile-fresh"), { recursive: true, force: true })
  const { ctx, page } = await launch("profile-fresh")
  try {
    currentStep = "fresh login"
    await devLogin(page, ALICE)
    await page.goto("/workspaces")
    await check(page, "F0", "Fresh profile: /workspaces lists Alpha and Beta", async () => {
      await page.getByRole("link", { name: "Alpha", exact: true }).waitFor({ state: "visible", timeout: 30000 })
      await page.getByRole("link", { name: "Beta", exact: true }).waitFor({ state: "visible", timeout: 30000 })
      await shot(page, "F0-workspaces")
      return { links: await page.getByRole("link").allInnerTexts() }
    })
    for (const [name, key, urlKey, ch] of [["alpha", "alphaId", "alphaChannelUrl", "alpha-general"], ["beta", "betaId", "betaChannelUrl", "beta-general"]]) {
      await check(page, `F-${name}`, `Fresh profile: ${name} bootstraps and renders ${ch} with its messages`, async () => {
        await page.goto(`/w/${state[key]}`)
        await waitReady(page)
        await sidebar(page).getByRole("link", { name: `#${ch}` }).waitFor({ state: "visible", timeout: 30000 })
        await sidebar(page).getByRole("link", { name: `#${ch}` }).click()
        for (const m of state[`${name}Messages`]) await messageItem(page, m).waitFor({ state: "visible", timeout: 30000 })
        await messageItem(page, `${name} message after upgrade`).waitFor({ state: "visible", timeout: 30000 })
        const composer = await composerText(page)
        await shot(page, `F-${name}`)
        return { sidebar: await sidebarLinks(page), composerOnFreshProfile: composer }
      })
    }
    currentStep = "fresh inspect"
    writeJson("idb-F.json", await inspectIdb(page))
  } catch (e) {
    await shot(page, "FRESH-FAIL")
    checks.push({ id: "fresh", name: "fresh phase aborted", pass: false, error: e.stack })
    process.exitCode = 1
  } finally {
    flush()
    await ctx.close()
  }
}

const phases = { seed, verify, fresh }
if (!phases[phase]) {
  console.error("usage: drive.mjs <seed|verify|fresh> --run <dir> [--base url]")
  process.exit(2)
}
await phases[phase]()
