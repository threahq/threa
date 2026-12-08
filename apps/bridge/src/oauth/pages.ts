import type { Response } from "express"
import { escapeXmlAttr as escape } from "@threahq/backend-common"

interface Page {
  status: number
  html: string
}

// No script, no external asset, no form.
const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; form-action 'none'"

function page(status: number, title: string, text: string): Page {
  return {
    status,
    html: `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title></head>
<body style="font: 16px/1.5 system-ui, sans-serif; max-width: 28rem; margin: 12vh auto 0; padding: 0 1.25rem">
<h1>${escape(title)}</h1>
<p>${escape(text)}</p>
</body>
</html>
`,
  }
}

export const INSTALLED_PAGE = page(
  200,
  "Slack connected",
  "Your Slack history is being copied into memory. You can close this page."
)
export const NOT_ELIGIBLE_TEXT =
  "Guests, people from other organizations and deactivated accounts cannot get a memory key."
export const NOT_ELIGIBLE_PAGE = page(403, "No memory key for this account", NOT_ELIGIBLE_TEXT)
export const LINK_NOT_FOUND_PAGE = page(
  404,
  "This sign-in expired",
  "Slack is connected, but the sign-in it was part of expired or was already used. Run memory connect again in your terminal."
)
export const SIGN_IN_FAILED_PAGE = page(
  502,
  "Sign-in could not be completed",
  "Slack is connected, but memory could not finish the sign-in. Run memory connect again in your terminal to try again."
)

/** Every page the bridge serves: never cached, never framed, and with no referrer for the links it holds. */
export function sendPage(res: Response, { status, html }: Page): void {
  res.setHeader("Cache-Control", "no-store")
  res.setHeader("Pragma", "no-cache")
  res.setHeader("Content-Security-Policy", PAGE_CSP)
  res.setHeader("Referrer-Policy", "no-referrer")
  res.setHeader("X-Frame-Options", "DENY")
  // INV-32-allow: browser OAuth pages render HTML at their own status
  res.status(status).type("html").send(html)
}
