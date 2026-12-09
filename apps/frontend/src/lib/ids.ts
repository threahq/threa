import { ulid } from "ulid"

export function generateConversationId(): string {
  return `conv_${ulid()}`
}

export function asideDraftId(): string {
  return `draft_${ulid()}`
}

export function callTransferIdempotencyKey(): string {
  return `transfer_${ulid()}`
}

export function callMediaIncarnationId(): string {
  return `mi_${ulid()}`
}

export function perfCaptureId(): string {
  return `cap_${ulid()}`
}

export function workspaceStatusPresetId(): string {
  return `status_${crypto.randomUUID()}`
}

export function draftWriteId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `write_${crypto.randomUUID()}`
  }
  return `write_${Date.now()}_${Math.random().toString(36).slice(2)}`
}
