import type { Socket } from "socket.io-client"

const DEFAULT_PING_TIMEOUT_MS = 3000

export function pingSocket(socket: Socket, timeoutMs: number = DEFAULT_PING_TIMEOUT_MS): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    let timeoutId: ReturnType<typeof setTimeout> | null = null

    const cleanup = () => {
      if (timeoutId) {
        clearTimeout(timeoutId)
        timeoutId = null
      }
      socket.off("disconnect", handleDisconnect)
    }

    const settle = (result: boolean) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(result)
    }

    const handleDisconnect = () => {
      settle(false)
    }

    socket.on("disconnect", handleDisconnect)

    timeoutId = setTimeout(() => {
      settle(false)
    }, timeoutMs)

    socket.emit("health:ping", () => {
      settle(true)
    })
  })
}
