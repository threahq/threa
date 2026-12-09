import type { DecryptMessageFields, DecryptMessageOpts } from "@/lib/crypto/message-envelope"

export function decryptOpts(fields: DecryptMessageFields): DecryptMessageOpts {
  return fields as DecryptMessageOpts
}
