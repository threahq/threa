import type { Readable } from "node:stream"
import type { Request, Response } from "express"
import { z } from "zod"
import { EMOJI_ART_EXTENSION, WORKSPACE_PERMISSION_SCOPES } from "@threahq/types"
import { HttpError } from "../../lib/errors"
import { validateRequest } from "../../lib/validation"
import { sessionHasPermission } from "../../middleware/workspace-permission"
import type { CustomEmojiService } from "./custom-emoji-service"
import type { EmojiArtProvider } from "./emoji-art-service"
import { getEmojiList } from "./emoji"

const createEmojiSchema = z.object({ name: z.string() })
const emojiParamsSchema = z.object({ emojiId: z.string().min(1) })
const removePackSchema = z.object({ url: z.string().min(1) })
const serveParamsSchema = z.object({ workspaceId: z.string().min(1), file: z.string().min(1) })
const serveArtParamsSchema = z.object({
  version: z.string().min(1),
  file: z
    .string()
    .endsWith(EMOJI_ART_EXTENSION)
    .transform((file) => file.slice(0, -EMOJI_ART_EXTENSION.length))
    .pipe(z.string().regex(/^[0-9a-f_]+$/)),
})

export const EMOJI_ART_ROUTE = "/api/workspaces/:workspaceId/emojis/art/:version/:file"

/**
 * {@link EMOJI_ART_ROUTE} with segments Express never needs to decode, so a match always reaches the art
 * limiter; only such a path may skip the global baseline.
 */
const ROUTABLE_EMOJI_ART_PATH = /^\/api\/workspaces\/[A-Za-z0-9_-]{1,64}\/emojis\/art\/[a-z0-9-]+\/[0-9a-f_]+\.[a-z]+$/i

export function isRoutableEmojiArtPath(path: string): boolean {
  return ROUTABLE_EMOJI_ART_PATH.test(path)
}

const IMMUTABLE = "public, max-age=31536000, immutable"
const BRIEFLY = "public, max-age=300"

export function createEmojiHandlers({
  customEmojiService,
  emojiArtService,
}: {
  customEmojiService: CustomEmojiService
  emojiArtService: EmojiArtProvider
}) {
  return {
    async list(req: Request, res: Response) {
      const custom = await customEmojiService.list(req.workspaceId!)
      res.json({ emojis: [...getEmojiList(), ...custom] })
    },

    async create(req: Request, res: Response) {
      const { name } = validateRequest(createEmojiSchema, req.body)
      if (!req.file?.buffer) {
        throw new HttpError("No image uploaded", { status: 400, code: "EMOJI_IMAGE_INVALID" })
      }
      const emoji = await customEmojiService.create({
        workspaceId: req.workspaceId!,
        userId: req.user!.id,
        role: req.user!.role,
        name,
        buffer: req.file.buffer,
      })
      res.status(201).json({ emoji })
    },

    async delete(req: Request, res: Response) {
      const { emojiId } = validateRequest(emojiParamsSchema, req.params)
      await customEmojiService.delete({
        workspaceId: req.workspaceId!,
        userId: req.user!.id,
        isAdmin: sessionHasPermission(req, WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN),
        emojiId,
      })
      res.status(204).send()
    },

    async removePack(req: Request, res: Response) {
      const { url } = validateRequest(removePackSchema, req.body)
      const removedEmojiIds = await customEmojiService.deletePack({
        workspaceId: req.workspaceId!,
        userId: req.user!.id,
        isAdmin: sessionHasPermission(req, WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN),
        packUrl: url,
      })
      res.json({ removedEmojiIds })
    },

    async serve(req: Request, res: Response) {
      const parsed = serveParamsSchema.safeParse(req.params)
      if (!parsed.success) return res.status(404).end()

      try {
        const stream = await customEmojiService.stream(parsed.data.workspaceId, parsed.data.file)
        if (!stream) return res.status(404).end()

        res.set("Content-Type", "image/webp")
        res.set("Cache-Control", IMMUTABLE)
        pipeImage(stream, res)
      } catch {
        res.status(404).end()
      }
    },

    async serveArt(req: Request, res: Response) {
      const parsed = serveArtParamsSchema.safeParse(req.params)
      if (!parsed.success) return res.set("Cache-Control", BRIEFLY).status(404).end()

      const art = await emojiArtService.get(parsed.data.version, parsed.data.file)
      if (art.kind === "not_found") return res.set("Cache-Control", BRIEFLY).status(404).end()
      if (art.kind === "unavailable") return res.set("Cache-Control", "no-store").status(502).end()

      res.set("Content-Type", "image/webp")
      res.set("Cache-Control", IMMUTABLE)
      if (Buffer.isBuffer(art.body)) return res.end(art.body)
      pipeImage(art.body, res)
    },
  }
}

function pipeImage(stream: Readable, res: Response): void {
  stream.on("error", () => {
    if (!res.headersSent) {
      res.set("Cache-Control", "no-store").status(500).end()
    } else {
      // Aborting keeps a truncated body from reading as a complete, immutably cached file.
      res.destroy()
    }
  })
  stream.pipe(res)
}
