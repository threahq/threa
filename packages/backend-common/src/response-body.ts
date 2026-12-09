export function responseTextOrEmpty(response: Response): Promise<string> {
  // INV-11-allow: an unreadable body leaves the caller's status-based error or fallback as the signal
  return response.text().catch(() => "")
}

export function responseJsonOrNull(response: Response): Promise<unknown> {
  // INV-11-allow: a non-JSON body reads as null, which every caller handles as a malformed response
  return response.json().catch(() => null)
}
