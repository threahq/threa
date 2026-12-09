import { Readable } from "node:stream"
import sharp from "sharp"
import type { StorageProvider } from "../../lib/storage/s3-client"
import { logger } from "../../lib/logger"

export const AVATAR_SIZES = [256, 64] as const
const WEBP_QUALITY = 80
const USER_AVATAR_KEY_PATTERN = /^avatars\/[^/]+\/[^/]+\/(\d+)$/

export function userAvatarToken(avatarKey: string): string {
  const match = USER_AVATAR_KEY_PATTERN.exec(avatarKey)
  if (!match) throw new Error(`Avatar key ${avatarKey} is not a user avatar key`)
  return match[1]
}

function workspaceIconPrefix(workspaceId: string): string {
  return `avatars/${workspaceId}/workspace`
}

export class AvatarService {
  private storage: StorageProvider

  constructor(storage: StorageProvider) {
    this.storage = storage
  }

  async processImages(buffer: Buffer): Promise<Map<number, Buffer>> {
    const results = new Map<number, Buffer>()
    await Promise.all(
      AVATAR_SIZES.map(async (size) => {
        const processed = await sharp(buffer)
          .resize(size, size, { fit: "cover" })
          .webp({ quality: WEBP_QUALITY })
          .toBuffer()
        results.set(size, processed)
      })
    )
    return results
  }

  async uploadImages(basePath: string, images: Map<number, Buffer>): Promise<void> {
    await Promise.all(
      [...images.entries()].map(([size, processed]) => {
        const filename = `${basePath.split("/").pop()}.${size}.webp`
        if (!AvatarService.AVATAR_FILE_PATTERN.test(filename)) {
          throw new Error(`Generated avatar filename doesn't match read pattern: ${filename}`)
        }
        return this.storage.putObject(`${basePath}.${size}.webp`, processed, "image/webp")
      })
    )
  }

  private async uploadRawToPrefix(prefix: string, buffer: Buffer): Promise<string> {
    const key = `${prefix}/${Date.now()}.original`
    await this.storage.putObject(key, buffer, "application/octet-stream")
    return key
  }

  private streamProcessed(prefix: string, file: string): Promise<Readable | null> {
    if (!AvatarService.AVATAR_FILE_PATTERN.test(file)) return Promise.resolve(null)
    return this.storage.getObjectStream(`${prefix}/${file}`)
  }

  async uploadRaw(params: { buffer: Buffer; workspaceId: string; userId: string }): Promise<string> {
    const { buffer, workspaceId, userId } = params
    return this.uploadRawToPrefix(`avatars/${workspaceId}/${userId}`, buffer)
  }

  async uploadRawForBot(params: { buffer: Buffer; workspaceId: string; botId: string }): Promise<string> {
    const { buffer, workspaceId, botId } = params
    return this.uploadRawToPrefix(`avatars/${workspaceId}/bots/${botId}`, buffer)
  }

  async uploadRawForPersona(params: { buffer: Buffer; workspaceId: string; personaId: string }): Promise<string> {
    const { buffer, workspaceId, personaId } = params
    return this.uploadRawToPrefix(`avatars/${workspaceId}/personas/${personaId}`, buffer)
  }

  async downloadRaw(rawS3Key: string): Promise<Buffer> {
    return this.storage.getObject(rawS3Key)
  }

  async deleteRawFile(rawS3Key: string): Promise<void> {
    try {
      await this.storage.delete(rawS3Key)
    } catch (error) {
      logger.warn({ error, rawS3Key }, "Failed to delete raw avatar file from S3")
    }
  }

  rawKeyToBasePath(rawS3Key: string): string {
    return rawS3Key.replace(/\.original$/, "")
  }

  async copyUserAvatar(params: {
    workspaceId: string
    userId: string
    token: string
    fetchFile: (file: string) => Promise<Buffer | null>
  }): Promise<string | null> {
    const { workspaceId, userId, token, fetchFile } = params
    const files = await Promise.all(AVATAR_SIZES.map((size) => fetchFile(`${token}.${size}.webp`)))
    const images = new Map<number, Buffer>()
    for (const [i, size] of AVATAR_SIZES.entries()) {
      const file = files[i]
      if (!file) return null
      images.set(size, file)
    }
    const basePath = `avatars/${workspaceId}/${userId}/${token}`
    await this.uploadImages(basePath, images)
    return basePath
  }

  private static readonly AVATAR_FILE_PATTERN = /^\d+\.(256|64)\.webp$/

  async streamAvatarFile(params: { workspaceId: string; userId: string; file: string }): Promise<Readable | null> {
    return this.streamProcessed(`avatars/${params.workspaceId}/${params.userId}`, params.file)
  }

  async streamBotAvatarFile(params: { workspaceId: string; botId: string; file: string }): Promise<Readable | null> {
    return this.streamProcessed(`avatars/${params.workspaceId}/bots/${params.botId}`, params.file)
  }

  async streamPersonaAvatarFile(params: {
    workspaceId: string
    personaId: string
    file: string
  }): Promise<Readable | null> {
    return this.streamProcessed(`avatars/${params.workspaceId}/personas/${params.personaId}`, params.file)
  }

  async uploadWorkspaceIcon(workspaceId: string, tiles: Map<number, Buffer>): Promise<string> {
    const basePath = `${workspaceIconPrefix(workspaceId)}/${Date.now()}`
    await this.uploadImages(basePath, tiles)
    return basePath
  }

  async streamWorkspaceIconFile(params: { workspaceId: string; file: string }): Promise<Readable | null> {
    return this.streamProcessed(workspaceIconPrefix(params.workspaceId), params.file)
  }

  async deleteAvatarFiles(avatarKeyBase: string): Promise<void> {
    try {
      await Promise.all(AVATAR_SIZES.map((size) => this.storage.delete(`${avatarKeyBase}.${size}.webp`)))
    } catch (error) {
      logger.warn({ error, avatarKeyBase }, "Failed to delete avatar files from S3")
    }
  }
}
