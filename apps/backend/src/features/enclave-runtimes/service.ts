import { enclaveRuntimeId } from "../../lib/id"
import type { Pool } from "pg"
import { EnclaveRuntimesRepository, type EnclaveRuntime, type RegisterEnclaveKeyParams } from "./repository"

export const ENCLAVE_RUNTIME_STALENESS_MS = 2 * 60 * 1000

export interface RegisterEnclaveKeyInput {
  instanceId: string
  keyId: string
  publicKey: Uint8Array
}

export class EnclaveRuntimesService {
  constructor(private readonly pool: Pool) {}

  async registerKey(input: RegisterEnclaveKeyInput): Promise<EnclaveRuntime> {
    const params: RegisterEnclaveKeyParams = {
      id: enclaveRuntimeId(),
      instanceId: input.instanceId,
      keyId: input.keyId,
      publicKey: input.publicKey,
    }
    return EnclaveRuntimesRepository.registerKey(this.pool, params)
  }

  async heartbeat(keyId: string): Promise<boolean> {
    return EnclaveRuntimesRepository.heartbeat(this.pool, keyId)
  }

  async listLive(): Promise<EnclaveRuntime[]> {
    return EnclaveRuntimesRepository.listLive(this.pool, ENCLAVE_RUNTIME_STALENESS_MS)
  }

  async revoke(keyId: string): Promise<void> {
    return EnclaveRuntimesRepository.revoke(this.pool, keyId)
  }

  async isRegisteredLive(keyId: string): Promise<boolean> {
    return (await EnclaveRuntimesRepository.findByKeyId(this.pool, keyId)) !== null
  }
}
