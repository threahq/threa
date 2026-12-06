import { escapeXmlAttr as escape } from "@threahq/backend-common"

export interface Page {
  status: number
  html: string
}

const STYLE = `
  body { margin: 0; font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; color: #1a1a1a; background: #f6f6f4; }
  main { max-width: 28rem; margin: 12vh auto 0; padding: 0 1.25rem; }
  h1 { font-size: 1.375rem; margin: 0 0 0.75rem; }
  p { margin: 0 0 1rem; }
  .code { font: 600 2rem/1.2 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: 0.08em; margin: 1.25rem 0; }
  input[type=text] { font: 600 1.25rem ui-monospace, SFMono-Regular, Menlo, monospace; padding: 0.5rem; width: 100%; box-sizing: border-box; text-transform: uppercase; }
  button, .button { display: inline-block; font: inherit; padding: 0.6rem 1.1rem; margin-top: 0.75rem; border: 0; border-radius: 6px; background: #1a1a1a; color: #fff; text-decoration: none; cursor: pointer; }
  @media (prefers-color-scheme: dark) {
    body { color: #ececec; background: #161616; }
    button, .button { background: #ececec; color: #161616; }
  }
`

function layout(title: string, body: string, head = ""): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${head}<title>${escape(title)}</title>
<style>${STYLE}</style>
</head>
<body><main>
<h1>${escape(title)}</h1>
${body}
</main></body>
</html>
`
}

export function enterCodePage(): Page {
  return {
    status: 200,
    html: layout(
      "Sign in to memory",
      `<form method="get" action="/connect">
<p><label for="code">Enter the code shown in your terminal.</label></p>
<input type="text" id="code" name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" required>
<button type="submit">Next</button>
</form>`
    ),
  }
}

export function confirmPage(params: { userCode: string; requestedHost: string | null; csrf: string }): Page {
  const device = params.requestedHost
    ? `<p>A device named <strong>${escape(params.requestedHost)}</strong> asked to sign in with this code:</p>`
    : `<p>A device asked to sign in with this code:</p>`
  return {
    status: 200,
    html: layout(
      "Sign in to memory",
      `${device}
<p class="code">${escape(params.userCode)}</p>
<p>Continue only if this code matches the one in your terminal. If you did not just run <code>memory connect</code>, close this page.</p>
<form method="post" action="/connect">
<input type="hidden" name="code" value="${escape(params.userCode)}">
<input type="hidden" name="csrf" value="${escape(params.csrf)}">
<button type="submit">Continue</button>
</form>`
    ),
  }
}

/**
 * A page, not a redirect: Chrome checks CSP `form-action` against every hop a form submission redirects through, so a
 * 303 to the sign-in page would be blocked when that page redirects on to its identity provider. The refresh starts a
 * new navigation instead.
 */
export function continuePage(signInUrl: string): Page {
  return {
    status: 200,
    html: layout(
      "Continue to sign in",
      `<p>Taking you to sign in. If nothing happens, use the button.</p>
<a class="button" href="${escape(signInUrl)}">Continue</a>`,
      `<meta http-equiv="refresh" content="0;url=${escape(signInUrl)}">\n`
    ),
  }
}

export function finishedPage(): Page {
  return {
    status: 200,
    html: layout("Signed in", `<p>Go back to your terminal. You can close this page.</p>`),
  }
}

export function codeNotFoundPage(): Page {
  return {
    status: 404,
    html: layout(
      "No sign-in is waiting for this code",
      `<p>The code may have expired, been used already, or been typed wrong. Codes last 15 minutes. Run <code>memory connect</code> again for a new one.</p>`
    ),
  }
}

export function formExpiredPage(): Page {
  return {
    status: 403,
    html: layout("This page expired", `<p>Open the link from your terminal again and confirm the code there.</p>`),
  }
}

export function finishRefusedPage(): Page {
  return {
    status: 403,
    html: layout(
      "Sign-in stopped",
      `<p>A sign-in can only finish in the browser where its code was entered, before it expires. Run <code>memory connect</code> again to start over.</p>`
    ),
  }
}
