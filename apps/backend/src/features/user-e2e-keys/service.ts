import type { Pool } from "pg"
import { advisoryXactLock, withTransaction, type Querier } from "../../db"
import { HttpError } from "../../lib/errors"
import { userE2eKeySlotId, userEncryptionKeyId } from "../../lib/id"
import { UserE2eKeysRepository, type NewUserE2eKeySlot, type UserE2eKey, type UserE2eKeySlot } from "./repository"

export interface UserE2eKeyRing {
  key: UserE2eKey
  slots: UserE2eKeySlot[]
}

export interface SetupUserKeyInput {
  workspaceId: string
  userId: string
  publicKey: Buffer
  slots: NewUserE2eKeySlot[]
}

export interface AddSlotInput {
  workspaceId: string
  userId: string
  keyId: string
  slot: NewUserE2eKeySlot
}

export interface RemoveSlotInput {
  workspaceId: string
  userId: string
  slotId: string
}

function isUnlockSlot(slot: { kind: string }): boolean {
  return slot.kind === "passkey" || slot.kind === "passphrase"
}

function assertSetupSlots(slots: NewUserE2eKeySlot[]): void {
  const count = (kind: NewUserE2eKeySlot["kind"]) => slots.filter((slot) => slot.kind === kind).length
  const invalid = (message: string) => new HttpError(message, { status: 400, code: "VALIDATION_ERROR" })
  if (count("recovery") !== 1) throw invalid("A new E2E key needs exactly one recovery slot")
  if (!slots.some(isUnlockSlot)) throw invalid("A new E2E key needs a passkey or passphrase slot")
  if (count("passphrase") > 1) throw invalid("A new E2E key takes at most one passphrase slot")
  const credentialIds = slots.flatMap((slot) => (slot.kind === "passkey" ? [slot.credentialId] : []))
  if (new Set(credentialIds).size !== credentialIds.length) throw invalid("Passkey slots must use distinct credentials")
}

function keyNotFound(): HttpError {
  return new HttpError("E2E key not set up", { status: 404, code: "E2E_KEY_NOT_FOUND" })
}

export class UserE2eKeysService {
  constructor(private pool: Pool) {}

  async getActive(workspaceId: string, userId: string): Promise<UserE2eKeyRing | null> {
    const key = await UserE2eKeysRepository.getActiveByUser(this.pool, workspaceId, userId)
    if (!key) return null
    const slots = await UserE2eKeysRepository.listSlots(this.pool, workspaceId, key.keyId)
    return { key, slots }
  }

  async setupUserKey(input: SetupUserKeyInput): Promise<UserE2eKeyRing> {
    assertSetupSlots(input.slots)
    return withTransaction(this.pool, async (client) => {
      await advisoryXactLock(client, "user_e2e_key", input.workspaceId, input.userId)
      await UserE2eKeysRepository.revokeActive(client, input.workspaceId, input.userId)

      const id = userEncryptionKeyId()
      const key = await UserE2eKeysRepository.insert(client, {
        id,
        keyId: id,
        workspaceId: input.workspaceId,
        userId: input.userId,
        publicKey: input.publicKey,
      })
      const slots: UserE2eKeySlot[] = []
      for (const slot of input.slots) {
        slots.push(await this.insertSlot(client, key, slot))
      }
      return { key, slots }
    })
  }

  async addSlot(input: AddSlotInput): Promise<UserE2eKeySlot> {
    return withTransaction(this.pool, async (client) => {
      await advisoryXactLock(client, "user_e2e_key", input.workspaceId, input.userId)
      const key = await UserE2eKeysRepository.getActiveByUser(client, input.workspaceId, input.userId)
      if (!key) throw keyNotFound()
      if (key.keyId !== input.keyId) {
        throw new HttpError("keyId is not the active E2E key", { status: 409, code: "E2E_KEY_MISMATCH" })
      }

      const { slot } = input
      if (slot.kind === "passkey") {
        const slots = await UserE2eKeysRepository.listSlots(client, input.workspaceId, key.keyId)
        if (slots.some((existing) => existing.kind === "passkey" && existing.credentialId === slot.credentialId)) {
          throw new HttpError("This passkey already unlocks the E2E key", { status: 409, code: "E2E_SLOT_EXISTS" })
        }
      } else {
        await UserE2eKeysRepository.deleteSlotsOfKind(client, input.workspaceId, key.keyId, slot.kind)
      }
      return this.insertSlot(client, key, slot)
    })
  }

  async removeSlot(input: RemoveSlotInput): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      await advisoryXactLock(client, "user_e2e_key", input.workspaceId, input.userId)
      const key = await UserE2eKeysRepository.getActiveByUser(client, input.workspaceId, input.userId)
      if (!key) throw keyNotFound()

      const slots = await UserE2eKeysRepository.listSlots(client, input.workspaceId, key.keyId)
      const target = slots.find((slot) => slot.id === input.slotId)
      if (!target) throw new HttpError("E2E key slot not found", { status: 404, code: "E2E_SLOT_NOT_FOUND" })
      if (target.kind === "recovery") {
        throw new HttpError("The recovery slot can only be replaced", {
          status: 409,
          code: "E2E_RECOVERY_SLOT_REQUIRED",
        })
      }
      if (!slots.some((slot) => slot.id !== target.id && isUnlockSlot(slot))) {
        throw new HttpError("Removing this slot would leave no passkey or passphrase", {
          status: 409,
          code: "E2E_LAST_UNLOCK_SLOT",
        })
      }
      await UserE2eKeysRepository.deleteSlot(client, input.workspaceId, key.keyId, target.id)
    })
  }

  async revokeActive(workspaceId: string, userId: string): Promise<void> {
    const revoked = await UserE2eKeysRepository.revokeActive(this.pool, workspaceId, userId)
    if (revoked === 0) throw keyNotFound()
  }

  private insertSlot(db: Querier, key: UserE2eKey, slot: NewUserE2eKeySlot): Promise<UserE2eKeySlot> {
    return UserE2eKeysRepository.insertSlot(db, {
      id: userE2eKeySlotId(),
      workspaceId: key.workspaceId,
      userId: key.userId,
      keyId: key.keyId,
      slot,
    })
  }
}
