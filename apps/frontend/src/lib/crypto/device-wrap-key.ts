import { base64ToBytes, bytesToBase64 } from "@threahq/crypto"
import { unwrapPrivate, wrapPrivate } from "./keys"

export interface DeviceWrappedKey {
  deviceWrapKey: CryptoKey
  deviceWrappedPrivate: string
}

function generateDeviceKek(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"])
}

export async function wrapPrivateKeyForDevice(privateKey: CryptoKey): Promise<DeviceWrappedKey> {
  const deviceWrapKey = await generateDeviceKek()
  const bundle = await wrapPrivate(privateKey, deviceWrapKey)
  return { deviceWrapKey, deviceWrappedPrivate: bytesToBase64(bundle) }
}

export async function unwrapPrivateKeyFromDevice(
  wrapped: DeviceWrappedKey,
  expectedPublicKey: Uint8Array
): Promise<CryptoKey> {
  return unwrapPrivate(base64ToBytes(wrapped.deviceWrappedPrivate), wrapped.deviceWrapKey, expectedPublicKey)
}
