import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import { StreamTypes, Visibilities } from "@threahq/types"
import { addTestMember, setupTestDatabase, withTransaction } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { StreamRepository } from "../../src/features/streams"
import { BotChannelAccessRepository } from "../../src/features/api-keys"
import { BotRepository } from "../../src/features/public-api"
import { botChannelAccessId, botId, streamId, userId, workspaceId } from "../../src/lib/id"

describe("BotRepository.findInvocableByIds", () => {
  let pool: Pool
  let ws: string
  let ownerId: string
  let readerId: string
  let personalBotId: string
  let sharedBotId: string

  beforeAll(async () => {
    pool = await setupTestDatabase()
    ws = workspaceId()
    personalBotId = botId()
    sharedBotId = botId()
    const channelId = streamId()

    await withTransaction(pool, async (client) => {
      await WorkspaceRepository.insert(client, {
        id: ws,
        name: "Invocable Bots",
        slug: `invocable-${ws}`,
        createdBy: userId(),
      })
      ownerId = (await addTestMember(client, ws, userId())).id
      readerId = (await addTestMember(client, ws, userId())).id
      await StreamRepository.insert(client, {
        id: channelId,
        workspaceId: ws,
        type: StreamTypes.CHANNEL,
        visibility: Visibilities.PUBLIC,
        slug: `s-${channelId.slice(-10)}`,
        createdBy: ownerId,
      })
      await BotRepository.create(client, {
        id: personalBotId,
        workspaceId: ws,
        type: "personal",
        ownerUserId: ownerId,
        slug: "owners-bot",
        name: "Owner's bot",
      })
      await BotRepository.create(client, {
        id: sharedBotId,
        workspaceId: ws,
        type: "shared",
        ownerUserId: null,
        slug: "team-bot",
        name: "Team bot",
      })
      await BotChannelAccessRepository.grantAccess(client, {
        id: botChannelAccessId(),
        workspaceId: ws,
        botId: personalBotId,
        streamId: channelId,
        grantedBy: ownerId,
      })
    })
  })

  afterAll(async () => {
    await pool.end()
  })

  test("should not return a granted personal bot as invocable when the invoker is not its owner", async () => {
    const visibleToReader = await BotRepository.listVisibleTo(pool, ws, readerId)
    const invocableByReader = await BotRepository.findInvocableByIds(pool, ws, readerId, [personalBotId, sharedBotId])
    const invocableByOwner = await BotRepository.findInvocableByIds(pool, ws, ownerId, [personalBotId, sharedBotId])

    expect({
      visibleToReader: visibleToReader.map((bot) => bot.id).toSorted(),
      invocableByReader: invocableByReader.map((bot) => bot.id),
      invocableByOwner: invocableByOwner.map((bot) => bot.id).toSorted(),
    }).toEqual({
      visibleToReader: [personalBotId, sharedBotId].toSorted(),
      invocableByReader: [sharedBotId],
      invocableByOwner: [personalBotId, sharedBotId].toSorted(),
    })
  })
})
