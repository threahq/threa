import type { Pool } from "pg"
import { withTransaction } from "../../db"
import { parseDeviceContext, type DeviceContext } from "@threahq/types"
import { logger } from "../../lib/logger"
import { UserDeviceContextRepository, type DeviceTarget } from "./repository"

export async function storeDevice(pool: Pool, targets: DeviceTarget[], device: DeviceContext) {
  if (targets.length === 0) return
  await withTransaction(pool, async (client) => {
    const members = await UserDeviceContextRepository.lockMembers(client, targets)
    await UserDeviceContextRepository.upsert(client, members, device)
  })
}

export async function storeHeartbeatDevice(
  pool: Pool,
  heartbeat: { device?: unknown; interacted: boolean },
  targets: DeviceTarget[]
): Promise<void> {
  if (!heartbeat.interacted) return
  const device = parseDeviceContext(heartbeat.device)
  if (!device) return

  try {
    await storeDevice(pool, targets, device)
  } catch (err) {
    logger.warn({ err, targets }, "Failed to store device context")
  }
}
