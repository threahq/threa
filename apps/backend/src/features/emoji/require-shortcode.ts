import { HttpError } from "@threahq/backend-common"
import type { Querier } from "../../db"
import { resolveShortcode, toCustomEmojiName, toStaticShortcode } from "./custom-emoji"

function invalidEmoji(): HttpError {
  return new HttpError("Invalid emoji", { status: 400, code: "INVALID_EMOJI" })
}

export function requireShortcode(input: string): string {
  const shortcode = toStaticShortcode(input)
  if (!shortcode) throw invalidEmoji()
  return shortcode
}

export async function requireWorkspaceShortcode(db: Querier, workspaceId: string, input: string): Promise<string> {
  const shortcode = await resolveShortcode(db, workspaceId, input)
  if (!shortcode) throw invalidEmoji()
  return shortcode
}

export function requireRemovableShortcode(input: string): string {
  const builtIn = toStaticShortcode(input)
  if (builtIn) return builtIn
  const name = toCustomEmojiName(input)
  if (!name) throw invalidEmoji()
  return `:${name}:`
}
