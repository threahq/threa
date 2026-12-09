export function socketHandshakeIp(handshake: {
  headers: Record<string, string | string[] | undefined>
  address: string
}): string {
  const forwarded = handshake.headers["x-forwarded-for"]
  const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded
  if (typeof raw === "string" && raw.length > 0) return raw.split(",")[0]!.trim()
  return handshake.address
}
