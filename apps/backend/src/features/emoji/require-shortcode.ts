import { HttpError } from "@threahq/backend-common"
import type { Querier } from "../../db"
import { resolveShortcode, toCustomEmojiName, toStaticShortcode } from "./custom-emoji"

function invalidEmoji(): HttpError {
  return new HttpError("Invalid emoji", { status: 400, code: "INVALID_EMOJI" })
}

/**
 * `toShortcode` for request input: also accepts a bare name (`thumbsup`, `+1`),
 * and rejects with the 400 every caller shares.
 */
export function requireShortcode(input: string): string {
  const shortcode = toStaticShortcode(input)
  if (!shortcode) throw invalidEmoji()
  return shortcode
}

/** `requireShortcode` that also accepts this workspace's custom emoji. */
export async function requireWorkspaceShortcode(db: Querier, workspaceId: string, input: string): Promise<string> {
  const shortcode = await resolveShortcode(db, workspaceId, input)
  if (!shortcode) throw invalidEmoji()
  return shortcode
}

/**
 * Shortcode for removing a reaction: also accepts any well-formed custom name,
 * since the custom emoji a reaction used may have been deleted since.
 */
export function requireRemovableShortcode(input: string): string {
  const builtIn = toStaticShortcode(input)
  if (builtIn) return builtIn
  const name = toCustomEmojiName(input)
  if (!name) throw invalidEmoji()
  return `:${name}:`
}
