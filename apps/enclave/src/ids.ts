import { ulid } from "ulid"

export const mintEnclaveInstanceId = () => `enci_${ulid()}`
export const mintEnclaveKeyId = () => `eik_${ulid()}`
export const mintStepId = () => `step_${ulid()}`
export const mintMessageId = () => `msg_${ulid()}`
