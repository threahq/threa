interface SetCookie {
  name: string
  value: string
  attributes: Record<string, string | true>
}

function parseSetCookie(raw: string): SetCookie {
  const [pair = "", ...rest] = raw.split(";").map((part) => part.trim())
  const eq = pair.indexOf("=")
  const attributes: Record<string, string | true> = {}
  for (const part of rest) {
    const at = part.indexOf("=")
    if (at === -1) attributes[part.toLowerCase()] = true
    else attributes[part.slice(0, at).toLowerCase()] = part.slice(at + 1)
  }
  return { name: pair.slice(0, eq), value: pair.slice(eq + 1), attributes }
}

let ipCounter = 0
const nextIp = () => `198.51.100.${++ipCounter}`

/**
 * One browser: its own client address and a cookie jar that honors expiry, sending every cookie it holds. Every
 * service under test listens on 127.0.0.1, and cookies are scoped by host, not port, so one jar is what a browser keeps.
 */
export class Browser {
  readonly cookies = new Map<string, string>()
  readonly ip = nextIp()

  constructor(private readonly baseUrl: string) {}

  /** `target` is a path on the base URL, or an absolute URL on any service. Redirects are returned, not followed. */
  async request(method: "GET" | "POST", target: string, form?: Record<string, string>) {
    const headers: Record<string, string> = { "x-forwarded-for": this.ip }
    if (this.cookies.size > 0) {
      headers.cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ")
    }
    if (form) headers["content-type"] = "application/x-www-form-urlencoded"
    const response = await fetch(new URL(target, this.baseUrl), {
      method,
      headers,
      body: form ? new URLSearchParams(form).toString() : undefined,
      redirect: "manual",
    })
    const setCookies = response.headers.getSetCookie().map(parseSetCookie)
    for (const cookie of setCookies) {
      const expires = cookie.attributes.expires
      if (typeof expires === "string" && new Date(expires).getTime() <= Date.now()) this.cookies.delete(cookie.name)
      else this.cookies.set(cookie.name, cookie.value)
    }
    return { status: response.status, headers: response.headers, html: await response.text(), setCookies }
  }
}

export function hiddenField(html: string, name: string): string {
  const match = html.match(new RegExp(`name="${name}" value="([^"]+)"`))
  if (!match?.[1]) throw new Error(`No ${name} field on the page`)
  return match[1]
}
