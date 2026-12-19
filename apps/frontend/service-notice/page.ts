import {
  DEFAULT_SERVICE_NOTICE,
  SERVICE_NOTICE_MAX_LENGTH,
  SERVICE_NOTICE_OPS_PATH,
  SERVICE_NOTICE_PUBLIC_PATH,
  SERVICE_NOTICE_VERSION_HEADER,
} from "./contract"
import { formatRegion, HOSTED_REGIONS } from "../src/lib/regions"

const scopeLabels = Object.fromEntries(HOSTED_REGIONS.map((region) => [region, formatRegion(region)]))

export function renderNoticePage(): Response {
  const nonce = crypto.randomUUID()
  return new Response(
    `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <title>Threa service notice</title>
  <style nonce="${nonce}">
    :root {
      color-scheme: light dark;
      --canvas: #fcfcfd;
      --panel: #fff;
      --ink: #20231f;
      --muted: #4b5249;
      --border: #bdc3b9;
      --accent: #242424;
      --banner: #fef3c7;
      --banner-ink: #451a03;
      --action-text: #fff;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --canvas: #0f0f10;
        --panel: #1c1c1f;
        --ink: #f1f3ed;
        --muted: #b7c1b6;
        --border: #606e62;
        --accent: #f1f1f2;
        --action-text: #171719;
        --banner: #451a03;
        --banner-ink: #fef3c7;
      }
    }
    * { box-sizing: border-box; }
    body { margin: 0; background: var(--canvas); color: var(--ink); font: 1rem/1.5 system-ui, sans-serif; }
    main { max-width: 39rem; margin: auto; padding: clamp(1.25rem, 5vw, 3rem); }
    h1 { font-size: clamp(1.7rem, 6vw, 2.5rem); line-height: 1.15; margin: 0 0 1.5rem; }
    h2, label { font-size: 1rem; font-weight: 700; margin: 0; }
    section, form { background: var(--panel); border: 1px solid var(--border); border-radius: .75rem; padding: 1rem; margin-bottom: 1rem; }
    p { margin: .4rem 0 0; overflow-wrap: anywhere; }
    .banner { margin-top: .75rem; padding: .75rem; border-radius: .4rem; text-align: center; font-size: .875rem; font-weight: 500; background: var(--banner); color: var(--banner-ink); }
    small, #count, #status { color: var(--muted); }
    textarea { display: block; width: 100%; margin-top: .5rem; resize: vertical; }
    button, textarea, select { font: inherit; padding: .55rem .8rem; min-height: 44px; border: 1px solid var(--border); border-radius: .4rem; color: var(--ink); background: var(--panel); }
    select { display: block; width: 100%; margin: .5rem 0 1rem; }
    .notice-label { display: block; font-weight: 700; }
    :focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
    button { font-weight: 600; cursor: pointer; }
    button:disabled { opacity: .55; cursor: default; }
    .primary { background: var(--accent); border-color: var(--accent); color: var(--action-text); }
    .actions { display: flex; flex-wrap: wrap; gap: .5rem; margin-top: 1rem; }
    #count { float: right; }
    #default, #reload { font-size: .9rem; border: 0; text-decoration: underline; text-underline-offset: .2rem; background: transparent; padding-inline: 0; }
    dialog { width: min(30rem, calc(100% - 2rem)); border: 1px solid var(--border); border-radius: .75rem; background: var(--panel); color: var(--ink); padding: 1.2rem; }
    dialog::backdrop { background: #0008; }
  </style>
</head>
<body>
  <main>
    <h1>Threa service notice</h1>
    <section aria-labelledby="current-title">
      <h2 id="current-title">Active notices</h2>
      <div id="current"><p>Loading current notices…</p></div>
    </section>
    <form id="editor">
      <label for="scope">Audience</label>
      <select id="scope">
        <option value="">Global · Everyone</option>
        ${Object.entries(scopeLabels)
          .map(([region, label]) => `<option value="${region}">${label}</option>`)
          .join("")}
      </select>
      <label for="message">Notice message</label>
      <textarea id="message" rows="4" maxlength="${SERVICE_NOTICE_MAX_LENGTH}" aria-describedby="hint count"></textarea>
      <small id="hint">Use one line of text.</small>
      <small id="count"></small>
      <div class="actions">
        <button id="save" class="primary" type="submit" disabled>Publish notice</button>
        <button id="clear" type="button" disabled>Clear notice</button>
        <button id="default" type="button">Use default outage message</button>
      </div>
    </form>
    <button id="reload" type="button">Reload current notice</button>
    <p id="status" role="status"></p>
    <a id="sign-in" href="${SERVICE_NOTICE_OPS_PATH}" hidden>Reload page and sign in</a>
  </main>
  <dialog id="confirm" aria-labelledby="confirm-title" aria-describedby="confirm-message confirm-impact">
    <h2 id="confirm-title"></h2>
    <p id="confirm-message"></p>
    <p id="confirm-impact"></p>
    <div class="actions">
      <button id="cancel" type="button" autofocus>Cancel</button>
      <button id="apply" class="primary" type="button"></button>
    </div>
  </dialog>
  <script nonce="${nonce}">
    const byId = (id) => document.getElementById(id)
    const message = byId("message")
    const current = byId("current")
    const status = byId("status")
    const save = byId("save")
    const clear = byId("clear")
    const reload = byId("reload")
    const dialog = byId("confirm")
    let etag = null
    const scope = byId("scope")
    const labels = ${JSON.stringify(scopeLabels)}
    const drafts = new Map()
    let live = { message: null }
    let needsSignIn = false
    const liveMessage = () => scope.value ? live.regions?.[scope.value] ?? null : live.message
    let selected = scope.value
    let busy = false
    let pending = null

    function render() {
      const draft = message.value.trim()
      byId("count").textContent = message.value.length + " / ${SERVICE_NOTICE_MAX_LENGTH}"
      message.setCustomValidity(/[\\r\\n\\u0085\\u2028\\u2029]/.test(message.value) ? "Enter a single line of text." : "")
      save.textContent = liveMessage() === null ? "Publish notice" : "Update notice"
      save.disabled = busy || needsSignIn || !etag || !draft || draft === liveMessage()
      clear.disabled = busy || needsSignIn || !etag || liveMessage() === null
      reload.disabled = busy || needsSignIn
      scope.disabled = busy
      message.disabled = busy
      byId("default").disabled = busy
    }

    async function readResult(response) {
      const version = response.headers.get("${SERVICE_NOTICE_VERSION_HEADER}")
      const data = await response.json()
      if (!version || (data.message !== null && typeof data.message !== "string")) throw new Error()
      etag = version
      live = data
      current.replaceChildren()
      const notices = [["", live.message], ...Object.entries(live.regions ?? {})]
      for (const [region, text] of notices) {
        if (!text) continue
        const banner = document.createElement("p")
        banner.className = "banner"
        const label = document.createElement("strong")
        label.className = "notice-label"
        label.textContent = region
          ? labels[region] + (live.message ? " · Hidden by global notice" : "")
          : "Global · Everyone"
        banner.append(label, text)
        current.append(banner)
      }
      if (!current.childElementCount) current.textContent = "No notices are published."
    }

    async function load() {
      const previousDraft = message.value
      const preserveDraft = previousDraft !== (liveMessage() ?? "")
      busy = true
      etag = null
      status.textContent = "Loading current notice…"
      render()
      try {
        const response = await fetch("${SERVICE_NOTICE_PUBLIC_PATH}", {
          cache: "no-store",
          redirect: "error",
          signal: AbortSignal.timeout(10000),
        })
        if (!response.ok) throw new Error()
        await readResult(response)
        if (!preserveDraft && message.value === previousDraft) message.value = liveMessage() ?? ""
        status.textContent = ""
      } catch {
        current.textContent = "Current notice unavailable."
        status.textContent = "Could not load the current notice. Try reloading."
      } finally {
        busy = false
        render()
      }
    }

    scope.addEventListener("change", () => {
      const previous = selected ? live.regions?.[selected] : live.message
      if (message.value === (previous ?? "")) drafts.delete(selected)
      else drafts.set(selected, message.value)
      selected = scope.value
      message.value = drafts.get(selected) ?? liveMessage() ?? ""
      render()
    })

    function confirmChange(next, action) {
      pending = next
      const region = scope.value
      const audience = region ? labels[region] : "everyone"
      byId("confirm-title").textContent = action + " for " + audience + "?"
      const activeRegions = Object.keys(live.regions ?? {}).map((id) => labels[id])
      let impact = ""
      if (region && live.message) {
        impact = next === null
          ? "The global notice stays visible. This regional notice will be removed."
          : "The global notice stays visible. This notice appears after the global notice is cleared."
      } else if (!region && activeRegions.length) {
        impact = (next === null ? "Regional notices become visible for " : "This hides regional notices for ")
          + activeRegions.join(" and ") + "."
      }
      byId("confirm-impact").textContent = impact
      byId("confirm-message").classList.toggle("banner", next !== null)
      byId("confirm-message").textContent = next ?? (region ? "This removes the regional notice." : "This removes the global notice.")
      byId("apply").textContent = action
      dialog.showModal()
    }

    async function apply() {
      if (busy || needsSignIn || !etag) return
      dialog.close()
      busy = true
      status.textContent = "Saving notice…"
      render()
      try {
        const response = await fetch("${SERVICE_NOTICE_OPS_PATH}", {
          method: "PUT",
          signal: AbortSignal.timeout(10000),
          redirect: "manual",
          headers: { "Content-Type": "application/json", "If-Match": etag },
          body: JSON.stringify({ message: pending, region: scope.value || undefined }),
        })
        if (response.type === "opaqueredirect" || (response.status === 401 || response.status === 403) || (response.status >= 300 && response.status < 400)) {
          needsSignIn = true
          status.textContent = "Your operator session needs attention. Reload this page and sign in before trying again."
          byId("sign-in").hidden = false
          return
        }
        if (response.status === 412) {
          etag = null
          current.textContent = "The notice changed since you loaded it."
          status.textContent = "Reload the current notice before editing again."
          return
        }
        if (response.status === 400) {
          status.textContent = "Enter a single line of text, up to ${SERVICE_NOTICE_MAX_LENGTH} characters."
          return
        }
        if (!response.ok) throw new Error()
        await readResult(response)
        drafts.delete(scope.value)
        message.value = liveMessage() ?? ""
        status.textContent = liveMessage() === null ? "Notice cleared." : "Notice saved."
      } catch {
        etag = null
        current.textContent = "Current notice needs reloading."
        status.textContent = "Could not confirm the change. Reload to check the current notice."
      } finally {
        busy = false
        render()
      }
    }

    message.addEventListener("input", render)
    byId("default").addEventListener("click", () => {
      message.value = ${JSON.stringify(DEFAULT_SERVICE_NOTICE)}
      render()
      message.focus()
    })
    byId("editor").addEventListener("submit", (event) => {
      event.preventDefault()
      if (!save.disabled) confirmChange(message.value.trim(), save.textContent)
    })
    clear.addEventListener("click", () => confirmChange(null, "Clear notice"))
    reload.addEventListener("click", load)
    byId("cancel").addEventListener("click", () => dialog.close())
    byId("apply").addEventListener("click", apply)
    load()
  </script>
</body>
</html>`,
    {
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`,
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
      },
    }
  )
}
