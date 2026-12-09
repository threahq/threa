export const THREA_BOT_CONTACT_URL = "https://threa.io/bot"

export function threaFetchUserAgent(component: string): string {
  return `Threa/1.0 (${component}; +${THREA_BOT_CONTACT_URL})`
}

export const REDDIT_CRAWLER_USER_AGENT = "facebookexternalhit/1.1"

export function isRedditUrl(url: string): boolean {
  try {
    const hostname = new URL(url).hostname.toLowerCase()
    return hostname === "reddit.com" || hostname.endsWith(".reddit.com") || hostname === "redd.it"
  } catch {
    return false
  }
}

export function resolveFetchUserAgent(component: string, url: string): string {
  return isRedditUrl(url) ? REDDIT_CRAWLER_USER_AGENT : threaFetchUserAgent(component)
}
