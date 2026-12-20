import { AuthorTypes, type AuthorType } from "@threahq/types"

export function authorTypeOfId(id: string): AuthorType | null {
  if (id.startsWith("usr_")) return AuthorTypes.USER
  if (id.startsWith("persona_")) return AuthorTypes.PERSONA
  if (id.startsWith("bot_")) return AuthorTypes.BOT
  return null
}
