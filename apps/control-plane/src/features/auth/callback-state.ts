import { decodeAndSanitizeRedirectState } from "@threahq/backend-common"

export function parseCallbackState(state: string | undefined): { isAdd: boolean; innerState: string | undefined } {
  if (!state) return { isAdd: false, innerState: state }
  const decoded = Buffer.from(state, "base64").toString("utf-8")
  if (decoded.startsWith("add|")) {
    const inner = decoded.slice("add|".length)
    return { isAdd: true, innerState: Buffer.from(inner, "utf-8").toString("base64") }
  }
  return { isAdd: false, innerState: state }
}

export function splitInnerState(innerState: string | undefined): { host: string | null; redirectPath: string } {
  const decoded = innerState ? Buffer.from(innerState, "base64").toString("utf-8") : ""
  const pipeIndex = decoded.indexOf("|")
  if (pipeIndex !== -1) {
    const host = decoded.substring(0, pipeIndex)
    const redirectPath = decodeAndSanitizeRedirectState(
      Buffer.from(decoded.substring(pipeIndex + 1)).toString("base64")
    )
    return { host, redirectPath }
  }
  return { host: null, redirectPath: innerState ? decodeAndSanitizeRedirectState(innerState) : "/" }
}
