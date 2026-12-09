import type { Socket, ExtendedError } from "socket.io"
import { WORKSPACE_PERMISSION_SCOPES } from "@threahq/types"
import type { BotApiKeyService, ValidatedBotApiKey } from "../public-api"
import { logger } from "../../lib/logger"

export interface BotSocketData {
  keyId: string
  workspaceId: string
  botId: string
  keyName: string
  scopes: Set<string>
}

export function createBotSocketAuthMiddleware(botApiKeyService: BotApiKeyService) {
  return async (socket: Socket, next: (err?: ExtendedError) => void): Promise<void> => {
    const token = readSocketToken(socket)
    if (!token) {
      next(new Error("Missing bot API key"))
      return
    }

    let validated: ValidatedBotApiKey | null
    try {
      validated = await botApiKeyService.validateKey(token)
    } catch (err) {
      logger.error({ err }, "Bot socket key validation failed")
      next(new Error("Authentication failed"))
      return
    }

    if (!validated) {
      next(new Error("Invalid bot API key"))
      return
    }

    if (!validated.scopes.has(WORKSPACE_PERMISSION_SCOPES.BOT_RUNTIME_WRITE)) {
      next(new Error("Bot API key missing BOT_RUNTIME_WRITE scope"))
      return
    }

    const data: BotSocketData = {
      keyId: validated.id,
      workspaceId: validated.workspaceId,
      botId: validated.botId,
      keyName: validated.name,
      scopes: validated.scopes,
    }
    socket.data.bot = data
    next()
  }
}

export function readSocketToken(socket: Socket): string | null {
  const auth = socket.handshake.auth as Record<string, unknown> | undefined
  const fromAuth = auth?.token
  if (typeof fromAuth === "string" && fromAuth.length > 0) return fromAuth

  const header = socket.handshake.headers.authorization
  if (typeof header === "string") {
    const match = header.match(/^Bearer\s+(.+)$/i)
    const token = match?.[1]?.trim() ?? ""
    if (token.length > 0) return token
  }
  return null
}
