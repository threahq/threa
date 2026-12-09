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
