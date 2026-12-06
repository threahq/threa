import type { Request, Response } from "express"
import { z } from "zod"
import { HttpError } from "@threahq/backend-common"
import {
  normalizeMemoSearchMode,
  recallMemosSchema,
  searchMemosSchema,
  serializeMemoDetail,
  serializeMemoRecall,
  serializeMemoSearchResult,
  type WireMemoDetail,
  type WireMemoSourceMessage,
} from "@threahq/memory"
import { principalOf } from "../auth/middleware"
import { parseRequest } from "../validation"
import type { MemoQueryService } from "./service"

/** Threa's memo detail, each source message carrying the link back to it in its source (null when the source gave none). */
interface StandaloneMemoDetail extends Omit<WireMemoDetail, "sourceMessages"> {
  sourceMessages: Array<WireMemoSourceMessage & { permalink: string | null }>
}

const memoParamsSchema = z.object({ workspaceId: z.string(), memoId: z.string().min(1) })

export function createQueryHandlers(deps: { memoQueryService: MemoQueryService }) {
  const { memoQueryService } = deps
  return {
    async searchMemos(req: Request, res: Response) {
      const { query, exact, streams, memoType, knowledgeType, tags, scope, before, after, limit } = parseRequest(
        searchMemosSchema,
        req.body,
        "body"
      )
      if (streams !== undefined) {
        throw new HttpError("The streams filter is not supported by the memory service", {
          status: 400,
          code: "UNSUPPORTED_FILTER",
        })
      }
      const results = await memoQueryService.search(principalOf(req, "user"), {
        ...normalizeMemoSearchMode(query, exact),
        filters: {
          memoTypes: memoType,
          knowledgeTypes: knowledgeType,
          tags,
          scope,
          before: before ? new Date(before) : undefined,
          after: after ? new Date(after) : undefined,
        },
        limit,
      })
      res.json({ data: results.map(serializeMemoSearchResult) })
    },

    async recallMemos(req: Request, res: Response) {
      const { query } = parseRequest(recallMemosSchema, req.body, "body")
      res.json(serializeMemoRecall(await memoQueryService.recall(principalOf(req, "user"), query)))
    },

    async getMemo(req: Request, res: Response) {
      const { memoId } = parseRequest(memoParamsSchema, req.params, "params")
      const found = await memoQueryService.get(principalOf(req, "user"), memoId)
      if (!found) throw new HttpError("Memo not found", { status: 404, code: "NOT_FOUND" })
      const detail = serializeMemoDetail(found.detail)
      const data: StandaloneMemoDetail = {
        ...detail,
        sourceMessages: detail.sourceMessages.map((message) => ({
          ...message,
          permalink: found.permalinks.get(message.id) ?? null,
        })),
      }
      res.json({ data })
    },
  }
}
