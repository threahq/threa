import { z } from "zod"
import type { Request, Response } from "express"
import { HttpError } from "../../lib/errors"
import type { EnclaveRuntime } from "./repository"
import type { EnclaveRuntimesService } from "./service"
import type { EnclaveClaimService } from "./claim-service"
import type { EnclaveClaimWaiter } from "./claim-nudge"

export const ENCLAVE_CLAIM_LONG_POLL_MAX_MS = 30_000

const registerKeySchema = z.object({
  instanceId: z.string().min(1),
  keyId: z.string().min(1),
  publicKey: z.string().min(1),
})

const heartbeatSchema = z.object({
  keyId: z.string().min(1),
})

const revokeSchema = z.object({
  keyId: z.string().min(1),
})

const claimSchema = z.object({
  keyId: z.string().min(1),
  waitMs: z.number().int().nonnegative().optional(),
})

const EIK_PUBLIC_KEY_BYTES = 32

function decodePublicKey(base64: string): Uint8Array {
  const bytes = new Uint8Array(Buffer.from(base64, "base64"))
  if (bytes.length !== EIK_PUBLIC_KEY_BYTES) {
    throw new HttpError("Invalid public key encoding", { status: 400, code: "INVALID_PUBLIC_KEY" })
  }
  return bytes
}

function serializeRuntime(runtime: EnclaveRuntime) {
  return {
    instanceId: runtime.instanceId,
    keyId: runtime.keyId,
    publicKey: Buffer.from(runtime.publicKey).toString("base64"),
  }
}

interface Dependencies {
  enclaveRuntimesService: EnclaveRuntimesService
  enclaveClaimService: EnclaveClaimService
  enclaveClaimNudge: EnclaveClaimWaiter | null
}

export function createEnclaveRuntimesHandlers({
  enclaveRuntimesService,
  enclaveClaimService,
  enclaveClaimNudge,
}: Dependencies) {
  return {
    async registerKey(req: Request, res: Response) {
      const result = registerKeySchema.safeParse(req.body)
      if (!result.success) {
        throw new HttpError("Invalid request body", { status: 400, code: "VALIDATION_ERROR" })
      }
      const runtime = await enclaveRuntimesService.registerKey({
        instanceId: result.data.instanceId,
        keyId: result.data.keyId,
        publicKey: decodePublicKey(result.data.publicKey),
      })
      res.status(201).json({ id: runtime.id })
    },

    async heartbeat(req: Request, res: Response) {
      const result = heartbeatSchema.safeParse(req.body)
      if (!result.success) {
        throw new HttpError("Invalid request body", { status: 400, code: "VALIDATION_ERROR" })
      }
      const alive = await enclaveRuntimesService.heartbeat(result.data.keyId)
      if (!alive) {
        throw new HttpError("Enclave runtime not found or revoked", {
          status: 404,
          code: "ENCLAVE_RUNTIME_NOT_FOUND",
        })
      }
      res.status(204).end()
    },

    async revoke(req: Request, res: Response) {
      const result = revokeSchema.safeParse(req.body)
      if (!result.success) {
        throw new HttpError("Invalid request body", { status: 400, code: "VALIDATION_ERROR" })
      }
      await enclaveRuntimesService.revoke(result.data.keyId)
      res.status(204).end()
    },

    async claim(req: Request, res: Response) {
      const result = claimSchema.safeParse(req.body)
      if (!result.success) {
        throw new HttpError("Invalid request body", { status: 400, code: "VALIDATION_ERROR" })
      }
      const { keyId } = result.data
      const isLive = await enclaveRuntimesService.isRegisteredLive(keyId)
      if (!isLive) {
        throw new HttpError("Enclave runtime not found or revoked", {
          status: 404,
          code: "ENCLAVE_RUNTIME_NOT_FOUND",
        })
      }

      let assignment = await enclaveClaimService.claimTurn(keyId)

      const waitMs = Math.min(result.data.waitMs ?? 0, ENCLAVE_CLAIM_LONG_POLL_MAX_MS)
      if (!assignment && waitMs > 0 && enclaveClaimNudge) {
        const abort = new AbortController()
        const onClose = () => abort.abort()
        req.on("close", onClose)
        try {
          const deadline = Date.now() + waitMs
          while (!assignment && !abort.signal.aborted) {
            const remaining = deadline - Date.now()
            if (remaining <= 0) break
            const live = await enclaveClaimNudge.waitForInvocation({ timeoutMs: remaining, signal: abort.signal })
            if (!live || abort.signal.aborted) break
            assignment = await enclaveClaimService.claimTurn(keyId)
          }
        } finally {
          req.off("close", onClose)
        }
        if (abort.signal.aborted) return
      }

      if (!assignment) {
        res.status(204).end()
        return
      }
      res.status(200).json({ assignment })
    },

    async listActiveKeys(_req: Request, res: Response) {
      const runtimes = await enclaveRuntimesService.listLive()
      res.json({ keys: runtimes.map(serializeRuntime) })
    },
  }
}
