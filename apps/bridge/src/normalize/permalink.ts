/**
 * A message's Slack permalink, in `chat.getPermalink`'s shape (/reference/methods/chat.getPermalink):
 * `<team url>archives/<channel>/p<ts without the dot>`, plus `?thread_ts=<parent ts>&cid=<channel>` for a reply.
 * Built rather than fetched, so a backfill costs no call per message.
 */
export function slackPermalink(params: {
  teamUrl: string
  channelId: string
  ts: string
  threadTs: string | null
}): string {
  const base = params.teamUrl.endsWith("/") ? params.teamUrl : `${params.teamUrl}/`
  const path = `${base}archives/${params.channelId}/p${params.ts.replace(".", "")}`
  if (params.threadTs === null || params.threadTs === params.ts) return path
  return `${path}?thread_ts=${params.threadTs}&cid=${params.channelId}`
}
